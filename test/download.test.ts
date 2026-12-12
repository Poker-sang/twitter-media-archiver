import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { download } from '../src/download.js';

async function fixture(t: TestContext, handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-resume-'));
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/media`;
  const file = path.join(dir, 'video.mp4');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  return { url, file };
}

test('download commits successful media atomically and rejects error bodies', async t => {
  const { url, file } = await fixture(t, (req, res) => {
    if (req.url === '/media/bad') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>error</html>');
    } else {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 5 });
      res.end('video');
    }
  });
  await download(url, file, 1);
  assert.equal(await readFile(file, 'utf8'), 'video');
  await assert.rejects(stat(file + '.part'), { code: 'ENOENT' });
  await assert.rejects(download(url + '/bad', file + '.bad', 1), /非媒体内容/);
  await assert.rejects(stat(file + '.bad'), { code: 'ENOENT' });
});

test('a replaced partial invalidates the range request and forces a fresh download', async t => {
  let requests = 0;
  const f = await fixture(t, (req, res) => {
    if (++requests === 1) {
      assert.equal(req.headers.range, 'bytes=5-');
      writeFileSync(f.file + '.part', 'BAD');
      res.writeHead(206, { 'content-range': 'bytes 5-9/10', etag: '"v1"' });
      res.end('56789');
    } else {
      assert.equal(req.headers.range, undefined);
      res.end('0123456789');
    }
  });
  await writeFile(f.file + '.part', '01234');
  await writeFile(f.file + '.resume.tmp', JSON.stringify({ url: f.url, total: 10, validator: '"v1"' }));
  await assert.rejects(download(f.url, f.file, 1), /临时文件大小/);
  assert.equal(await readFile(f.file + '.part', 'utf8'), 'BAD');
  await assert.rejects(stat(f.file), { code: 'ENOENT' });
  await download(f.url, f.file, 1);
  assert.equal(await readFile(f.file, 'utf8'), '0123456789');
});

test('a missing prefix at write time cannot turn the tail into a complete file', async t => {
  const { url, file } = await fixture(t, (_req, res) => {
    res.writeHead(206, { 'content-range': 'bytes 5-9/10', etag: '"v1"' });
    res.end('56789');
  });
  await writeFile(file + '.part', '01234');
  await writeFile(file + '.resume.tmp', JSON.stringify({ url, total: 10, validator: '"v1"' }));
  await assert.rejects(download(url, file, 1, bytes => {
    if (bytes === 5) unlinkSync(file + '.part');
  }), /临时文件大小/);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  await assert.rejects(stat(file + '.resume.tmp'), { code: 'ENOENT' });
});

test('a committed file survives failed metadata cleanup and a repeated run', async t => {
  let requests = 0;
  const f = await fixture(t, (_req, res) => {
    requests++;
    res.end('video');
  });
  const metadata = f.file + '.resume.tmp';
  await download(f.url, f.file, 1, bytes => {
    if (bytes === 0) {
      unlinkSync(metadata);
      mkdirSync(metadata);
    }
  });
  await download(f.url, f.file, 1);
  assert.equal(requests, 1);
  assert.equal(await readFile(f.file, 'utf8'), 'video');
});

test('a directory at the destination is neither an existing file nor writable media', async t => {
  let requests = 0;
  const f = await fixture(t, (_req, res) => {
    requests++;
    res.end('video');
  });
  await mkdir(f.file);
  await assert.rejects(download(f.url, f.file, 1));
  assert.equal(requests, 0);
});

for (const restart of [true, false]) {
  test(`interrupted media resumes with validated bytes after ${restart ? 'restart' : 'automatic retry'}`, async t => {
    let requests = 0;
    const f = await fixture(t, (req, res) => {
      requests++;
      if (requests === 1) {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 10, etag: '"v1"' });
        res.write('01234');
        setTimeout(() => res.destroy(), 100);
      } else {
        assert.equal(req.headers.range, 'bytes=5-');
        assert.equal(req.headers['if-range'], '"v1"');
        res.writeHead(206, { 'content-type': 'video/mp4', 'content-length': 5, 'content-range': 'bytes 5-9/10', etag: '"v1"' });
        res.end('56789');
      }
    });
    if (restart) {
      await assert.rejects(download(f.url, f.file, 1));
      assert.equal(await readFile(f.file + '.part', 'utf8'), '01234');
      await assert.rejects(stat(f.file), { code: 'ENOENT' });
    }
    await download(f.url, f.file, restart ? 1 : 2);
    assert.equal(await readFile(f.file, 'utf8'), '0123456789');
    assert.equal(requests, 2);
    await assert.rejects(stat(f.file + '.part'), { code: 'ENOENT' });
    await assert.rejects(stat(f.file + '.resume.tmp'), { code: 'ENOENT' });
  });
}
for (const mode of ['ignored', 'changed', 'invalid-range', '416', 'no-validator']) {
  test(`resume safely handles ${mode}`, async t => {
    let requests = 0;
    const f = await fixture(t, (req, res) => {
      requests++;
      if (mode === 'no-validator' || requests === 2) assert.equal(req.headers.range, undefined);
      else assert.equal(req.headers.range, 'bytes=5-');
      if (mode === '416' && requests === 1) { res.writeHead(416, { 'content-range': 'bytes */5' }); res.end(); return; }
      if (mode === 'invalid-range') {
        res.writeHead(206, { 'content-range': 'bytes 4-9/10', 'content-length': 6, etag: '"v1"' }); res.end('456789'); return;
      }
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 10, etag: mode === 'changed' ? '"v2"' : '"v1"' });
      res.end('abcdefghij');
    });
    await writeFile(f.file + '.part', '01234');
    await writeFile(f.file + '.resume.tmp', JSON.stringify({ url: f.url, total: 10, validator: mode === 'no-validator' ? undefined : '"v1"' }));
    if (mode === 'invalid-range') {
      await assert.rejects(download(f.url, f.file, 1), /不匹配/);
      assert.equal(await readFile(f.file + '.part', 'utf8'), '01234');
      await assert.rejects(stat(f.file), { code: 'ENOENT' });
    } else {
      await download(f.url, f.file, 1);
      assert.equal(await readFile(f.file, 'utf8'), 'abcdefghij');
    }
  });
}
