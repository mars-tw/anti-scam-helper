// 網路模擬（僅供測試，資料全為假）：*.psce.pw 假短碼展開到假文章／群組邀請／LINE 官方帳號／假詐騙網域／失敗。禁止真實外網。
// 被 fetch 的主機會附加寫到環境變數 PSCE_FETCH_LOG 指定的檔案，方便測試斷言「有沒有展開」。
import dns from 'node:dns/promises';
import net from 'node:net';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  if (options && options.all) return [{ address: '203.0.113.10', family: 4 }];
  return { address: '203.0.113.10', family: 4 };
};
syncBuiltinESMExports();
const html = (body) => new Response(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const to = (location) => new Response(null, { status: 302, headers: { location } });
const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const host = u.hostname;
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  if (process.env.PSCE_FETCH_LOG) appendFileSync(process.env.PSCE_FETCH_LOG, `${host}\n`);
  if (host === 'psce.pw' || host.endsWith('.psce.pw')) {
    const routes = { '/Nm': 'https://news.example.org/fake-article-1113', '/Inv': 'https://line.me/ti/g2/FAKE1113INVITE', '/Oa': 'https://line.me/R/ti/p/@fakeoa1113', '/Sc': 'https://fakescam-1113.example/page' };
    if (u.pathname === '/Fl') throw new TypeError('fetch failed');
    return routes[u.pathname] ? to(routes[u.pathname]) : new Response('', { status: 404 });
  }
  if (host === 'news.example.org' || host === 'fakescam-1113.example') return html('<article><h1>今日盤勢整理</h1><p>大盤小漲。</p></article>');
  if (host === 'line.me' || host.endsWith('.line.me') || host === 'lin.ee') return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
