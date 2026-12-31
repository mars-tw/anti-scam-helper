// 網路模擬（僅供測試，資料全為假）：11/27 冒名＋邀請五類刪踢。沿用 11/26 link-read mock（假 DNS、假頁、假跳板），另加 urlvanish.com 假短碼。
import './net-mock-link-read-1126.mjs';
const inner = globalThis.fetch;
const to = (location) => new Response(null, { status: 302, headers: { location } });
globalThis.fetch = async function mockFetchImpInvite(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (u.hostname === 'urlvanish.com') {
    const map = { '/PufNew': 'https://line.me/ti/g2/FkNewGrpImp1127', '/PufTech': 'https://line.me/ti/g2/FkTechGrp1126', '/PufStock': 'https://line.me/ti/g2/FkStockGrp1126', '/PufLux': 'https://lux-hop.example.test/' };
    if (map[u.pathname]) return to(map[u.pathname]);
    if (u.pathname === '/PufDead') throw new TypeError('fetch failed');
    return new Response('', { status: 404 });
  }
  // 15:56 裁定：直貼的 line.me 邀請要讀邀請頁群名才算「經確認五類」。假邀請頁（og:title＝群名、og:description＝介紹）；FkDeadInv1127 讀不到。
  const og = (t, d) => new Response(`<html><head><title>LINE OPENCHAT</title><meta property="og:title" content="${t}"><meta property="og:description" content="${d}"></head></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  if (u.hostname === 'line.me' && u.pathname === '/ti/g2/FkNewGrpImp1127') return og('新群公告｜請大家統一加入新群', '舊群不再使用，請全員加入新群');
  if (u.hostname === 'line.me' && u.pathname === '/ti/g2/FkMoveImp1127') return og('本群搬家｜舊群即將解散', '請重新加入新的群組');
  if (u.hostname === 'line.me' && u.pathname === '/ti/g2/FkDeadInv1127') throw new TypeError('fetch failed');
  // 12:07 收窄：一般網站（假的 agnes-ai.com，11/27 11:51 那型）頁面正常、沒有 LINE 連結。
  if (u.hostname === 'agnes-ai.com' || u.hostname === 'www.agnes-ai.com') return new Response('<html><head><meta charset="utf-8"><title>Agnes AI 工具介紹</title></head><body><p>一款 AI 寫作與簡報工具的介紹與教學。</p></body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  return inner(input, init);
};
