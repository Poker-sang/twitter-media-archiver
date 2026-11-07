import { chromium, type Browser, type Page } from 'playwright';
import { readFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import type { Config, User, UserRunConfig } from './config.js';
import { selectedTypes } from './config.js';
import { injection, capturedTweets } from './upstream.js';
import { extractMedia, render, destination, type MediaType } from './media.js';
import { snapshot, ExistingStreak } from './dedup.js';
import { DownloadPlan, type Transfer } from './plan.js';
import { browserOptions } from './browser.js';
import { bounded, progress, detail, status, clearStatus, authorHeading, outputHeading, duration } from './progress.js';

export interface Batch { ids: string[]; terminal: boolean; error?: string; delay?: number; operation?: string }
export function inspectTimeline(json: any): Batch {
  const user = json?.data?.user?.result;
  if (user?.__typename === 'UserUnavailable') return { ids: [], terminal: false, error: `用户不可访问: ${user.reason ?? 'unknown'}` };
  const instructions = user?.timeline?.timeline?.instructions;
  if (json.errors?.some((error: any) => error.code === 88)) return { ids: [], terminal: false, error: '限流', delay: 60 };
  if (json.errors?.length || !Array.isArray(instructions)) return { ids: [], terminal: false, error: '媒体响应错误或结构已变化' };
  const ids = new Set<string>();
  const visit = (value: any) => {
    if (!value || typeof value !== 'object') return;
    if (value.tweet_results) {
      const result = value.tweet_results.result;
      const tweet = result?.tweet ?? result;
      if (tweet?.rest_id && tweet?.legacy) ids.add(tweet.rest_id);
      return;
    }
    for (const child of Object.values(value)) visit(child);
  };
  for (const instruction of instructions) {
    if (instruction.type === 'TimelineAddEntries') {
      const entries = [...(instruction.entries ?? [])].sort((a, b) => {
        if (!/^\d+$/.test(a.sortIndex ?? '') || !/^\d+$/.test(b.sortIndex ?? '')) return 0;
        return BigInt(a.sortIndex) > BigInt(b.sortIndex) ? -1 : BigInt(a.sortIndex) < BigInt(b.sortIndex) ? 1 : 0;
      });
      visit(entries);
    } else if (instruction.type === 'TimelineAddToModule') visit(instruction.moduleItems);
  }
  return { ids: [...ids], terminal: instructions.some((i: any) => i.type === 'TimelineTerminateTimeline' && i.direction === 'Bottom') };
}

async function waitCaptured(page: Page, ids: string[]): Promise<any[]> {
  const deadline = Date.now() + 15000;
  do {
    const tweets = await bounded(capturedTweets(page), 10000, '读取捕获数据');
    const byId = new Map(tweets.map(t => [t.rest_id, t]));
    if (ids.every(id => byId.has(id))) return ids.map(id => byId.get(id));
    await sleep(200);
  } while (Date.now() < deadline);
  throw new Error('原版脚本未能保存响应中的推文，可能是注入或解析失败');
}

async function navigate(page: Page, url: string) {
  for (let attempt = 0; ; attempt++) {
    detail(`打开页面 ${url}（第 ${attempt + 1} 次）`);
    try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }); return; }
    catch (e) {
      if (attempt >= 3 || page.isClosed()) throw e;
      detail(`页面打开失败，等待后重试：${String(e).split('\n')[0]}`);
      await sleep([10000, 30000, 90000][attempt]);
    }
  }
}

