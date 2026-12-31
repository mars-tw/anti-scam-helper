// 網路模擬（僅供測試，資料全為假）：11/27 維護者 12:14「正常網站裡面有 line 連結也要主動展開」。
// 沿用 net-mock-nonscam-invite-1127（假 DNS、假邀請頁），另加 applealmond／mobileai 與一般站頁內 LINE 連結。禁止真實外網。
import './net-mock-nonscam-invite-1127.mjs';
const before = globalThis.fetch;
const page = (title, body) => new Response(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const og = (t, d) => new Response(`<html><head><title>LINE OPENCHAT</title><meta property="og:title" content="${t}"><meta property="og:description" content="${d}"></head></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const oa = (t, d) => new Response(`<html><head><title>${t}</title><meta property="og:title" content="${t}"><meta property="og:description" content="${d}"></head></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const to = (location) => new Response(null, { status: 302, headers: { location } });
const article = (invite, title = '今日科技新聞') => page(title, `<article><h1>${title}</h1><p>一篇正常報導，文末交流群 ${invite}</p></article>`);
globalThis.fetch = async function embeddedHopMock(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const h = u.hostname;
  if (h === 'applealmond.com' || h === 'www.applealmond.com') {
    if (u.pathname === '/lux-group') return article('https://line.me/ti/g2/FkLuxGrp1127');
    if (u.pathname === '/dead-group') return article('https://line.me/ti/g2/FkDeadGrp1127');
    if (u.pathname === '/hang-group') return article('https://line.me/ti/g2/FkHangGrp1127');
    if (u.pathname === '/many-groups') {
      const links = Array.from({ length: 8 }, (_, i) => `https://line.me/ti/g2/FkMany${i}Grp1127`).join(' ');
      return page('本週活動整理', `<p>交流群清單 ${links}</p>`);
    }
    if (u.pathname === '/oa-normal') return article('https://lin.ee/FkOaNorm1127');
    return article('https://line.me/ti/g2/FkReadGrp1127');
  }
  if (h === 'mobileai.net' || h === 'www.mobileai.net') return article('https://line.me/ti/g2/FkPhotoGrp1127', '手機攝影專欄');
  if (h === 'blog.example.test') {
    if (u.pathname === '/lux') return article('https://line.me/ti/g2/FkLuxGrp1127', '開箱文');
    if (u.pathname === '/stock') return article('https://line.me/ti/g2/FkStockGrp1127', '閱讀筆記');
    return article('https://line.me/ti/g2/FkReadGrp1127', '閱讀筆記');
  }
  if (h === 'url.kr' && u.pathname === '/HopLux') return to('https://blog.example.test/lux');
  if (h === 'redir.example.test' && u.pathname === '/lux') return to('https://blog.example.test/lux');
  if (h === 'line.me') {
    if (u.pathname === '/ti/g2/FkHangGrp1127') {
      return await new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new TypeError('hang')), 30_000);
        init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')); });
      });
    }
    const many = u.pathname.match(/^\/ti\/g2\/FkMany([0-7])Grp1127$/);
    if (many) return og(`攝影交流 ${many[1]}`, '分享拍照技巧');
    if (u.pathname === '/R/ti/p/@fkOaNorm1127' || u.pathname === '/ti/p/@fkOaNorm1127') return oa('攝影公會官方帳號', '最新活動通知');
  }
  if (h === 'lin.ee' && u.pathname === '/FkOaNorm1127') return to('https://line.me/R/ti/p/@fkOaNorm1127');
  return before(input, init);
};
