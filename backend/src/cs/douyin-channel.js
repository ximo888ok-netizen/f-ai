import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchCdpBrowser } from './cdp-browser.js';
import {
  DOUYIN_DISCONNECTED,
  DOUYIN_RECEPTION_PAGE_SIZE,
  DOUYIN_SEND_UNCONFIRMED,
  DOUYIN_WORKSPACE_URL,
  DouyinTransportError,
  buildDouyinGoOnlineScript,
  buildDouyinPrepareScript,
  buildDouyinReadScript,
  buildDouyinSendScript,
  parseDouyinReceptionPage,
} from './douyin-im-protocol.js';

const MAX_PAGES = 5;

export function createDouyinCsChannel({
  shopId,
  cookies = [],
  stateDir = '',
  launchBrowser = launchCdpBrowser,
  headless = true,
}) {
  let browser = null;
  const targets = new Map();
  let sendQueue = Promise.resolve();

  async function ensureConnected() {
    if (browser && await browser.isAlive()) return browser;
    if (browser) await browser.close().catch(() => {});
    const profileDir = join(stateDir || tmpdir(), 'fai-cs-profiles', `douyin-${shopId}`);
    browser = await launchBrowser({
      profileDir,
      startUrl: 'about:blank',
      windowSize: '1240,880',
      headless,
    });
    if (Array.isArray(cookies) && cookies.length) {
      await browser.setCookies(cookies);
    }
    await browser.navigate(DOUYIN_WORKSPACE_URL);
    await browser.evaluate(buildDouyinGoOnlineScript()).catch(() => null);
    return browser;
  }

  async function read() {
    const b = await ensureConnected();
    const collected = [];
    const seenIds = new Set();
    let totalRead = 0;
    for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo += 1) {
      const raw = await b.evaluate(buildDouyinReadScript(pageNo));
      const page = parseDouyinReceptionPage(raw ?? { status: 0, responseUrl: '', text: '' }, totalRead, DOUYIN_RECEPTION_PAGE_SIZE);
      for (const [k, v] of page.targets) targets.set(k, v);
      for (const evt of page.events) {
        if (seenIds.has(evt.message.id)) continue;
        seenIds.add(evt.message.id);
        collected.push(evt.message);
      }
      totalRead += page.count;
      if (!page.more) break;
    }
    return collected;
  }

  async function sendDirect({ conversationId, buyerId, text, beforeSend }) {
    const bodyText = String(text ?? '').trim();
    if (!bodyText) throw new DouyinTransportError(DOUYIN_SEND_UNCONFIRMED, '发送内容不能为空');
    const b = await ensureConnected();
    let target = targets.get(String(conversationId));
    if (!target) {
      await read().catch(() => null);
      target = targets.get(String(conversationId));
    }
    const sdkId = target?.sdkConversationId || String(conversationId);
    const resolvedBuyerId = String(buyerId || target?.buyerId || '');
    const token = randomUUID();
    const prep = await b.evaluate(buildDouyinPrepareScript(sdkId, token));
    if (prep?.state !== 'ready') {
      throw new DouyinTransportError(DOUYIN_DISCONNECTED, '飞鸽页面 IM SDK 尚未就绪，请检查工作台登录状态');
    }
    await beforeSend?.();
    const sent = await b.evaluate(buildDouyinSendScript(token, resolvedBuyerId, bodyText));
    if (sent?.state !== 'sent' || !sent?.id) {
      throw new DouyinTransportError(DOUYIN_SEND_UNCONFIRMED, '飞鸽未确认消息已发送');
    }
    return { id: String(sent.id), clientId: String(sent.clientId || '') };
  }

  function send(input) {
    const job = sendQueue.catch(() => {}).then(() => sendDirect(input));
    sendQueue = job;
    return job;
  }

  async function close() {
    if (browser) {
      await browser.close().catch(() => {});
      browser = null;
    }
    targets.clear();
  }

  return { connect: ensureConnected, read, send, close, targets };
}
