import dns from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent } from 'undici';

// IANA special-purpose, multicast and reserved space, plus the Azure host virtual IP.
const reserved = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['192.175.48.0', 24], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) reserved.addSubnet(address, prefix);
reserved.addAddress('168.63.129.16');

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48], ['3ffe::', 16], ['3fff::', 20],
]) reserved.addSubnet(address, prefix, 'ipv6');

function isPublic(address) {
  const family = isIP(address);
  if (family === 4) return !reserved.check(address, 'ipv4');
  return family === 6 && !address.includes('%') && globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6');
}

// This is the socket's lookup function. TLS still authenticates the requested hostname.
export function lookupPublicModelHost(hostname, options, callback) {
  dns.lookup(hostname, { all: true }, (error, records) => {
    if (error) return callback(error);
    if (!records.length || records.some(record => !isPublic(record.address))) {
      return callback(new Error('Model endpoint must resolve exclusively to public addresses'));
    }
    if (options.all) return callback(null, records);
    const selected = records.find(record => !options.family || record.family === options.family);
    if (!selected) return callback(new Error('Model endpoint has no address for this family'));
    callback(null, selected.address, selected.family);
  });
}

const publicAgent = new Agent({ connect: { lookup: lookupPublicModelHost, rejectUnauthorized: true } });
const trustedAgent = new Agent({ connect: { rejectUnauthorized: true } });

function trustedOriginSet(raw) {
  const origins = new Set();
  for (const value of (raw ?? '').split(',').map(entry => entry.trim()).filter(Boolean)) {
    const url = URL.parse(value);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== value || url.hostname.includes('*')) {
      throw new Error('Merchant model trusted origins must be exact HTTP(S) origins');
    }
    origins.add(url.origin);
  }
  return origins;
}

export function approvedCloudHttpOrigin(baseUrl, origins) {
  const target = URL.parse(baseUrl ?? '');
  if (!target || target.protocol !== 'http:') return false;
  for (const raw of String(origins ?? '').split(',').map(v => v.trim()).filter(Boolean)) {
    const endpoint = URL.parse(raw);
    if (endpoint?.protocol === 'http:' && endpoint.origin === raw &&
      isPublic(endpoint.hostname.replace(/^\[|\]$/g, '')) && target.origin === raw) {
      return true;
    }
  }
  return false;
}

export function merchantModelTransport(baseUrl, trustedOrigins) {
  const base = URL.parse(baseUrl);
  const invalid = () => new Error('Invalid merchant model baseUrl');
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.href.includes('?') || base.href.includes('#')) throw invalid();
  const origin = base.origin;
  const trusted = trustedOriginSet(trustedOrigins).has(origin);
  const hostname = base.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const publicHost = isIP(hostname) ? isPublic(hostname) :
    hostname.includes('.') && !/(^|\.)(localhost|local|internal|home\.arpa)$/i.test(hostname);
  if (!trusted && (base.protocol !== 'https:' || !publicHost)) throw invalid();
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return {
    base, loopback: ['localhost', '127.0.0.1', '::1'].includes(hostname),
    fetcher(url, init) {
      if (url.origin !== origin || url.username || url.password) throw invalid();
      return fetch(url, { ...init, dispatcher: trusted ? trustedAgent : publicAgent, redirect: 'error' });
    },
  };
}
