import { chromium, type BrowserContext } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Config } from './config.js';
import { browserOptions, edgeExecutable } from './browser.js';

export async function saveSession(context: BrowserContext, file: string) {
  const state = await context.storageState();
  // Only transfer X's session, not any Google/Apple identity-provider cookies.
  state.cookies = state.cookies.filter(c => c.domain.replace(/^\./, '') === 'x.com');
  state.origins = state.origins.filter(o => o.origin === 'https://x.com');
  if (!state.cookies.some(c => c.name === 'auth_token' && c.value))
    throw new Error('没有检测到 X 登录状态。请确认已登录 X，而不只是完成第三方账号登录；原有 session.json 未更改。');
  await writeFile(file + '.tmp', JSON.stringify(state, null, 2));
  await rename(file + '.tmp', file);
}

export async function login(config: Config) {
  await mkdir(config.runtime, { recursive: true });
  const profile = path.join(config.runtime, 'profile');
  const executable = edgeExecutable ?? chromium.executablePath();
  // Launch the ordinary browser directly. No Playwright, remote-debugging,
  // enable-automation, headless, sandbox disabling, or injected scripts during login.
  const child = spawn(executable, [
    `--user-data-dir=${profile}`, '--no-first-run', '--new-window', 'https://x.com/i/flow/login',
  ], { stdio: 'ignore', windowsHide: false });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  let exited = child.exitCode !== null;
  child.once('exit', () => { exited = true; });
  child.unref();
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    console.log('已启动普通浏览器窗口。请完成 X 登录，然后关闭此独立浏览器的全部窗口。');
    await rl.question('确认登录成功且窗口已关闭后，按回车保存登录状态：');
  } finally { rl.close(); }
  const deadline = Date.now() + 15000;
  while (!exited && Date.now() < deadline) await sleep(250);
  if (!exited) throw new Error('登录浏览器仍在运行。请关闭这个独立窗口后重新运行 login.ps1；不会强制关闭浏览器。');

  // Only after interactive login has finished, open this dedicated profile to
  // export cookies. Never attempt third-party login in an automated browser.
  let context: BrowserContext;
  try { context = await chromium.launchPersistentContext(profile, browserOptions()); }
  catch (e) { throw new Error(`无法读取独立登录配置，请确认旧的登录窗口已全部关闭。${e}`); }
  try {
    await saveSession(context, path.join(config.runtime, 'session.json'));
    console.log('X 登录状态已保存，可以运行 run.ps1。');
  } finally { await context.close(); }
}
