// 斷線補掃：LINE 連線斷掉（主機暫停、服務重啟）期間貼的訊息，即時推播不會補送。
// 守衛每次連上（收到聊天室清單）就逐一抓各群最近的歷史訊息，把「上次看到的最新訊息之後、而且在 maxAge 內」
// 還沒處理過的訊息丟回一般流程（同樣的規則、地端模型、Meta 覆核與處置，不另外發訊息）。
// 每個聊天室記一個時間水位（最新看過的訊息時間）存檔；第一次（沒有水位）只建立基準、不補掃，避免把舊訊息全部重判。
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * 從一頁歷史訊息挑出要補掃的訊息。
 * @returns {{ toScan: object[], watermark: number | undefined }} watermark：處理完這頁後的新水位
 */
// 補洞說明：水位是單一時間戳、只往前推。若漏掉一則即時推播，之後任何一則（含本人發言）都會把水位推過那個洞。
// 所以「水位之前、但從沒處理過（不在 handled）」的訊息也要補掃；已在 handled 的一律不重掃。
// fillGapsSince：只補 createdAt >= 此時間的洞（預設不限）。守衛傳入 ProcessedIds.coverageStart：
// 已處理 ID 檔第一次建立之前處理過的訊息都不在檔裡，所以只補「本功能啟用之後」的洞，
// 避免把 6 小時內早已處理的訊息全部重判。
export function selectCatchUp(messages, { watermark, now = Date.now(), maxAgeMs, handled = new Set(), isSelf = () => false, fillGapsSince = -Infinity }) {
  let newest = watermark;
  for (const message of messages) if (Number.isFinite(message.createdAt) && (newest === undefined || message.createdAt > newest)) newest = message.createdAt;
  if (watermark === undefined) return { toScan: [], watermark: newest };
  const toScan = messages.filter((message) => Number.isFinite(message.createdAt)
    && (message.createdAt > watermark || message.createdAt >= fillGapsSince)
    && now - message.createdAt <= maxAgeMs
    && !handled.has(message.messageId)
    && !message.unsent
    && message.contentType !== "CHATEVENT"
    && !isSelf(message))
    .sort((a, b) => a.createdAt - b.createdAt);
  return { toScan, watermark: newest };
}

/** 各聊天室的時間水位，存成 JSON（權限 600）。只存聊天室 id 與時間，不存訊息內容。 */
export class Watermarks {
  constructor(file, { saveDelayMs = 5000 } = {}) {
    this.file = file;
    this.saveDelayMs = saveDelayMs;
    this.timer = undefined;
    try { this.map = new Map(Object.entries(JSON.parse(readFileSync(file, "utf8"))).filter(([, at]) => Number.isFinite(at))); } catch { this.map = new Map(); }
  }

  get(chatId) {
    return this.map.get(chatId);
  }

  /** 只往前推，不往回退。 */
  bump(chatId, at) {
    if (!chatId || !Number.isFinite(at)) return;
    const known = this.map.get(chatId);
    if (known !== undefined && known >= at) return;
    this.map.set(chatId, at);
    this.scheduleSave();
  }

  scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.save(); }, this.saveDelayMs);
    this.timer.unref?.();
  }

  save() {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(Object.fromEntries(this.map)), { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.file);
  }
}

/**
 * 近期已處理的訊息 id，存成 JSON（權限 600）：{ "coverageStart": <ms>, "ids": { "<messageId>": <處理時間 ms> } }。
 * 只存 id 與時間，不存內容、暱稱、群名。容量超過 max 時淘汰最舊的。
 * 寫入失敗只透過 onError 回報，不丟例外，避免守衛崩潰。
 * fresh：啟動時檔案不存在或壞掉（第一次部署）。loadedAt：載入時間。
 * coverageStart：「已處理 ID 紀錄開始涵蓋」的時間。第一次建立檔時就寫入（即使還沒有任何 id），
 * 之後每次載入沿用，只可往回擴大（extendCoverage）、不會被清空或往後移。
 * 舊格式（直接是 { id: 時間 }）載入時，以最舊那筆（沒有則載入時間）當 coverageStart 並立刻轉成新格式。
 */
export class ProcessedIds {
  constructor(file, { max = 20000, saveDelayMs = 2000, onError = () => {}, now = Date.now } = {}) {
    this.file = file;
    this.max = Math.max(1, max);
    this.saveDelayMs = saveDelayMs;
    this.onError = onError;
    this.now = now;
    this.timer = undefined;
    this.dirty = false;
    this.loadedAt = now();
    this.coverageStart = this.loadedAt;
    this.fresh = true;
    this.map = new Map();
    let needsSave = true;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("bad format");
      const current = raw.ids && typeof raw.ids === "object" && !Array.isArray(raw.ids) && Number.isFinite(raw.coverageStart);
      const entries = Object.entries(current ? raw.ids : raw)
        .filter(([id, at]) => id && Number.isFinite(at))
        .sort((a, b) => a[1] - b[1])
        .slice(-this.max);
      this.map = new Map(entries);
      this.fresh = false;
      if (current) {
        this.coverageStart = raw.coverageStart;
        needsSave = false;
      } else {
        this.coverageStart = Math.min(this.loadedAt, entries.length ? entries[0][1] : this.loadedAt);
      }
    } catch {
      this.map = new Map();
      this.fresh = true;
      this.coverageStart = this.loadedAt;
    }
    // 第一次建立（或舊格式轉換）就立刻寫出含 coverageStart 的檔，重啟後才不會把 coverageStart 弄丟。
    if (needsSave) this.save();
  }

  get size() {
    return this.map.size;
  }

  has(messageId) {
    return this.map.has(String(messageId));
  }

  /** 只可往回擴大涵蓋起點；較晚的值、非數字一律忽略。 */
  extendCoverage(at) {
    if (!Number.isFinite(at) || at >= this.coverageStart) return;
    this.coverageStart = at;
    this.dirty = true;
    this.scheduleSave();
  }

  /** 記下已處理的訊息 id（重複加入會刷新為最新）。 */
  add(messageId, at = this.now()) {
    if (messageId === undefined || messageId === null || messageId === "") return;
    const id = String(messageId);
    this.map.delete(id);
    this.map.set(id, Number.isFinite(at) ? at : this.now());
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    this.dirty = true;
    this.scheduleSave();
  }

  scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.save(); }, this.saveDelayMs);
    this.timer.unref?.();
  }

  /** 立即寫檔（tmp + rename，權限 600）。失敗只回報，不丟例外。 */
  save() {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    const temp = `${this.file}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({ coverageStart: this.coverageStart, ids: Object.fromEntries(this.map) }), { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, this.file);
      this.dirty = false;
    } catch (error) {
      try { this.onError(`已處理 ID 存檔失敗：${error?.code ?? error?.message ?? "unknown"}`); } catch { /* 回報本身失敗也不影響守衛 */ }
    }
  }

  /** 有未存的變更就立刻存（程序結束前呼叫）。 */
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (this.dirty) this.save();
  }
}
