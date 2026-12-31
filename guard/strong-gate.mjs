// 維護者 11/5 14:43：「重新整理詐騙評分標準：6 分以上、符合詐欺特徵的才標註並踢人；低分的正常網址、網站、真正分享文、工具，不回應也不備註。」
// 對外（群內）發言的總閘：只有「具體詐騙強特徵」才標註（通知）；其他一律不發（只記日誌供稽核）。
// 強特徵：kick-scope 的四類（換群／假群連結或 QR、詐騙群組、假精品、假色情 PDF）＋短網址導向群組邀請／已知詐騙邀請碼＋帶單 LINE@ 假老師＋仿冒官方釣魚。
// 分數：確認的強特徵有效分數拉到至少 6 分（STRONG_MIN_SCORE），不是放寬；沒有強特徵的，規則分數再高也不發。
// 踢人仍只走 kick-scope（範圍、excludeChats、warnOnly、learnOnly、頂層 kickMode 都不變）。
// 純函式，方便測試（test/guard-strong-gate.test.mjs）。
import { kickCategory } from "./kick-scope.mjs";
import { BANDAN_LINE_OA } from "./line-oa-bandan.mjs";
import { FAKE_LOGISTICS_URL, FAKE_LOGISTICS_VERIFY, firstUrl } from "./notify-rules.mjs";
import { KNOWN_SCAM_INVITE } from "./known-scam-invite.mjs";
import { hasLink, LINK_RULES } from "./policy.mjs";
import { MOVE_GROUP_RULE_NAMES, normalizeForRules } from "./rules.mjs";
import { SPLIT_MOVE_NAME } from "./split-move.mjs";
import { STOCK_LURE_NAME } from "./stock-lure.mjs";

export const STRONG_MIN_SCORE = 6;
export const STRONG_BANDAN = "帶單 LINE@ 假老師";
export const STRONG_PHISHING = "仿冒官方釣魚";
export const STRONG_SCAM_SHOP = "一頁式詐騙購物";
// 維護者 11/7：看圖確認的假搬家公告可通知，不改變踢人範圍。
export const STRONG_FAKE_MOVE_IMAGE = "圖片假群組公告（要成員轉移到新群）";
// 維護者 11/5 18:21：短網址展開後落在 LINE 群組／社群邀請 → 強特徵（不再只靠兩層 LLM 判 SCAM）；外觀與換群／假群連結同一類處置。
export const STRONG_SHORT_INVITE = "短網址導向群組邀請";
// 維護者 11/12：只供群內通知，不進 kickCategory。
export const STRONG_SHORT_LINE_OA = "短網址導向 LINE 官方帳號（雙模型詐騙）";
// 維護者 11/13：股票／名人新聞引流＋加賴暗號；只供群內通知／標注，踢人仍只走 kick-scope（stockLureKick）。
export const STRONG_STOCK_LURE = "股票／名人新聞引流＋加賴暗號";
// 維護者 11/12：只擴充通知強特徵，不改 kick-scope 的踢人分類。
export const STRONG_FOREIGN_INVITE = "一般成員貼別群 LINE 邀請";
export const STRONG_REVIEWED_FOREIGN_INVITE = "一般成員貼別群 LINE 邀請（覆核詐騙）";
export const STRONG_SAME_MINUTE = "同一人同一分鐘已有訊息被刪";
// 維護者 11/17 08:34：「只修第一個，冒名加連結或假公告才提醒」。冒用群主／管理員（IMPERSONATION_INVITE、名稱含「冒用「」）
// 加外部邀請／引流連結／QR code 或假群組公告 → 只供群內通知；不進 kickCategory，不影響刪文或踢人。
// 排除群、只學習群、kill switch、真管理員／白名單由 guard.mjs 的 gateSend 以 impersonationNoticeBlock 擋下。
export const STRONG_IMPERSONATION_NOTICE = "冒用群主／管理員＋外部連結或假群組公告（只通知）";
const IMPERSONATION_LURE = /外部邀請|引流連結|QR ?code|假群組公告/i;
/** 三條件都成立才算：verdict＝IMPERSONATION_INVITE、名稱含「冒用「」、名稱含外部邀請／引流連結／QR code 或「假群組公告」。 */
export function impersonationNotice(entry = {}) {
  if (entry.verdict !== "IMPERSONATION_INVITE") return false;
  const names = (entry.names ?? []).map(String);
  return names.some((n) => n.includes("冒用「")) && names.some((n) => !n.includes("冒用「") && IMPERSONATION_LURE.test(n));
}
/** 只通知類冒名強特徵的出站限制：回擋下理由；可以發回 undefined。 */
export function impersonationNoticeBlock({ excluded = false, learnOnly = false, killSwitch = false, protectedSender = false } = {}) {
  if (killSwitch) return "kill-switch";
  if (excluded) return "excluded-chat";
  if (learnOnly) return "learn-only";
  if (protectedSender) return "protected-sender";
  return undefined;
}
// 一頁式詐騙購物：規則分數本身 ≥6（不拉分）、覆核判 SCAM、且有貨到付款或名牌低價（頁面或文字）才算。
const SHOP_STRONG = new Set(["貨到付款", "名牌低價", "頁面：貨到付款", "頁面：名牌低價"]);
// 仿冒官方釣魚：本身就要求「仿冒＋騙資料」的命中名稱；只有多層子網域仿物流網址的，要覆核也判 SCAM。
const PHISHING_NAMES = new Set([FAKE_LOGISTICS_VERIFY, "仿冒交易所網域", "釣魚彈窗連結帳號領額度"]);

