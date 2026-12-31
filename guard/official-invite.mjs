// 維護者 12/5「Muse也有邀請碼 可以加入排除名單」：官方邀請碼分享不列入詐騙判斷。
//
// Muse（Meta 的 AI 助理，官方站 muse.ai）App 內建「分享邀請碼」，貼出來長這樣：
//   「快來試試專屬個人 AI 助理 Muse！只要在加入後的 48 小時內至「設定」中兌換我的邀請碼，
//     我們雙方都能各自獲得 10 億枚 Muse 代幣。代碼：XXXXXX ＋ muse.ai 的連結」
// 「代幣」是 AI 的使用額度，不是虛擬貨幣。但「限時＋邀請碼＋代幣＋連結」看起來很像空投詐騙，
// 模型常判 SCAM（線上 11/16、11/19、11/20 都判過；當時 muse.ai/join 還被當成不明短網址）。
//
// 排除名單 OFFICIAL_INVITE_PRODUCTS：每一項是「產品名＋官方網域」。全部成立才算官方邀請碼分享：
//   1. 文字提到產品名，而且在講邀請碼／推薦碼；
//   2. 訊息裡的連結（有寫 http、或網域後面有路徑）全部在該產品的官方網域（含子網域）；沒有連結也可以。
//      LINE 連結、短網址、其他任何網域、長得像的仿冒網域（muse.ai.evil.tld、muse-ai.com）→ 不算；
//   3. 沒有叫人加 LINE／私訊／進群、沒有要錢或要帳密驗證碼、沒有搬家或自稱管理員客服的字眼。
// 只會讓守衛少判；冒名管理員、9 分以上類別、股票引流等路徑都排在它前面，不受影響。
// 純函式，沒有相依；測試見 test/guard-list-number-score-20261205.test.mjs。

import { allow } from "./allowlists.mjs";

// 放行名單預設是空的；要加自己的請寫在 guard/allowlists.json（見 guard/README.md「白名單」）。
export const OFFICIAL_INVITE_PRODUCTS = Object.freeze(allow("officialInvites").filter((x) => x?.name && Array.isArray(x.hosts)).map((x) => Object.freeze({ id: x.id ?? x.name, name: new RegExp(`(?<![a-z0-9])${String(x.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i"), hosts: Object.freeze(x.hosts) })));

// 12/10（維護者：「這是最近大家都在發的邀請廣告，可以開放白名單不要再備注」「Muse的邀請碼都加入白名單」）：
// 自己改寫的版本常只寫「代碼」「兌換我的碼」「邀請名額」「邀請連結」「雙方各拿代幣」，都算在講邀請（產品名、只有官方網址、沒有引流字眼這三條照舊）。
const INVITE_WORD = /邀請|推薦|兌換|代碼|我的碼|代幣|invite|referral/i;
// 連結：有 http(s)、或「網域＋路徑」。單獨寫出官方網域名（「輸入 muse.ai」）不算連結，其他網域一律算。
const URL_RE = /(https?:\/\/)?(?<![\w.@-])((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(\/[^\s<>"'，。）)」』]*)?/gi;
// 引流、要錢、要帳密、搬家、自稱管理員／客服：有任何一項就不排除，照一般流程判斷。
const LURE = /加\s*(?:我\s*)?(?:的\s*)?(?:賴|line|好友)|(?:line|賴)\s*(?:id)?\s*[:：]|私(?:訊|聊|我)|密我|群組?邀請|社群邀請|新(?:的)?(?:群|社群|群組)|(?:轉移|搬家|遷移)|匯款|轉帳|入金|出金|儲值|保證(?:獲利|賺|收益)|穩賺|帶單|跟單|報牌|老師|錢包|助記詞|私鑰|密碼|驗證碼|手續費|保證金|解凍|客服|管理員|群主|版主/i;

const hostOk = (host, hosts) => hosts.some((h) => host === h || host.endsWith(`.${h}`));

/**
 * 這則文字是不是「官方邀請碼分享」。
 * @param {string} text 訊息文字（可先過 sanitizeLinks）
 * @param {{ products?: readonly { id: string, name: RegExp, hosts: readonly string[] }[] }} [opts]
 * @returns {{ ok: boolean, product?: string, reason?: string }}
 */
export function officialInviteShare(text, { products = OFFICIAL_INVITE_PRODUCTS } = {}) {
  const t = String(text ?? "").normalize("NFKC");
  if (!t.trim()) return { ok: false, reason: "empty" };
  if (!INVITE_WORD.test(t)) return { ok: false, reason: "no-invite-word" };
  const product = products.find((p) => { p.name.lastIndex = 0; return p.name.test(t); });
  if (!product) return { ok: false, reason: "no-product" };
  if (LURE.test(t)) return { ok: false, reason: "lure-wording" };
  URL_RE.lastIndex = 0;
  for (const m of t.matchAll(URL_RE)) {
    const host = m[2].toLowerCase().replace(/^www\./, "");
    const isLink = Boolean(m[1] || m[3]);
    if (hostOk(host, product.hosts)) continue;
    // 單獨寫出別的網域名也不放行（寧可照一般流程多看一次）。
    return { ok: false, reason: isLink ? "other-link" : "other-domain" };
  }
  // user@host 形式（把真正的主機藏在 @ 後面）不放行。
  if (/https?:\/\/[^\s/]*@/i.test(t)) return { ok: false, reason: "userinfo-link" };
  return { ok: true, product: product.id };
}
