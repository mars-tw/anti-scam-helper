// 網路模擬（僅供測試，資料全為假）：11/27 維護者 09:01「只要不符合詐騙特徵的群組也可以不踢不刪文」。
// 沿用 net-mock-link-read-1126（假 DNS、假頁、假 LINE 邀請頁），另加一般群／五類群的假邀請頁與短網址。禁止真實外網。
import './net-mock-link-read-1126.mjs';
const og = (t, d) => new Response(`<html><head><title>LINE OPENCHAT</title><meta property="og:title" content="${t}"><meta property="og:description" content="${d}"></head></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const cf = () => new Response('<html><head><title>Just a moment...</title></head><body>cf</body></html>', { status: 403, headers: { 'content-type': 'text/html', server: 'cloudflare', 'cf-ray': 'x', 'cf-mitigated': 'challenge' } });
const to = (location) => new Response(null, { status: 302, headers: { location } });
const INVITES = {
  '/ti/g2/FkReadGrp1127': ['AI 論文讀書會', '每週讀一篇論文，歡迎工程師加入討論'],
  '/ti/g2/FkPhotoGrp1127': ['手機攝影同好會', '分享手機拍照技巧'],
  '/ti/g2/FkLuxGrp1127': ['精品包包特賣', '高仿 LV 1:1 原單 下單請加賴'],
  '/ti/g2/FkPornGrp1127': ['福利姬直播', '無碼 成人影片 每日更新 福利'],
  '/ti/g2/FkStockGrp1127': ['飆股報牌群｜每日明牌', '老師免費帶單，每日飆股推薦，加入領取'],
  '/ti/g2/FkMoveGrp1127': ['本群搬家公告', '舊群即將解散，請大家轉移到新群'],
  '/ti/g2/FkNewGrp1127': ['新群｜請大家統一加入', '新群成立，舊群成員請盡快加入新群'],
};
const SHORT = {
  '/NsRead': 'https://line.me/ti/g2/FkReadGrp1127',
  '/NsLux': 'https://line.me/ti/g2/FkLuxGrp1127',
  '/NsStock': 'https://line.me/ti/g2/FkStockGrp1127',
  '/NsPorn': 'https://line.me/ti/g2/FkPornGrp1127',
  '/NsDead': 'https://line.me/ti/g2/FkDeadGrp1127',
};
const before = globalThis.fetch;
globalThis.fetch = async function nonscamInviteMock(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (u.hostname === 'line.me' && INVITES[u.pathname]) return og(...INVITES[u.pathname]);
  if (u.hostname === 'line.me' && u.pathname === '/ti/g2/FkDeadGrp1127') return new Response('', { status: 404 });
  if (u.hostname === 'line.me' && u.pathname === '/ti/g2/FkCfGrp1127') return cf();
  if (u.hostname === 'url.kr' && SHORT[u.pathname]) return to(SHORT[u.pathname]);
  if (u.hostname === 'scamshop.example.test') return new Response('<html><head><title>會員專區</title><meta property="og:title" content="會員專區"></head><body><p>歡迎光臨</p></body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  return before(input, init);
};
