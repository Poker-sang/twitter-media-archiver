import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser } from 'playwright';
import { injection, capturedTweets } from '../src/upstream.js';
import { response, tweet } from './fixtures.js';
import { browserOptions } from '../src/browser.js';
import { userRun } from '../src/crawler.js';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { saveSession } from '../src/login.js';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PATTERN, extractMedia, render } from '../src/media.js';

test('login profile survives restart and exports only X cookies; missing login preserves saved state', { timeout: 30000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-login-'));
  let context;
  try {
    const profile = path.join(dir, 'profile');
    context = await chromium.launchPersistentContext(profile, browserOptions(true));
    const expires = Math.floor(Date.now() / 1000) + 3600;
    await context.addCookies([
      { name: 'auth_token', value: 'test-fixture-only', domain: '.x.com', path: '/', expires, secure: true },
      { name: 'provider_session', value: 'test-fixture-only', domain: '.google.com', path: '/', expires, secure: true },
    ]);
    await context.close();
    context = await chromium.launchPersistentContext(profile, browserOptions(true));
    const file = path.join(dir, 'session.json');
    await saveSession(context, file);
    const saved = await readFile(file, 'utf8');
    assert.deepEqual(JSON.parse(saved).cookies.map((c: any) => c.name), ['auth_token']);
    await context.clearCookies();
    await assert.rejects(saveSession(context, file), /没有检测到 X 登录状态/);
    assert.equal(await readFile(file, 'utf8'), saved);
  } finally { await context?.close(); await rm(dir, { recursive: true, force: true }); }
});

test('unmodified upstream userscript captures a real XHR in browser; separate contexts isolate users', { timeout: 60000 }, async () => {
  const browser = await chromium.launch(browserOptions(true));
  try {
    const init = await injection();
    const context = await browser.newContext({ offline: true });
    await context.addInitScript({ content: init });
    await context.route('https://x.com/**', route => {
      if (route.request().url().includes('/graphql/')) return route.fulfill({ json: response });
      return route.fulfill({ contentType: 'text/html', body: '<html><head></head><body>fixture<script>window.webpackChunk_twitter_responsive_web=[];</script></body></html>' });
    });
    const page = await context.newPage();
    const errors: string[] = [];
    const logs: string[] = [];
    page.on('console', message => logs.push(message.text()));
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('https://x.com/fixture/media');
    await page.locator('#twe-root').waitFor({ state: 'attached', timeout: 5000 }).catch(e => { throw new Error(`${e}\nPage errors: ${errors.join('; ')}`); });
    await page.evaluate(() => new Promise<void>(resolve => {
      const xhr = new XMLHttpRequest(); xhr.open('GET', '/i/api/graphql/fixture/UserVideoTimeline');
      xhr.onload = () => resolve(); xhr.send();
    }));
    let records: any[] = [];
    for (let i = 0; i < 30; i++) {
      records = await capturedTweets(page);
      if (records.length) break;
      await page.waitForTimeout(100);
    }
    assert.deepEqual(errors, []);
    assert.equal(records.length, 1, logs.join('\n'));
    assert.equal(records[0].rest_id, tweet.rest_id);
    await context.close();
    const second = await browser.newContext({ offline: true });
    await second.addInitScript({ content: init });
    await second.route('https://x.com/**', route => route.fulfill({ contentType: 'text/html', body: '<html><head></head><body></body></html>' }));
    const cleanPage = await second.newPage();
    await cleanPage.goto('https://x.com/other/media');
    await cleanPage.locator('#twe-root').waitFor({ state: 'attached' });
    assert.equal((await capturedTweets(cleanPage)).length, 0);
  } finally { await browser.close(); }
});

function timelineEntry(item: typeof tweet, index: number) {
  const entry = structuredClone(response.data.user.result.timeline.timeline.instructions[0].entries![0]);
  entry.entryId = `tweet-${item.rest_id}`;
  entry.sortIndex = String(100 - index);
  entry.content.itemContent.tweet_results.result = item;
  return entry;
}

