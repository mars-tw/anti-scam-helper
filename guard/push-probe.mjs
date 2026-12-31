// 各群最新訊息探測（P2，Grok Bot 11/29 09:40 准離線開工；士軒／Grok Bot 11/28–11/29 實況：LINE 連線活著，但「單則」訊息沒推進來）。
// 11/29 07:50:42、07:54:24、09:18:53 這種零星漏推不會造成 10 分鐘靜默，stallwatch 不會加密，只能等 15 分鐘一次的定期補掃。
// 這裡只做兩件事：
//   1. 每 probeIntervalMinutes 分鐘，對每個有守護的群抓最新 probeLimit 則（history:fetch limit 小），
//      找出「已過 probeMinAgeSeconds、但守衛從沒處理過」的訊息＝漏推。
//   2. 有漏推 → 只對那一群立刻跑一次既有的補掃（fetchGap＋processHistory，與定期補掃同一條路）。
// 不重連、不重啟、不碰 LINE 服務；不碰任何踢／刪／計分／判決規則（補到的訊息照舊進一般流程）。
export const PUSH_PROBE_DEFAULTS = Object.freeze({ intervalMinutes: 3, limit: 5, minAgeSeconds: 60, gapMs: 500 });

/** 讀 config.catchUp 的 probe* 鍵。catchUp.probe === false 或補掃關閉時整個功能關閉。 */
export function pushProbeOptions(catchUp = {}) {
  const num = (value, fallback, { min = 0, max = Infinity, int = false } = {}) => {
    const n = Number(value);
    if (value === undefined || value === null || !Number.isFinite(n) || n < min || n > max) return fallback;
    return int ? Math.floor(n) : n;
  };
  const intervalMinutes = num(catchUp.probeIntervalMinutes, PUSH_PROBE_DEFAULTS.intervalMinutes);
  const limit = num(catchUp.probeLimit, PUSH_PROBE_DEFAULTS.limit, { min: 1, max: 20, int: true });
  return {
    enabled: Number(catchUp.scanMinutes) > 0 && intervalMinutes > 0 && catchUp.probe !== false,
    intervalMs: intervalMinutes * 60_000,
    limit,
    minAgeMs: num(catchUp.probeMinAgeSeconds, PUSH_PROBE_DEFAULTS.minAgeSeconds) * 1000,
    gapMs: num(catchUp.probeGapMs, PUSH_PROBE_DEFAULTS.gapMs),
    maxAgeMs: Number(catchUp.scanMinutes) * 60_000,
  };
}

/**
 * 從探測抓到的一小頁挑出「漏推」：守衛沒處理過、不是本人、不是系統事件、沒收回、已過 minAge、在補掃範圍內、
 * 而且不早於 sinceMs（守衛啟動或已處理 ID 紀錄開始涵蓋的時間，避免把啟動前的舊訊息當漏推）。
 */
export function pickProbeMissed(messages, { handled = new Set(), isSelf = () => false, now = Date.now(), minAgeMs = 60_000, maxAgeMs = Infinity, sinceMs = -Infinity } = {}) {
  if (!Array.isArray(messages)) return [];
  return messages.filter((m) => m && typeof m.messageId === "string" && Number.isFinite(m.createdAt)
    && !handled.has(m.messageId)
    && m.contentType !== "CHATEVENT"
    && !m.unsent
    && !isSelf(m)
    && now - m.createdAt >= minAgeMs
    && now - m.createdAt <= maxAgeMs
    && m.createdAt >= sinceMs)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** 每小時額外呼叫數（只算探測本身；有漏推時的單群補掃另計，每次 1 次 history:fetch 起跳）。 */
export function probeCallsPerHour(guardedChats, options) {
  if (!options?.enabled || !(guardedChats > 0)) return 0;
  return Math.round(guardedChats * (3_600_000 / options.intervalMs));
}

/** LINE 服務主動推給機器人的 frame（不是回應守衛自己的請求）：收到任何一種都算「推播活著」。 */
export const PUSH_FRAME_TYPES = Object.freeze(new Set(["message", "message:edit", "message:unsend", "note:status"]));
