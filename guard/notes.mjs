// 社群記事本（OpenChat note）巡查：記事本貼文不是聊天訊息，不會從訊息流進來，
// 守衛定期（連線、醒來補掃、記事本變動通知、固定間隔）讀最近的記事本，走同一套判斷。
// 這裡只放純函式與已看過清單，方便測試；連線與送通知在 guard.mjs。
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { scrubNotice } from "./notice.mjs";

export const NOTE_DEFAULTS = {
  enabled: true,
  intervalMinutes: 15,
  limit: 20,
  /** 只處理多久以內建立／更新的記事本（較舊的只記錄不通知）。 */
  maxAgeHours: 48,
  /** 11/18 起符合刪文條件就刪（維護者「記事本也要刪文」，Grok Bot 核准）；設定 notes.deleteOnConfirmed=false 可關。 */
  deleteOnConfirmed: true,
  seenFile: "notes-seen.json",
  maxSeen: 2000,
};

/** 一則記事本的版本鍵：同一篇被編輯過（updatedAt 變了）要重新判斷。 */
export const noteKey = (chatId, note) => `${chatId} ${note.postId} ${note.updatedAt ?? note.createdAt}`;

/** 已看過的記事本（只存聊天室 id、貼文 id、時間），檔案 600。baseline：第一次啟用的時間，之前的貼文只記錄不通知。 */
export class NotesSeen {
  constructor(file, { maxSeen = 2000, now = Date.now } = {}) {
    this.file = file;
    this.maxSeen = maxSeen;
    let data = {};
    try { data = JSON.parse(readFileSync(file, "utf8")); } catch { data = {}; }
    this.baseline = Number.isFinite(data.baseline) ? data.baseline : now();
    this.keys = new Map(Object.entries(data.keys ?? {}).filter(([, at]) => Number.isFinite(at)));
    if (!Number.isFinite(data.baseline)) this.save();
  }
  has(key) { return this.keys.has(key); }
  add(key, at = Date.now()) {
    this.keys.set(key, at);
    while (this.keys.size > this.maxSeen) this.keys.delete(this.keys.keys().next().value);
    this.save();
  }
  save() {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ baseline: this.baseline, keys: Object.fromEntries(this.keys) }), { mode: 0o600 });
      renameSync(tmp, this.file);
      chmodSync(this.file, 0o600);
    } catch { /* 存不了只影響重啟後重判 */ }
  }
}

/** 記事本內文給規則與模型用：記事本常用「字 字 字」空格排版，把中日韓字之間的空白拿掉（網址不動）。 */
export function noteText(text) {
  return String(text ?? "")
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, "")
    .replace(/([\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef])[ \t\u3000]+(?=[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef])/g, "$1")
    .replace(/[ \t\u3000]{2,}/g, " ")
    .trim();
}

/**
 * 通知裡引用的去識別化片段：拿掉網址／網域、LINE ID、電話、email、@提及，禁字換掉，最多 maxChars 字。
 * 讓大家認得是哪一篇記事本，但不把詐騙連結或聯絡方式再貼一次。
 */
export function noteSnippet(text, blockedWords, maxChars = 30) {
  let t = noteText(text)
    .replace(/https?:\/\/\S+/gi, "〔連結〕")
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?/gi, "〔連結〕")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "〔email〕")
    .replace(/(line|賴)\s*(id|ＩＤ)?\s*[:：]?\s*@?[\w.-]{3,}/gi, "〔ID〕")
    .replace(/@\S+/g, "")
    .replace(/\+?\d[\d\s-]{7,}\d/g, "〔電話〕")
    .replace(/(〔連結〕\s*)+/g, "〔連結〕")
    .replace(/\s+/g, " ")
    .trim();
  if ([...t].length > maxChars) t = `${[...t].slice(0, maxChars).join("")}…`;
  return scrubNotice(t, blockedWords);
}

