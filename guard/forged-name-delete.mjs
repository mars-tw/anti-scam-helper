// 偽造受保護名／換短網址再貼／假名人 LINE@ 引流：只刪不踢的純函式（不連網、不讀檔）。
// 維護者 11/19 07:35（台北）已取代 07:32 的範圍：「真實管理員或白名單可以發出其餘惡意仿照管理員或是小幫手則處理外部群組連結刪除」。
//   → 只有真實管理員（依 ID）與白名單 ID 可發外部群組連結；其餘人若名稱仿照受保護管理員或「小幫手」（完全同名只是換 ID、或塞入符號／空白／零寬／U+3164），
//     且貼群邀、短網址、QR 群邀 → 只刪不踢。純文字、similar（編輯距離／子字串）不在本規則內。
// 維護者 11/19 07:36（台北）：「還有假名人line@也要刪」。
//   → 冒充名人＋LINE@／官方帳號／@ID 引流：只刪不踢（規則 D）。
import { classifyProtectedName, normalizeGuardName, similarName, protectedFromConfig } from "./enforcement-gate.mjs";
import { ASK_SCAM, SHORTENERS } from "./rules.mjs";
import { GROUP_INVITE, WARNING } from "./kick-scope.mjs";
import { CELEB_NAME } from "./stock-lure.mjs";
import { LINE_OA_SHARE, LINE_OA_URL, hasLineOaForm, isOfficialExchangeLineOa } from "./line-oa-bandan.mjs";

export { classifyProtectedName, normalizeGuardName, similarName };

/** 內建助手名（不寫進 config，也不加入 enforcement gate 的 protectedNames）。 */
export const HELPER_NAMES = ["小幫手", "反詐小幫手"];

// 日誌 names 用的常數名稱（不放真實 ID 或群名）。
export const FORGED_NAME_BAIT_NAME = "偽造受保護名＋群邀／短網址／QR";
export const FORGED_NAME_REPOST_NAME = "偽造名刪後換短網址再貼";
export const FAKE_CELEB_LINE_OA_NAME = "假名人 LINE@／官方帳號引流";

/** 規則 C 預設短窗：30 分鐘。 */
export const FORGED_REPOST_WINDOW_MS = 30 * 60 * 1000;

const hit = (re, s) => {
  if (!re) return false;
  re.lastIndex = 0;
  return re.test(s);
};

const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const clean = (s) => String(s ?? "").normalize("NFKC").replace(ZERO_WIDTH, "");
const compact = (s) => s.replace(/[^\p{L}\p{N}@:+]/gu, "");

// GROUP_INVITE 之外的保底：LINE 群組邀請連結（ti/g、ti/g2）。
const LOCAL_INVITE = /line\.me\/(?:R\/)?ti\/g2?\/[\w-]+/i;
const HOST_RE = /(?<![\w.@-])(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?![\w-])/gi;

function isInvite(s) {
  return hit(GROUP_INVITE, s) || hit(LOCAL_INVITE, s);
}

/**
 * 內容是否為「群組邀請／已知短網址／他群邀請 QR」。
 * hosts：命中的短網址註冊主機（完整網域比對：等於或是其子網域，不做子字串）。
 * 本群自己的邀請 QR 由呼叫端先放行（qrOrigin==="own"），不會走到這裡。
 */
export function forgedNameBait({ text = "", qrContent = "", shorteners = SHORTENERS } = {}) {
  const t = clean(text);
  const q = clean(qrContent);
  const invite = isInvite(t);
  const qrInvite = Boolean(q) && isInvite(q);
  const registered = (Array.isArray(shorteners) ? shorteners : [])
    .map((s) => String(s ?? "").toLowerCase().split("/")[0])
    .filter(Boolean);
  const hosts = [];
  for (const m of t.matchAll(HOST_RE)) {
    const host = m[1].toLowerCase();
    const reg = registered.find((s) => host === s || host.endsWith(`.${s}`));
    if (reg && !hosts.includes(reg)) hosts.push(reg);
  }
  const shortUrl = hosts.length > 0;
  return { invite, shortUrl, qrInvite, hosts, bait: invite || shortUrl || qrInvite };
}

/**
 * 規則 A 判斷：名字是 exact（完全同名、只是換 ID）或 forged（normalizeGuardName 後相等）且內容有餌 → act。
 * 維護者 11/19 07:35 已取代 07:32 規則 B：邀請文不再因完全同名而暫緩。
 * similar／none 一律不動作（維持 protected-name-hold 或既有流程）；無餌（純文字）不動作。
 */
