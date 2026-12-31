// 士軒 12/2 16:21（本人點卡，Grok Bot 轉）：「已確認的改成直接寫是詐騙，沒權限的群才 @管理員」。
// 只改通知用語：判斷、刪文、踢人、評分、出站閘一律不在這裡（這裡只讀 entry，不改任何決策）。
//
// 「已確認」＝下列任一（而且沒有任何一層模型判 UNSURE；也不是「讀過確認是一般群」的邀請）：
//   1. 雙模型都判 SCAM（第一層 verdict＋覆核 review）。
//   2. QR 複審判 SCAM（verdict QR_LINE_INVITE＋review SCAM）。
//   3. 展開後確認屬五類（新群、假精品、色情福利、假換群、投資群）：hr9Confirmed／fiveCatKick／fiveCatConfirmed。
//   4. 已知詐騙邀請碼或網域（規則命中名稱）。
//   5. 出站閘的強特徵（strong-gate.mjs strongFeature），但下列三種不算「內容已確認」：
//      只通知的冒名提示、同一分鐘連帶刪除、未覆核的別群邀請；而且任一層模型判 OK 時不採用這一條。
// 沒確認的（UNSURE、unrecognized-review、只評分的 link-score……）維持原本「疑似／可能」用語。
// 純函式，方便測試（test/guard-confirmed-wording-20261202.test.mjs）。
import { KNOWN_SCAM_INVITE } from "./known-scam-invite.mjs";
import { STRONG_FOREIGN_INVITE, STRONG_IMPERSONATION_NOTICE, STRONG_SAME_MINUTE } from "./strong-gate.mjs";

export const KNOWN_SCAM_DOMAIN = "已知詐騙網域";
/** 會依「已確認」改寫成「這是詐騙」的通知類型（其餘類型用語不動）。 */
export const CONFIRMABLE_KINDS = Object.freeze(["suspect", "qr", "image", "removed", "done-deleted", "done-removed", "failed", "repeat", "lure-warn", "link-delete", "link-delete-failed"]);
const CONFIRMABLE = new Set(CONFIRMABLE_KINDS);
/** 一律維持「疑似／可能」的類型（只評分、人工審核、測試模式）。 */
export const NEVER_CONFIRMED_KINDS = Object.freeze(["link-score", "unrecognized-review", "dry-run-removed", "dry-run-deleted"]);
const NOT_CONTENT_CONFIRMED = new Set([STRONG_IMPERSONATION_NOTICE, STRONG_SAME_MINUTE, STRONG_FOREIGN_INVITE]);

/**
 * @param {object} entry 判定紀錄（verdict／review／names／hr9Confirmed…），只讀。
 * @param {object} [opts]
 * @param {string} [opts.kind] 通知類型
 * @param {string} [opts.feature] strongFeature(entry, content) 的結果（呼叫端算好傳進來）
 * @param {boolean} [opts.nonScamInvite] 這則的邀請已讀過、確認是一般群（11/27 09:01）
 * @returns {{ confirmed: boolean, by?: string, reason?: string }}
 */
export function noticeConfirmation(entry = {}, { kind, feature, nonScamInvite = false } = {}) {
  if (!entry || typeof entry !== "object") return { confirmed: false, reason: "no-entry" };
  if (kind !== undefined && !CONFIRMABLE.has(kind)) return { confirmed: false, reason: "kind" };
  if (entry.verdict === "UNSURE" || entry.review === "UNSURE") return { confirmed: false, reason: "unsure" };
  if (nonScamInvite === true) return { confirmed: false, reason: "nonscam-invite" };
  const names = Array.isArray(entry.names) ? entry.names : [];
  if (entry.verdict === "SCAM" && entry.review === "SCAM") return { confirmed: true, by: "dual-scam" };
  if (entry.verdict === "QR_LINE_INVITE" && entry.review === "SCAM") return { confirmed: true, by: "qr-review" };
  if (entry.hr9Confirmed === true || entry.fiveCatKick === true || entry.fiveCatConfirmed === true) return { confirmed: true, by: "five-category" };
  if (names.includes(KNOWN_SCAM_INVITE) || names.includes(KNOWN_SCAM_DOMAIN)) return { confirmed: true, by: "known-scam" };
  const dissent = entry.verdict === "OK" || entry.review === "OK";
  if (feature && !NOT_CONTENT_CONFIRMED.has(feature) && !dissent) return { confirmed: true, by: "strong-feature" };
  return { confirmed: false, reason: dissent ? "model-ok" : "unconfirmed" };
}

/**
 * 已確認時的通知開頭（取代「疑似詐騙…請管理員確認」）；kind 不在可改寫範圍回 undefined（呼叫端用原文）。
 * 不點名詐騙內容、不帶連結：只用已清過的暱稱（senderName）、規則名稱理由（reason）、類別（lureCategory）。
 */
