import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { vendorDir } from './prepare.js';
import type { Page } from 'playwright';

export async function injection(): Promise<string> {
  let manifest: { file: string; sha256: string }[];
  try { manifest = JSON.parse(await readFile(path.join(vendorDir, 'dependencies.json'), 'utf8')); }
  catch { throw new Error('请先运行 npm run vendor:prepare'); }
  const parts: string[] = [];
  for (const entry of manifest) {
    const bytes = await readFile(path.join(vendorDir, entry.file));
    if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new Error('原版依赖校验失败');
    parts.push(bytes.toString('utf8'));
  }
  const source = await readFile(path.join(vendorDir, 'twitter-web-exporter.user.js'), 'utf8');
  // Separate adapter, original distribution remains byte-for-byte unchanged.
  return `if (location.hostname === 'x.com') {\n` +
    `window.unsafeWindow = window; window.GM_registerMenuCommand = () => 0;
    window.GM_addStyle = css => {
      const mount = () => { const el = document.createElement('style'); el.textContent = css; document.head.append(el); };
      if (document.head) mount(); else document.addEventListener('DOMContentLoaded', mount, {once:true});
    };
    localStorage.setItem('twitter-web-exporter', JSON.stringify({showControlPanel:false,dedicatedDbForAccounts:false}));\n` +
    parts.join('\n;\n') + '\n;\n' + source + '\n}';
}

export async function capturedTweets(page: Page): Promise<any[]> {
  return page.evaluate(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some(db => db.name === 'twitter-web-exporter')) return [];
    return new Promise<any[]>((resolve, reject) => {
      const request = indexedDB.open('twitter-web-exporter');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('captures') || !db.objectStoreNames.contains('tweets')) { db.close(); reject(new Error('原版数据库结构不兼容')); return; }
        const tx = db.transaction(['captures', 'tweets'], 'readonly');
        const captures = tx.objectStore('captures').index('extension').getAll('UserMediaModule');
        const tweets = tx.objectStore('tweets').getAll();
        tx.oncomplete = () => {
          db.close();
          const byId = new Map(tweets.result.map(t => [t.rest_id, t]));
          resolve(captures.result.sort((a, b) => a.created_at - b.created_at).map(c => byId.get(c.data_key)).filter(Boolean));
        };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  });
}
