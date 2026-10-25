import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let logfile: string | undefined;
let activeStatus = false;
let animation: NodeJS.Timeout | undefined;
const color = (text: string, code: number) => process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text;
function writeLog(message: string) {
  if (logfile) appendFileSync(logfile, `[${new Date().toISOString()}] ${message}\n`);
}
export function clearStatus() {
  clearInterval(animation);
  animation = undefined;
  if (activeStatus) { process.stdout.write('\r\x1b[2K'); activeStatus = false; }
}
export function configureProgress(runtime: string) {
  mkdirSync(runtime, { recursive: true });
  logfile = path.join(runtime, 'progress.log');
}
export function progress(message: string, tone: 'info' | 'success' | 'warning' | 'error' | 'heading' = 'info') {
  clearStatus();
  const styles = { info: [36, '›'], success: [32, '✓'], warning: [33, '!'], error: [31, '×'], heading: [35, '◆'] } as const;
  const [code, icon] = styles[tone];
  if (tone === 'heading') {
    console.log('\n' + color(`━━ ${message} ━━`, code));
  } else {
    console.log('    ' + color(`${icon} ${message}`, code));
  }
  writeLog(message);
}
export function authorHeading(username: string, folder: string) {
  clearStatus();
  const url = pathToFileURL(path.resolve(folder)).href;
  // OSC 8 links work in Windows Terminal; redirected output keeps a readable path.
  const link = process.stdout.isTTY && process.env.TERM !== 'dumb'
    ? `\x1b]8;;${url}\x1b\\${color('打开文件夹 ↗', 36)}\x1b]8;;\x1b\\`
    : folder;
  console.log('\n  ' + color(`▌ @${username}`, 1) + '  ' + link);
  writeLog(`@${username} · 文件夹：${folder}`);
}
export function detail(message: string) { writeLog(message); }
export function bar(fraction: number, width = Math.max(10, Math.min(40, (process.stdout.columns || 110) - 66))): string {
  const filled = Math.round(Math.max(0, Math.min(1, fraction)) * width);
  return '▕' + '█'.repeat(filled) + '░'.repeat(width - filled) + '▏';
}
export function status(message: string, indeterminate = false) {
  writeLog(message);
  clearInterval(animation);
  animation = undefined;
  // Redirected output keeps phase summaries; detailed progress is in the log.
  if (!process.stdout.isTTY) return;
  // Limit the status to one line; completed steps use progress().
  const pulseWidth = Math.max(10, Math.min(32, (process.stdout.columns || 100) - 60));
  const width = Math.max(8, (process.stdout.columns || 100) - 6 - (indeterminate ? pulseWidth + 3 : 0));
  let cells = 0;
  let visible = '';
  for (const ch of message) {
    cells += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]/.test(ch) || ch.codePointAt(0)! >= 0x1f000 ? 2 : 1;
    if (cells > width) break;
    visible += ch;
  }
  let frame = 0;
  const draw = () => {
    const offset = frame % (pulseWidth - 4);
    const pulse = indeterminate ? '▕' + '░'.repeat(offset) + '█████' + '░'.repeat(pulseWidth - 5 - offset) + '▏ ' : '';
    process.stdout.write(`\r\x1b[2K${color('    ' + pulse + visible, 36)}`);
    frame++;
  };
  draw();
  if (indeterminate) { animation = setInterval(draw, 150); animation.unref(); }
  activeStatus = true;
}
export async function bounded<T>(task: Promise<T>, milliseconds: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}超时 (${milliseconds / 1000}s)`)), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