/** 回強特徵類別；沒有回 undefined。entry：判定紀錄（names／verdict／review）；content：訊息原文、QR、檔名等（不進日誌）。 */
export function strongFeature(entry = {}, content = {}) {
  const names = entry.names ?? [];
  if (names.includes(STRONG_FOREIGN_INVITE)) return STRONG_FOREIGN_INVITE;
  if (names.includes(STRONG_SAME_MINUTE)) return STRONG_SAME_MINUTE;
  if (entry.foreignInvite === true && entry.review === "SCAM") return STRONG_REVIEWED_FOREIGN_INVITE;
  if (names.includes(STRONG_FAKE_MOVE_IMAGE)) return STRONG_FAKE_MOVE_IMAGE;
  // 維護者 12/24：搬家文（兩個模型都判詐騙）和讀不到的連結／別群邀請拆開貼，湊成一波。只供通知，不進 kickCategory。
  if (names.includes(SPLIT_MOVE_NAME)) return SPLIT_MOVE_NAME;
  const category = kickCategory({
    text: content.text ?? "", fileName: content.fileName, names,
    verdict: entry.verdict === "QR_LINE_INVITE" ? undefined : entry.verdict, review: entry.review,
    qrContent: content.qrContent, fileGroupInvite: content.fileInvite === true,
    inviteExpanded: names.includes("短網址導向群組邀請"), impersonating: entry.impersonating ?? entry.victim ?? names.find((n) => /^冒用「/.test(String(n))),
  });
  if (category) return category;
  // 短網址（含 xxx.pse.is 子網域）展開成群組／社群邀請，或命中已確認詐騙邀請碼 → 強特徵（有效分數拉到 ≥6）。
  if (names.includes(STRONG_SHORT_INVITE) || names.includes(KNOWN_SCAM_INVITE)) return STRONG_SHORT_INVITE;
  if (names.includes(BANDAN_LINE_OA)) return STRONG_BANDAN;
  if (names.some((name) => PHISHING_NAMES.has(name))) return STRONG_PHISHING;
  if (names.includes(FAKE_LOGISTICS_URL) && entry.review === "SCAM") return STRONG_PHISHING;
  if (entry.verdict === "SCAM_SHOP" && entry.review === "SCAM" && Number(entry.score) >= STRONG_MIN_SCORE && (entry.signals ?? []).some((n) => SHOP_STRONG.has(n))) return STRONG_SCAM_SHOP;
  // 維護者 11/13：handleStockLure 的文字強特徵判定（entry.stockLure===true 且帶 STOCK_LURE_NAME），不需要模型覆核。
  if (entry.stockLure === true && names.includes(STOCK_LURE_NAME)) return STRONG_STOCK_LURE;
  // 只供群內通知：短網址導向 LINE 官方帳號且兩層模型都判 SCAM。
  if (entry.shortLineOa === true && entry.verdict === "SCAM" && entry.review === "SCAM") return STRONG_SHORT_LINE_OA;
  // 維護者 11/17 08:34：只通知（放最後，不改既有分類；換群／群組邀請仍走上面的 kickCategory）。
  if (impersonationNotice(entry)) return STRONG_IMPERSONATION_NOTICE;
  return undefined;
}

