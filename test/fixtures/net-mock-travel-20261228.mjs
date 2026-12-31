// 12/28 網路模擬（僅供測試，資料全為假）：維護者「新的詐騙」旅遊促銷話術＋免費子網域隨機短碼。
// go99.free-ip.test 預設連不上（線上實況：對方伺服器擋國外機房，主機連線逾時，展開不了）；
// MOCK_TRAVEL=ok 回那個網址真正的樣子：標題是同一句話術，meta refresh 0 秒自動轉到 LINE 社群邀請（從台灣看到的）。
// 禁止真實外網，沒列到的主機一律連不上。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  if (options && options.all) return [{ address: '203.0.113.28', family: 4 }];
  return { address: '203.0.113.28', family: 4 };
};
syncBuiltinESMExports();

const redirectPage = () => new Response('<!DOCTYPE html><html><head><title>說走就走的旅行 促銷等你搶</title>'
  + '<meta http-equiv="refresh" content="0;url=https://line.me/ti/g2/FakeTravelTicket0000000000000000000000?utm_source=invitation&amp;utm_medium=link_copy">'
  + '</head><body></body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });

const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(raw).hostname;
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  if (host === 'go99.free-ip.test' && process.env.MOCK_TRAVEL === 'ok') return redirectPage();
  // LINE 的社群介紹頁（線上讀得到）：借旅行社名字、介紹欄寫「非官方」，看起來像一般旅遊社團。
  if (host === 'line.me' && /^\/ti\/g2\//.test(new URL(raw).pathname)) return new Response('<!DOCTYPE html><html><head>'
    + '<meta property="og:title" content="🦁 雄獅旅遊情報站"><meta property="og:description" content="🦁 旅遊愛好者交流社｜一起玩遍全世界！ 🎁 群內分享： ✅ 旅遊優惠及行程情報 ✅ 機票、飯店省錢資訊 📢 本群為旅遊愛好者交流社群，非雄獅旅遊官方經營">'
    + '</head><body></body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
  if (host === 'line.me' || host.endsWith('.line.me')) return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
