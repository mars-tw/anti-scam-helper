// Grok Bot 11/15 08:30 裁決：同群同一人的「文字類」疑似詐騙通知只發第一則，之後不同 messageId 的通知只記錄、不發送。
// 本模組為純函式／純記憶體狀態，不做任何 I/O；刪除與踢人另走各自流程，不受影響。
// 看圖／QR／檔案類（引流圖）仍由 lure-kick.mjs 的「同人只通知一次、之後靜默刪」機制負責，這裡不介入。
import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { lureWindowMs } from "./lure-kick.mjs";

/** 不適用「只通知一次」的通知類型：批次摘要沒有單一發言者；dry-run 本來就不發；qr、lure-warn 屬看圖／QR，由 lure-kick 負責。 */
export const NOTIFY_ONCE_EXEMPT_KINDS = new Set(["done-deleted-batch", "dry-run-removed", "dry-run-deleted", "qr", "lure-warn"]);

// 圖片、影片、檔案、語音：維持原本看圖／檔案流程，不套用本規則。
const NON_TEXT_CONTENT_TYPES = new Set(["IMAGE", "VIDEO", "FILE", "AUDIO"]);

/** 這則通知是否適用「同群同人只通知一次」。（設定開關由呼叫端判斷。） */
export function notifyOnceApplies(entry, kind, { contentType } = {}) {
  if (!entry?.chatId || !entry?.senderId) return false;
  const k = String(kind ?? "");
  if (k.startsWith("dry-run") || NOTIFY_ONCE_EXEMPT_KINDS.has(k)) return false;
  if (entry.lureKickRule === true || entry.lureSingleNotice === true) return false;
  if (String(entry.verdict ?? "").startsWith("VISION")) return false;
  const names = Array.isArray(entry.names) ? entry.names : [];
  if (names.some((n) => String(n).startsWith("看圖"))) return false;
  const ct = String(entry.contentType ?? contentType ?? "").toUpperCase();
  if (NON_TEXT_CONTENT_TYPES.has(ct)) return false;
  return true;
}

/** 視窗毫秒數：notifyOnce.windowMinutes 為正數就用（上限 180 分鐘），否則沿用 lureKick 的視窗（預設 30 分鐘）。 */
export function notifyOnceWindowMs(cfg, lureCfg) {
  const m = Number(cfg?.windowMinutes);
  if (Number.isFinite(m) && m > 0) return Math.min(m, 180) * 60_000;
  return lureWindowMs(lureCfg);
}

// 12/3 誤判審查（上井 07:33／07:34 同一人 1 分鐘內收到兩則）：查日誌，兩則是不同訊息、走同一個 notifyAdmins（同群同人計），
// 真正原因是守衛 07:34:22 重啟，記憶體裡的「第一則」紀錄清空，重啟後補掃的第二則就當成第一則。所以把紀錄存檔、重啟後讀回（仍以同群＋同人計）。
// 存檔只影響「少發通知」：不碰刪文、踢人、評分與通知閘；讀不到、壞檔、過期、時間異常的紀錄一律當沒有（不會因此多擋或少擋）。
/** 讀回的紀錄最多回溯這麼久（視窗上限 180 分鐘）；更舊的一律丟掉。 */
export const NOTIFY_ONCE_PERSIST_MAX_MS = 180 * 60_000;
const str = (v) => typeof v === "string" && v.length > 0 && v.length <= 200;

/** 同群同人的第一則通知紀錄：記憶體＋（有給 file 時）存檔；上限 5000 筆，淘汰最舊。 */
export class NotifyOnceState {
  constructor({ now = Date.now, max = 5000, file } = {}) {
    this.now = now;
    this.max = max;
    this.map = new Map();
    this.file = typeof file === "string" && file ? file : undefined;
    this.loaded = 0;
    if (this.file) this.load();
  }
  key(chatId, senderId) { return `${chatId} ${senderId}`; }
  /** 從檔案讀回；任何錯誤都當作沒有紀錄（回傳讀進幾筆）。 */
  load() {
    let data;
    try { data = JSON.parse(readFileSync(this.file, "utf8")); } catch { return 0; }
    if (!data || data.version !== 1 || !Array.isArray(data.items)) return 0;
    const t = this.now();
    for (const it of data.items) {
      if (!Array.isArray(it) || it.length !== 4) continue;
      const [chatId, senderId, messageId, at] = it;
      if (!str(chatId) || !str(senderId) || !str(messageId) || !Number.isFinite(at)) continue;
      if (at > t + 60_000 || t - at >= NOTIFY_ONCE_PERSIST_MAX_MS) continue; // 未來的時間（時鐘異常）或太舊
      const k = this.key(chatId, senderId);
      const rec = this.map.get(k);
      if (!rec || at < rec.at) this.map.set(k, { messageId, at });
    }
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    this.loaded = this.map.size;
    return this.loaded;
  }
  /** 存檔（暫存檔＋rename、600）；失敗不丟例外（通知照發），回傳是否寫成。 */
  save() {
    if (!this.file) return false;
    const t = this.now();
    const items = [];
    for (const [k, rec] of this.map) {
      if (t - rec.at >= NOTIFY_ONCE_PERSIST_MAX_MS) continue;
      const i = k.indexOf(" ");
      items.push([k.slice(0, i), k.slice(i + 1), rec.messageId, rec.at]);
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
  /** 同一則訊息（例如預告通知＋處置完成通知）一律放行；視窗內另一則訊息不放行。 */
  check(chatId, senderId, messageId, windowMs) {
    const k = this.key(chatId, senderId);
    const rec = this.map.get(k);
    if (!rec) return { allow: true };
    if (this.now() - rec.at >= windowMs) { this.map.delete(k); return { allow: true }; }
    if (rec.messageId === messageId) return { allow: true };
    return { allow: false, firstMessageId: rec.messageId, firstAt: rec.at };
  }
  /** 登記第一則；已有紀錄就保留第一則不覆蓋（可傳 windowMs，已過期的舊紀錄才會被取代）。 */
  markSent(chatId, senderId, messageId, windowMs) {
    if (!chatId || !senderId) return;
    const k = this.key(chatId, senderId);
    const rec = this.map.get(k);
    if (rec) {
      const expired = Number.isFinite(windowMs) && this.now() - rec.at >= windowMs;
      if (!expired) return;
      this.map.delete(k);
    }
    this.map.set(k, { messageId, at: this.now() });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    this.save();
  }
  size() { return this.map.size; }
}

// 12/3 00:42（Codex 群同一則先發「處理中」再發「已刪除」）：刪文路徑的「處理中」預告（link-delete）不再發，
// 刪成功只留「已刪除」（done-deleted），刪失敗發「無法刪除」（link-delete-failed）；跟 11/14 刪文踢人不發預告的做法一致。
// 只動這一種預告；踢人預告（removed）、其他通知、刪文／踢人的判斷與動作都不變。
export const DELETE_PREVIEW_KINDS = new Set(["link-delete"]);
/** 這則通知是不是「會被已刪除／無法刪除取代」的刪文預告。 */
export function isSupersededDeletePreview(kind) { return DELETE_PREVIEW_KINDS.has(String(kind ?? "")); }
