// 維護者 12/14：「相同的群組子群如果有相同的就不再額外進行標註回應，只需要發布一次踢人回應就可以了，避免連續發文造成我的帳號連續回應被鎖」
//            「同一人連續張貼的詐騙，直接踢掉 只需進行一次提醒 不要連續貼，沒有管理員權限的需要標注管理員一次 不要連續發文」
// 同一個人在視窗內（預設 60 分鐘）守衛最多發：一則一般通知（疑似、QR、只警告、無法刪除、9.9 分、整波已刪…）＋一則踢人結果（已移出）。
// 踢過（含 9 分靜默踢）之後，視窗內這個人什麼通知都不再發。刪文、踢人、判斷本身不受影響，這裡只決定「要不要再發一則」。
// 「同一個人」：社群（OpenChat）的成員 ID 是 p 開頭，同一個社群的主群、子群共用同一個 ID（不同社群一定不同），
// 所以社群成員只用成員 ID 當鍵＝同社群所有子群合計一次；一般群組（u 開頭等）各群通用同一個 ID，鍵用「群＋人」。
// 純記憶體＋存檔（暫存檔＋rename、600；重啟讀回，避免重啟後補掃又發一次）。只存鍵、時間、通知種類與 messageId，不存原文。
// 12/14 第三則（維護者「如果沒有權限 那就一定要@管理員 +詐騙者」）：先前那則是不 @ 管理員的一般通知（能踢人的群），
// 這次是「沒權限／踢不掉、要管理員處理」的通知 → 再准一則（只准一次，記 noPerm），管理員才至少被 @ 一次。
import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

/** 踢人結果類通知：視窗內另外准一則（就算先前已發過一般通知）。 */
export const KICK_RESULT_KINDS = new Set(["done-removed", "high-risk-99-removed"]);
/** 讀回存檔最多回溯這麼久（視窗上限 24 小時）。 */
export const PERSON_NOTICE_MAX_MS = 24 * 3_600_000;
const str = (v) => typeof v === "string" && v.length > 0 && v.length <= 200;
const num = (v) => v === null || (Number.isFinite(v) && v > 0);

/** 視窗毫秒：notify.personOnceMinutes（預設 60，上限 1440）；設 0 關閉（回 0）。 */
export function personNoticeWindowMs(notifyCfg = {}) {
  const raw = notifyCfg?.personOnceMinutes;
  if (raw === undefined || raw === null) return 60 * 60_000;
  const m = Number(raw);
  if (!Number.isFinite(m) || m < 0) return 60 * 60_000;
  return Math.min(m, 1440) * 60_000;
}

/** 同一個人的鍵：社群成員（p 開頭）只用成員 ID；其他用「群＋人」。沒有發言者就不管（回 undefined）。 */
export function personNoticeKey(chatId, senderId) {
  if (!str(senderId)) return undefined;
  if (/^p/.test(senderId)) return senderId;
  if (!str(chatId)) return undefined;
  return `${chatId} ${senderId}`;
}

