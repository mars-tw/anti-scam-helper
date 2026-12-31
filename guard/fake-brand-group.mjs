// 維護者 11/10 08:51：假旅行社群／假超商群邀請的辨識（純函式，不連網）。
import { allowRegex } from "./allowlists.mjs";
export const FAKE_TRAVEL_GROUP = "假旅行社群組邀請";
export const FAKE_STORE_GROUP = "假超商群組邀請";

const INVITE_LINK = /line\.me\/(?:R\/)?ti\/g2?\/|openchat\.line\.me\//i;
const TRAVEL_WORDS = /旅行社|旅遊|旅行團|機票|航空公司|訂房|住宿券/;
const STORE_WORDS = /超商|便利商店|7-?11|7-?eleven|小七|全家便利|全家會員|萊爾富|ok超商|ok mart/i;
const GROUP_WORDS = /群|社群|群組|openchat/i;

/** 回傳 FAKE_TRAVEL_GROUP／FAKE_STORE_GROUP，或 undefined（不是假品牌群組邀請）。 */
export function fakeBrandGroupInvite({ text = "", names = [], inviteExpanded = false, qrInvite = false } = {}) {
  const raw = String(text ?? "");
  const list = Array.isArray(names) ? names : [];
  const invite = qrInvite || inviteExpanded || list.includes("群組邀請連結") || list.includes("短網址導向群組邀請") || INVITE_LINK.test(raw);
  if (!invite) return undefined;
  const norm = raw.normalize("NFKC").replace(/\s+/g, "");
  // 群組字眼或邀請連結至少要有一個
  if (!(GROUP_WORDS.test(norm) || INVITE_LINK.test(raw))) return undefined;
  // 旅行社優先
  if (TRAVEL_WORDS.test(norm)) return FAKE_TRAVEL_GROUP;
  if (STORE_WORDS.test(norm)) return FAKE_STORE_GROUP;
  return undefined;
}

// 維護者 2026-12-28「新的詐騙」「重點是網址展開進去是line社團」：旅遊促銷話術（「說走就走的旅行 夏殺促銷等你搶」＋免費子網域短碼），
// 網址打開自動轉到 LINE 旅遊社群（假旅行團社群，例：借旅行社名字的「○○旅遊情報站」）。對方伺服器擋國外機房，主機常常展開不了，所以話術本身也要認得。
// 只看話術；有沒有附連結由呼叫端判斷（rules.mjs 規則分數、high-risk9.mjs 類別）。
export const TRAVEL_LURE = /說走就走(?:的)?(?:旅行|旅遊|旅程|行程)[\s\S]{0,40}?等(?:你|妳|您)(?:來)?(?:搶|領|拿)/;
/** 旅遊促銷引流話術（字中間加空格也認得）。 */
export function travelLureText(text = "") {
  return TRAVEL_LURE.test(String(text ?? "").normalize("NFKC").replace(/[\s\u200b-\u200f\u2060\ufeff\u3000]+/g, ""));
}

// 維護者 2026-12-31「新的詐騙」（「您已被邀請加入「媽咪母嬰用品二手交流」！」＋短網址）：假二手交易社群。先拉人進二手群，再由假買家、假客服要人做
// 「金流認證、實名認證」騙錢。社群介紹看起來很正常（有群規、可免費贈送），以前會被當成一般社群放過。
// 二手／轉讓／免費贈送字眼＋母嬰、家用、衣物類商品才算；礦機、顯卡、算力的二手群不算（礦工群會有正常的）。
// 不能用「手機」排除：線上那個社群的介紹就寫著「母嬰二手機相關內容」。
const SECONDHAND_WORDS = /二手|閒置|轉讓|出清|跳蚤市場|免費(?:贈送|送)|無償(?:贈送|轉讓)/;
const SECONDHAND_GOODS = /母嬰|嬰兒|嬰幼|寶寶|媽咪|孕媽|孕婦|月子|奶瓶|哺乳|推車|安全座椅|童裝|童鞋|玩具|繪本|家具|傢俱|家電|床墊|沙發|衣櫃|衣服|服飾|鞋子|包包/;
const SECONDHAND_HARDWARE = /礦機|挖礦|礦場|顯卡|顯示卡|GPU|算力/i;
// 放行名單預設是空的；要加自己的請寫在 guard/allowlists.json（見 guard/README.md「白名單」）。
const INDUSTRY_GROUP = allowRegex("industryGroupWords");
/** 使用者自己的行業社群（例如礦機、顯卡）：12/31 規則 2 不把它當一般社群刪。「算力」不算：算力租賃多半是投資詐騙。 */
export function minerHardwareGroup(text = "") {
  return INDUSTRY_GROUP.test(String(text ?? "").normalize("NFKC").replace(/\s+/g, ""));
}
/** 假二手交易社群的名稱／介紹。呼叫端要先確認是群邀請（直接邀請、展開成邀請，或就是邀請頁文字）。 */
export function secondhandLureGroup(text = "") {
  const norm = String(text ?? "").normalize("NFKC").replace(/\s+/g, "");
  return SECONDHAND_WORDS.test(norm) && SECONDHAND_GOODS.test(norm) && !SECONDHAND_HARDWARE.test(norm);
}

// 維護者 2026-11-13：「高風險拉人入群文」分類（純函式、保守）。只在短網址已展開成別群邀請後才會被呼叫；單獨出現不代表任何處置。
const LURE_JOIN = /入群|加群|進群|加入.{0,6}群|社群|群組/;
const LURE_TRAVEL_PROMO = /優惠|折扣|破盤|特價|代訂|限時|免費|獨家|福利|好康/;
const LURE_POINTS = /贈點|點數|集點|兌換點|領點/;
const LURE_SHOP = /團購|代購|下單|隱藏折扣|破盤|限時優惠|折扣碼|優惠券|免費領|特價/;
/** 回傳 "旅行社"／"超商贈點"／"購物"，或 undefined。必須同時有拉人入群字眼。 */
export function lureGroupCategory(text = "") {
  const norm = String(text ?? "").normalize("NFKC").replace(/\s+/g, "");
  if (!LURE_JOIN.test(norm)) return undefined;
  if (TRAVEL_WORDS.test(norm) && LURE_TRAVEL_PROMO.test(norm)) return "旅行社";
  if (STORE_WORDS.test(norm) && LURE_POINTS.test(norm)) return "超商贈點";
  if (LURE_SHOP.test(norm)) return "購物";
  return undefined;
}
