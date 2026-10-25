import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';
import { detail } from './progress.js';

export function systemProxy(server: string): string | undefined {
  const mappings = server.split(';').map(part => part.trim()).filter(Boolean);
  const chosen = mappings.find(part => part.startsWith('https=')) ?? mappings.find(part => part.startsWith('http='));
  const address = chosen?.slice(chosen.indexOf('=') + 1) ?? (mappings.length === 1 && !server.includes('=') ? server.trim() : undefined);
  if (!address) return;
  const url = new URL(address.includes('://') ? address : `http://${address}`);
  if (!['http:', 'https:'].includes(url.protocol)) return;
  return url.href;
}

export async function configureNetwork() {
  if (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy) {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    detail('下载网络：使用环境变量指定的代理');
    return;
  }
  if (process.platform === 'win32') {
    try {
      const { stdout } = await promisify(execFile)('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "$p = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; @{ enabled = $p.ProxyEnable; server = $p.ProxyServer; pac = [bool]$p.AutoConfigURL } | ConvertTo-Json -Compress",
      ], { windowsHide: true, timeout: 10000 });
      const settings = JSON.parse(stdout);
      if (settings.enabled && settings.server) {
        const proxy = systemProxy(settings.server);
        if (!proxy) throw new Error('系统代理格式暂不支持，请设置 HTTPS_PROXY');
        setGlobalDispatcher(new EnvHttpProxyAgent({ httpProxy: proxy, httpsProxy: proxy, noProxy: 'localhost,127.0.0.1,::1' }));
        detail('下载网络：已继承 Windows 系统代理');
        return;
      }
      if (settings.pac) detail('检测到 PAC 自动代理；Node 下载暂不解析 PAC，如下载失败请设置 HTTPS_PROXY');
    } catch (e) { detail(`读取系统代理失败：${String(e).split('\n')[0]}`); }
  }
  detail('下载网络：直接连接');
}
