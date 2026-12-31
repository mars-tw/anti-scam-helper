// 12/10 網路模擬（僅供測試，資料全為假）：維護者「新的詐騙」（玖發博弈平台招攬文＋代理連結）。
// jf9888.com 預設回一頁博弈平台首頁（標題、描述有娛樂城／百家樂／首儲加碼／返水）；
// MOCK_JF=challenge 改回 Cloudflare 挑戰頁（主機在德國機房，很多博弈站會擋）；MOCK_JF=down 連不上。
// 禁止真實外網，沒列到的主機一律連不上。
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

const page = () => new Response('<!DOCTYPE html><html lang="zh-TW"><head><meta charset="utf-8"><title>玖發娛樂城｜線上娛樂（測試假頁）</title>'
  + '<meta name="description" content="百家樂、真人視訊、電子遊藝，首儲加碼 100%、返水最高 1.2%、新人體驗金"></head>'
  + '<body><h1>玖發娛樂城</h1><p>立即註冊，首儲加碼，週週紅包，VIP 專屬秘書</p></body></html>', {
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
});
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
  if (host === 'jf9888.com' || host === 'www.jf9888.com') {
    if (process.env.MOCK_JF === 'challenge') return challenge();
    if (process.env.MOCK_JF === 'down') throw new TypeError('fetch failed (offline mock)');
    return page();
  }
  if (host === 'line.me' || host.endsWith('.line.me') || host === 'lin.ee') return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
