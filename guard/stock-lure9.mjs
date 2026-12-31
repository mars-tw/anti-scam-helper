// 士軒 11/26 09:09（Grok Bot 轉述）：「股票推薦的 @老師  官方LINE /假新群連結 二群連結 換群連結  /免費帶單 投資連結  一律9分踢出刪文  分段貼只要符合條件 直接刪文踢掉」
// 士軒 11/26 09:11：「官方LINE @ 那種 只要一天內該用戶上下文符合或偵測過屬於股票推薦 新群 就視為詐騙直接踢掉 然後刪文」
// 士軒 11/26 09:12（只通知群）：「我沒有權限 可以直接標註9.9分 AI辨識這是詐騙連結 然後@管理員」
// 純函式＋純記憶體狀態：不呼叫模型、不碰網路、不寫檔。處置（踢／刪／9.9 標注）由 guard.mjs 的 handleStockLure9 負責。
// 保守解讀：
//  - 官方 LINE、投資連結、新群／二群／換群、@老師 都要跟股票／投資語境同時成立（同一則或分段窗內）才算；單獨貼官方 LINE 或群連結不算。
//  - 「加賴／加我 LINE」這種個人聯絡方式不算官方 LINE（維持 10/26 23:07 加好友不列詐騙；股票＋加賴＋暗號仍由既有 stock-lure 處理）。
//  - 一般聊股票（沒有官方 LINE、@ID、群連結／新群、帶單、可疑投資連結）不算。
//  - 防詐提醒／詢問口氣（WARNING、ASK_SCAM，或整則含「詐騙／被騙／反詐／165／是假的／別信／提醒大家」等字）整則不記特徵、不觸發。
//  - 群內 @成員（LINE MENTION 範圍）先挖掉再判斷，不會被當成 @ID。
import { ASK_SCAM } from "./rules.mjs";
import { GROUP_INVITE, WARNING } from "./kick-scope.mjs";
import { OFFICIAL_EXCHANGE_LINE_OA, isExchangeOfficialCopyTrade, isOfficialExchangeLineOa } from "./line-oa-bandan.mjs";
import { stockLureNormalize } from "./stock-lure.mjs";

export const STOCK_LURE9_NAME = "股票引流（一律 9 分）";
export const STOCK_LURE9_SCORE = 9;
export const STOCK_LURE9_NOTICE_SCORE = "9.9";
export const LURE9_SEGMENT_MINUTES = 10;   // 一般分段貼合併窗（預設 10 分鐘，config 可調，上限 30）
export const LURE9_LINE_AT_HOURS = 24;     // 官方 LINE @ID ↔ 股票推薦／拉新群 合併窗（預設 24 小時，上限 24）

const hit = (re, s) => { re.lastIndex = 0; return re.test(s); };
const OFFICIAL_IDS = new Set(OFFICIAL_EXCHANGE_LINE_OA.flatMap((e) => e.ids.map((id) => id.toLowerCase())));