function mixedTimeline(browser: Browser, payload: typeof response): Pick<Browser, 'newContext'> {
  return {
    async newContext(options) {
      const context = await browser.newContext({ ...options, offline: true });
      await context.route('**/*', route => {
        if (route.request().url().includes('/graphql/')) return route.fulfill({ json: payload });
        return route.fulfill({ contentType: 'text/html', body: `<html><head></head><body><script>
          window.webpackChunk_twitter_responsive_web=[];
          const x = new XMLHttpRequest(); x.open('GET','/i/api/graphql/fixture/UserMedia'); x.send();
        </script></body></html>` });
      });
      return context;
    },
  };
}

test('a saved first attachment cannot hide the next failed attachment on restart', { timeout: 30000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-attachments-'));
  const browser = await chromium.launch(browserOptions(true));
  try {
    const folder = path.join(dir, '[fixture]');
    await mkdir(folder);
    await writeFile(path.join(dir, 'session.json'), JSON.stringify({ cookies: [], origins: [] }));
    const [photo, video] = extractMedia(tweet, ['photo', 'video']);
    await writeFile(path.join(folder, render(DEFAULT_PATTERN, photo.macros)), 'existing');
    const files: string[] = [];
    await userRun(mixedTimeline(browser, response),
      { output: dir, filename: DEFAULT_PATTERN, stopAfterExisting: 1, runtime: dir },
      { username: 'fixture', photos: true, videos: true }, await injection(),
      async (_url, file) => { files.push(path.basename(file)); });
    assert.deepEqual(files, [render(DEFAULT_PATTERN, video.macros)]);
  } finally { await browser.close(); await rm(dir, { recursive: true, force: true }); }
});

test('full collection stops on five preexisting videos without touching the sixth', { timeout: 30000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-flow-'));
  const browser = await chromium.launch(browserOptions(true));
  try {
    const folder = path.join(dir, '[fixture]');
    await mkdir(folder);
    await writeFile(path.join(dir, 'session.json'), JSON.stringify({ cookies: [], origins: [] }));
    const entries: ReturnType<typeof timelineEntry>[] = [];
    for (let i = 0; i < 6; i++) {
      const item = structuredClone(tweet);
      item.rest_id = String(2055627113588498853n + BigInt(i));
      entries.push(timelineEntry(item, i));
      if (i < 5) await writeFile(path.join(folder, render(DEFAULT_PATTERN, extractMedia(item, ['video'])[0].macros)), 'existing');
    }
    const payload = structuredClone(response);
    payload.data.user.result.timeline.timeline.instructions[0].entries = entries;
    const result = await userRun(mixedTimeline(browser, payload),
      { output: dir, filename: DEFAULT_PATTERN, stopAfterExisting: 5, runtime: dir },
      { username: 'fixture', photos: false, videos: true }, await injection(),
      async () => assert.fail('the sixth item must not be downloaded'));
    assert.match(result, /连续5个已有/);
    assert.equal((await readdir(folder)).length, 5);
  } finally { await browser.close(); await rm(dir, { recursive: true, force: true }); }
});

