// 12/7 網路模擬（僅供測試，資料全為假）：維護者「這種詐騙格式吸收一下，在美食館群」。
// 線上主機（德國機房）連 is.gd 都被 Cloudflare 擋：短網址本身和官方查詢 API（forward.php）都回 403＋cf-mitigated: challenge。
// 預設照這樣模擬；MOCK_ISGD=open 時改成台灣桌機看到的樣子（301 到別的 LINE 群組邀請）。禁止真實外網，沒列到的主機一律連不上。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  if (options && options.all) return [{ address: '203.0.113.20', family: 4 }];
  return { address: '203.0.113.20', family: 4 };
};
syncBuiltinESMExports();

export const FAKE_INVITE = 'https://line.me/ti/g2/FakeQuietMove20261207?utm_source=invitation&utm_medium=link_copy&utm_campaign=default';
const challenge = () => new Response('<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><noscript>Enable JavaScript and cookies to continue</noscript></body></html>', {
  status: 403,
  headers: { 'content-type': 'text/html; charset=UTF-8', server: 'cloudflare', 'cf-mitigated': 'challenge', 'cf-ray': '0000000000000000-FRA' },
});

const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const host = u.hostname;
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  if (host === 'is.gd') {
    if (process.env.MOCK_ISGD !== 'open') return challenge();
    if (u.pathname === '/forward.php') return new Response(FAKE_INVITE.replace(/&/g, '&amp;'), { status: 200, headers: { 'content-type': 'text/plain' } });
    return new Response('', { status: 301, headers: { location: FAKE_INVITE } });
  }
  if (host === 'line.me' || host.endsWith('.line.me') || host === 'lin.ee') return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
