// 維護者 12/4（第三輪）：「踢人刪文時一定要告知理由 拉取非白名單群組 假群組 等正當理由」。
// 把內部的可踢類別（kick-scope.mjs）、超高分類別（high-risk9.mjs）、規則名稱，換成群裡看得懂的白話理由，
// 給「已移出／已刪除」這類處置完成的通知用。純函式：只讀 entry，不改任何判定、分數、刪踢條件。
// 同一份對照表也拿來回答「哪些理由可以踢人」（README「踢人／刪文一定講理由」）。
// 注意：理由文字不能出現「換群」兩個字（LINE 群組禁字，notice.mjs 會整個換掉），也不用括號（通知外層已經有括號）。
import {
  KICK_BANDAN, KICK_FAKE_GROUP, KICK_FAKE_LUXURY, KICK_FAKE_PORN_PDF, KICK_FORGED_FOLLOWUP, KICK_SCAM_GROUP,
  KICK_SHORT_GROUP_INVITE_REPEAT, KICK_SHORT_LINE_OA, KICK_STOCK_LURE, KICK_VISION_LURE, KICK_VISION_QR_LURE,
} from "./kick-scope.mjs";
import {
  CAT_CELEB, CAT_GAMBLING, CAT_IMPERSONATE, CAT_LUXURY, CAT_MOVE, CAT_NEW, CAT_PORN, CAT_SECONDHAND, CAT_SHARE, CAT_STOCK, CAT_STORE, CAT_TEACHER, CAT_TRAVEL, HIGH_RISK9_NAME,
} from "./high-risk9.mjs";
import { SPLIT_MOVE_NAME } from "./split-move.mjs";

export const REASON_FOREIGN_GROUP = "拉人到非白名單群組";
export const REASON_FAKE_GROUP = "假群組：謊稱要搬家或另開新群，拉人到非白名單群組";
export const REASON_SHARE_TEACHER = "推不明的老師或帳號";
export const REASON_DUAL_MODEL = "兩個 AI 都判定是詐騙";
export const REASON_SAME_SENDER = "同一人連續貼的同類訊息";
/** 真的找不到具體理由時的最後說法（不該常出現；出現代表那條路徑沒帶規則名稱）。 */
export const REASON_FALLBACK = "符合詐騙特徵";
const BANDAN = "帶單老師引流，叫人加 LINE 帳號";
const VISION = "圖片引流：帶單、加 LINE 或進群";
const STOCK_CODE = "股票／投資引流，叫人加 LINE 傳暗號";
const SHORT_OA = "用短網址把人導到不明 LINE 帳號";
const SHORT_INVITE = "用短網址藏別群邀請，拉人到非白名單群組";
const SHORTENER = "用短網址藏真正的網址";

/** 可踢類別 → 白話理由。能踢人的理由就這些（另加下面的超高分類別）。 */
export const KICK_CATEGORY_REASONS = Object.freeze({
  [KICK_FAKE_GROUP]: REASON_FAKE_GROUP,
  [KICK_SCAM_GROUP]: `${REASON_FOREIGN_GROUP}，而且確認是詐騙群組`,
  [KICK_FAKE_LUXURY]: "賣仿冒精品",
  [KICK_FAKE_PORN_PDF]: "色情檔案裡藏別群邀請，拉人到非白名單群組",
  [KICK_BANDAN]: BANDAN,
  [KICK_VISION_LURE]: VISION,
  [KICK_SHORT_LINE_OA]: SHORT_OA,
  [KICK_SHORT_GROUP_INVITE_REPEAT]: `${SHORT_INVITE}，警告後又貼`,
  [KICK_STOCK_LURE]: STOCK_CODE,
  [KICK_VISION_QR_LURE]: "圖片 QR 引流：跟單、算力租賃或進群",
  [KICK_FORGED_FOLLOWUP]: "冒用管理員名字，訊息被刪後又貼連結或 QR",
});

