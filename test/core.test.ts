import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { ExistingStreak, snapshot, normalize } from '../src/dedup.js';
import { extractMedia, render, destination, DEFAULT_PATTERN } from '../src/media.js';
import { validate, selectedTypes } from '../src/config.js';
import { inspectTimeline } from '../src/crawler.js';
import { download } from '../src/download.js';

import { tweet, response } from './fixtures.js';

test('per-user selection defaults to videos; both false disables; reject stale config', () => {
  const c = validate({ outputs: [{ output: '.', users: [{ username: 'example_user' }, { username: 'other', videos: false, photos: true }, { username: 'off', videos: false, photos: false }] }] }, process.cwd());
  assert.deepEqual(selectedTypes(c.outputs[0].users[0]), ['video', 'animated_gif']);
  assert.deepEqual(selectedTypes(c.outputs[0].users[1]), ['photo']);
  assert.deepEqual(selectedTypes(c.outputs[0].users[2]), []);
  assert.throws(() => validate({ outputs: [{ output: '.', users: [{ username: 7719841 }] }] }, '.'));
  assert.throws(() => validate({ outputs: [{ output: '.', users: [{ username: 'test', enabled: false }] }] }, '.'));
});
test('upstream macros preserve original mixed-media index and choose highest MP4', () => {
  const [video] = extractMedia(tweet, ['video']);
  assert.equal(video.macros.num, '2');
  assert.equal(video.url, 'https://video.twimg.com/high.mp4?tag=12');
  assert.match(render(DEFAULT_PATTERN, video.macros), /^example_user_2055627113588498853_video_2_\d{8}\.mp4$/);
  assert.equal(new URL(extractMedia(tweet, ['photo'])[0].url).searchParams.get('name'), 'orig');
  assert.throws(() => render('{made_up}', {}));
  assert.throws(() => destination(process.cwd(), '..', 'escape.mp4'));
  assert.throws(() => destination(process.cwd(), 'ok', 'NUL.mp4'));
});

test('output groups retain their users and defaults; same user allowed in different destinations', () => {
  const base = process.cwd();
  const groups = [
    { output: 'one', users: [{ username: 'same' }, { username: 'second', photos: true, videos: false }] },
    { output: 'two', users: [{ username: 'same', videos: false, photos: false }] },
  ];
  const c = validate({ outputs: groups }, base);
  assert.equal(c.outputs[0].output, path.resolve(base, 'one'));
  assert.equal(c.outputs[1].output, path.resolve(base, 'two'));
  assert.deepEqual(c.outputs.map(g => g.users.map(u => u.username)), [['same', 'second'], ['same']]);
  assert.deepEqual(selectedTypes(c.outputs[0].users[0]), ['video', 'animated_gif']);
  assert.deepEqual(selectedTypes(c.outputs[1].users[0]), []);
  assert.throws(() => validate({ outputs: [] }, base), /outputs/);
  assert.throws(() => validate({ outputs: [{ output: 'one', users: [] }] }, base), /users/);
  assert.throws(() => validate({ outputs: [groups[0], { ...groups[1], output: './one' }] }, base), /输出目录重复/);
  assert.throws(() => validate({ outputs: [{ output: 'one', users: [{ username: 'same' }, { username: 'SAME' }] }] }, base), /用户名重复/);
});

test('an existing file in one output cannot suppress downloads in another output', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-groups-'));
  try {
    const one = path.join(dir, 'one', '[same]');
    const two = path.join(dir, 'two', '[same]');
    await mkdir(one, { recursive: true });
    await mkdir(two, { recursive: true });
    await writeFile(path.join(one, 'media.mp4'), 'complete');
    const a = new ExistingStreak(await snapshot(one), 5);
    const b = new ExistingStreak(await snapshot(two), 5);
    assert.equal(a.check('same-media', path.join(one, 'media.mp4')), 'existing');
    assert.equal(b.check('same-media', path.join(two, 'media.mp4')), 'new');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('five distinct existing media; missing resets; repeated response and new downloads never count', () => {
  const files = ['a', 'b', 'c', 'd', 'e', 'f'].map(normalize);
  const streak = new ExistingStreak(new Set(files), 5);
  assert.equal(streak.check('a', files[0]), 'existing');
  assert.equal(streak.check('a', files[0]), 'duplicate');
  assert.equal(streak.count, 1);
  assert.equal(streak.check('new', normalize('new')), 'new');
  assert.equal(streak.count, 0);
  assert.equal(streak.check('new', normalize('new')), 'duplicate');
  for (let i = 1; i < 5; i++) assert.equal(streak.check(String(i), files[i]), 'existing');
  assert.equal(streak.check('5', files[5]), 'stop');
});
test('snapshot excludes empty files and partial downloads', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-test-'));
  try {
    await mkdir(path.join(dir, 'nested'));
    await writeFile(path.join(dir, 'nested', 'ok.mp4'), 'bytes');
    await writeFile(path.join(dir, 'empty.mp4'), '');
    await writeFile(path.join(dir, 'bad.mp4.part'), 'bytes');
    assert.deepEqual(await snapshot(dir), new Set([normalize(path.join(dir, 'nested', 'ok.mp4'))]));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('network monitor recognizes explicit completion and rejects malformed/error responses', () => {
  assert.deepEqual(inspectTimeline(response), { ids: ['2055627113588498853'], terminal: true });
  assert.ok(inspectTimeline({ errors: [{ message: 'limit' }] }).error);
  assert.ok(inspectTimeline({}).error);
});
test('download commits successful media atomically and rejects error bodies', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-download-'));
  const server = createServer((req, res) => {
    if (req.url === '/bad') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>error</html>'); }
    else { res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 5 }); res.end('video'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  try {
    const file = path.join(dir, 'test.mp4');
    await download(`http://127.0.0.1:${address.port}/ok`, file, 1);
    assert.equal(await readFile(file, 'utf8'), 'video');
    await assert.rejects(stat(file + '.part'));
    await assert.rejects(download(`http://127.0.0.1:${address.port}/bad`, path.join(dir, 'bad.mp4'), 1));
    await assert.rejects(stat(path.join(dir, 'bad.mp4')));
  } finally { server.close(); await rm(dir, { recursive: true, force: true }); }
});
