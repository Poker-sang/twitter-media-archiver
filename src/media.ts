import path from 'node:path';

// These accessors follow twitter-web-exporter v1.4.3 (MIT); see vendor/LICENSE.twitter-web-exporter.
export type MediaType = 'photo' | 'video' | 'animated_gif';
export interface Item { key: string; url: string; type: MediaType; macros: Record<string, string> }
type Json = Record<string, any>;
export const DEFAULT_PATTERN = '{screen_name}_{id}_{type}_{num}_{date}.{ext}';
export function extractMedia(tweet: Json, types: MediaType[]): Item[] {
  const real = tweet.legacy?.retweeted_status_result?.result ?? tweet;
  const media = real.legacy?.extended_entities?.media ?? real.legacy?.entities?.media ?? [];
  const author = tweet.core?.user_results?.result;
  const date = new Date(tweet.legacy?.created_at);
  if (!tweet.rest_id || !Number.isFinite(date.getTime())) throw new Error('推文缺少 ID 或发布日期，无法安全命名');
  // Same local-time behavior as upstream dayjs(...).format(...).
  const pad = (n: number) => String(n).padStart(2, '0');
  return media.flatMap((m: Json, index: number) => {
    if (!types.includes(m.type)) return [];
    let url: URL;
    if (m.type === 'photo') {
      url = new URL(m.media_url_https);
      const ext = path.posix.extname(url.pathname).slice(1);
      if (ext) { url.pathname = url.pathname.slice(0, -(ext.length + 1)); url.searchParams.set('format', ext); }
      url.searchParams.set('name', 'orig');
    } else {
      const variant = [...(m.video_info?.variants ?? [])]
        .filter((v: Json) => v.content_type === 'video/mp4' && v.url)
        .sort((a: Json, b: Json) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
      if (!variant) throw new Error(`推文 ${tweet.rest_id} 的媒体 ${index + 1} 没有可下载的 MP4`);
      url = new URL(variant.url);
    }
    if (url.protocol !== 'https:' || !/(^|\.)twimg\.com$/i.test(url.hostname)) throw new Error('非预期媒体 URL');
    const ext = url.searchParams.get('format') ?? path.posix.extname(url.pathname).slice(1);
    const screenName = author?.core?.screen_name ?? author?.legacy?.screen_name;
    if (!screenName || !ext) throw new Error('媒体缺少作者或扩展名');
    return [{ key: `${tweet.rest_id}:${m.type}:${index + 1}`, url: url.href, type: m.type,
      macros: { screen_name: screenName, name: author?.core?.name ?? author?.legacy?.name ?? screenName,
        id: tweet.rest_id, type: m.type, num: String(index + 1), index: String(index), ext,
        date: `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`,
        time: `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}` } }];
  });
}
export function render(pattern: string, values: Record<string, string>): string {
  const result = pattern.replace(/\{([^{}]+)\}/g, (_, key: string) => {
    if (!(key in values)) throw new Error(`未知命名宏: {${key}}`);
    return values[key].replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '_');
  });
  if (/[{}]/.test(result)) throw new Error('命名宏括号不匹配');
  return result;
}
export function destination(root: string, folder: string, filename: string): string {
  if (!filename || /[/\\]/.test(filename)) throw new Error('文件名模板不能包含目录');
  const full = path.resolve(root, folder, filename);
  const relative = path.relative(path.resolve(root), full);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative))
    throw new Error('保存路径越出目标文件夹');
  for (const segment of relative.split(path.sep)) {
    if (/[<>:"|?*\x00-\x1f]/.test(segment) || /[. ]$/.test(segment) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))
      throw new Error(`Windows 路径无效: ${segment}`);
  }
  return full;
}