/**
 * 記事本的處置（比照訊息，但記事本無法用訊息 id 踢人，所以沒有 kick）：
 * - notify：規則 ≥ notifyScore 且 Meta 判 SCAM；或 Meta 不可用時規則 ≥ strongScore（只通知）。
 * - delete：另外還要 deleteOnConfirmed、管理員群（canDelete）、服務支援（deleteSupported）、地端與 Meta 都判 SCAM、規則 ≥ notifyScore。
 * - protectedAuthor（管理員、受保護成員、本帳號）：一律 none。
 */
export function decideNoteAction({ score, verdict, review, strongScore = 6, notifyScore = 3, protectedAuthor = false, deleteOnConfirmed = false, canDelete = false, deleteSupported = false }) {
  if (protectedAuthor) return "none";
  const metaDown = review === undefined || review === "UNAVAILABLE";
  const confirmed = review === "SCAM" && score >= notifyScore;
  if (confirmed && verdict === "SCAM" && deleteOnConfirmed && canDelete && deleteSupported) return "delete";
  if (confirmed) return "notify";
  if (metaDown && score >= strongScore) return "notify";
  return "none";
}

/**
 * 11/18 維護者「記事本也要刪文」（Grok Bot 核准）：記事本貼文是否符合「刪文」條件。
 * 跟聊天訊息 policy.decideAction 會刪文（或踢人，記事本改成只刪）的條件一致：
 * 地端與 Meta 都判 SCAM，且（規則分數 ≥ strongScore、或有連結、或短網址展開成群組邀請）。永遠只回 true／false。
 */
export function noteDeleteEligible({ score, verdict, review, strongScore = 6, link = false, inviteExpanded = false, inviteParity = false } = {}) {
  if (review === "SCAM" && verdict === "SCAM" && (score >= strongScore || link === true || inviteExpanded === true)) return true;
  return noteInviteParityEligible({ score, verdict, review, strongScore, inviteParity });
}

/**
 * 12/4 記事本刪文比照聊天（23:19 Robin 群記事本：urlvanish 短網址轉別群邀請，第一層 UNSURE、覆核 SCAM，只通知沒刪；
 * 一分鐘後同一人在聊天室貼同一條，同樣 UNSURE＋覆核 SCAM 卻被 handleShortGroupInvite／text-short-invite 刪掉）。
 * 聊天的「別群邀請」刪文路徑（短網址展開成別群邀請、或直貼別群邀請）不看第一層是 SCAM，只看覆核 SCAM；記事本原本要求第一層也 SCAM，所以兩邊分岔。
 * 這裡只補「第一層 UNSURE」那一格，而且比聊天更嚴：覆核要 SCAM、規則分數要 ≥ strongScore（記事本沒有 highRisk9 讀邀請頁的一般群放行，用分數補）、
 * inviteParity 由呼叫端用聊天同一套判斷（textShortInviteDecision／foreignInviteDecision：別群邀請、不是本群、不在白名單前綴、非詢問提醒型、非受保護發文者）算好。
 * 第一層 OK／SKIP／不可用、覆核不是 SCAM、沒有邀請依據一律不符合；只回 true／false，不做任何動作，也不碰踢人。
 */
export function noteInviteParityEligible({ score, verdict, review, strongScore = 6, inviteParity = false } = {}) {
  return Boolean(inviteParity === true && review === "SCAM" && verdict === "UNSURE" && Number.isFinite(score) && score >= strongScore);
}

/** 擋住記事本刪除的第一個原因（依固定順序檢查），沒有擋就回 null。只回原因字串，不做任何動作。 */
export function noteDeleteBlock(flags = {}) {
  const f = flags ?? {};
  if (f.enabled === false) return "disabled";
  if (f.supported === false) return "unsupported";
  if (f.protectedAuthor) return "protected-author";
  if (f.learnOnly) return "learn-only";
  if (f.excluded) return "excluded-chat";
  if (f.warnOnly) return "warn-only";
  if (f.noDelete) return "no-delete-chat";
  if (f.killSwitch) return "kill-switch";
  if (f.deleteMessageOff) return "delete-disabled";
  if (f.dryRun) return "dry-run";
  if (f.notNotifyChat) return "not-notify-chat";
  if (f.old) return "too-old";
  if (f.redPacket) return "red-packet";
  if (f.attempted) return "already-attempted";
  return null;
}

