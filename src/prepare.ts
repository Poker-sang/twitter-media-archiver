import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { configureNetwork } from './network.js';

export const vendorDir = fileURLToPath(new URL('../vendor/', import.meta.url));
export async function prepare() {
  await configureNetwork();
  const source = await readFile(path.join(vendorDir, 'twitter-web-exporter.user.js'), 'utf8');
  const urls = [...source.matchAll(/^\/\/ @require\s+(\S+)/gm)].map(m => m[1]);
  await mkdir(path.join(vendorDir, 'deps'), { recursive: true });
  const manifest = [];
  for (const [i, url] of urls.entries()) {
    const file = `deps/${i}.js`;
    let data: Buffer;
    try { data = await readFile(path.join(vendorDir, file)); }
    catch {
      const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`依赖下载失败: ${url} (${response.status})`);
      data = Buffer.from(await response.arrayBuffer());
      await writeFile(path.join(vendorDir, file), data);
    }
    manifest.push({ url, file, sha256: createHash('sha256').update(data).digest('hex') });
  }
  await writeFile(path.join(vendorDir, 'dependencies.json'), JSON.stringify(manifest, null, 2));
  console.log(`原版 ${urls.length} 个依赖已缓存`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await prepare();