export async function userRun(browser: Pick<Browser, 'newContext'>, config: UserRunConfig, user: User, init: string, transfer?: Transfer, position?: { index: number; total: number }): Promise<string> {
  detail(`[${user.username}] 创建独立采集页面`);
  const context = await browser.newContext({ storageState: path.join(config.runtime, 'session.json'), viewport: { width: 1280, height: 900 } });
  // New context per user: upstream's temporary IndexedDB cannot contain another user's captures.
  await context.addInitScript({ content: init });
  const page = await context.newPage();
  const folder = user.folder ?? `[${user.username}]`;
  const userRoot = path.dirname(destination(config.output, folder, '__probe__'));
  authorHeading(user.username, userRoot, position);
  detail(`[${user.username}] 扫描已有文件：${userRoot}`);
  const existing = await snapshot(userRoot);
  detail(`[${user.username}] 已扫描 ${existing.size} 个文件`);
  const queue: Batch[] = [];
  let pending = Promise.resolve();
  let accepting = true;
  const mediaResponse = /\/graphql\/[^/]+\/(UserMedia|UserPhotoTimeline|UserVideoTimeline)(?:\?|$)/;
  page.on('response', response => {
    if (!accepting || !mediaResponse.test(response.url())) return;
    pending = pending.then(async () => {
      const status = response.status();
      const operation = new URL(response.url()).pathname.split('/').at(-1);
      detail(`[${user.username}] 收到 ${operation}，HTTP ${status}`);
      if (status === 429) {
        const header = response.headers()['retry-after'];
        const seconds = header ? (/^\d+$/.test(header) ? Number(header) : Math.max(0, (Date.parse(header) - Date.now()) / 1000)) : 60;
        queue.push({ ids: [], terminal: false, operation, error: '限流', delay: Number.isFinite(seconds) ? seconds : 60 }); return;
      }
      if (status !== 200) { queue.push({ ids: [], terminal: false, operation, error: `媒体接口 HTTP ${status}` }); return; }
      queue.push({ ...inspectTimeline(await bounded(response.json(), 15000, '读取媒体响应')), operation });
    }).catch(e => { queue.push({ ids: [], terminal: false, error: String(e) }); });
  });
  try {
    await navigate(page, `https://x.com/${user.username}/media`);
    detail(`[${user.username}] 页面已打开，等待采集脚本就绪`);
    await page.locator('#twe-root').waitFor({ state: 'attached', timeout: 30000 });
    await sleep(3000);
    detail(`[${user.username}] 采集脚本已就绪，检测媒体标签`);
    const videoTab = page.getByRole('tab', { name: /^\s*(Videos|视频|影片)\s*$/i }).first();
    const photoTab = page.getByRole('tab', { name: /^\s*(Photos|照片|图片|相片)\s*$/i }).first();
    const hasVideoTab = await videoTab.isVisible();
    const hasPhotoTab = await photoTab.isVisible();
    await pending;
    // X can expose one media tab whose category changes with ?filter=photo.
    // Timeline responses also identify this layout if its tab has not rendered yet.
    const splitTabs = hasVideoTab || hasPhotoTab || queue.some(batch =>
      batch.operation === 'UserVideoTimeline' || batch.operation === 'UserPhotoTimeline');
    detail(`[${user.username}] 媒体标签：视频=${hasVideoTab}，照片=${hasPhotoTab}`);
    const mediaUrl = `https://x.com/${user.username}/media`;
    const streams: { tab?: 'video' | 'photo'; url?: string; types: MediaType[] }[] = splitTabs
      ? [...(user.videos ? [{ tab: 'video' as const, url: mediaUrl, types: ['video', 'animated_gif'] as MediaType[] }] : []),
        ...(user.photos ? [{ tab: 'photo' as const, url: mediaUrl + '?filter=photo', types: ['photo'] as MediaType[] }] : [])]
      : [{ types: selectedTypes(user) }];
    const outcomes: string[] = [];
    const plan = new DownloadPlan();
    if (!splitTabs) progress('采集新内容 · 从新到旧');
    for (const stream of streams) {
      const activeUrl = stream.url ?? page.url();
      if (page.url() !== activeUrl) {
        await pending; queue.length = 0;
        await navigate(page, activeUrl);
      }
      if (stream.tab) progress(`采集${stream.tab === 'video' ? '视频' : '照片'} · 从新到旧`);
      const streak = new ExistingStreak(existing, config.stopAfterExisting);
      const observedTweets = new Set<string>();
      let retries = 0;
      let lastProgress = Date.now();
      let stop = false;
      let lastStatus = Date.now();
      status(`采集中 · 待下载 ${plan.size} 个 · 连续已有 0/${config.stopAfterExisting}`, true);
      while (!stop) {
        if (page.isClosed()) throw new Error('浏览器页面已关闭');
        if (Date.now() - lastStatus > 10000) {
          status(`采集中 · 待下载 ${plan.size} 个 · 连续已有 ${streak.count}/${config.stopAfterExisting}`, true);
          lastStatus = Date.now();
        }
        if (/\/i\/flow\/(login|challenge)|\/account\/access/.test(page.url())) {
          const rl = createInterface({ input: stdin, output: stdout });
          try { await rl.question('登录或验证需要处理。请在浏览器完成后按回车继续。'); }
          finally { rl.close(); }
          await context.storageState({ path: path.join(config.runtime, 'session.json') });
          await navigate(page, activeUrl);
          lastProgress = Date.now();
        }
        await pending;
        const batch = queue.shift();
        if (batch?.operation && stream.tab &&
            batch.operation !== (stream.tab === 'video' ? 'UserVideoTimeline' : 'UserPhotoTimeline')) continue;
        if (batch?.error || (!batch && Date.now() - lastProgress > 60000)) {
          if (batch?.error?.startsWith('用户不可访问')) throw new Error(batch.error);
          if (++retries > 3) throw new Error(batch?.error ?? '没有新媒体响应，重试耗尽；不能确认已抓完');
          const seconds = Math.max(batch?.delay ?? 0, [10, 30, 90][retries - 1]);
          detail(`[${user.username}] ${batch?.error ?? '无进展'}`);
          progress(`暂未获取到新内容，${seconds} 秒后重试（${retries}/3）`, 'warning');
          await sleep(seconds * 1000);
          await pending; queue.length = 0;
          await navigate(page, activeUrl);
          lastProgress = Date.now();
          continue;
        }
        if (batch) {
          detail(`[${user.username}] 处理 ${batch.ids.length} 条推文`);
          const tweets = await waitCaptured(page, batch.ids);
          for (const tweet of tweets) {
            // Loading new photos on the legacy mixed page is still forward progress
            // when the user selected videos only. Replayed pages are not progress.
            if (!observedTweets.has(tweet.rest_id)) {
              observedTweets.add(tweet.rest_id);
              lastProgress = Date.now();
            }
            for (const item of extractMedia(tweet, stream.types)) {
              const file = destination(config.output, folder, render(config.filename, item.macros));
              const state = streak.check(item.key, file);
              if (state === 'duplicate') continue;
              lastProgress = Date.now();
              if (state === 'stop') { outcomes.push(`${stream.tab ?? 'media'}:连续${config.stopAfterExisting}个已有`); stop = true; break; }
              if (state === 'existing') { detail(`[${user.username}] 已有 (${streak.count}/${config.stopAfterExisting}) ${path.basename(file)}`); continue; }
              plan.add({ item, file, publishedAt: new Date(tweet.legacy.created_at).getTime() });
            }
            if (stop) break;
          }
          status(`采集中 · 待下载 ${plan.size} 个 · 连续已有 ${streak.count}/${config.stopAfterExisting}`, true);
          if (batch.terminal && !stop) { outcomes.push(`${stream.tab ?? 'media'}:接口明确结束`); stop = true; }
        }
        if (!stop && queue.length === 0) {
          await page.mouse.move(640, 650);
          await page.mouse.wheel(0, 900);
          await sleep(2500);
        }
      }
    }
    accepting = false;
    await pending;
    await context.close();
    detail(`采集结束：${outcomes.join(', ')}`);
    if (!plan.size) { progress('没有新内容，无需下载', 'success'); return outcomes.join(', '); }
    progress(`采集完成 · 共 ${plan.size} 个，开始从旧到新下载`, 'success');
    const completed = await plan.execute(transfer);
    progress(`@${user.username} · 全部完成，共保存 ${completed} 个`, 'success');
    return `${outcomes.join(', ')}；已保存 ${completed} 个`;
  } finally { accepting = false; clearStatus(); await pending; await context.close(); }
}

