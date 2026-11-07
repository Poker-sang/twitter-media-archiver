import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let logfile: string | undefined;
let activeLines = 0;
let animation: NodeJS.Timeout | undefined;
const interactive = () => !!process.stdout.isTTY && process.env.TERM !== 'dumb';
const color = (text: string, code: string | number) => interactive() && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text;
const muted = (text: string) => color(text, 90);
const accent = (text: string) => color(text, 36);
const columns = () => process.stdout.columns || 100;
function writeLog(message: string) {
  if (logfile) appendFileSync(logfile, `[${new Date().toISOString()}] ${message}\n`);
}
// Count terminal cells without counting ANSI color sequences; keep wide text on one line.
function fit(text: string, width: number): string {
  let cells = 0;
  let result = '';
  for (const token of text.match(/\x1b\[[0-9;]*m|[^]/gu) ?? []) {
    if (token.startsWith('\x1b[')) { result += token; continue; }
    const size = /\p{Mark}/u.test(token) ? 0 : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]/.test(token) || token.codePointAt(0)! >= 0x1f000 ? 2 : 1;
    if (cells + size > width) break;
    cells += size;
    result += token;
  }
  return result + (interactive() && !process.env.NO_COLOR ? '\x1b[0m' : '');
}
function eraseStatus() {
  if (!activeLines) return;
  process.stdout.write('\r' + (activeLines > 1 ? `\x1b[${activeLines - 1}A` : '') + '\x1b[J');
  activeLines = 0;
}
function drawStatus(lines: string[]) {
  eraseStatus();
  process.stdout.write(lines.map(line => fit(line, Math.max(1, columns() - 1))).join('\n'));
  activeLines = lines.length;
}
export function clearStatus() {
  clearInterval(animation);
  animation = undefined;
  eraseStatus();
}
export function configureProgress(runtime: string) {
  mkdirSync(runtime, { recursive: true });
  logfile = path.join(runtime, 'progress.log');
}
export function progress(message: string, tone: 'info' | 'success' | 'warning' | 'error' | 'heading' = 'info') {
  clearStatus();
  const styles = { info: [36, '›'], success: [32, '✓'], warning: [33, '!'], error: [31, '×'], heading: [34, '◆'] } as const;
  const [code, icon] = styles[tone];
  if (tone === 'heading') {
    console.log('\n' + color('  ━━  ' + message, '1;34'));
    console.log(muted('  ' + '─'.repeat(Math.max(4, Math.min(76, columns() - 4)))));
  } else {
    console.log('    ' + color(icon, code) + '  ' + color(message, tone === 'info' ? 37 : code));
  }
  writeLog(message);
}
export function outputHeading(folder: string) {
  clearStatus();
  console.log('\n  ' + accent('保存目录') + '\n  ' + muted('└─ ') + folder);
  writeLog(`保存到 ${folder}`);
}
export function authorHeading(username: string, folder: string, position?: { index: number; total: number }) {
  clearStatus();
  const url = pathToFileURL(path.resolve(folder)).href;
  const link = interactive()
    ? `\x1b]8;;${url}\x1b\\${accent('打开文件夹 ↗')}\x1b]8;;\x1b\\`
    : folder;
  const index = position ? `${String(position.index).padStart(String(position.total).length, '0')} / ${position.total}` : '作者';
  console.log('\n  ' + color('▌', 36) + ' ' + muted(index) + '  ' + color(`@${username}`, '1;37') + '  ' + muted('·') + '  ' + link);
  writeLog(`@${username} · 文件夹：${folder}`);
}
export function detail(message: string) { writeLog(message); }
export function bar(fraction: number, width = Math.max(8, Math.min(48, columns() - 30))): string {
  const value = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
  const filled = Math.round(value * width);
  return accent('█'.repeat(filled)) + muted('░'.repeat(width - filled));
}
export function status(message: string, indeterminate = false) {
  writeLog(message);
  clearInterval(animation);
  animation = undefined;
  if (!interactive()) return;
  let frame = 0;
  const draw = () => {
    const width = Math.max(8, Math.min(48, columns() - 12));
    const offset = frame % (width - 4);
    drawStatus(indeterminate ? [
      '    ' + accent('采集') + '  ' + message.replace(/^采集中\s*·\s*/, ''),
      '    ' + muted('░'.repeat(offset)) + accent('█████') + muted('░'.repeat(width - 5 - offset)),
    ] : ['    ' + message]);
    frame++;
  };
  draw();
  if (indeterminate) { animation = setInterval(draw, 120); animation.unref(); }
}
export interface DownloadDisplay { completed: number; total: number; fraction?: number; bytes?: number; size?: number; speed?: number; connecting?: boolean }
export function downloadStatus(state: DownloadDisplay) {
  const fraction = Math.max(0, Math.min(1, state.fraction ?? 0));
  const overall = (state.completed + fraction) / Math.max(1, state.total);
  const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
  const current = state.connecting ? '正在连接…' : state.bytes === undefined ? '文件已保存' :
    `${state.size ? `${Math.floor(fraction * 100)}%  ·  ${mb(state.bytes)} / ${mb(state.size)} MB` : `${mb(state.bytes)} MB`} ${state.speed !== undefined ? ` ·  ${mb(state.speed)} MB/s` : ''}`;
  writeLog(`下载 ${state.completed}/${state.total} · ${current}`);
  clearInterval(animation);
  animation = undefined;
  if (!interactive()) return;
  drawStatus([
    '    ' + bar(overall) + '  ' + color(`${Math.floor(overall * 100)}%`.padStart(4), '1;36') + '  ' + muted(`${state.completed} / ${state.total}`),
    '    ' + accent('下载') + '  ' + muted(current),
  ]);
}
export function duration(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
export async function bounded<T>(task: Promise<T>, milliseconds: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}超时 (${milliseconds / 1000}s)`)), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