// 股票／投資語境（壓縮版比對）。「股」排除 屁股／股份／股東／股長。
// 12/14（士軒「沒有踢人」）：礦工群 lure01 那種整則不寫「股」字的盤勢引流文（「週一早盤…怎麼操作…進社團一起交流…跟著社團一起研究盤勢、分享操作方向，
// 連續五天都有不錯的收穫」）補盤勢用語。只算語境：單獨聊盤勢不會觸發，要再有推薦＋拉群／官方 LINE 才成立（同下方 meetsSingle）。
const CTX_STRONG = /(?<!屁)股(?!份|東|長)|漲停|跌停|ETF|大盤|當沖|操盤|籌碼|投顧|帶單|喊單|明牌|報牌|投資|理財|獲利|早盤|午盤|尾盤|盤前|盤中|盤後|盤勢|操作方向|進出場|買賣點/i;
// 弱語境：單獨一個不算，兩個不同的弱字才算語境。
const CTX_WEAK = [/老師/, /免費領/, /漲(?!價)/, /跟單/]; // 跟單：交易所有正規跟單功能，單獨不算語境
// 股票推薦（24 小時規則用）：語境成立＋推薦／報牌類用語。只說「台積電漲停」不算推薦。
// 12/14：假見證「跟著社團／老師…操作／研究」「連續五天…收穫」與「分享操作方向」等同報牌（一樣要先有語境）。
const RECOMMEND = /推薦|老師|飆股|妖股|明牌|報牌|喊單|選股|帶單|跟單|免費領|名單|潛力股|強勢股|翻倍|穩賺|保證獲利|代碼|標的|跟著(?:社團|老師|團隊|我們|大家|群組|群|社群|導師|分析師).{0,12}?(?:操作|研究|進場|布局|佈局|買進|賣出|做單|下單|跟進)|連續(?:[一二兩三四五六七八九十]|\d{1,2})(?:天|日|週|周|個交易日).{0,10}?(?:收穫|獲利|賺|紅|勝|漲)|(?:分享|提供|公布|公佈|給)(?:操作方向|操作建議|進出場|買賣點)/;
// 官方 LINE（不含個人「加賴／加我 LINE」）。
const OFFICIAL_LINE_WORD = /官方line|line官方|官方帳號|官方賴|line@|賴@|加入官方/i;
// 官方帳號連結：lin.ee、line.me/R/ti/p/@…（含 %40）、page.line.me。
const LINE_OA_LINK = /lin\.ee\/[A-Za-z0-9_-]+|line\.me\/(?:R\/)?ti\/p\/(?:@|%40)[A-Za-z0-9._~-]+|page\.line\.me\/@?[A-Za-z0-9._-]+/i; // line.me/ti/p/〈非 @〉是個人加好友連結，不算
// @ID 候選：@ 後 3～20 個英數（前面不能緊貼英數，排除 email）。是不是 ID 另看「含數字」或前面 8 字內有 加／+／line／賴／id／官方／帳號／搜尋。
const AT_TOKEN = /(?<![A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9._-]{2,19})/g;
const AT_PREFIX = /加|\+|line|賴|id|官方|帳號|搜尋|搜/i;
const TEACHER_AT = /@老師/;
// 拉群：寬版（要有股票語境）。窄版（24 小時規則不需語境）只收假新群／二群／換群類用語。
// 12/14：「進社團一起交流」「加入我們的社團」也算拉群（寬版只跟「推薦」一起才成立，單獨提社團不觸發）。
const GROUP_MOVE_WIDE = /新群|二群|2群|換群|搬群|移群|分群|備用群|轉群|群已滿|新社群|進群|加群|入群|拉群|群連結|社群連結|群組連結|(?:進|加入|來|入)(?:我們的?)?社團|社團連結/;
const GROUP_MOVE_NARROW = /新群|二群|2群|換群|搬群|移群|備用群|轉群|新社群|群已滿/;
// 免費帶單類（本身就是股票／投資語境）。
const BANDAN = /免費(?:帶單|跟單|帶操|帶飛|報牌|報明牌|領股|領飆股)|帶單老師|跟單老師|帶單群|帶單室/;
// 投資連結：語境＋（已知詐騙網域，或「非白名單、非短網址、非 LINE」的連結＋引流動作字）。
// 短網址與 LINE 連結不在這裡判（短網址由既有展開流程處理；LINE 官方帳號／群邀請另有 @ID、拉群判斷）。
const LINK_LURE_VERB = /免費領|領取|點擊|點我|點連結|報名|註冊|開戶|入金/;
// 暱稱：加@ID／加賴／加 line ＋ 免費領 ＋ 股／漲（提案 2）。
// 提醒／討論詐騙口氣的補充判斷（WARNING 有 10 字距離限制）：整則出現詐騙相關字就當提醒，不觸發（寧可漏、不誤踢）。
const WARN_EXTRA = /詐騙|詐團|騙局|騙子|被騙|反詐|165|是假的|都是假|別信|不要信|勿信|提醒大家/;
const NICK_CONTACT = /(?:加|\+)(?:@[a-z0-9._-]{3,}|賴|line)/i;

/** 把 LINE MENTION 範圍（UTF-16 start/end）換成空白；只是 @成員名字，不能當 @ID。 */
export function stripMentions(text = "", mentions = []) {
  let s = String(text ?? "");
  if (!Array.isArray(mentions) || !mentions.length) return s;
  for (const m of [...mentions].sort((a, b) => Number(b?.start) - Number(a?.start))) {
    const start = Number(m?.start), end = Number(m?.end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > s.length) continue;
    s = `${s.slice(0, start)}${" ".repeat(end - start)}${s.slice(end)}`;
  }
  return s;
}

/** 文字裡有沒有官方 LINE @ID（lin.ee、line.me/R/ti/p/@、＠／@ID）。不含 mention、email、查證過的交易所官方帳號。 */
export function hasLineAtId(text = "") {
  const { t } = stockLureNormalize(text);
  if (hit(LINE_OA_LINK, t) && !isOfficialExchangeLineOa(t)) return true;
  for (const m of t.matchAll(AT_TOKEN)) {
    const id = m[1].replace(/[._-]+$/, "");
    if (id.length < 3 || OFFICIAL_IDS.has(id.toLowerCase())) continue;
    const before = t.slice(Math.max(0, m.index - 8), m.index).replace(/\s+/g, "");
    if (/\d/.test(id) || AT_PREFIX.test(before)) return true;
  }
  return false;
}

