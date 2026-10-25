import { existsSync } from 'node:fs';
import type { LaunchOptions } from 'playwright';

export const edgeExecutable = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

// Reuse an installed Edge on Windows, avoiding a second 200 MB browser download.
// Every run still uses an isolated context/profile, never the user's regular Edge profile.
export function browserOptions(headless = false): LaunchOptions {
  return { headless, chromiumSandbox: true, ...(process.platform === 'win32' && edgeExecutable ? { channel: 'msedge' } : {}) };
}
