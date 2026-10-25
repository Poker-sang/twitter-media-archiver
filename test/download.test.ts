import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { download } from '../src/download.js';

async function fixture(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tma-resume-'));
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/media`;
  const file = path.join(dir, 'video.mp4');
  return { url, file, async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dir, { recursive: true, force: true }); } };
}
for (const restart of [true, false]) {
  test(`interrupted media resumes with validated bytes after ${restart ? 'restart' : 'automatic retry'}`, async () => {
    let requests = 0;
    const f = await fixture((req, res) => {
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
    try {
      if (restart) {
        await assert.rejects(download(f.url, f.file, 1));
        assert.equal(await readFile(f.file + '.part', 'utf8'), '01234');
        await assert.rejects(stat(f.file));
      }
      await download(f.url, f.file, restart ? 1 : 2);
      assert.equal(await readFile(f.file, 'utf8'), '0123456789');
      assert.equal(requests, 2);
      await assert.rejects(stat(f.file + '.part'));
      await assert.rejects(stat(f.file + '.resume.tmp'));
    } finally { await f.close(); }
  });
}
for (const mode of ['ignored', 'changed', 'invalid-range', '416', 'no-validator']) {
  test(`resume safely handles ${mode}`, async () => {
    let requests = 0;
    const f = await fixture((req, res) => {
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
    try {
      await writeFile(f.file + '.part', '01234');
      await writeFile(f.file + '.resume.tmp', JSON.stringify({ url: f.url, total: 10, validator: mode === 'no-validator' ? undefined : '"v1"' }));
      if (mode === 'invalid-range') {
        await assert.rejects(download(f.url, f.file, 1), /不匹配/);
        assert.equal(await readFile(f.file + '.part', 'utf8'), '01234');
        await assert.rejects(stat(f.file));
      } else {
        await download(f.url, f.file, 1);
        assert.equal(await readFile(f.file, 'utf8'), 'abcdefghij');
      }
    } finally { await f.close(); }
  });
}