export function forgedNameDecision({ senderName, protectedNames = [], text = "", qrContent = "", shorteners = SHORTENERS } = {}) {
  const cls = classifyProtectedName(senderName, protectedNames);
  const bait = forgedNameBait({ text, qrContent, shorteners });
  if (cls.kind !== "forged" && cls.kind !== "exact") return { act: false, reason: "not-forged", kind: cls.kind, matched: cls.matched, bait };
  if (!bait.bait) return { act: false, reason: "no-bait", kind: cls.kind, matched: cls.matched, bait };
  return { act: true, reason: "forged-name-bait", kind: cls.kind, matched: cls.matched, bait };
}

/**
 * 規則 C：同一 senderId 因規則 A 被刪後，短窗內換「另一家」短網址再貼 → 照刪不踢。
 * 記憶體 Map，上限 max，過期丟掉；now 可注入。只在真正要呼叫 deleteOnly 時 record。
 */
export function makeForgedRepostLedger({ windowMs = FORGED_REPOST_WINDOW_MS, max = 2000, now = () => Date.now() } = {}) {
  const map = new Map();
  const clock = (at) => (Number.isFinite(at) ? at : now());
  const lower = (hosts) => [...new Set((Array.isArray(hosts) ? hosts : []).map((h) => String(h).toLowerCase()).filter(Boolean))];
  function prune(t) {
    for (const [key, value] of map) if (t - value.at > windowMs) map.delete(key);
  }
  function record({ senderId, hosts = [], at } = {}) {
    if (!senderId) return false;
    const t = clock(at);
    const prev = map.get(senderId);
    const set = new Set(prev && t - prev.at <= windowMs ? prev.hosts : []);
    for (const h of lower(hosts)) set.add(h);
    map.delete(senderId);
    map.set(senderId, { at: t, hosts: set });
    if (map.size > max) {
      prune(t);
      while (map.size > max) map.delete(map.keys().next().value);
    }
    return true;
  }
  function due({ senderId, hosts = [], at } = {}) {
    if (!senderId) return false;
    const entry = map.get(senderId);
    if (!entry) return false;
    const t = clock(at);
    if (t - entry.at > windowMs) { map.delete(senderId); return false; }
    const next = lower(hosts);
    if (!next.length) return false; // 本規則只看已知短網址
    if (entry.hosts.size === 0) return true; // 第一則是群邀／QR：視窗內再貼任何短網址都刪
    return next.some((h) => !entry.hosts.has(h)); // 只換同一家不算
  }
  return { record, due, size: () => map.size };
}

// 11/22 Grok Bot 核准的窄版：同群同一人因冒名刪文成功後，視窗內後續帶連結／QR 餌的訊息也可刪（只刪不踢、不加公告）。
export const FORGED_FOLLOWUP_WINDOW_MS = 30 * 60 * 1000;
export const FORGED_NAME_FOLLOWUP_NAME = "偽造名刪後同帳號再貼餌";

/**
 * 以 chatId＋senderId 記住「冒名刪除成功」時間。只在真正刪成功時 record；跨群不共用。
 */
export function makeForgedFollowupLedger({ windowMs = FORGED_FOLLOWUP_WINDOW_MS, max = 2000, now = () => Date.now() } = {}) {
  const map = new Map();
  const clock = (at) => (Number.isFinite(at) ? at : now());
  const keyOf = (chatId, senderId) => `${chatId}\n${senderId}`;
  function prune(t) {
    for (const [key, at] of map) if (t - at > windowMs) map.delete(key);
  }
  function record({ chatId, senderId, at } = {}) {
    if (!chatId || !senderId) return false;
    const t = clock(at);
    const key = keyOf(chatId, senderId);
    map.delete(key);
    map.set(key, t);
    if (map.size > max) {
      prune(t);
      while (map.size > max) map.delete(map.keys().next().value);
    }
    return true;
  }
  function has({ chatId, senderId, at } = {}) {
    if (!chatId || !senderId) return false;
    const key = keyOf(chatId, senderId);
    const prev = map.get(key);
    if (prev === undefined) return false;
    const t = clock(at);
    if (t - prev > windowMs) { map.delete(key); return false; }
    return true;
  }
  return { record, has, size: () => map.size };
}

/**
 * 窄版後續刪文：同群、同一 senderId，視窗內已有冒名刪除成功，且本則有連結／QR 餌。
 * 純文字無餌不動作。不看名字（帳號已由先前成功刪文確認）；呼叫端須先排除真管理員／白名單。
 */