/** 有效分數：確認的強特徵至少 6 分。 */
export function effectiveScore(entry = {}, feature) {
  const score = Number.isFinite(Number(entry.score)) ? Number(entry.score) : 0;
  return feature ? Math.max(score, STRONG_MIN_SCORE) : score;
}

/** 群內要不要發（通知、處理中、已處置、溫和備註都算）。 */
export function outboundGate(entry = {}, content = {}, { enabled = true } = {}) {
  if (!enabled) return { send: true, reason: "gate-off" };
  const feature = strongFeature(entry, content);
  const score = effectiveScore(entry, feature);
  if (!feature) return { send: false, reason: "no-strong-feature", score };
  if (score < STRONG_MIN_SCORE) return { send: false, reason: "below-6", score, feature };
  return { send: true, feature, score };
}

// 維護者 11/12：僅供 gateSend 的群內通知例外，不是強特徵，也不參與刪文／踢人判定。
// 雙模型指第一層 verdict＋覆核 review；兩層使用同一個備援後端仍算。
export function dualScamNotifyReason(entry = {}, content = {}) {
  if (entry.verdict !== "SCAM" || entry.review !== "SCAM") return undefined;
  const names = entry.names ?? [];
  if (names.includes("已知詐騙網域")) return "dual-scam-domain";
  const staffNickname = names.some((n) => ["暱稱自稱管理員", "暱稱冒稱群管", "暱稱自稱管理員／官方／小幫手"].includes(n));
  if (!(Number(entry.score) >= 6) || !names.includes("假群組公告") || !staffNickname) return undefined;
  const { normal, compact } = normalizeForRules(content.text);
  const linkNames = ["疑似短網址", "子網域短網址", "群組邀請連結", STRONG_SHORT_INVITE, KNOWN_SCAM_INVITE, "LINE 官方帳號連結"];
  if (entry.link === true || hasLink(normal) || hasLink(compact) || firstUrl(normal) || firstUrl(compact) || hasLink(content.qrContent) || content.fileInvite === true || names.some((n) => LINK_RULES.has(n) || linkNames.includes(n))) return undefined;
  return "dual-scam-fake-admin";
}

/**
 * 12/7（維護者「都直接完成，這些本來就應該及時改進」）：一般成員貼搬家文（規則層假群組公告／假群組連結／催促加入新群）、
 * 兩層模型都判 SCAM、規則沒有掛「提醒／詢問詐騙」→ 群內標注例外（不是強特徵，不進 kickCategory，不影響刪踢）。
 * 起因：範例美食館群（只警告）那種換說法的搬家文＋被 Cloudflare 擋住的 is.gd，一般暱稱貼的話原本只在最後發「短網址被擋住，請人工看」；
 * 踢人群同樣情況已經會刪文並講理由（kickGroupDualScam）。呼叫端另查：兩層是不同模型、原始規則分數 ≥6、文字不是提醒口氣。
 * 一定要附連結（網址、短網址、群邀請、QR）：沒附連結的單獨搬家公告照 11/12 的規則不標（一般暱稱只有公告文不算）。
 */
export function dualScamFakeMoveNotify(entry = {}, content = {}) {
  if (entry.verdict !== "SCAM" || entry.review !== "SCAM") return false;
  const names = entry.names ?? [];
  if (!names.some((n) => MOVE_GROUP_RULE_NAMES.has(n)) || names.includes("提醒／詢問詐騙")) return false;
  const { normal, compact } = normalizeForRules(content.text);
  const linkNames = ["短網址", "疑似短網址", "子網域短網址", "群組邀請連結", STRONG_SHORT_INVITE, KNOWN_SCAM_INVITE];
  return Boolean(entry.link === true || hasLink(normal) || hasLink(compact) || firstUrl(normal) || hasLink(content.qrContent) || content.fileInvite === true
    || names.some((n) => LINK_RULES.has(n) || linkNames.includes(n)));
}
