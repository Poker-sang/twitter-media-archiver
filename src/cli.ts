import path from 'node:path';
import { DEFAULT_CONFIG_PATH, loadConfig } from './config.js';
import { run } from './crawler.js';
import { login } from './login.js';
import { configureProgress, progress, detail, clearStatus } from './progress.js';
import { configureNetwork } from './network.js';

const args = process.argv.slice(2);
const command = args.shift();
if (!['login', 'run', 'check'].includes(command ?? '') || (args.length && (args[0] !== '--config' || args.length !== 2))) {
  console.log('用法: npm start -- <login|run|check> [--config 外部config.yaml路径]');
  process.exitCode = command ? 1 : 0;
} else {
  try {
    const config = await loadConfig(path.resolve(args[1] ?? DEFAULT_CONFIG_PATH));
    if (command === 'check') console.log(JSON.stringify(config, null, 2));
    else {
      configureProgress(config.runtime);
      detail(`配置已加载，执行 ${command}`);
      progress('Twitter 媒体归档', 'heading');
      if (command === 'login') await login(config);
      else { await configureNetwork(); if (!(await run(config))) process.exitCode = 1; }
    }
  } catch (e) { detail(String(e)); progress(e instanceof Error ? e.message.split('\n')[0] : String(e), 'error'); process.exitCode = 1; }
}

clearStatus();