export async function run(config: Config): Promise<boolean> {
  const started = Date.now();
  const active = config.outputs.flatMap(group => group.users
    .filter(user => user.photos || user.videos)
    .map(user => ({ user, output: group.output })));
  if (!active.length) { progress('所有用户均已停用，无需采集'); return true; }
  await readFile(path.join(config.runtime, 'session.json')).catch(() => { throw new Error('尚未登录，请先运行 login 命令'); });
  detail('校验并加载原版采集脚本');
  const init = await injection();
  progress(`准备采集 ${active.length} 个用户`);
  const browser = await chromium.launch(browserOptions());
  detail('浏览器已启动');
  let ok = true;
  let succeeded = 0;
  let failed = 0;
  try {
    let currentOutput: string | undefined;
    for (const { user, output } of active) {
      if (currentOutput !== output) { outputHeading(output); currentOutput = output; }
      let result: string;
      try { result = await userRun(browser, { ...config, output }, user, init, undefined, { index: succeeded + failed + 1, total: active.length }); succeeded++; }
      catch (e) { ok = false; failed++; result = `失败: ${e}`; detail(String(e)); progress(`@${user.username} · ${e instanceof Error ? e.message.split('\n')[0] : '任务失败，请查看日志'}`, 'error'); }
      detail(`[${user.username}] ${result}`);
      await appendFile(path.join(config.runtime, 'runs.jsonl'), JSON.stringify({ at: new Date().toISOString(), user: user.username, output, result }) + '\n');
    }
  } finally { await browser.close(); }
  progress('本轮采集结束', 'heading');
  progress(`完成 ${succeeded} 个用户${failed ? ` · 失败 ${failed} 个` : ''} · 耗时 ${duration(Date.now() - started)}`, failed ? 'warning' : 'success');
  return ok;
}
