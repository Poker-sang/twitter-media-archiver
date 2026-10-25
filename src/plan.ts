import type { Item } from './media.js';
import { download } from './download.js';
import { bar, detail, status } from './progress.js';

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
      status(`下载 ${bar(completed / entries.length)} ${completed}/${entries.length} · ${item.macros.date} · 连接中`);
      detail(`目标文件：${file}`);
      try {
        await transfer(item.url, file, 4, (bytes, total) => {
          const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
          const fraction = total ? Math.min(1, bytes / total) : 0;
          const overall = (completed + fraction) / entries.length;
          status(total ? `下载 ${bar(overall)} ${completed}/${entries.length} · 当前 ${Math.floor(fraction * 100)}% · ${mb(bytes)}/${mb(total)} MB`
            : `下载 ${bar(overall)} ${completed}/${entries.length} · 当前 ${mb(bytes)} MB`);
        });
        completed++;
        detail(`已保存 ${label}`);
        status(`下载 ${bar(completed / entries.length)} ${completed}/${entries.length}`);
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
