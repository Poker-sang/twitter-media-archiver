import { test } from 'node:test';
import assert from 'node:assert/strict';
import { systemProxy } from '../src/network.js';
import { bounded } from '../src/progress.js';

test('Windows shared and per-protocol proxy settings select an HTTP proxy for media HTTPS', () => {
  assert.equal(systemProxy('127.0.0.1:12345'), 'http://127.0.0.1:12345/');
  assert.equal(systemProxy('http=localhost:80;https=localhost:81'), 'http://localhost:81/');
  assert.equal(systemProxy('socks=localhost:1080'), undefined);
});
test('an unfinished response cannot hold the capture queue forever', async () => {
  await assert.rejects(bounded(new Promise(() => {}), 20, '媒体响应'), /媒体响应超时/);
  assert.equal(await bounded(Promise.resolve('ok'), 100, '媒体响应'), 'ok');
});
