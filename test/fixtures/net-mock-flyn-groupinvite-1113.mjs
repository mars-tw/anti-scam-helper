// 網路模擬（僅供測試，資料全為假）：dns.lookup＋globalThis.fetch mock；flyn.co 302 到假的 LINE 社群邀請。
// FLYN_FETCH_LOG 指定檔案時，把被 fetch 的主機名稱逐行寫進去，方便測試斷言「沒有 fetch flyn.co」。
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

const to = (location) => new Response(null, { status: 302, headers: { location } });
const FLYN = { '/lLxy1I': 'FAKEFLYN1113A', '/own1': 'FAKEFLYNOWN1113', '/allow1': 'FAKEFLYNALLOW1113', '/qra1': 'FAKEFLYNQRA1113', '/chat1': 'FAKEFLYN1113B' };

const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const host = u.hostname;
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  if (process.env.FLYN_FETCH_LOG) appendFileSync(process.env.FLYN_FETCH_LOG, `${host}\n`);
  if (host === 'flyn.co') {
    if (u.pathname === '/fail1') throw new TypeError('fetch failed');
    const id = FLYN[u.pathname];
    return id ? to(`https://line.me/ti/g2/${id}`) : new Response('', { status: 404 });
  }
  if (host === 'line.me' || host.endsWith('.line.me')) return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
