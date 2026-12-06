import { WebSocket as UndiciWebSocket } from 'undici';
import { loadSyncSeq, recordSyncGap, saveSyncSeq } from './cs-message-store.js';
import { PddAccountMonitor, CS_STATUS_ONLINE, PddMessageSync } from './pdd-cs-api.js';
import { DEFAULT_USER_AGENT } from './pdd-anti-content.js';
import { PDD_HOST, PDD_ORIGIN } from './pdd-http.js';
import { parsePddFrame, unwrapPddFrames } from './pdd-message-parser.js';
import {
  APP_ID, CMD_HEARTBEAT, CMD_SESSION, CMD_TITAN_PING, CMD_TITAN_PONG,
  COMPRESS_NONE, OS_WEB, buildWsFrame, encodeAppInfo, encodeTitanSessionRequest,
  encodeTitanUpstream, parseWsFrame,
} from './pdd-titan-proto.js';

const TITAN_WS_URL = 'wss://titan-ws.pinduoduo.com';
const TITAN_UA = `${DEFAULT_USER_AGENT} PddBrowser/1.0.0`;

export function createPddCsChannel({
  shopId,
  platformShopId,
  platformUserId = '',
  client,
  db,
  onCustomerMessage,
  onSelfMessage,
  onStatus,
  wsFactory = (url, opts) => new UndiciWebSocket(url, opts),
  pollIntervalMs = 3000,
  guardIntervalMs = 60_000,
}) {
  const sync = new PddMessageSync(client);
  const monitor = new PddAccountMonitor(client);
  let ws = null;
  let seq = null;
  let running = false;
  let inFlight = false;
  let pendingPoll = false;
  let pollTimer = null;
  let guardTimer = null;
  let hbTimer = null;
  let ctxSeq = 100;
  let authToken = null;
  let state = 'stopped';
  let lastError = '';
  let lastSyncSuccessAt = 0;

  const setStatus = (nextState, err = '') => {
    state = nextState;
    lastError = err;
    onStatus?.({ shopId, state, lastError, lastSyncSuccessAt, titanConnected: ws?.readyState === 1 });
  };

  function sendTitanFrame(command, protocol, extra = {}) {
    if (!ws || ws.readyState !== 1) return;
    const ctx = ++ctxSeq;
    const upstream = encodeTitanUpstream({ appId: APP_ID, command, protocol, compress: COMPRESS_NONE, host: PDD_HOST, ...extra });
    ws.send(buildWsFrame(ctx, upstream));
  }

  async function startTitanWs() {
    if (!running || (ws && ws.readyState <= 1)) return;
    try {
      authToken = authToken || await monitor.getAuthToken();
      const socket = wsFactory(TITAN_WS_URL, {
        headers: { 'user-agent': TITAN_UA, 'origin': PDD_ORIGIN, 'cookie': client.cookieHeader() },
      });
      socket.binaryType = 'arraybuffer';
      ws = socket;
      socket.addEventListener('open', () => {
        if (!running || ws !== socket) return;
        const uid = String(platformUserId || platformShopId || shopId);
        const appInfo = encodeAppInfo({ titanid: uid, ua: TITAN_UA, os: OS_WEB, uid, accesstoken: authToken, authType: 4, sceneType: 1001 });
        sendTitanFrame(CMD_SESSION, 1, { sessionResumptionReq: encodeTitanSessionRequest(appInfo), upstreamSeq: ctxSeq + 1 });
        hbTimer = setInterval(() => sendTitanFrame(CMD_HEARTBEAT, 0), 30_000);
        hbTimer.unref?.();
        setStatus('running');
      });
      socket.addEventListener('message', event => {
        const parsed = parseWsFrame(Buffer.from(event.data));
        if (!parsed) return;
        const { command } = parsed.payload;
        if (command === CMD_TITAN_PING) {
          sendTitanFrame(CMD_TITAN_PONG, 1);
        } else if (command && command !== CMD_SESSION && command !== CMD_HEARTBEAT) {
          void fetchNow();
        }
      });
      socket.addEventListener('close', () => {
        if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
        if (ws === socket) ws = null;
        if (running) setStatus('degraded', 'Titan WS 已断开，继续 HTTP 增量同步');
      });
      socket.addEventListener('error', () => {
        // Closed handler triggers fallback state.
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      setStatus('degraded', lastError);
    }
  }

  async function processFrames(frames) {
    for (const raw of frames) {
      for (const item of unwrapPddFrames(raw)) {
        const outcome = parsePddFrame(item);
        if (outcome.status !== 'ok') continue;
        const m = outcome.message;
        if (m.fromRole === 'mall_cs' || m.kind === 'mall_cs') {
          await onSelfMessage?.(m);
        } else if (m.fromRole === 'user' || m.fromUid) {
          await onCustomerMessage?.(m);
        }
      }
    }
  }

  async function pollOnce() {
    if (!running || inFlight) {
      if (inFlight) pendingPoll = true;
      return;
    }
    inFlight = true;
    try {
      if (seq === null) {
        const saved = await loadSyncSeq(db, shopId);
        if (saved > 0) seq = saved;
        else {
          const cursor = await sync.getInitCursor();
          if (cursor !== null) { seq = cursor; await saveSyncSeq(db, shopId, seq); }
        }
      }
      if (seq === null) return;
      for (let hops = 0; hops < 5 && running; hops += 1) {
        const batch = await sync.fetchSince(seq);
        if (!batch) break;
        if (batch.hasGap && batch.nextSeq > seq) {
          await recordSyncGap(db, shopId, seq, batch.nextSeq);
        }
        await processFrames(batch.frames);
        if (batch.nextSeq > seq) {
          seq = batch.nextSeq;
          await saveSyncSeq(db, shopId, seq);
        }
        lastSyncSuccessAt = Date.now();
        if (!batch.hasMore) break;
      }
      if (state === 'starting') setStatus('running');
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      setStatus('error', lastError);
    } finally {
      inFlight = false;
      if (pendingPoll && running) { pendingPoll = false; void pollOnce(); }
    }
  }

  function schedulePoll() {
    if (!running) return;
    pollTimer = setTimeout(async () => {
      await pollOnce();
      schedulePoll();
    }, pollIntervalMs);
    pollTimer.unref?.();
  }

  async function checkOnlineGuard() {
    if (!running) return;
    try {
      const current = await monitor.getCsStatus();
      if (current !== null && current !== CS_STATUS_ONLINE) {
        await monitor.setCsStatus(CS_STATUS_ONLINE);
        authToken = null;
        try { ws?.close(); } catch { /* ignore */ }
        await startTitanWs();
      }
    } catch {
      // Ignore guard read glitches.
    }
  }

  async function start() {
    if (running) return getStatus();
    running = true;
    setStatus('starting');
    await monitor.setCsStatus(CS_STATUS_ONLINE).catch(() => {});
    await startTitanWs();
    await pollOnce();
    schedulePoll();
    guardTimer = setInterval(() => { void checkOnlineGuard(); }, guardIntervalMs);
    guardTimer.unref?.();
    if (state === 'starting') setStatus('running');
    return getStatus();
  }

  async function fetchNow() {
    await pollOnce();
  }

  async function stop() {
    running = false;
    pendingPoll = false;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (guardTimer) { clearInterval(guardTimer); guardTimer = null; }
    if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
    if (ws) { try { ws.close(); } catch { /* ignore */ } ws = null; }
    setStatus('stopped');
    return getStatus();
  }

  function getStatus() {
    return { shopId, platform: 'pdd', state, lastError, lastSyncSuccessAt, lastSeq: seq ?? 0, titanConnected: ws?.readyState === 1 };
  }

  return { start, stop, fetchNow, pollOnce, getStatus };
}
