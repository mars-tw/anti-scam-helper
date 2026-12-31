// 12/4 網路模擬（僅供測試，資料全為假）：維護者「遇到人機驗證的怎麼辦，正常一頁式 或是正常新聞或購物站怎麼辦」。
// 假網域（.example.test）、假頁面；禁止真實外網。
// 假人機驗證樣本刻意拆開再拼、指令只有 echo：整段寫在檔案裡會被 Windows Defender 當成 Trojan:HTML/FakeCaptcha 刪掉（12/4 實測被刪兩次）。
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

const page = (head, body, status = 200, headers = {}) => new Response(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const nav = (n) => `<nav>${Array.from({ length: n }, (_, i) => `<a href="/c/${i}">分類${i}</a>`).join('')}</nav>`;
const long = (s, times) => Array.from({ length: times }, () => s).join('');
const j = (...parts) => parts.join('');

export const PAGES = {
  // ── 正常網站：內文會撞到超高分類別關鍵字（線上 11/27 鉅亨、12/1 會計研討會、12/3 證券商官網同型） ──
  'weekly.example.test': () => page('<title>AI 伺服器族群大漲 分析師推薦三檔標的</title><meta property="og:type" content="article"><meta property="article:published_time" content="2026-12-04T08:00:00+08:00">',
    `<nav><a href="/">首頁</a><a href="/finance">財經</a><a href="/stock">股市</a><a href="/money">理財</a><a href="/member/register">會員註冊</a><a href="/login">登入</a></nav>
     <article><h1>AI 伺服器族群大漲 分析師推薦三檔標的</h1><p>記者王小明／台北報導</p><p>AI 伺服器需求強勁，台股相關個股今天走高。分析師推薦關注三檔標的，認為明年股價有機會翻倍，也請投資人留意評價過高的風險。</p><p>點擊下方連結看完整報告。</p></article>
     <footer>加入我們的官方 LINE 帳號，掌握第一手財經新聞</footer>`),
  'course.example.test': () => page('<title>存股課程｜老師帶你穩健理財</title>', '<h1>存股入門班</h1><p>張老師十年實戰經驗，課程學員平均年化報酬率 15%。</p><p>立即報名，名額有限。</p>'),
  'seminar.example.test': () => page('<title>稅務研討會</title>', '<h1>企業稅務研討會</h1><p>講師：王老師（會計師）。主題：企業獲利 20% 以上的稅務規劃。</p><p>報名：點擊下方按鈕。</p>'),
  'ent.example.test': () => page('<title>某藝人私密影片外流 經紀公司發聲明</title><meta property="og:type" content="article">', '<article><p>某藝人疑似遭偷拍，影片外流網路，經紀公司表示將提告。</p></article>'),
  'cafe.example.test': () => page('<title>精品咖啡烘焙</title>', '<p>嚴選精品咖啡豆，冷萃 1:1 比例，歡迎選購禮盒。</p>'),
  // ── 真的詐騙引流頁（一般網頁，頁面裡沒有 LINE 群組邀請） ──
  'lure.example.test': () => page('<title>免費領飆股</title>', '<p>王老師每日明牌推薦，飆股名單免費領，保證獲利，加我 LINE 領取。</p>'),
  // ── 人機驗證牆 ──
  'turnstile.example.test': () => page('<title>Verify you are human</title>', '<p>Verify you are human by completing the action below.</p><div class="cf-turnstile" data-sitekey="0xFAKE"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>'),
  'datadome.example.test': () => page('<title>datadome.example.test</title>', '<script src="https://ct.captcha-delivery.com/c.js"></script><p>Please enable JS and disable any ad blocker</p>', 403, { server: 'nginx' }),
  'clickfix.example.test': () => page(j('<title>Just a quick ', 'check</title>'), j('<h2>Verify you are ', 'human</h2><p>Complete these Verification ', 'Steps:</p><ol><li>Press Windows Key ', '+ R</li><li>Press Ctrl ', '+ V</li><li>Press ', 'Enter</li></ol><script>navigator.clip', 'board.writeText("', 'power', 'shell -c echo ok', '")</script>')),
  // ── 正常頁面裡只是有驗證元件（聯絡表單） ──
  'form.example.test': () => page('<title>AI 工具教學社群</title>', `${nav(8)}<article><h1>關於我們</h1><p>${long('我們整理 AI 工具的使用教學、提示詞技巧與社群活動紀錄，歡迎留言交流。', 40)}</p></article><form><div class="g-recaptcha" data-sitekey="FAKE"></div></form><script src="https://www.google.com/recaptcha/api.js"></script>`),
  // ── 正常一頁式（保養品，貨到付款＋訂購表單，站內連結少） ──
  'onepage.example.test': () => page('<title>玻尿酸保濕精華｜官方限定組</title>', '<h1>玻尿酸保濕精華</h1><p>保濕修護，敏感肌可用。限時優惠：兩瓶 NT$ 1,280。</p><p>付款方式：貨到付款、信用卡。</p><form><p>收件人</p><p>聯絡電話與配送地址</p><button>立即訂購</button></form><a href="#faq">常見問題</a>'),
  // ── 正常購物網站商品頁（站內連結多、超商取貨付款） ──
  'shop.example.test': () => page('<title>無線藍牙耳機｜某某 3C 商城</title>', `${nav(12)}<h1>無線藍牙耳機</h1><p>NT$ 1,280，24 小時到貨。付款方式：信用卡、超商取貨付款。</p><button>加入購物車</button><button>立即購買</button><p>${long('規格：藍牙 5.3、續航 30 小時、IPX4 防水。', 10)}</p>`),
};

const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const host = u.hostname;
  if (host === '127.0.0.1' || host === 'localhost') return originalFetch(input, init);
  if (PAGES[host]) return PAGES[host]();
  if (host === 'line.me' || host.endsWith('.line.me') || host === 'lin.ee') return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
