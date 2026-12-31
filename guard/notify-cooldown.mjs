// Grok Bot 11/14 22:18 交辦：帳號冷卻期間暫停「通知」重送，冷卻結束後每則通知只補送一次。
// 純模組：不碰網路、不碰檔案；測試見 test/guard-notify-cooldown-1114.test.mjs。
// 只管通知（發訊）的補送佇列與補送規則；刪除、踢人與其他 frame 一律不在這裡處理。

const ATTEMPTED_MAX = 2000;

/** config.deletePace.holdNotifyRetry：沒設（或不是 false）就開；明確 false 才關（維持原本的重試行為）。 */
export function holdNotifyRetryOn(cfg) {
  return cfg?.holdNotifyRetry !== false;
}

function keyOf(item) {
  return `${item?.chatId}|${item?.messageId}|${item?.kind}`;
}

/**
 * 冷卻期間被擋下的通知佇列。
 * - 去重鍵：chatId|messageId|kind。
 * - 已經被 take() 拿去補送過的鍵，不能再加（每則通知冷卻後只補送一次）。
 * - 超過 max 就丟最舊的，add 回傳 { added, dropped }，由呼叫端記錄被丟掉的項目。
 */
export class NotifyResendQueue {
  constructor({ max = 50 } = {}) {
    this.max = Number.isInteger(max) && max > 0 ? max : 50;
    this.items = new Map();
    this.attempted = new Set();
  }
  get size() {
    return this.items.size;
  }
  add(item) {
    const key = keyOf(item);
    if (this.attempted.has(key) || this.items.has(key)) return { added: false, dropped: undefined };
    this.items.set(key, item);
    let dropped;
    while (this.items.size > this.max) {
      const oldest = this.items.keys().next().value;
      dropped ??= this.items.get(oldest);
      this.items.delete(oldest);
    }
    return { added: true, dropped };
  }
  /** 取出全部（依加入順序）、清空佇列，並把這些鍵記成「已補送」。 */
  take() {
    const batch = [...this.items.values()];
    for (const key of this.items.keys()) this.attempted.add(key);
    this.items.clear();
    while (this.attempted.size > ATTEMPTED_MAX) this.attempted.delete(this.attempted.values().next().value);
    return batch;
  }
}

/**
 * 冷卻結束後的「唯一一次」補送：
 * 1. 先送引用版（quotedFrame）；成功就結束。沒有 replyTo 的 frame 送一次就停。
 * 2. 回 NOT_FOUND（引用的訊息已刪），或回 SEND_FAILED 且 quotedGone() 確認原訊息不在了 → 改送不引用版（unquotedFrame）一次。
 * 3. 其他失敗（含 quotedGone 回 false／undefined／丟錯）一律停手。最多送 2 次，內部不睡眠、不退避。
 * @param send (frame) => Promise<reply>，reply.type 為 "sent" 或 "error"（含 code）
 */
export async function resendHeldNotice(send, { quotedFrame, unquotedFrame, quotedGone } = {}) {
  const tried = [];
  const run = async (frame) => {
    const answer = await send(frame);
    tried.push({ reply: Boolean(frame?.replyTo), mentions: Boolean(frame?.mentions), result: answer?.type === "sent" ? "sent" : (answer?.code ?? "UNKNOWN") });
    return answer;
  };
  const first = await run(quotedFrame);
  if (first?.type === "sent" || !quotedFrame?.replyTo) return { answer: first, tried, fallback: false };
  let gone = first?.code === "NOT_FOUND";
  if (!gone && first?.code === "SEND_FAILED" && typeof quotedGone === "function") {
    try { gone = (await quotedGone()) === true; } catch { gone = false; }
  }
  if (!gone || !unquotedFrame) return { answer: first, tried, fallback: false };
  const second = await run(unquotedFrame);
  return { answer: second, tried, fallback: true };
}
