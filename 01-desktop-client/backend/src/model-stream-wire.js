import { ProviderError } from './model-http.js';

const maximumWireBytes = 512 * 1024;
export const doneMarker = Symbol('done');
export const invalidEvent = () => new ProviderError('INVALID_PROVIDER_RESULT');

export async function* dataEvents(reader) {
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let buffer='';
  let data=[];
  let size=0;
  try {
    for (;;) {
      const { done, value: bytes } = await reader.read();
      if (done) break;
      size+=bytes.byteLength;
      if (size>maximumWireBytes) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
      buffer+=decoder.decode(bytes,{stream:true});
      let newline;
      while ((newline=buffer.indexOf('\n'))>=0) {
        const line=buffer.slice(0,newline).replace(/\r$/,'');
        buffer=buffer.slice(newline+1);
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /,''));
        if (!line && data.length) {
          const record = data.join('\n');
          data=[];
          if (record === '[DONE]') yield doneMarker;
          else {
            let event;
            try { event = JSON.parse(record); } catch { throw invalidEvent(); }
            if (!event || typeof event !== 'object' || Array.isArray(event)) throw invalidEvent();
            yield event;
          }
        }
      }
    }
    decoder.decode();
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('MODEL_STREAM_INTERRUPTED');
  }
}

export const flushDue = Symbol('flush due');

// Return a marker rather than running the async writer in a timer callback.
export async function readBeforeFlush(next, milliseconds) {
  if (milliseconds <= 0) return flushDue;
  let timer;
  try {
    const deadline = new Promise(resolve => { timer = setTimeout(resolve, milliseconds, flushDue); });
    return await Promise.race([next, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
