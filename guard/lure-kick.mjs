// 士軒 11/14 11:45–11:50：看圖引流／QR 判詐騙 → 刪文踢人，同人只標注一次、其餘同人留言靜默刪。
// 純函式／純狀態模組，無副作用；受保護者、learnOnly、excludeChats、權限與踢人閘由 guard.mjs 的 handleLureKick 處理。
// 看圖三類：算力租賃投資引流、曬當沖獲利跟單引流（可 SCAM_WEAK）、一般看圖引流（只 SCAM、只刪不踢）。
// 單獨的 LINE 截圖不算引流、單獨「短線」不算當沖、否定句段去掉、交易所跟單功能介面不算。

export const VISION_HASHRATE_LURE = "看圖：算力租賃投資引流（刪文踢人）";
export const VISION_DAYTRADE_LURE = "看圖：曬當沖獲利跟單引流（刪文踢人）";
export const VISION_GENERAL_LURE = "看圖：引流（雙模型）";

const LABELS = { hashrate: VISION_HASHRATE_LURE, daytrade: VISION_DAYTRADE_LURE, general: VISION_GENERAL_LURE };

const DENIAL = /(?:未見|未發現|未出現|未包含|並未|沒有|沒看到|無任何|無|不含|並非|不是|非(?!常))[^，。；,.;！!？?]{0,40}/g;
const COPY_FEATURE = /跟單 *(?:功能|介面|設定|頁面|專區|按鈕|選項)/g;

const LINE_LURE = /加 *(?:我 *)?(?:的 *)?(?:LINE|賴|好友)|加入 *LINE|LINE *(?:ID|@|討論群|社群)|@ *ID/i;

const HASHRATE_TOPIC = /算力 *(?:租賃|租用|出租|租借|理財|投資|託管|合約)|(?:雲|云) *算力 *(?:投資|理財|租賃|租用|出租|收益|挖礦)|礦機 *託管|雲 *挖礦/;
const HASHRATE_SIGNAL = new RegExp(`加入.{0,12}群|入群|討論群|${LINE_LURE.source}|賴 *[:：]|私訊|聯繫|聯絡|帶你|跟單|帶單|掃碼|QR|短網址|(?<!新聞|文章|報導)(?:網址|連結)`, "i");

const DAYTRADE_TOPIC = /當沖|当沖|當日沖銷|隔日沖/;
const SHORTLINE = /短線/;
const SHORTLINE_CO = /飆股|帶單|跟單群|老師/;
const DAYTRADE_INVITE = new RegExp(`加入.{0,10}群|入群|邀請.{0,8}群|(?:當沖|短線|跟單|帶單|飆股|股票|操盤)群(?!組?(?:聊天|對話))|跟單|帶單|新手可跟|老師帶|${LINE_LURE.source}|私訊`, "i");
const DAYTRADE_PROFIT = /獲利|[晒曬]|損益|賺|萬|%|收益|盈利|報酬/;

// 一般看圖引流：明確引流訊號（去否定句段後）。
const GENERAL_SIGNAL = /加群|入群|加入[^，。；,.;]{0,8}群|群組連結|加群連結|加\s*(?:LINE|line|Line)|加賴|加好友|LINE\s*ID|私訊|保證獲利|穩賺|帶單|跟單|明牌/i;
const GENERAL_BENIGN = /官方公告|系統公告|維護公告|上幣公告|官方活動|官方群組|活動(?:宣傳|海報|公告|辦法)|抽獎|促銷|特價|折扣|優惠券|週年慶|門市|店家|商家|菜單|營業時間|防詐|宣導|警示|小心詐騙|模型|用量/;

/** 11/26 high-risk9 重用：看圖理由去否定句段、去跟單功能字。 */
export function visionReasonPrepared(reason) { return prepared(reason); }
function prepared(reason) {
  return String(reason ?? "").normalize("NFKC").replace(DENIAL, " ").replace(COPY_FEATURE, " ");
}

function daytradeTopic(r) {
  return DAYTRADE_TOPIC.test(r) || (SHORTLINE.test(r) && SHORTLINE_CO.test(r));
}

/** 算力／當沖主題；不成立回 undefined。 */
export function visionLureTopic(reason) {
  const r = prepared(reason);
  if (!r.trim()) return undefined;
  if (HASHRATE_TOPIC.test(r) && HASHRATE_SIGNAL.test(r)) return "hashrate";
  if (daytradeTopic(r) && DAYTRADE_INVITE.test(r) && DAYTRADE_PROFIT.test(r)) return "daytrade";
  return undefined;
}

/** 一般看圖引流訊號（不含主題類）。 */
export function generalLureSignal(reason) {
  const r = prepared(reason);
  if (!r.trim() || GENERAL_BENIGN.test(r)) return false;
  return GENERAL_SIGNAL.test(r);
}

/** 第一層判定＋理由 → "hashrate"｜"daytrade"｜"general"｜undefined（尚未看覆核）。verdict 不帶 VISION_ 前綴。 */
export function visionLureKind({ verdict, reason } = {}) {
  if (verdict !== "SCAM" && verdict !== "SCAM_WEAK") return undefined;
  const topic = visionLureTopic(reason);
  if (topic) return topic;
  if (verdict === "SCAM" && generalLureSignal(reason)) return "general";
  return undefined;
}