/** 超高分類別 → 白話理由。 */
export const HR9_CATEGORY_REASONS = Object.freeze({
  [CAT_IMPERSONATE]: "冒充管理員",
  [CAT_MOVE]: "假群組：謊稱本群要搬家，拉人到非白名單群組",
  [CAT_NEW]: "假群組：謊稱另開新群，拉人到非白名單群組",
  [CAT_STOCK]: "股票／投資引流",
  [CAT_LUXURY]: "賣仿冒精品",
  [CAT_PORN]: "色情引流",
  [CAT_TEACHER]: "高獲利老師引流：保證獲利又叫人加 LINE",
  [CAT_CELEB]: "假冒名人的 LINE 帳號",
  [CAT_TRAVEL]: "假冒旅行社的社群，拉人到非白名單群組",
  [CAT_STORE]: "假冒超商贈點的社群，拉人到非白名單群組",
  [CAT_SECONDHAND]: "假二手交易社群，拉人到非白名單群組",
  [CAT_SHARE]: REASON_FOREIGN_GROUP,
  [CAT_GAMBLING]: "博弈廣告：招攬人到線上賭博平台儲值",
});

// 規則名稱（rules.mjs、strong-gate.mjs、forged-name-delete.mjs…）→ 白話理由。沒列到的規則名稱本身就是白話（投資帶單、假紅包、兼職刷單…），原樣使用。
const NAME_REASONS = Object.freeze({
  "群組邀請連結": REASON_FOREIGN_GROUP,
  "一般成員貼別群 LINE 邀請": REASON_FOREIGN_GROUP,
  "一般成員貼別群 LINE 邀請（覆核詐騙）": "拉人到非白名單群組，AI 確認是詐騙",
  "短網址導向群組邀請": SHORT_INVITE,
  "已知詐騙群組邀請": "貼已確認的詐騙群組邀請",
  "已知詐騙網域": "貼已確認的詐騙網址",
  "假群組公告": REASON_FAKE_GROUP,
  "假群組連結": REASON_FAKE_GROUP,
  "催促加入新群": REASON_FAKE_GROUP,
  [SPLIT_MOVE_NAME]: REASON_FAKE_GROUP,
  "疑似假群組": "疑似假群組：提到搬家或新群",
  "圖片假群組公告（要成員轉移到新群）": "圖片假群組公告，要大家轉到新群",
  "外部邀請／引流連結或 QR code": "貼外部邀請、引流連結或 QR，拉人到非白名單群組",
  "LINE 邀請／加好友 QR code": "貼別群或加好友 QR，拉人到非白名單群組",
  "外部 LINE 群組／好友 QR code": "貼別群或加好友 QR，拉人到非白名單群組",
  "檔案內含外部 LINE 群組邀請連結／QR code": "檔案裡藏別群邀請，拉人到非白名單群組",
  "LINE 邀請／加好友": "叫人加 LINE 或貼加好友連結",
  "短網址": SHORTENER,
  "疑似短網址": SHORTENER,
  "子網域短網址": SHORTENER,
  "數字子網域短路徑": "可疑的一次性網址",
  "旅遊促銷引流": "旅遊促銷話術附可疑網址",
  "免費子網域": "可疑的一次性網址",
  "偽造受保護名＋群邀／短網址／QR": "冒用管理員名字貼群邀請、短網址或 QR",
  "偽造名刪後換短網址再貼": "冒用管理員名字，被刪後換短網址再貼",
  "偽造名刪後同帳號再貼餌": "冒用管理員名字，被刪後又貼連結或 QR",
  "假名人 LINE@／官方帳號引流": "假冒名人，叫人加 LINE 帳號",
  "帶單老師 LINE@／官方帳號引流": BANDAN,
  "帶單 LINE@ 假老師": BANDAN,
  "圖片判詐騙＋帶單／加 LINE／進群引流": VISION,
  "股票／名人新聞引流＋加賴暗號": STOCK_CODE,
  "股票引流（一律 9 分）": "股票／投資引流",
  "短網址導向 LINE 官方帳號（雙模型詐騙）": SHORT_OA,
  "同一人同一分鐘已有訊息被刪": REASON_SAME_SENDER,
  "一頁式詐騙購物": "一頁式詐騙購物網站",
  "疑似一頁式詐騙購物網站": "一頁式詐騙購物網站",
  "仿冒精品連結": "賣仿冒精品",
  "已提醒仍重複張貼外部 LINE 資訊": "提醒過仍重複貼外部 LINE 群組或好友資訊",
  "假冒管理員": "冒充管理員",
  "仿冒群主／管理員暱稱": "冒充管理員",
  "暱稱冒稱群管": "暱稱冒充群管",
  "0 分但第一層與雲端覆核都判詐騙": REASON_DUAL_MODEL,
  "踢人群規則 6 分以上＋兩層都判詐騙（只刪不踢）": REASON_DUAL_MODEL,
});
// 不是理由的名稱：分數標籤、佔位字、單純「有網址」、扣分用的規則。
const NOT_A_REASON = new Set([HIGH_RISK9_NAME, "無法辨識，請人工審核", "網址", "本社群官方連結", "LINE 官方帳號連結", "提醒／詢問詐騙", "QR 解出網址評分達通知門檻"]);
const HAS_URL = /https?:\/\/|[a-z0-9.-]+\.[a-z]{2,}\//i;
const LOOKS_LIKE_ID = /^(?:[pucm][0-9a-f]{6,}|\d{8,})$/i;

