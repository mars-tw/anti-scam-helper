// 網路模擬（僅供測試，資料全為假）：11/27「高知名度的不檔」。沿用 link-read／high-risk9 假 DNS、假頁，另加 share.google／g.co 轉址與鉅亨網落地。禁止真實外網。
import './net-mock-link-read-1126.mjs';

const html = (title, body) => new Response(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const to = (location) => new Response(null, { status: 302, headers: { location } });
// 與 stock.example.test 相同的股票引流內文：用來證明「放行是因為落地網域，不是因為內文無害」。
const STOCK_BODY = '<p>老師每日明牌推薦，飆股名單，加入官方 LINE @fk77stock 領取</p>';
const STOCK_TITLE = '每日飆股';
const CNYES_TITLE = '國際期指即時報價|期貨|鉅亨網';

const before = globalThis.fetch;
globalThis.fetch = async function knownSitesMock(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const host = u.hostname;
  if (host === 'share.google') {
    const map = {
      '/vpCnyes1127': 'https://www.cnyes.com/futures/quote',
      '/vpStock1127': 'https://stock.example.test/a',
      '/vpEvil1127': 'https://www.cnyes.com.evil.xyz/a',
      '/vpInvite1127': 'https://www.cnyes.com/with-invite',
      '/vpNormalInvite1127': 'https://www.cnyes.com/normal-invite',
      '/vpBenign1127': 'https://www.techorange.com/a',
      '/vpLine1127': 'https://line.me/ti/g2/FkStockGrp1126',
    };
    if (map[u.pathname]) return to(map[u.pathname]);
    return new Response('', { status: 404 });
  }
  if (host === 'g.co') {
    if (u.pathname === '/maps1127') return to('https://maps.google.com/maps?q=taipei');
    return new Response('', { status: 404 });
  }
  if (host === 'www.cnyes.com' || host === 'cnyes.com') {
    if (u.pathname.startsWith('/with-invite')) {
      return html(CNYES_TITLE, `${STOCK_BODY}<p><a href="https://line.me/ti/g2/FkStockGrp1126">加入群組</a></p>`);
    }
    if (u.pathname.startsWith('/normal-invite')) {
      return html(CNYES_TITLE, `<p>期貨報價整理</p><p><a href="https://line.me/ti/g2/FkTechGrp1126">攝影同好會</a></p>`);
    }
    return html(CNYES_TITLE, STOCK_BODY);
  }
  if (host === 'www.cnyes.com.evil.xyz') return html(STOCK_TITLE, STOCK_BODY);
  if (host === 'sites.google.com') return html(STOCK_TITLE, STOCK_BODY);
  if (host === 'tally.so') return html(STOCK_TITLE, STOCK_BODY);
  if (host === 'www.moneydj.com') return html('財經新聞', STOCK_BODY);
  if (host === 'www.techorange.com' || host === 'techorange.com') return html('科技報橘', STOCK_BODY);
  if (host === 'maps.google.com' || host === 'www.google.com') return html('Google Maps', '<p>台北地圖</p>');
  return before(input, init);
};
