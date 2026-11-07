import type { Item } from './media.js';
import { download } from './download.js';
import { detail, downloadStatus } from './progress.js';

export interface PlannedMedia { item: Item; file: string; publishedAt: number }
export type Transfer = typeof download;
export class DownloadPlan {
  private items = new Map<string, PlannedMedia>();
  get size() { return this.items.size; }
  add(entry: PlannedMedia) { this.items.set(entry.item.key, entry); }
  ordered(): PlannedMedia[] {
    return [...this.items.values()].sort((a, b) => {
      const time = a.publishedAt - b.publishedAt;
      if (time) return time;
      const ai = BigInt(a.item.macros.id), bi = BigInt(b.item.macros.id);
      return ai < bi ? -1 : ai > bi ? 1 : Number(a.item.macros.num) - Number(b.item.macros.num);
    });
  }
  async execute(transfer: Transfer = download): Promise<number> {
    const entries = this.ordered();
    let completed = 0;
    for (const { item, file } of entries) {
      const label = `${completed + 1}/${entries.length} · ${item.macros.date} · ${item.type === 'photo' ? '照片' : '视频'}`;
      downloadStatus({ completed, total: entries.length, connecting: true });
      detail(`目标文件：${file}`);
      try {
        let previousBytes: number | undefined;
        let previousTime = Date.now();
        await transfer(item.url, file, 4, (bytes, total) => {
          const now = Date.now();
          const speed = previousBytes !== undefined && bytes >= previousBytes && now > previousTime
            ? (bytes - previousBytes) * 1000 / (now - previousTime) : undefined;
          const fraction = total ? Math.min(1, bytes / total) : 0;
          downloadStatus({ completed, total: entries.length, fraction, bytes, size: total, speed });
          previousBytes = bytes;
          previousTime = now;
        });
        completed++;
        detail(`已保存 ${label}`);
        downloadStatus({ completed, total: entries.length });
      } catch (e) {
        detail(`下载失败 ${file}：${e}`);
        // Do not download newer items over a failed older item: otherwise a future
        // run could stop at the newly completed files and skip this hole.
        throw new Error(`下载未完成（已保存 ${completed}/${entries.length}），已停止该用户；重新运行会跳过已保存文件并重试。`);
      }
    }
    return completed;
  }
}
