export async function sha256Bytes(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('请通过 HTTPS 或本机客户端使用对话工作台。');
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}
