import { gunzipSync, gzipSync } from 'node:zlib';

export const TITAN_MAGIC = 10;
export const TITAN_CMD = 102;
export const TITAN_RESERVE = 1;
export const COMPRESS_NONE = 0;
export const COMPRESS_GZIP = 1;
export const OS_WEB = 5;
export const PROTOCOL_VERSION = 1;
export const REQUEST_TYPE_SESSION = 4;
export const APP_ID = 2;

export const CMD_SESSION = 'titan.session';
export const CMD_HEARTBEAT = 'heartbeat';
export const CMD_TITAN_PING = 'titan.ping';
export const CMD_TITAN_PONG = 'titan.pong';

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v > 0x7f) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v & 0x7f);
  return Buffer.from(bytes);
}

const encodeTag = (field, wire) => encodeVarint((field << 3) | wire);

function encodeString(field, value) {
  if (!value) return Buffer.alloc(0);
  const strBuf = Buffer.from(value, 'utf8');
  return Buffer.concat([encodeTag(field, 2), encodeVarint(strBuf.length), strBuf]);
}

function encodeBytes(field, value) {
  if (!value || !value.length) return Buffer.alloc(0);
  return Buffer.concat([encodeTag(field, 2), encodeVarint(value.length), value]);
}

function encodeUint32(field, value) {
  return value ? Buffer.concat([encodeTag(field, 0), encodeVarint(value)]) : Buffer.alloc(0);
}

function encodeBool(field, value) {
  return value ? Buffer.concat([encodeTag(field, 0), Buffer.from([1])]) : Buffer.alloc(0);
}

function decodeVarint(buf, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result >>> 0, next: pos };
}

function decodeLengthDelimited(buf, offset) {
  const { value: len, next } = decodeVarint(buf, offset);
  return { value: buf.subarray(next, next + len), next: next + len };
}

export function decodeTitanDownstream(buf) {
  const result = { command: '', protocol: 0, errorCode: 0, bizCode: 0, bizErrorMsg: '', compress: 0, extension: null, body: null, downstreamSeq: 0 };
  let offset = 0;
  while (offset < buf.length) {
    const tag = decodeVarint(buf, offset);
    offset = tag.next;
    const field = tag.value >> 3;
    const wire = tag.value & 0x7;
    if (wire === 0) {
      const val = decodeVarint(buf, offset);
      offset = val.next;
      if (field === 2) result.protocol = val.value;
      else if (field === 3) result.errorCode = val.value;
      else if (field === 4) result.bizCode = val.value;
      else if (field === 6) result.compress = val.value;
      else if (field === 11) result.downstreamSeq = val.value;
    } else if (wire === 2) {
      const val = decodeLengthDelimited(buf, offset);
      offset = val.next;
      if (field === 1) result.command = val.value.toString('utf8');
      else if (field === 5) result.bizErrorMsg = val.value.toString('utf8');
      else if (field === 9) result.extension = val.value;
      else if (field === 10) result.body = val.value;
    } else {
      break;
    }
  }
  return result;
}

export function encodeAppInfo({ titanid = '', ua = '', os = OS_WEB, uid = '', accesstoken = '', authType = 1, sceneType = 0 }) {
  return Buffer.concat([
    encodeString(1, titanid),
    encodeString(3, ua),
    encodeUint32(4, os),
    encodeString(5, uid),
    encodeBool(11, false),
    encodeString(12, accesstoken),
    encodeUint32(17, authType),
    encodeUint32(19, sceneType),
  ]);
}

export function encodeTitanSessionRequest(appInfoBytes) {
  return Buffer.concat([
    encodeBytes(7, appInfoBytes),
    encodeUint32(10, REQUEST_TYPE_SESSION),
    encodeUint32(11, PROTOCOL_VERSION),
    encodeBool(12, true),
  ]);
}

export function encodeTitanUpstream({ appId = APP_ID, command, protocol = 0, compress = COMPRESS_NONE, host = '', appinfo, sessionResumptionReq, body, upstreamSeq = 0 }) {
  return Buffer.concat([
    encodeUint32(1, appId),
    encodeString(2, command),
    encodeUint32(3, protocol),
    encodeUint32(4, compress),
    encodeString(6, host),
    encodeBytes(7, appinfo ?? Buffer.alloc(0)),
    encodeBytes(8, sessionResumptionReq ?? Buffer.alloc(0)),
    encodeBytes(9, body ?? Buffer.alloc(0)),
    upstreamSeq > 0 ? Buffer.concat([encodeTag(11, 0), encodeVarint(upstreamSeq)]) : Buffer.alloc(0),
  ]);
}

export function buildWsFrame(ctx, payload) {
  const header = Buffer.alloc(16);
  header.writeInt16BE(TITAN_MAGIC, 0);
  header.writeInt16BE(TITAN_CMD, 2);
  header.writeInt32BE(ctx, 4);
  header.writeInt32BE(TITAN_RESERVE, 8);
  header.writeInt32BE(payload.length, 12);
  return Buffer.concat([header, payload]);
}

export function parseWsFrame(buf) {
  if (!buf || buf.length < 16) return null;
  const magic = buf.readInt16BE(0);
  const cmd = buf.readInt16BE(2);
  const ctx = buf.readInt32BE(4);
  const bodyLen = buf.readInt32BE(12);
  if (magic !== TITAN_MAGIC || cmd !== TITAN_CMD || buf.length < 16 + bodyLen) return null;
  const downstream = decodeTitanDownstream(buf.subarray(16, 16 + bodyLen));
  if (downstream.compress === COMPRESS_GZIP) {
    if (downstream.body?.length) { try { downstream.body = gunzipSync(downstream.body); } catch { /* ignore */ } }
    if (downstream.extension?.length) { try { downstream.extension = gunzipSync(downstream.extension); } catch { /* ignore */ } }
  }
  return { ctx, payload: downstream };
}

export const gzipCompress = data => gzipSync(data);
