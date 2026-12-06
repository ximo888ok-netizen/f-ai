import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

let cachedContext = null;
let cachedGetFn = null;

function resolveResPath() {
  const candidates = [
    process.env.FAI_ANTI_CONTENT_RES_PATH,
    fileURLToPath(new URL('./pdd-anti-content-res.js', import.meta.url)),
    resolve(process.cwd(), 'src/cs/pdd-anti-content-res.js'),
  ].filter(Boolean);
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  throw new Error('Anti-Content res.js not found: ' + candidates.join(' | '));
}

function createSandbox() {
  const sandbox = {
    console, Date, Math, JSON,
    setTimeout, clearTimeout, setInterval, clearInterval,
    parseInt, parseFloat, String, Number, Boolean, Array, Object, RegExp, Error,
    isNaN, isFinite, decodeURIComponent, encodeURIComponent,
  };
  vm.createContext(sandbox);
  return sandbox;
}

function loadContext() {
  if (cachedContext && cachedGetFn) {
    return { context: cachedContext, getFn: cachedGetFn };
  }
  const code = readFileSync(resolveResPath(), 'utf8');
  const context = createSandbox();
  vm.runInContext(code, context, { filename: 'pdd-anti-content-res.js' });
  const getFn = vm.runInContext('getAntiContent', context);
  if (typeof getFn !== 'function') {
    throw new Error('pdd-anti-content-res.js did not export getAntiContent');
  }
  cachedContext = context;
  cachedGetFn = getFn;
  return { context, getFn };
}

export function resetAntiContentCache() {
  cachedContext = null;
  cachedGetFn = null;
}

/**
 * Generates PDD MMS `Anti-Content` header inside an isolated `node:vm` context.
 * @param {string} [userAgent]
 * @returns {string}
 */
export function generateAntiContent(userAgent = DEFAULT_USER_AGENT) {
  const { getFn } = loadContext();
  const result = getFn(userAgent);
  if (typeof result !== 'string' || !result) {
    throw new Error('generateAntiContent returned an empty value');
  }
  return result;
}