export function forgedNameFollowupDecision({ chatId, senderId, text = "", qrContent = "", shorteners = SHORTENERS, ledger, at } = {}) {
  const bait = forgedNameBait({ text, qrContent, shorteners });
  if (!bait.bait) return { act: false, reason: "no-bait", bait };
  if (!ledger?.has({ chatId, senderId, at })) return { act: false, reason: "no-prior-delete", bait };
  return { act: true, reason: "forged-name-followup", bait };
}

/**
 * 刪文預告（link-delete）要不要發：同分鐘整波、安靜刪、或關卡會暫緩／擋下時都不發。
 * 只決定預告，不改變是否送出 message:delete。
 */
export function shouldAnnounceDeletePreNotice({ sameMinuteWave = false, quiet = false, wouldHold = false } = {}) {
  return !sameMinuteWave && !quiet && !wouldHold;
}

// ---- 規則 D：假名人＋LINE@／官方帳號／@ID 引流 ----

// 與 stock-lure 的 LINE_AT_ID／LINE_AT 同形（壓縮版比對）。
const LINE_AT_ID = /(?:加|\+|id:|line:?|賴:?)@[a-z0-9]{3,}/i;
const LINE_AT = /line@/i;
const ADD_VERB = /加|掃|關注|私訊|點擊|點選|聯繫|聯絡|諮詢|入群|進群/;

const CELEB_SRC = CELEB_NAME.source;
const SELF_CLAIM = new RegExp(`(?:我是|我就是|本人是).{0,3}?(?:${CELEB_SRC})(?!車主|粉絲|股東|用戶|使用者|員工|投資人)`, "i");
const THIS_IS = new RegExp(`這是(?:${CELEB_SRC})(?!車主|粉絲|股東|用戶|使用者|員工|投資人)`, "i");
const CELEB_HOOK = new RegExp(`(?:${CELEB_SRC}).{0,6}?(?:本人|親筆|官方帳號|助理|團隊要你加|團隊)`, "i");

function lineOaLure(text, qrContent) {
  const t = clean(text);
  const q = clean(qrContent);
  if (hasLineOaForm(t, q ? { qrContent: q } : {})) return true;
  if (hit(LINE_OA_URL, t)) return true;
  const c = compact(t);
  if (hit(LINE_AT_ID, c) || hit(LINE_AT, c)) return true;
  // 單純「官方帳號」字樣要同時有加入／掃描之類的引流動詞，避免只是提到。
  return hit(LINE_OA_SHARE, t) && hit(ADD_VERB, t);
}

/**
 * 冒充名人（保守）＋加 LINE@／官方帳號／@ID 引流，兩者缺一不可。
 * verdict／review 由呼叫端傳入；純函式不呼叫模型。
 */
export function fakeCelebLineOaDecision({ senderName, text = "", qrContent = "", verdict, review, protectedSender = false } = {}) {
  if (protectedSender === true) return { act: false, reason: "protected-sender" };
  const t = clean(text);
  if (hit(WARNING, t) || hit(ASK_SCAM, t)) return { act: false, reason: "warning-or-ask" };
  if (isOfficialExchangeLineOa(t, { qrContent: qrContent || undefined })) return { act: false, reason: "official-exchange-oa" };
  if (!lineOaLure(text, qrContent)) return { act: false, reason: "no-line-oa" };
  const nameNorm = normalizeGuardName(senderName);
  const textNorm = normalizeGuardName(t);
  if (nameNorm && hit(CELEB_NAME, nameNorm)) return { act: true, reason: "celeb-name" };
  if (hit(SELF_CLAIM, textNorm) || hit(THIS_IS, textNorm) || hit(CELEB_HOOK, textNorm)) return { act: true, reason: "celeb-self-claim" };
  const v = String(verdict ?? review ?? "").toUpperCase();
  if (/^IMPERSONATION/.test(v) && ((nameNorm && hit(CELEB_NAME, nameNorm)) || hit(CELEB_NAME, textNorm))) return { act: true, reason: "model-impersonation" };
  return { act: false, reason: "no-celeb-impersonation" };
}

/** 與 enforcement gate 相同的受保護名稱／ID（不加入一般群管學到的名字）。 */
export function protectedNamesOf(config = {}) {
  return protectedFromConfig(config).names;
}
export function protectedIdsOf(config = {}) {
  return protectedFromConfig(config).ids;
}

/** 仿冒偵測用名單：受保護名稱＋內建小幫手名（去重）。 */
export function impersonationNamesOf(config = {}) {
  return [...new Set([...protectedNamesOf(config), ...HELPER_NAMES])];
}