/** 暱稱本身就是股票引流（加@ID／加賴＋免費領＋股／漲）。 */
export function lureNickname(senderName = "") {
  const { c } = stockLureNormalize(senderName);
  return hit(NICK_CONTACT, c) && c.includes("免費領") && /股|漲/.test(c);
}

/**
 * 單則訊息的特徵。warning（提醒／詢問口氣）時回 { warning: true }，其他全 false。
 * @param {string} text 原文
 * @param {{ senderName?: string, mentions?: Array<{start:number,end:number}>, nonBenignLink?: boolean, scamDomain?: boolean }} opts
 *   nonBenignLink：去掉白名單、短網址、LINE 網域後還有連結；scamDomain：命中 config.scamDomains（已知詐騙網域）。
 */
export function lure9Features(text = "", { senderName = "", mentions = [], nonBenignLink = false, scamDomain = false } = {}) {
  const raw = stripMentions(text, mentions);
  const { t, c, light } = stockLureNormalize(raw);
  const warning = hit(WARNING, t) || hit(WARNING, light) || hit(ASK_SCAM, t) || hit(ASK_SCAM, light) || hit(WARN_EXTRA, c);
  const nick = lureNickname(senderName);
  if (warning) return { warning: true, nick, ctx: false, recommend: false, lineOa: false, atId: false, teacherAt: false, groupMove: false, newGroup: false, inviteGroup: false, bandan: false, investLink: false };
  // 交易所官方跟單教學（line-oa-bandan 既有判斷）：不算股票引流語境。
  const exchangeCopy = isExchangeOfficialCopyTrade(t);
  const bandan = !exchangeCopy && hit(BANDAN, c);
  const weak = CTX_WEAK.filter((re) => hit(re, c)).length;
  const ctx = !exchangeCopy && (bandan || hit(CTX_STRONG, c) || weak >= 2);
  const atId = hasLineAtId(raw);
  const official = isOfficialExchangeLineOa(t);
  const lineOa = atId || (!official && hit(OFFICIAL_LINE_WORD, c));
  const teacherAt = hit(TEACHER_AT, c);
  const inviteLink = hit(GROUP_INVITE, t) || hit(GROUP_INVITE, light);
  const groupMove = inviteLink || hit(GROUP_MOVE_WIDE, c);
  const newGroup = hit(GROUP_MOVE_NARROW, c);
  const inviteGroup = inviteLink;
  const recommend = ctx && hit(RECOMMEND, c);
  const investLink = Boolean(ctx && (scamDomain || (nonBenignLink && hit(LINK_LURE_VERB, c))));
  return { warning: false, nick, ctx, recommend, lineOa, atId, teacherAt, groupMove, newGroup, inviteGroup, bandan, investLink };
}

const ACTION_KEYS = ["lineOa", "atId", "teacherAt", "groupMove", "newGroup", "inviteGroup", "bandan", "investLink"];
const UNION_KEYS = ["ctx", "recommend", ...ACTION_KEYS];
const any = (f) => Boolean(f && (f.ctx || f.nick || ACTION_KEYS.some((k) => f[k]) || f.recommend || f.detected));
// 成立條件（單則或分段聯集都用這個）：
//  (a) 免費帶單類；
//  (b) 股票「推薦」＋（官方 LINE／@ID／@老師／拉群（含進群、群連結）／投資連結）；
//  (c) 股票語境＋（假新群／二群／換群用語、投資連結）。群組邀請連結本身不算（本群自己的邀請由既有流程判斷）。
// 只有語境（例如「台股今天大漲」）＋官方 LINE／@ID／進群 不算（店家、記帳 App、一般社群）。
const meetsSingle = (f) => Boolean(f.bandan
  || (f.recommend && (f.lineOa || f.atId || f.teacherAt || f.groupMove || f.investLink))
  || (f.ctx && (f.newGroup || f.investLink)));
/** 11/26 超高分類別（high-risk9）重用：單則特徵是否成立「股票推薦群」類（同 meetsSingle，只讀）。 */
export const lure9MeetsSingle = (f) => Boolean(f && !f.warning && meetsSingle(f));
const ctx24 = (f) => Boolean(f.recommend || f.newGroup || f.detected);

