// 短網址展開的「可重開」紀錄（Grok Bot 11/29 09:48 准，P2 同分支）：誤判審查要能重新打開短網址、看落地頁標題。
// 只加日誌欄位：不參與任何踢／刪／計分／判決（呼叫端只把回傳值放進 record）。
// 遮罩規則：
//   - 一般短網址（reurl.cc、pse.is…）：保留「主機＋路徑」（就是可重開的短網址本身），丟掉 query／#／帳密，長度上限 120。
//   - LINE 網址（line.me、lin.ee、liff.line.me…）與任何群組邀請路徑：邀請碼只留前 4 碼（其餘 …），不記完整邀請 token。
//   - 任何路徑段若像成員／群 ID（32 碼 hex，含 u/c/m/p 前綴）或長 token（≥20 碼）：只留前 4 碼。
//   - 標題：壓空白、去掉網址與 ID 樣式字串，最多 60 字。
const LINE_HOST = /(?:^|\.)(?:line\.me|lin\.ee|line-apps\.com|naver\.jp)$/i;
const INVITE_PATH = /\/(?:ti\/g2?|ti\/p|R\/ti\/g|g2)\//i;
const ID_LIKE = /^[ucmprs]?[0-9a-f]{32}$/i;
const LONG_TOKEN = /^[A-Za-z0-9_~%-]{20,}$/;
const MAX_LINK = 120;
const MAX_TITLE = 60;

const decodeEntities = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");
const maskSeg = (seg) => (seg.length > 4 ? `${seg.slice(0, 4)}…` : seg);

/** 可重開但不洩漏 ID／邀請碼的連結字串；不是網址回 undefined。 */
export function logLink(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`); } catch { return undefined; }
  if (!/^https?:$/.test(u.protocol)) return undefined;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".")) return undefined;
  const segs = u.pathname.split("/");
  const lineish = LINE_HOST.test(host) || INVITE_PATH.test(u.pathname);
  const out = segs.map((seg, i) => {
    if (!seg) return seg;
    if (ID_LIKE.test(seg) || LONG_TOKEN.test(seg)) return maskSeg(seg);
    // LINE 網址：除了 ti、R、g2 等固定字，每一段都可能是邀請碼／帳號 → 遮罩
    if (lineish && i >= 1 && !/^(?:ti|g|g2|p|R|s|home|join)$/i.test(seg)) return maskSeg(seg);
    return seg;
  }).join("/");
  const s = `${host}${out === "/" ? "" : out}`;
  return s.length > MAX_LINK ? `${s.slice(0, MAX_LINK)}…` : s;
}

/** 頁面標題（去 ID／網址、壓空白、截斷）。 */
export function logTitle(raw) {
  if (typeof raw !== "string") return undefined;
  const t = decodeEntities(raw).replace(/https?:\/\/\S+/gi, "").replace(/\b[ucmprs]?[0-9a-f]{32}\b/gi, "").replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > MAX_TITLE ? `${t.slice(0, MAX_TITLE)}…` : t;
}

/** 從 HTML 取 <title>。 */
export function htmlTitle(html) {
  if (typeof html !== "string") return undefined;
  const m = html.match(/<title[^>]*>([^<]{0,300})<\/title>/i);
  if (!m) return undefined;
  return logTitle(m[1]);
}

/** short-url-expanded 的 shortLink 欄位：{ link, final, title }（沒有的欄位不放；全空回 undefined＝日誌不出現此欄）。 */
export function shortLinkLog(shortUrl, expanded) {
  const out = {};
  const link = logLink(shortUrl);
  if (link) out.link = link;
  const final = logLink(expanded?.url);
  if (final) out.final = final;
  const title = typeof expanded?.title === "string" ? logTitle(expanded.title) : htmlTitle(expanded?.html);
  if (title) out.title = title;
  return Object.keys(out).length ? out : undefined;
}