/** 完整判定：review 為看圖覆核結果，必須 SCAM。general 類只刪不踢（noKick）。 */
export function visionLureDecision({ verdict, reason, review } = {}) {
  const topic = visionLureKind({ verdict, reason });
  if (!topic) return { lure: false, reason: "no-lure-topic" };
  if (review !== "SCAM") return { lure: false, topic, reason: "review-not-scam" };
  return { lure: true, label: LABELS[topic], topic, noKick: topic === "general", reason: "dual-model-lure" };
}

const GATE_KINDS = new Set(["suspect", "link-delete", "done-deleted", "done-removed", "failed", "link-delete-failed"]);
const LABEL_SET = new Set([VISION_HASHRATE_LURE, VISION_DAYTRADE_LURE, VISION_GENERAL_LURE]);

/** gateSend 的窄例外；excludeChats／kill switch 由呼叫端擋。 */
export function lureGateAllows(entry, kind) {
  if (!GATE_KINDS.has(kind) || entry?.lureKickRule !== true || entry.review !== "SCAM") return false;
  return Array.isArray(entry.names) && entry.names.some((n) => LABEL_SET.has(n));
}

/** config.lureKick.followupMinutes：只接受正數，預設 30，上限 180；回毫秒。 */
export function lureWindowMs(cfg) {
  const m = Number(cfg?.followupMinutes);
  return (Number.isFinite(m) && m > 0 ? Math.min(m, 180) : 30) * 60_000;
}

/** 同群同人狀態：視窗內後續留言一律靜默刪；上限 5000 筆，淘汰最舊。 */
export class LureSenderState {
  constructor({ now = Date.now, max = 5000, defaultMs = 30 * 60_000 } = {}) {
    this.now = now;
    this.max = max;
    this.defaultMs = defaultMs;
    this.map = new Map();
  }
  key(chatId, senderId) { return `${chatId} ${senderId}`; }
  mark(chatId, senderId, { anchorMessageId, tag, until } = {}) {
    if (!chatId || !senderId) return;
    const k = this.key(chatId, senderId);
    const prev = this.map.get(k);
    this.map.delete(k);
    this.map.set(k, { anchorMessageId, tag, until: Number.isFinite(until) ? until : this.now() + this.defaultMs, noticeSent: prev?.noticeSent === true });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  active(chatId, senderId) {
    const k = this.key(chatId, senderId);
    const s = this.map.get(k);
    if (!s) return undefined;
    if (s.until <= this.now()) { this.map.delete(k); return undefined; }
    return s;
  }
  noticeSent(chatId, senderId) { return this.map.get(this.key(chatId, senderId))?.noticeSent === true; }
  markNoticeSent(chatId, senderId) {
    const s = this.map.get(this.key(chatId, senderId));
    if (s) s.noticeSent = true;
  }
}

// 士軒 11/27 10:13 本人點選（卡 t1418s5555）：「判成引流之後要怎麼刪？一般引流不連刪，確定詐騙才連刪 30 分鐘」。
// 看圖「一般引流」（lureNoKick）只刪那一則：不開 30 分鐘同人靜默刪名單、不往前連刪 10 分鐘內舊文。
// 算力租賃／當沖跟單、QR 邀請、high-risk9 確定類別等「確定詐騙」照舊連刪。config.lureKick.generalChainDelete:true 可恢復舊行為。
export function lureChainDeleteAllowed(flagged, cfg) {
  if (flagged?.lureNoKick !== true) return true;
  return cfg?.generalChainDelete === true;
}

// 士軒 11/27 10:14 原話：「AI 工作流茶會的報名截圖，上面有『報名後加入 LINE 群組』的按鈕　這是群組發起的活動」。
// 只在該群（Robin AI 週報群）；看圖理由有茶會／Portaly／報名／工作流特徵，且沒有任何強引流或詐騙訊號 → 放行：不刪、不通知、不開連刪。
// Grok Bot 2026-11-29 10:43：真實群 ID 不放 git，Robin 群改由主機 config lureKick.eventAllowChats 指定；程式內建名單為空（沒設就不放行，較保守）。
export const EVENT_ALLOW_CHATS = Object.freeze([]);
const EVENT_FEATURE = /茶會|portaly|報名|工作流/i;
const EVENT_STRONG_CUE = /保證獲利|穩賺|帶單|跟單|明牌|算力|礦機|挖礦|當沖|飆股|投資|入金|充值|儲值|USDT|空投|紅包|老師|私訊|加好友|加賴|加\s*LINE|LINE\s*ID|@\s*ID|QR|掃碼|短網址|返利|回饋金/i;
export function visionEventAllow({ chatId, reason, extraChats } = {}) {
  const chats = [...EVENT_ALLOW_CHATS, ...(Array.isArray(extraChats) ? extraChats : [])];
  if (!chatId || !chats.includes(chatId)) return false;
  const r = String(reason ?? "").normalize("NFKC");
  if (!r.trim()) return false;
  return EVENT_FEATURE.test(r) && !EVENT_STRONG_CUE.test(r);
}
