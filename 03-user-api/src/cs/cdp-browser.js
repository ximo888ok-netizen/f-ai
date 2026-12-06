import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const BROWSER_CANDIDATES = [
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  `${process.env.LOCALAPPDATA ?? ''}\\Microsoft\\Edge\\Application\\msedge.exe`,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  `${process.env.LOCALAPPDATA ?? ''}\\Google\\Chrome\\Application\\chrome.exe`,
];

export function findSystemBrowser(explicitPath) {
  const list = [explicitPath, process.env.FAI_BROWSER_PATH, ...BROWSER_CANDIDATES].filter(Boolean);
  for (const candidate of list) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('无法分配本地调试端口'))));
    });
  });
}

export function cdpCall(wsUrl, method, params = {}, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* ignore */ }
      if (error) reject(error);
      else resolve(value ?? {});
    };
    const timer = setTimeout(() => finish(new Error(`CDP 超时：${method}`)), timeoutMs);
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ id: 1, method, params }));
    });
    socket.addEventListener('error', () => finish(new Error(`CDP 连接失败：${method}`)));
    socket.addEventListener('message', event => {
      try {
        const data = JSON.parse(String(event.data));
        if (data.id !== 1) return;
        if (data.error) finish(new Error(data.error.message ?? `CDP 调用失败：${method}`));
        else finish(null, data.result);
      } catch {
        // Ignore non-JSON frames.
      }
    });
  });
}

export function normalizeCdpCookie(cookie) {
  const sameSite = cookie.sameSite === 'Strict' ? 'strict'
    : cookie.sameSite === 'Lax' ? 'lax'
      : cookie.sameSite === 'None' ? 'no_restriction'
        : 'unspecified';
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain || '',
    path: cookie.path || '/',
    secure: cookie.secure === true,
    httpOnly: cookie.httpOnly === true,
    sameSite,
    ...(typeof cookie.expires === 'number' && cookie.expires > 0 ? { expirationDate: cookie.expires } : {}),
  };
}

async function listTargets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
  if (!response.ok) return [];
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

/**
 * Launches a local Edge/Chrome instance controlled via DevTools Protocol (CDP).
 */
export async function launchCdpBrowser({
  profileDir,
  startUrl = 'about:blank',
  windowSize = '1180,860',
  headless = false,
  executable,
}) {
  const bin = findSystemBrowser(executable);
  if (!bin) throw new Error('未找到可用浏览器（Microsoft Edge 或 Chrome），请在环境配置或系统安装后重试');
  mkdirSync(profileDir, { recursive: true });
  const port = await allocateFreePort();
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    '--disable-blink-features=AutomationControlled',
    `--window-size=${windowSize}`,
    ...(process.env.FAI_BROWSER_SANDBOX === '1' ? [] : ['--no-sandbox']),
    ...(headless ? ['--headless=new'] : []),
    startUrl,
  ];
  const child = spawn(bin, args, { stdio: 'ignore', windowsHide: headless });
  let closed = false;
  child.once('exit', () => { closed = true; });

  const deadline = Date.now() + 15000;
  let initialTarget = null;
  while (Date.now() < deadline && !closed) {
    try {
      const targets = await listTargets(port);
      initialTarget = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl) ?? null;
      if (initialTarget) break;
    } catch {
      // Wait for DevTools listener.
    }
    await sleep(200);
  }
  if (!initialTarget) {
    try { child.kill(); } catch { /* ignore */ }
    throw new Error('本地浏览器启动超时，未能建立 CDP 连接');
  }

  async function getTarget() {
    if (closed) return null;
    try {
      const targets = await listTargets(port);
      return targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl) ?? null;
    } catch {
      return null;
    }
  }

  async function requireWs() {
    const target = await getTarget();
    if (!target?.webSocketDebuggerUrl) throw new Error('浏览器登录窗口已关闭');
    return target.webSocketDebuggerUrl;
  }

  return {
    port,
    getTarget,
    async navigate(url) {
      const wsUrl = await requireWs();
      return cdpCall(wsUrl, 'Page.navigate', { url });
    },
    async evaluate(expression) {
      const wsUrl = await requireWs();
      const res = await cdpCall(wsUrl, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, 10000);
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || '页面脚本执行异常');
      return res.result?.value;
    },
    async clearCookies() {
      const wsUrl = await requireWs();
      await cdpCall(wsUrl, 'Network.clearBrowserCookies');
    },
    async getCookies(urls) {
      const wsUrl = await requireWs();
      const res = urls?.length
        ? await cdpCall(wsUrl, 'Network.getCookies', { urls })
        : await cdpCall(wsUrl, 'Network.getAllCookies');
      return Array.isArray(res.cookies) ? res.cookies.map(normalizeCdpCookie) : [];
    },
    async setCookies(cookies) {
      const wsUrl = await requireWs();
      for (const c of cookies) {
        try {
          const url = `${c.secure ? 'https' : 'http'}://${String(c.domain || '').replace(/^\./, '')}${c.path || '/'}`;
          await cdpCall(wsUrl, 'Network.setCookie', {
            name: c.name, value: c.value, domain: c.domain || undefined, path: c.path || '/',
            secure: c.secure === true, httpOnly: c.httpOnly === true, url,
          });
        } catch {
          // Skip restricted host-only cookies such as __Host-*.
        }
      }
    },
    async isAlive() {
      return !closed && Boolean(await getTarget());
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        const target = await listTargets(port).then(items => items.find(t => t.webSocketDebuggerUrl)).catch(() => null);
        if (target?.webSocketDebuggerUrl) await cdpCall(target.webSocketDebuggerUrl, 'Browser.close', {}, 2000).catch(() => {});
      } catch {
        // Ignore CDP close failure.
      }
      if (child.exitCode === null) {
        try { child.kill(); } catch { /* ignore */ }
      }
    },
  };
}
