import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { detail, progress } from './progress.js';

interface ResumeInfo { url: string; validator?: string; total?: number }
function validator(response: Response): string | undefined {
  const etag = response.headers.get('etag');
  return etag && !etag.startsWith('W/') ? etag : response.headers.get('last-modified') ?? undefined;
}
async function partialSize(file: string): Promise<number> {
  try { return (await stat(file)).size; }
  catch (e: any) { if (e.code === 'ENOENT') return 0; throw e; }
}
export async function download(url: string, file: string, attempts = 4, onProgress?: (bytes: number, total?: number) => void): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  if (await partialSize(file) > 0) return;
  const temp = file + '.part';
  const metadata = file + '.resume.tmp';
  for (let attempt = 0; attempt < attempts; attempt++) {
    let response: Response | undefined;
    try {
      let info: ResumeInfo | undefined;
      try { info = JSON.parse(await readFile(metadata, 'utf8')); }
      catch (e: any) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; }
      let offset = await partialSize(temp);
      // Only append when If-Range can verify that these are the same remote bytes.
      if (!info || info.url !== url || !info.validator || (info.total !== undefined && offset > info.total)) offset = 0;
      const request = (start: number) => fetch(url, {
        signal: AbortSignal.timeout(120_000),
        headers: { 'Accept-Encoding': 'identity', ...(start ? { Range: `bytes=${start}-`, 'If-Range': info!.validator! } : {}) },
      });
      response = await request(offset);
      if (response.status === 416 && offset) {
        // A full or stale partial file is not proof of completion. Fetch it afresh.
        await response.body?.cancel();
        offset = 0;
        response = await request(0);
      }
      if (!response.ok || !response.body) throw new Error(`下载 HTTP ${response.status}`);
      const contentType = response.headers.get('content-type') ?? '';
      if (/text\/|json|html/i.test(contentType)) throw new Error(`媒体返回非媒体内容: ${contentType}`);
      if (response.headers.get('content-encoding') && response.headers.get('content-encoding') !== 'identity')
        throw new Error('媒体返回压缩内容，无法安全校验续传偏移');
      const lengthHeader = response.headers.get('content-length');
      const length = lengthHeader === null ? undefined : Number(lengthHeader);
      if (length !== undefined && (!Number.isSafeInteger(length) || length < 0)) throw new Error('无效的下载长度');
      let total = length;
      if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
        const [start, end, size] = range ? range.slice(1).map(Number) : [];
        if (!offset || !range || ![start, end, size].every(Number.isSafeInteger) || start !== offset || end < start || end !== size - 1 ||
            (length !== undefined && length !== end - start + 1) || (info?.total !== undefined && info.total !== size) ||
            (validator(response) !== undefined && validator(response) !== info?.validator))
          throw new Error('续传响应范围或文件标识不匹配');
        total = size;
      } else if (response.status === 200) {
        // Range ignored or If-Range changed: truncate BEFORE replacing metadata.
        offset = 0;
        await writeFile(temp, '');
      } else throw new Error(`不支持的媒体响应 HTTP ${response.status}`);
      await writeFile(metadata, JSON.stringify({ url, validator: validator(response) ?? (offset ? info?.validator : undefined), total } satisfies ResumeInfo));
      let bytes = offset;
      let lastReport = Date.now();
      detail(`${offset ? `断点续传，自 ${offset} 字节` : '下载已连接'}：${path.basename(file)}`);
      onProgress?.(bytes, total);
      const counter = new Transform({ transform(chunk, _encoding, cb) {
        if (total !== undefined && bytes + chunk.length > total) { cb(new Error('下载超过声明长度')); return; }
        bytes += chunk.length;
        if (Date.now() - lastReport > 1000) {
          onProgress?.(bytes, total);
          lastReport = Date.now();
        }
        cb(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as any), counter, createWriteStream(temp, { flags: 'a' }));
      if (!bytes || (total !== undefined && bytes !== total)) throw new Error('下载长度不完整');
      await rename(temp, file);
      await rm(metadata, { force: true });
      onProgress?.(bytes, total);
      return;
    } catch (e) {
      await response?.body?.cancel().catch(() => {});
      // Keep partial bytes and validator across retries and process restarts.
      if (attempt + 1 === attempts) throw e;
      detail(`下载失败：${e}`);
      progress(`连接中断，${5 * 2 ** attempt} 秒后重试（${attempt + 2}/${attempts}）`, 'warning');
      await sleep(5000 * 2 ** attempt);
    }
  }
}