const validPostId = (postId) => postId !== undefined && postId !== null && String(postId) !== "";

/**
 * 同一篇記事本「已經處理過」（嘗試刪除，或在同社群已通知）的記憶體內清單，超過上限丟最舊。
 * key = `${squareKey}:${postId}`；另有 postId 索引：守衛的社群鍵是從頻道名稱推出來的、可能不準，
 * 所以同一個 postId 不論 squareKey 都算同一篇。
 */
export class NoteDeleteLedger {
  constructor(options = {}) {
    const size = typeof options === "number" ? options : options?.maxSize;
    this.maxSize = Number.isFinite(size) && size > 0 ? Math.floor(size) : 2000;
    this.entries = new Map(); // key → { chatId, outcome, postId }
    this.byPost = new Map(); // postId → Set(key)
  }
  get(squareKey, postId) {
    if (!validPostId(postId)) return undefined;
    const id = String(postId);
    let found = this.entries.get(`${squareKey}:${id}`);
    if (!found) {
      const keys = this.byPost.get(id);
      if (keys?.size) found = this.entries.get([...keys].at(-1));
    }
    return found ? { chatId: found.chatId, outcome: found.outcome } : undefined;
  }
  has(squareKey, postId) { return this.get(squareKey, postId) !== undefined; }
  set(squareKey, postId, { chatId, outcome } = {}) {
    if (!validPostId(postId)) return this;
    const id = String(postId);
    const key = `${squareKey}:${id}`;
    this.entries.delete(key); // 更新視為最新
    this.entries.set(key, { chatId, outcome, postId: id });
    let keys = this.byPost.get(id);
    if (!keys) { keys = new Set(); this.byPost.set(id, keys); }
    keys.delete(key);
    keys.add(key);
    while (this.entries.size > this.maxSize) {
      const oldest = this.entries.keys().next().value;
      const gone = this.entries.get(oldest);
      this.entries.delete(oldest);
      const set = this.byPost.get(gone.postId);
      set?.delete(oldest);
      if (set && set.size === 0) this.byPost.delete(gone.postId);
    }
    return this;
  }
}

/** 記事本通知文字（聊天室裡發，不能引用記事本）：片段＋請管理員處理；@ 群主／管理員。 */
export function buildNoteNotice({ snippet, reason = "", authorName, admins = [], deleting = false, deleted = false, needsAdmin = false }, blockedWords) {
  const who = authorName ? `「${authorName}」` : "有人";
  let text = `⚠️ 反詐小幫手（AI代理）：記事本裡${who}的貼文疑似詐騙${reason}：「${snippet}」\n`;
  text += deleted === true ? "已刪除這篇記事本。" : deleting ? "將刪除這篇記事本。" : "本帳號無法處理記事本，請群主／管理員確認後刪除。";
  // 12/25：冒用管理員名字、只貼了記事本的帳號，LINE 沒辦法從記事本踢人。
  if (needsAdmin) text += "\n這個帳號冒用管理員名字，但沒在聊天室說過話，本帳號沒辦法把他移出，請管理員移出。";
  text += "\n社群不會因為「廣告太多」要大家搬到新群，請不要點記事本裡的連結、不要加入陌生群組。";
  const mentions = [];
  if (admins.length > 0) {
    text += "\n";
    for (const [id, admin] of admins) {
      const label = `@${admin.name}`;
      mentions.push({ userId: id, start: text.length, end: text.length + label.length });
      text += `${label} `;
    }
    text += admins.some(([, a]) => a.role === "admin") ? "請群主與管理員留意" : "請管理員留意";
  }
  // 換禁字不能改變 @ 的位置：只在 @ 之前的部分換字（名字已先處理過）。
  const cut = mentions.length ? mentions[0].start : text.length;
  const head = scrubNotice(text.slice(0, cut), blockedWords);
  const shift = head.length - cut;
  return { text: head + text.slice(cut), mentions: mentions.map((m) => ({ ...m, start: m.start + shift, end: m.end + shift })) };
}