/** 窗長（毫秒）：segmentMinutes（預設 10，上限 30）、lineAtHours（預設 24，上限 24）。 */
export function lure9Windows(cfg = {}) {
  const m = Number(cfg?.segmentMinutes);
  const h = Number(cfg?.lineAtHours);
  return {
    segmentMs: (Number.isFinite(m) && m > 0 ? Math.min(m, 30) : LURE9_SEGMENT_MINUTES) * 60_000,
    lineAtMs: (Number.isFinite(h) && h > 0 ? Math.min(h, 24) : LURE9_LINE_AT_HOURS) * 3_600_000,
  };
}

/**
 * 同群同帳號的近期特徵（只存記憶體、重啟清空；不存原文，只存 messageId、時間、布林特徵）。
 * 每個 key 最多 perKey 則、總共最多 maxKeys 個 key，淘汰最舊。
 */
export class Lure9State {
  constructor({ maxKeys = 5000, perKey = 60, lineAtMs = LURE9_LINE_AT_HOURS * 3_600_000 } = {}) {
    this.maxKeys = maxKeys; this.perKey = perKey; this.keepMs = lineAtMs; this.map = new Map();
  }
  key(chatId, senderId) { return `${chatId} ${senderId}`; }
  list(chatId, senderId, now) {
    const k = this.key(chatId, senderId);
    const arr = (this.map.get(k) ?? []).filter((e) => now - e.at <= this.keepMs && e.at - now <= 60_000);
    if (arr.length) this.map.set(k, arr); else this.map.delete(k);
    return arr;
  }
  push(chatId, senderId, entry) {
    const k = this.key(chatId, senderId);
    const arr = (this.map.get(k) ?? []).filter((e) => e.messageId !== entry.messageId);
    arr.push(entry);
    while (arr.length > this.perKey) arr.shift();
    this.map.delete(k); this.map.set(k, arr);
    while (this.map.size > this.maxKeys) this.map.delete(this.map.keys().next().value);
  }
  /** 既有 stock-lure 或本規則已判定過：之後 24 小時內再貼官方 LINE @ID 也算。 */
  markDetected(chatId, senderId, messageId, at = Date.now()) {
    if (!chatId || !senderId || !messageId) return;
    const arr = this.map.get(this.key(chatId, senderId)) ?? [];
    const found = arr.find((e) => e.messageId === messageId);
    if (found) { found.f = { ...found.f, detected: true }; return; }
    this.push(chatId, senderId, { messageId, at, f: { detected: true } });
  }
  /**
   * 記下這則並判斷。回 { hit, rule, parts }：rule ∈ nickname｜single｜segment｜line-at-24h；parts 是要刪的 messageId（含這則）。
   * 這則沒有任何特徵時不記錄、不觸發。
   */
  observe(chatId, senderId, { messageId, at = Date.now(), f }, { segmentMs = LURE9_SEGMENT_MINUTES * 60_000, lineAtMs = this.keepMs } = {}) {
    if (!chatId || !senderId || !messageId || !f || f.warning) return { hit: false };
    if (!any(f)) return { hit: false };
    const prior = this.list(chatId, senderId, at).filter((e) => e.messageId !== messageId);
    this.push(chatId, senderId, { messageId, at, f });
    if (f.nick) return { hit: true, rule: "nickname", parts: [messageId] };
    if (meetsSingle(f)) return { hit: true, rule: "single", parts: [messageId] };
    // 分段貼：窗內（含這則）特徵聯集，語境＋引流動作。
    const seg = prior.filter((e) => at - e.at <= segmentMs && at >= e.at);
    if (seg.length) {
      const u = {};
      for (const e of [...seg, { f }]) for (const k of UNION_KEYS) if (e.f?.[k]) u[k] = true;
      if (meetsSingle(u)) return { hit: true, rule: "segment", parts: [...seg.filter((e) => any(e.f)).map((e) => e.messageId), messageId] };
    }
    // 24 小時：官方 LINE @ID ↔ 股票推薦／拉新群／曾判定（順序不拘）。
    const day = prior.filter((e) => at - e.at <= lineAtMs && at >= e.at);
    if (f.atId) {
      const ctxParts = day.filter((e) => ctx24(e.f));
      if (ctxParts.length || ctx24(f)) return { hit: true, rule: "line-at-24h", parts: [...ctxParts.map((e) => e.messageId), messageId] };
    }
    if (ctx24(f)) {
      const atParts = day.filter((e) => e.f?.atId);
      if (atParts.length) return { hit: true, rule: "line-at-24h", parts: [...atParts.map((e) => e.messageId), ...day.filter((e) => ctx24(e.f)).map((e) => e.messageId), messageId] };
    }
    return { hit: false };
  }
  size() { return this.map.size; }
}