/** 任何一個標籤（可踢類別、超高分類別、規則名稱）→ 白話理由；不是理由的回空字串。 */
function labelReason(label, entry) {
  const text = String(label ?? "").trim();
  if (!text || NOT_A_REASON.has(text)) return "";
  if (text === CAT_SHARE && entry?.shareKind === "teacher") return REASON_SHARE_TEACHER;
  for (const table of [KICK_CATEGORY_REASONS, HR9_CATEGORY_REASONS, NAME_REASONS]) if (Object.hasOwn(table, text)) return table[text];
  // 模型長句、網址、成員 ID 不放進群裡的理由。
  if (text.length > 30 || HAS_URL.test(text) || LOOKS_LIKE_ID.test(text)) return "";
  return text;
}

/**
 * 這次處置的白話理由（最多 max 條、合計不超過 maxChars 字；第一條一定保留）。
 * 來源依序：可踢類別（entry.kickCategory）→ 超高分類別（entry.categories）→ 規則名稱（entry.names）→ 兩個模型都判詐騙。
 * @returns {string[]}
 */
export function actionReasons(entry = {}, { max = 3, maxChars = 70 } = {}) {
  const out = [];
  let dual = false;
  const add = (reason) => {
    const r = String(reason ?? "").trim();
    if (!r) return;
    // 「兩個 AI 都判定」是佐證，不是內容理由：先記著，排在具體理由後面。
    if (r === REASON_DUAL_MODEL) { dual = true; return; }
    // 同一件事不講兩次：已有的理由包含這條（例如假群組那條已經寫了「拉人到非白名單群組」）就略過；這條比較完整就取代。
    if (out.some((x) => x === r || x.includes(r))) return;
    const narrower = out.findIndex((x) => r.includes(x));
    if (narrower >= 0) { out[narrower] = r; return; }
    out.push(r);
  };
  if (entry?.kickCategory) add(labelReason(entry.kickCategory, entry));
  for (const category of Array.isArray(entry?.categories) ? entry.categories : []) add(labelReason(category, entry));
  for (const name of Array.isArray(entry?.names) ? entry.names : []) add(labelReason(name, entry));
  if (dual || (!out.length && entry?.verdict === "SCAM" && entry?.review === "SCAM")) out.push(REASON_DUAL_MODEL);
  const kept = [];
  for (const r of out) {
    if (kept.length >= max) break;
    if (kept.length && [...kept, r].join("；").length > maxChars) break;
    kept.push(r);
  }
  return kept;
}

/** 通知用的理由文字（「；」分隔）；沒有具體理由回空字串。 */
export function actionReasonText(entry = {}, opts) {
  return actionReasons(entry, opts).join("；");
}

/** 有沒有講得出口的具體理由（踢人前要先有）。 */
export function hasActionReason(entry = {}) {
  return actionReasons(entry, { max: 1 }).length > 0;
}

/** 處置完成通知後面接的「（原因：…）」；一定有內容（找不到具體理由用 fallback）。 */
export function actionWhy(entry = {}, { fallback = REASON_FALLBACK } = {}) {
  return `（原因：${actionReasonText(entry) || fallback}）`;
}

/** 超高分通知裡的類別顯示：「非高活躍成員分享其他社群／老師」這種內部說法改成白話，其餘類別照原名。 */
export function hr9CategoryLabels(entry = {}) {
  const out = [];
  for (const category of Array.isArray(entry?.categories) ? entry.categories : []) {
    const label = category === CAT_SHARE ? (entry.shareKind === "teacher" ? REASON_SHARE_TEACHER : REASON_FOREIGN_GROUP) : category;
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}
