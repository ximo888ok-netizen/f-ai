// Some browsers expose getRandomValues on HTTP but reserve randomUUID for secure contexts.
export function uid() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes,(value,i) => ([4,6,8,10].includes(i) ? '-' : '') + value.toString(16).padStart(2,'0')).join('');
}
