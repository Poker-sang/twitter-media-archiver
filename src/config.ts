import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { DEFAULT_PATTERN, type MediaType } from './media.js';

export const DEFAULT_CONFIG_PATH = 'D:\\WebCrawler\\config.yaml';

export interface User { username: string; photos: boolean; videos: boolean; folder?: string }
export interface OutputGroup { output: string; users: User[] }
export interface Config { outputs: OutputGroup[]; filename: string; stopAfterExisting: number; runtime: string }
export type UserRunConfig = Pick<Config, 'filename' | 'stopAfterExisting' | 'runtime'> & { output: string };
export function validate(raw: any, base: string): Config {
  const object = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
  const keys = (v: any, allowed: string[]) => {
    if (!object(v)) throw new Error('配置必须是对象');
    for (const key of Object.keys(v)) if (!allowed.includes(key)) throw new Error(`未知配置项: ${key}`);
  };
  keys(raw, ['outputs', 'filename', 'stopAfterExisting']);
  if (!Array.isArray(raw.outputs) || !raw.outputs.length) throw new Error('outputs 不能为空');
  const outputs: OutputGroup[] = raw.outputs.map((group: any) => {
    keys(group, ['output', 'users']);
    if (typeof group.output !== 'string' || !group.output.trim()) throw new Error('output 必须是目标目录');
    if (!Array.isArray(group.users) || !group.users.length) throw new Error('users 不能为空');
    const users: User[] = group.users.map((u: any) => {
      keys(u, ['username', 'photos', 'videos', 'folder']);
      if (typeof u.username !== 'string' || !/^[a-zA-Z0-9_]{1,15}$/.test(u.username)) throw new Error('username 必须是带引号的 X 用户名，不含 @');
      for (const key of ['photos', 'videos']) if (u[key] !== undefined && typeof u[key] !== 'boolean') throw new Error(`${key} 必须为 true 或 false`);
      if (u.folder !== undefined && (typeof u.folder !== 'string' || !u.folder)) throw new Error('folder 必须是非空字符串');
      return { username: u.username, photos: u.photos ?? false, videos: u.videos ?? true, folder: u.folder };
    });
    if (new Set(users.map(u => u.username.toLowerCase())).size !== users.length) throw new Error('同一输出目录下用户名重复');
    return { output: path.resolve(base, group.output), users };
  });
  const outputKeys = outputs.map(g => process.platform === 'win32' ? g.output.toLowerCase() : g.output);
  if (new Set(outputKeys).size !== outputs.length) throw new Error('输出目录重复，请合并到同一组');
  const stopAfterExisting = raw.stopAfterExisting ?? 5;
  if (!Number.isInteger(stopAfterExisting) || stopAfterExisting < 1) throw new Error('stopAfterExisting 必须是正整数');
  const filename = raw.filename ?? DEFAULT_PATTERN;
  if (typeof filename !== 'string' || !filename.includes('{id}') || (!filename.includes('{num}') && !filename.includes('{index}')))
    throw new Error('filename 必须保留 {id} 和 {num} 或 {index}，防止不同媒体覆盖');
  return { outputs, filename, stopAfterExisting, runtime: path.join(base, 'runtime') };
}
export async function loadConfig(file: string): Promise<Config> {
  return validate(parse(await readFile(file, 'utf8')), path.dirname(path.resolve(file)));
}
export const selectedTypes = (user: User): MediaType[] => [
  ...(user.photos ? ['photo' as const] : []), ...(user.videos ? ['video' as const, 'animated_gif' as const] : []),
];
