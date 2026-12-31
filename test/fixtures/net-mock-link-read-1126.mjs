// 網路模擬（僅供測試，資料全為假）：11/26 20:32「不要亂標註連結」回歸。沿用 net-mock-high-risk9-1126（假 DNS、假頁），
// 另加「Node fetch 被 Cloudflare 擋」的假網域。curl 端由 scripts/fake-curl-link-read-1126.mjs 回應（不放 test/，避免 node --test test/ 把它當測試跑）。禁止真實外網。
import './net-mock-high-risk9-1126.mjs';
const cf = () => new Response('<html><head><title>Just a moment...</title></head><body>cf</body></html>', { status: 403, headers: { 'content-type': 'text/html', server: 'cloudflare', 'cf-ray': 'x', 'cf-mitigated': 'challenge' } });
const html = (title, body) => new Response(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const CF_FOR_NODE = new Set(['techmedia.example.test', 'aigame.example.test', 'cfwall.example.test', 'cflure.example.test']);
// 測試用 Big5 編碼器（只涵蓋本測試用到的字；用 Node 內建 TextDecoder 反查）。
class TextEncoderBig5 {
  encode(str) {
    const dec = new TextDecoder('big5');
    const out = [];
    for (const ch of str) {
      const c = ch.codePointAt(0);
      if (c < 0x80) { out.push(c); continue; }
      let found = false;
      for (let hi = 0xa1; hi <= 0xf9 && !found; hi++) for (let lo = 0x40; lo <= 0xfe && !found; lo++) {
        if (lo > 0x7e && lo < 0xa1) continue;
        if (dec.decode(new Uint8Array([hi, lo])) === ch) { out.push(hi, lo); found = true; }
      }
      if (!found) out.push(0x3f);
    }
    return out;
  }
}
const before = globalThis.fetch;
globalThis.fetch = async function linkReadMock(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (CF_FOR_NODE.has(u.hostname)) return cf();
  // 跳板頁（11/26 20:43 案例那種）：Big5 編碼、標題寫商品類別，再 meta refresh 到 LINE 群組邀請。
  const hop = (title, invite, charset = 'utf-8') => {
    const body = `<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=${charset}"><title>${title}</title><meta http-equiv="refresh" content="0;url=https://line.me/ti/g2/${invite}?utm_source=invitation" /></head><body></body></html>`;
    return new Response(charset === 'big5' ? new Uint8Array(new TextEncoderBig5().encode(body)) : body, { status: 200, headers: { 'content-type': `text/html; charset=${charset}` } });
  };
  if (u.hostname === 'lux-hop.example.test') return hop('包包 精品 衣服 手錶', 'FkLuxGrp1126', 'big5');
  // 11/26 每日學習：已列 scamDomains 的上層網域底下的跳板頁（6786.<scam-domain> 那型），一樣 Big5 標題＋轉 LINE 邀請。
  if (u.hostname.endsWith('.luxsub.example.test')) return hop('包包 精品 衣服 手錶', 'FkLuxSub1126', 'big5');
  if (u.hostname === 'new-hop.example.test') return hop('新群公告｜請大家統一加入新群', 'FkNewGrp1126');
  if (u.hostname === 'move-hop.example.test') return hop('本群搬家，舊群即將解散，請重新加入', 'FkMoveGrp1126');
  if (u.hostname === 'fuli.example.test') return html('宅男福利', '<p>每日免費看福利片，福利姬直播，加 LINE 看更多</p>');
  if (u.hostname === 'zlog.example.test') return html('生存日記', '<p>今天的遊戲日記</p>');
  // LINE 公開邀請頁（假邀請碼）：og:title＝群名、og:description＝介紹。
  const og = (t, d) => new Response(`<html><head><title>LINE OPENCHAT</title><meta property="og:title" content="${t}"><meta property="og:description" content="${d}"></head></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  if (u.hostname === 'line.me' && u.pathname === '/ti/g2/FkStockGrp1126') return og('飆股報牌群｜每日明牌', '老師免費帶單，每日飆股推薦，加入領取');
  if (u.hostname === 'line.me' && u.pathname === '/ti/g2/FkTechGrp1126') return og('手機攝影同好會', '分享手機拍照技巧');
  if (u.hostname === 'line.me' && u.pathname === '/ti/g2/FkCfGrp1126') return cf();
  return before(input, init);
};
