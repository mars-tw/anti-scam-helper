// 反詐 11/14 提案，Grok Bot 06:53 准開工：刪除節奏（全域節流）與帳號限制冷卻。
// 純模組：不碰網路、不碰檔案；測試見 test/guard-delete-pace-1114.test.mjs。
// 只管 message:delete：member:remove（踢人）、message:send、其他 frame 一律不經節流、不排隊、不被冷卻擋。

const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * 回覆是否明確標示「LINE 對本帳號下了暫時限制」。
 * 只認 detail === "ACCOUNT_RESTRICTED"（目前 3789 不會帶；留給日後 LINE 服務端補標記，本分支不改 LINE 服務）；
 * 一般 MESSAGE_DELETE_FAILED／SEND_FAILED／RATE_LIMITED／TIMEOUT／權限不足／找不到 都不算。
 */
export function restrictedReply(reply) {
  return reply != null && typeof reply === "object" && reply.detail === "ACCOUNT_RESTRICTED";
}

/**
 * 守衛端推斷帳號暫時限制（不用改 LINE 服務）：3789 對守衛只回通用的 MESSAGE_DELETE_FAILED，不帶 LINE 原因。
 * 規則：同一群在 windowMs 內「剛成功刪過 ≥ minRecentOk 則」，這次卻回 MESSAGE_DELETE_FAILED → 推斷為帳號被暫時限制。
 * 依據（11/13–14 事故）：五段 FORBIDDEN＋userRestrictionInfo 前幾秒同群都連刪成功 5～6 則；
 * 真的沒管理權限（11/10 07:58 三筆 FORBIDDEN、無 userRestrictionInfo）前面沒有成功刪文，不會觸發。
 * 只看 message:delete 的 MESSAGE_DELETE_FAILED；權限不足、RATE_LIMITED、TIMEOUT、ACCOUNT_COOLDOWN、送訊失敗都不算。
 */
export class RestrictionGuess {
  constructor({ windowMs = 120_000, minRecentOk = 2, now = Date.now } = {}) {
    this.windowMs = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : 120_000;
    this.minRecentOk = Number.isInteger(minRecentOk) && minRecentOk >= 1 ? minRecentOk : 2;
    this.now = now;
    this.okAt = new Map();
  }
  recent(chatId) {
    const since = this.now() - this.windowMs;
    const list = (this.okAt.get(chatId) ?? []).filter((t) => t >= since);
    if (list.length) this.okAt.set(chatId, list); else this.okAt.delete(chatId);
    return list;
  }
  /** 記一次成功刪除。 */
  ok(chatId) {
    if (!chatId) return;
    const list = this.recent(chatId);
    list.push(this.now());
    this.okAt.set(chatId, list.slice(-20));
    if (this.okAt.size > 2000) this.okAt.delete(this.okAt.keys().next().value);
  }
  /** 一次刪除失敗是否推斷為帳號限制。 */
  failed(chatId, code) {
    if (!chatId || code !== "MESSAGE_DELETE_FAILED") return false;
    return this.recent(chatId).length >= this.minRecentOk;
  }
}

/** 這個 frame 是否要經全域刪除節流與冷卻：只有 message:delete。 */
export function pacedFrame(frame) {
  return frame?.type === "message:delete";
}

/**
 * 節流＋冷卻狀態。
 * - slot()：序列化排隊，兩次放行間隔 ≥ minGapMs（minGapMs=0 不等待）；resolve 值為放行時間戳。
 * - trip(source)：進入冷卻；回 true＝新進入冷卻。冷卻中再 trip 回 false，且「不延長」到期時間
 *   （避免排隊中先送出的刪除陸續回限制，讓冷卻被無限續命）。
 * - coolingDown()：以 now() 比較，到期自動恢復，不靠 setTimeout。
 */
export class DeletePacer {
  constructor({ minGapMs = 3000, cooldownMs = 600_000, now = Date.now, sleep = defaultSleep } = {}) {
    this.minGapMs = Number.isFinite(minGapMs) && minGapMs > 0 ? minGapMs : 0;
    this.cooldownMs = Number.isFinite(cooldownMs) && cooldownMs >= 0 ? cooldownMs : 600_000;
    this.now = now;
    this.sleep = sleep;
    this.lastSentAt = -Infinity;
    this.cooldownUntil = 0;
    this.lastSource = undefined;
    this.tail = Promise.resolve();
  }
  coolingDown() {
    return this.now() < this.cooldownUntil;
  }
  /** 冷卻結束的時間戳（ms）；從未冷卻過為 0。 */
  until() {
    return this.cooldownUntil;
  }
  trip(source) {
    if (this.coolingDown()) return false;
    this.cooldownUntil = this.now() + this.cooldownMs;
    this.lastSource = source;
    return true;
  }
  slot() {
    const run = async () => {
      if (this.minGapMs > 0) {
        const wait = this.lastSentAt + this.minGapMs - this.now();
        if (wait > 0) await this.sleep(wait);
      }
      this.lastSentAt = this.now();
      return this.lastSentAt;
    };
    const turn = this.tail.then(run);
    this.tail = turn.then(() => {}, () => {});
    return turn;
  }
}

function isoOf(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/** 日報列：本帳號被 LINE 暫時限制、進入冷卻（不含訊息內容）。 */
export function cooldownReportLine({ at, until, source, chatId } = {}) {
  return JSON.stringify({ at: at ?? new Date().toISOString(), kind: "account-restricted-cooldown", until, untilAt: isoOf(until), source, ...(chatId ? { chatId } : {}) });
}

/** 日報列：冷卻中未送出的刪除（供每日日報撈「待人工刪除」清單；不含訊息內容）。 */
export function deferredReportLine({ at, chatId, messageId, senderId, until } = {}) {
  if (!chatId || messageId == null) return null;
  return JSON.stringify({ at: at ?? new Date().toISOString(), kind: "delete-deferred-cooldown", chatId, messageId, ...(senderId ? { senderId } : {}), until, untilAt: isoOf(until) });
}
