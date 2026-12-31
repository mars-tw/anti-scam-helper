// 12/5 網路模擬（僅供測試，資料全為假）：維護者「長文案沒有連結，也沒有引流為什麼被標示可疑，假精品 色情假群為什麼詐騙評分這麼低」。
// 假網域（.example.test）、假頁面；禁止真實外網。沒列在 PAGES 的網域一律連不上（模擬連結打不開）。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  // 「5.austin」「7.lj」這種不存在的網域：查不到（線上 12/4 就是這樣變成「打不開」）。
  if (/^\d{1,3}\.[a-z]+$/i.test(host)) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
  if (options && options.all) return [{ address: '203.0.113.10', family: 4 }];
  return { address: '203.0.113.10', family: 4 };
};
syncBuiltinESMExports();

const page = (head, body, status = 200, headers = {}) => new Response(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });

export const PAGES = {
  // 線上 12/4 那種：連結讀得到，但只是主機商的預設頁，沒有任何商品內容。
  'parked.example.test': () => page('<title></title>', '<p>This account has been suspended. Contact your hosting provider for more information.</p>'),
  // 色情假群：轉址站 302 到 LINE 社群邀請。
  'jump.example.test': () => new Response('', { status: 302, headers: { location: 'https://line.me/ti/g2/FakeTicketPorn20261205' } }),
  // 維護者 12/5「這是正常行為」那則：AI 工具官方註冊頁＋網頁代理站（線上 12/5 03:09 讀到的標題是「Muse from Meta」）。
  'muse.ai': () => page('<title>Muse from Meta</title>', '<h1>Join Muse</h1><p>Create your account with your email. We will send you a verification code.</p>'),
  'ip-info.com': () => page('<title>Free Web Proxy - browse through servers in Japan, US and Germany</title>', '<h1>Free Web Proxy</h1><p>Choose a server location, enter a URL and browse.</p><form><input name="url"><button>Go</button></form>'),
  // 維護者 12/5 礦工群假搬家文：短網址 302 到別的 LINE 社群邀請。
  'tiny.cc': () => new Response('', { status: 302, headers: { location: 'https://line.me/ti/g2/FakeNewGroup20261205' } }),
  // 一般成員自己做的作品頁（文字說「1:1 複刻」，頁面是一般網站）。
  'demo.example.test': () => page('<title>我的作品集</title>', '<h1>我的作品集</h1><p>這是我用 AI 做的練習專案，歡迎給建議。</p>'),
};

const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const host = u.hostname;
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  // 測試用：MOCK_DEAD_HOSTS 列出的主機當作連不上。
  if ((process.env.MOCK_DEAD_HOSTS ?? '').split(',').includes(host)) throw new TypeError('fetch failed (offline mock)');
  if (PAGES[host]) return PAGES[host]();
  if (host === 'line.me' || host.endsWith('.line.me') || host === 'lin.ee') return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