export class PersonNoticeState {
  constructor({ now = Date.now, max = 5000, file } = {}) {
    this.now = now;
    this.max = max;
    this.map = new Map(); // key → { noticeAt, kickAt, kind, messageId, noPerm }
    this.file = typeof file === "string" && file ? file : undefined;
    this.loaded = 0;
    if (this.file) this.load();
  }
  /** 從檔案讀回；任何錯誤都當作沒有紀錄（回傳讀進幾筆）。 */
  load() {
    let data;
    try { data = JSON.parse(readFileSync(this.file, "utf8")); } catch { return 0; }
    if (!data || data.version !== 1 || !Array.isArray(data.items)) return 0;
    const t = this.now();
    for (const it of data.items) {
      if (!Array.isArray(it) || (it.length !== 5 && it.length !== 6)) continue;
      const [key, noticeAt, kickAt, kind, messageId, noPerm] = it;
      if (!str(key) || !num(noticeAt) || !num(kickAt) || (noticeAt === null && kickAt === null)) continue;
      const latest = Math.max(noticeAt ?? 0, kickAt ?? 0);
      if (latest > t + 60_000 || t - latest >= PERSON_NOTICE_MAX_MS) continue; // 時鐘異常或太舊
      this.map.set(key, { noticeAt, kickAt, kind: str(kind) ? kind : undefined, messageId: str(messageId) ? messageId : undefined, ...(noPerm === true ? { noPerm: true } : {}) });
    }
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    this.loaded = this.map.size;
    return this.loaded;
  }
  /** 存檔；失敗不丟例外（只影響「重啟後少擋」），回傳是否寫成。 */
  save() {
    if (!this.file) return false;
    const t = this.now();
    const items = [];
    for (const [key, r] of this.map) {
      if (t - Math.max(r.noticeAt ?? 0, r.kickAt ?? 0) >= PERSON_NOTICE_MAX_MS) continue;
      items.push([key, r.noticeAt ?? null, r.kickAt ?? null, r.kind ?? null, r.messageId ?? null, r.noPerm === true]);
    }
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({ version: 1, savedAt: t, items }), { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, this.file);
      return true;
    } catch {
      try { unlinkSync(temp); } catch { /* ignore */ }
      return false;
    }
  }
  /** 視窗內的紀錄（過期的順手清掉）。 */
  live(key, windowMs) {
    const r = this.map.get(key);
    if (!r) return undefined;
    const t = this.now();
    const noticeAt = r.noticeAt !== null && r.noticeAt !== undefined && t - r.noticeAt < windowMs ? r.noticeAt : null;
    const kickAt = r.kickAt !== null && r.kickAt !== undefined && t - r.kickAt < windowMs ? r.kickAt : null;
    if (noticeAt === null && kickAt === null) { this.map.delete(key); return undefined; }
    return { ...r, noticeAt, kickAt };
  }
  /**
   * 這則通知能不能發。踢過（kickAt）→ 都不發；一般通知發過（noticeAt）→ 只剩踢人結果可以發一則；
   * 12/14 第三則：先前那則沒照「沒權限」發（沒 @ 管理員），這次 noPermission → 再准一則（escalation: true）。
   * windowMs 為 0（關閉）或沒有鍵 → 一律放行。
   */
  check(chatId, senderId, kind, windowMs, { noPermission = false } = {}) {
    const key = personNoticeKey(chatId, senderId);
    if (!key || !(windowMs > 0)) return { allow: true };
    const r = this.live(key, windowMs);
    if (!r) return { allow: true };
    if (r.kickAt !== null) return { allow: false, reason: "already-kicked", firstKind: r.kind, firstMessageId: r.messageId };
    if (KICK_RESULT_KINDS.has(String(kind ?? ""))) return { allow: true };
    if (noPermission === true && r.noPerm !== true) return { allow: true, escalation: true };
    return { allow: false, reason: "already-noticed", firstKind: r.kind, firstMessageId: r.messageId };
  }
  /** 12/14 第三則：這次的沒權限通知是不是「先前只發過不 @ 管理員的一般通知、還沒踢過」的那一次補發（給呼叫端略過同群 notifyOnce 用）。 */
  escalation(chatId, senderId, windowMs) {
    const key = personNoticeKey(chatId, senderId);
    if (!key || !(windowMs > 0)) return false;
    const r = this.live(key, windowMs);
    return Boolean(r && r.kickAt === null && r.noticeAt !== null && r.noPerm !== true);
  }
  /** 登記剛發出的通知（踢人結果記成 kickAt，其他記成 noticeAt；已有的時間不覆蓋）。noPermission：這則是照沒權限發的（@ 了管理員）。 */
  markNotice(chatId, senderId, kind, messageId, windowMs = PERSON_NOTICE_MAX_MS, { noPermission = false } = {}) {
    const key = personNoticeKey(chatId, senderId);
    if (!key) return;
    const r = this.live(key, windowMs) ?? { noticeAt: null, kickAt: null };
    const t = this.now();
    const kickResult = KICK_RESULT_KINDS.has(String(kind ?? ""));
    const next = { ...r, kind: r.kind ?? (str(kind) ? kind : undefined), messageId: r.messageId ?? (str(messageId) ? messageId : undefined) };
    if (kickResult) next.kickAt = r.kickAt ?? t; else next.noticeAt = r.noticeAt ?? t;
    if (noPermission === true) next.noPerm = true;
    this.map.delete(key);
    this.map.set(key, next);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    this.save();
  }
  /** 沒發通知的踢人（例如 9 分靜默踢）：記成已踢，之後不再發任何通知。 */
  markKicked(chatId, senderId, messageId, windowMs = PERSON_NOTICE_MAX_MS) {
    const key = personNoticeKey(chatId, senderId);
    if (!key) return;
    const r = this.live(key, windowMs) ?? { noticeAt: null, kickAt: null };
    const next = { ...r, kickAt: r.kickAt ?? this.now(), kind: r.kind ?? "silent-kick", messageId: r.messageId ?? (str(messageId) ? messageId : undefined) };
    this.map.delete(key);
    this.map.set(key, next);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    this.save();
  }
  size() { return this.map.size; }
}
