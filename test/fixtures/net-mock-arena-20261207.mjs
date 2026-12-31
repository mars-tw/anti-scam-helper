// 12/7 網路模擬（僅供測試）：維護者「https://arena.ai/ 白名單」。線上主機打開 arena.ai 被 Cloudflare 人機驗證擋住（12/7 09:01 日誌 kind cf-challenge）。
// arena.ai、cf-only.example.test（一般網站）、is.gd（短網址）都回 Cloudflare 挑戰頁；禁止真實外網，沒列到的主機一律連不上。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  if (options && options.all) return [{ address: '203.0.113.30', family: 4 }];
  return { address: '203.0.113.30', family: 4 };
};
syncBuiltinESMExports();

const challenge = () => new Response('<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><noscript>Enable JavaScript and cookies to continue</noscript></body></html>', {
  status: 403,
  headers: { 'content-type': 'text/html; charset=UTF-8', server: 'cloudflare', 'cf-mitigated': 'challenge', 'cf-ray': '0000000000000000-FRA' },
});
const CF_HOSTS = new Set(['arena.ai', 'www.arena.ai', 'beta.arena.ai', 'cf-only.example.test', 'is.gd']);

const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(raw).hostname;
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  if (CF_HOSTS.has(host)) return challenge();
  if (host === 'line.me' || host.endsWith('.line.me') || host === 'lin.ee') return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