// 12/4（士軒「踢人刪文時一定要告知理由」）：why＝「（原因：…）」，由呼叫端用 action-reason.mjs 算好；已刪除、已移出兩種一定帶。
export function confirmedNoticeHead(kind, entry = {}, reason = "", why = "") {
  const who = entry.senderName ?? "";
  switch (kind) {
    case "suspect": return `⚠️ 反詐小幫手：「${who}」的訊息，這是詐騙${reason}。`;
    case "qr": return `⚠️ 反詐小幫手：「${who}」貼的截圖含外部 LINE 群組／好友 QR code，這是詐騙引流。`;
    case "image": return `⚠️ 反詐小幫手：「${who}」貼的圖片，這是詐騙${reason}。`;
    case "removed": return `⚠️ 反詐小幫手：這是詐騙${reason}，處理中。`;
    case "done-deleted": return `⚠️ 反詐小幫手：這是詐騙，已刪除「${who}」的訊息${why}。`;
    case "done-removed": return `⚠️ 反詐小幫手：這是詐騙，已將「${who}」移出社群${entry.messageDeleted ? "，並刪除那則訊息" : ""}${why}。`;
    case "failed": return `⚠️ 反詐小幫手：「${who}」的訊息，這是詐騙${reason}，但本帳號無法移除，請管理員處理。`;
    case "repeat": return `⚠️ 反詐小幫手：「${who}」先前已被提醒過，仍重複張貼外部 LINE 群組／好友資訊，這是詐騙，處理中。`;
    case "lure-warn": return `⚠️ 反詐小幫手：這是詐騙，已刪除「${who}」張貼的假冒（${entry.lureCategory}）拉人入群訊息。${entry.kickWarned === true ? "再次發文會被踢。" : "再次發文會通知管理員處理。"}`;
    case "link-delete": return `⚠️ 反詐小幫手：這是詐騙${reason}，處理中。`;
    case "link-delete-failed": return `⚠️ 反詐小幫手：「${who}」的訊息，這是詐騙${reason}，但本帳號無法刪除，請管理員處理。`;
    default: return undefined;
  }
}

// 12/2 17:42 上井生魚片群 is.gd：短網址展開被 Cloudflare 挑戰頁擋住時，
// 人工審核不要再寫「這則內容 AI 無法辨識」。只改用語；通知閘、分數、刪文、踢人、@ 規則都不在這裡。
export const UNRECOGNIZED_REVIEW_HEAD = "⚠️ 反詐小幫手：這則內容 AI 無法辨識，請管理員人工審核。";
export const CF_CHALLENGE_REVIEW_HEAD = "⚠️ 反詐小幫手：短網址被擋住，看不到會連到哪，請人工看。";
// 12/4（士軒「遇到人機驗證的怎麼辦」「正常一頁式 或是正常新聞或購物站怎麼辦」）：其他人機驗證牆、假人機驗證、一般網頁內文可疑但模型沒確認。
export const CAPTCHA_REVIEW_HEAD = "⚠️ 反詐小幫手：這個連結要先過人機驗證，守衛看不到內容，請人工看。";
export const FAKE_CAPTCHA_REVIEW_HEAD = "⚠️ 反詐小幫手：這個連結是假的人機驗證，會叫你按鍵再貼上指令（那是在裝惡意程式），千萬不要照做，請人工看。";
export const PAGE_UNVERIFIED_REVIEW_HEAD = "⚠️ 反詐小幫手：這個連結打開後有可疑字眼，AI 無法確定是不是詐騙，請人工看。";
const REVIEW_HEADS = { "cf-challenge": CF_CHALLENGE_REVIEW_HEAD, captcha: CAPTCHA_REVIEW_HEAD, "fake-captcha": FAKE_CAPTCHA_REVIEW_HEAD, "page-unverified": PAGE_UNVERIFIED_REVIEW_HEAD };
/** 這些開頭已寫「請人工看」：@ 管理員後面不再補「請人工審核」。 */
export const SELF_CONTAINED_REVIEW_REASONS = Object.freeze(new Set(Object.keys(REVIEW_HEADS)));
const REVIEW_PLACEHOLDER = "無法辨識，請人工審核";
const SIGNAL_URL_RE = /https?:\/\/|[a-z0-9.-]+\.[a-z]{2,}\//i;
const SIGNAL_ID_RE = /^(?:[pucm][0-9a-f]{6,}|\d{8,})$/i;
const SIGNAL_SCORE_RE = /\d+\s*分/;

/**
 * 人工審核通知可附上的類別名：只留可讀的規則名稱，不帶連結、成員 ID、內部分數。
 * 沒有可用訊號就回空陣列（通知不加括號）。
 */
export function reviewSignalLabels(names = []) {
  const out = [];
  if (!Array.isArray(names)) return out;
  for (const item of names) {
    const text = String(item ?? "").trim();
    if (!text || text === REVIEW_PLACEHOLDER || text.length > 30) continue;
    if (SIGNAL_URL_RE.test(text) || SIGNAL_ID_RE.test(text) || SIGNAL_SCORE_RE.test(text)) continue;
    if (out.includes(text)) continue;
    if ([...out, text].join("、").length > 60) break;
    out.push(text);
  }
  return out;
}

/**
 * unrecognized-review 的通知開頭。cf-challenge（12/2）與 captcha／fake-captcha／page-unverified（12/4）用各自的新用語；
 * 有類別名才加「（…）」；其他 reviewReason 維持原文。
 * 12/7（arena.ai）：cf-challenge 原本一律寫「短網址被擋住」，一般網站被 Cloudflare 擋住也這樣寫。short:false（確定不是短網址）改用人機驗證那句；
 * 沒傳 short 照舊（冒名路徑等只會是短網址的地方）。
 */
export function unrecognizedReviewHead(reviewReason, names, { short } = {}) {
  const head = reviewReason === "cf-challenge" && short === false ? CAPTCHA_REVIEW_HEAD : REVIEW_HEADS[reviewReason];
  if (!head) return UNRECOGNIZED_REVIEW_HEAD;
  // 12/2 誤判審查：內部規則名「暗稱冒名」在群內寫成「暱稱冒名」（只改通知用語；日誌與規則名不變）。
  const labels = reviewSignalLabels(names).map((t) => t.replace(/暗稱/g, "暱稱"));
  const reason = labels.length ? `（${labels.join("、")}）` : "";
  return `${head.slice(0, -1)}${reason}。`;
}