test('collect all pages before downloading oldest first; stop on failure and resume without holes', { timeout: 40000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-resume-'));
  const browser = await chromium.launch(browserOptions(true));
  try {
    const folder = path.join(dir, '[fixture]');
    await mkdir(folder);
    await writeFile(path.join(dir, 'session.json'), JSON.stringify({ cookies: [], origins: [] }));
    const entries: ReturnType<typeof timelineEntry>[] = [];
    const filenames: string[] = [];
    for (let i = 0; i < 8; i++) {
      const item = structuredClone(tweet);
      item.rest_id = String(2055627113588498900n - BigInt(i));
      item.legacy.created_at = new Date(Date.UTC(2026, 5, 20 - i)).toUTCString();
      entries.push(timelineEntry(item, i));
      const filename = render(DEFAULT_PATTERN, extractMedia(item, ['video'])[0].macros);
      filenames.push(filename);
      if (i >= 3) await writeFile(path.join(folder, filename), 'existing');
    }
    const attempts: string[] = [];
    let fail = true;
    const execute = async () => {
      let responses = 0;
      let fixtureContext: Awaited<ReturnType<typeof browser.newContext>>;
      return userRun({ newContext: async options => {
        const context = await browser.newContext({ ...options, offline: true });
        fixtureContext = context;
        await context.route('**/*', route => {
          if (route.request().url().includes('/graphql/')) {
            const second = route.request().url().includes('page=2');
            const payload = structuredClone(response);
            payload.data.user.result.timeline.timeline.instructions = [{
              type: 'TimelineAddEntries', entries: second ? entries.slice(2) : entries.slice(0, 2),
            }];
            responses++;
            return route.fulfill({ json: payload });
          }
          return route.fulfill({ contentType: 'text/html', body: `<html><head></head><body><script>
            window.webpackChunk_twitter_responsive_web=[];
            function load(n) { const x=new XMLHttpRequest(); x.open('GET','/i/api/graphql/fixture/UserMedia?page='+n); x.send(); }
            load(1); setTimeout(()=>load(2),3500);
          </script></body></html>` });
        });
        return context;
      } }, { output: dir, filename: DEFAULT_PATTERN, stopAfterExisting: 5, runtime: dir },
      { username: 'fixture', photos: false, videos: true }, await injection(), async (_url, file) => {
        assert.equal(responses, 2, 'no download before the second page has been collected');
        assert.equal(fixtureContext.pages().length, 0, 'collection browser closes before downloading');
        attempts.push(path.basename(file));
        if (fail && path.basename(file) === filenames[1]) throw new Error('simulated failure');
        await writeFile(file, 'downloaded');
      });
    };
    await assert.rejects(execute(), /已停止该用户/);
    assert.deepEqual(attempts, [filenames[2], filenames[1]]);
    assert.equal((await readdir(folder)).length, 6);
    fail = false;
    await execute();
    assert.deepEqual(attempts, [filenames[2], filenames[1], filenames[1], filenames[0]]);
    assert.equal((await readdir(folder)).length, 8);
  } finally { await browser.close(); await rm(dir, { recursive: true, force: true }); }
});

test('single media tab switches via photo filter and collects both selected categories', { timeout: 30000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-single-tab-'));
  const browser = await chromium.launch(browserOptions(true));
  try {
    await writeFile(path.join(dir, 'session.json'), JSON.stringify({ cookies: [], origins: [] }));
    const files: string[] = [];
    const visited: string[] = [];
    const result = await userRun({ newContext: async options => {
      const context = await browser.newContext({ ...options, offline: true });
      await context.route('**/*', route => {
        const url = route.request().url();
        if (url.includes('/graphql/')) return route.fulfill({ json: response });
        visited.push(url);
        const photo = new URL(url).searchParams.get('filter') === 'photo';
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<html><head></head><body>
          <a role="tab" aria-selected="true" href="${photo ? '/fixture/media?filter=photo' : '/fixture/media'}">${photo ? '照片' : '视频'} </a>
          <script>window.webpackChunk_twitter_responsive_web=[];
          const x=new XMLHttpRequest(); x.open('GET','/i/api/graphql/fixture/${photo ? 'UserPhotoTimeline' : 'UserVideoTimeline'}'); x.send();</script>
          </body></html>` });
      });
      return context;
    } }, { output: dir, filename: DEFAULT_PATTERN, stopAfterExisting: 5, runtime: dir },
    { username: 'fixture', photos: true, videos: true }, await injection(), async (_url, file) => { files.push(file); });
    assert.match(result, /photo:接口明确结束/);
    assert.ok(visited.includes('https://x.com/fixture/media?filter=photo'));
    assert.match(result, /video:接口明确结束/);
    assert.equal(files.length, 2);
    assert.ok(files.some(file => file.includes('_video_')));
    assert.ok(files.some(file => file.includes('_photo_')));
  } finally { await browser.close(); await rm(dir, { recursive: true, force: true }); }
});
