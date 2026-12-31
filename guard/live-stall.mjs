// 即時推播停擺偵測（士軒／Grok Bot 11/28：04:10:12–09:33:11 LINE 服務行程、PUSH 心跳、守衛 WS 都正常，
// 但新訊息不再推給守衛，只靠每 15 分鐘的定期補掃補到）。
// 這裡只決定「要不要把定期補掃提早跑」：不重連、不重啟、不碰任何踢／刪／計分規則。
// 判斷：即時訊息靜默 ≥ silentMinutes，且補掃找到「建立時間晚於最後一則即時訊息、而且已過 minAgeSeconds」的訊息
// → 疑似停推，補掃改為每 fastIntervalMinutes 跑一次；一收到即時訊息就恢復原本間隔。
export const LIVE_STALL_DEFAULTS = Object.freeze({ silentMinutes: 10, minAgeSeconds: 120, fastIntervalMinutes: 3 });

/** 讀 config.catchUp 的 stall* 鍵（沒設就用預設；不合法的值也用預設）。補掃關閉時整個功能關閉。 */
export function liveStallOptions(catchUp = {}) {
  const num = (value, fallback) => {
    const n = Number(value);
    return value !== undefined && value !== null && Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const silentMinutes = num(catchUp.stallSilentMinutes, LIVE_STALL_DEFAULTS.silentMinutes);
  const minAgeSeconds = num(catchUp.stallMinAgeSeconds, LIVE_STALL_DEFAULTS.minAgeSeconds);
  const fastIntervalMinutes = num(catchUp.stallIntervalMinutes, LIVE_STALL_DEFAULTS.fastIntervalMinutes);
  return {
    enabled: Number(catchUp.scanMinutes) > 0 && fastIntervalMinutes > 0 && catchUp.stallWatch !== false,
    silentMs: silentMinutes * 60_000,
    minAgeSeconds,
    fastMs: fastIntervalMinutes * 60_000,
  };
}

export class LiveStallWatch {
  constructor(options = liveStallOptions(), now = Date.now) {
    this.options = options;
    this.now = now;
    this.lastLiveAt = now();
    this.suspectedAt = 0;
    this.missed = 0;
    this.lastFastAt = 0;
  }

  get suspected() { return this.suspectedAt > 0; }

  /** 收到一則即時訊息。若原本疑似停推，回傳 { recovered: true, stalledMinutes }。 */
  noteLive() {
    const t = this.now();
    const was = this.suspectedAt;
    this.lastLiveAt = t;
    this.suspectedAt = 0;
    this.missed = 0;
    this.lastFastAt = 0;
    return was ? { recovered: true, stalledMinutes: Math.round((t - was) / 60_000) } : null;
  }

  /** 補掃找到一則沒即時收到的訊息。第一次判定疑似停推時回傳 { suspected: true, silentMinutes, missed }。 */
  noteCatchUpFound(createdAt, ageSeconds) {
    if (!this.options.enabled) return null;
    if (!Number.isFinite(createdAt) || !Number.isFinite(ageSeconds)) return null;
    const t = this.now();
    if (t - this.lastLiveAt < this.options.silentMs) return null;
    if (!(createdAt > this.lastLiveAt) || ageSeconds < this.options.minAgeSeconds) return null;
    this.missed++;
    if (this.suspectedAt) return null;
    this.suspectedAt = t;
    this.lastFastAt = t; // 這一輪補掃剛跑完，下一次加密補掃從現在起算
    return { suspected: true, silentMinutes: Math.round((t - this.lastLiveAt) / 60_000), missed: this.missed };
  }

  /** 疑似停推中、而且距上次加密補掃已滿 fastIntervalMinutes：回 true（並記下這次）。 */
  dueFastCatchUp() {
    if (!this.options.enabled || !this.suspectedAt) return false;
    const t = this.now();
    if (t - this.lastFastAt < this.options.fastMs) return false;
    this.lastFastAt = t;
    return true;
  }

  /** 檢查加密補掃的節拍（毫秒）：fastMs 的三分之一，夾在 200 ms 到 30 秒之間。 */
  tickMs() { return Math.min(30_000, Math.max(200, Math.floor(this.options.fastMs / 3))); }
}
