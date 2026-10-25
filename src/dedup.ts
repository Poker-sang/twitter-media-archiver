import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export async function snapshot(root: string): Promise<Set<string>> {
  const result = new Set<string>();
  async function walk(dir: string) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch (e: any) { if (e.code === 'ENOENT') return; throw e; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && !/\.(part|tmp|crdownload)$/i.test(entry.name) && (await stat(full)).size > 0)
        result.add(normalize(full));
    }
  }
  await walk(root);
  return result;
}
export const normalize = (file: string) => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
export class ExistingStreak {
  private seen = new Set<string>();
  count = 0;
  constructor(private existing: Set<string>, private limit: number) {}
  check(key: string, file: string): 'duplicate' | 'existing' | 'new' | 'stop' {
    if (this.seen.has(key)) return 'duplicate';
    this.seen.add(key);
    if (!this.existing.has(normalize(file))) { this.count = 0; return 'new'; }
    this.count++;
    return this.count >= this.limit ? 'stop' : 'existing';
  }
}
