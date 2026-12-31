// 12/31 網路模擬（資料全為假）：黑名單短網址、一般社群、AI 社群、內嵌 LINE 連結的一般網站。禁止真實外網，沒列到的主機一律連不上。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  return options?.all ? [{ address: '203.0.113.32', family: 4 }] : { address: '203.0.113.32', family: 4 };
};
syncBuiltinESMExports();
const html = (body) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const community = (name, desc) => html(`<!DOCTYPE html><html><head><meta property="og:title" content="${name}"><meta property="og:description" content="${desc}"></head><body></body></html>`);
const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return originalFetch(input, init);
  if (u.hostname === 'go.black.test' || u.hostname === 'bit.ly') return new Response('', { status: 302, headers: { location: 'https://line.me/ti/g2/FakeCampTicket00000000000000000000000000' } });
  if (u.hostname === 'www.travelblog.test') return html('<!DOCTYPE html><html><head><title>露營筆記</title></head><body><p>合歡山露營心得，裝備清單整理。</p><a href="https://line.me/ti/g2/FakeCampTicket00000000000000000000000000">露營同好會</a></body></html>');
  if (u.hostname === 'line.me' && u.pathname.startsWith('/ti/g2/FakeCamp')) return community('親子露營同好會', '分享營地心得、裝備開箱，週末一起出遊');
  if (u.hostname === 'line.me' && u.pathname.startsWith('/ti/g2/FakeRig')) return community('礦機顯卡交流', '二手礦機買賣、維修心得');
  if (u.hostname === 'line.me' && u.pathname.startsWith('/ti/g2/FakeAi')) return community('Claude 台灣開發者社群', '分享 Claude、LLM 開發經驗與提示詞');
  if (u.hostname === 'line.me' || u.hostname.endsWith('.line.me')) return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
