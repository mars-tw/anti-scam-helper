// 網路模擬（僅供測試，資料全為假）：11/26 超高分類別展開用。假短碼、假網域（.example.test）；禁止真實外網。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  if (options && options.all) return [{ address: '203.0.113.10', family: 4 }];
  return { address: '203.0.113.10', family: 4 };
};
syncBuiltinESMExports();
const html = (title, body) => new Response(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const to = (location) => new Response(null, { status: 302, headers: { location } });
const PAGES = {
  'stock.example.test': ['每日飆股', '<p>老師每日明牌推薦，飆股名單，加入官方 LINE @fk77stock 領取</p>'],
  'lux.example.test': ['精品特賣', '<p>高仿 LV 包包 1:1 原單 下單請加賴</p>'],
  'porn.example.test': ['免費看', '<p>無碼 成人影片 每日更新 加 LINE 看更多</p>'],
  'teach.example.test': ['財經教室', '<p>王老師帶你穩賺，月入30萬，加我 LINE 領取課程</p>'],
  'news.example.test': ['科技新聞', '<article><h1>AI 晶片新聞</h1><p>今天的科技新聞整理。</p></article>'],
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const host = u.hostname;
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  if (host === 'url.kr') {
    const map = { '/HrMv1': 'https://line.me/ti/g2/FkMove1126', '/HrNw1': 'https://line.me/ti/g2/FkNew1126', '/HrTr1': 'https://line.me/ti/g2/FkTravel1126', '/HrSt1': 'https://line.me/ti/g2/FkStore1126', '/HrSk1': 'https://stock.example.test/a', '/HrNs1': 'https://news.example.test/n' };
    if (map[u.pathname]) return to(map[u.pathname]);
    if (u.pathname === '/HrFail') throw new TypeError('fetch failed');
    return new Response('', { status: 404 });
  }
  if (host === 'cf.example.test') return new Response('<html><title>Just a moment...</title></html>', { status: 403, headers: { 'content-type': 'text/html', server: 'cloudflare', 'cf-ray': 'x', 'cf-mitigated': 'challenge' } });
  if (PAGES[host]) return html(...PAGES[host]);
  // 11/26 Grok Bot 裁定（任何連結展開失敗都算無法辨識）：一般網域回 404。
  if (host === 'gone.example.test') return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
  if (host === 'line.me' || host.endsWith('.line.me') || host === 'lin.ee') return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
