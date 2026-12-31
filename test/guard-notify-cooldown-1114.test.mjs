// 反詐 11/14 22:18（Grok Bot 交辦）：冷卻期間暫停通知重送、冷卻後補送一次（假資料、原始碼守門，不連網）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sendNotice, noticeFrames } from "../guard/notice.mjs";
import { NotifyResendQueue, resendHeldNotice, holdNotifyRetryOn } from "../guard/notify-cooldown.mjs";

const guardSrc = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
const coolSrc = readFileSync(new URL("../guard/notify-cooldown.mjs", import.meta.url), "utf8");
const exchangeSrc = readFileSync(new URL("../guard/exchange-nolink.mjs", import.meta.url), "utf8");
const NL = String.fromCharCode(10);
const END = NL + "}" + NL;

/** 取某函式本體（到第一個行首的右大括號為止）。 */
function body(head) {
  const start = guardSrc.indexOf(head);
  assert.ok(start >= 0, `guard.mjs 找不到 ${head}`);
  const end = guardSrc.indexOf(END, start);
  assert.ok(end > start, `${head} 找不到結尾`);
  return guardSrc.slice(start, end);
}
function count(text, needle) {
  return text.split(needle).length - 1;
}

const ERR = (code) => ({ type: "error", code });
const SENT = { type: "sent", messageId: "m-test-sent" };
function scripted(answers) {
  const frames = [];
  const send = async (frame) => {
    frames.push(frame);
    return answers[Math.min(frames.length - 1, answers.length - 1)];
  };
  return { frames, send };
}
function sleeper() {
  const calls = [];
  return { calls, sleep: async (ms) => { calls.push(ms); } };
}
const BASE = { chatId: "c-test-1", text: "⚠️ 反詐小幫手：這則疑似詐騙", replyTo: "m-test-1" };

// ── sendNotice：pauseRetry ───────────────────────────────────
test("pauseRetry 回 true：第一次失敗後立刻停手，只送 1 次、held:true", async () => {
  const s = scripted([ERR("SEND_FAILED")]);
  const z = sleeper();
  const r = await sendNotice(s.send, { ...BASE, sleep: z.sleep, pauseRetry: () => true });
  assert.equal(s.frames.length, 1);
  assert.equal(r.held, true);
  assert.equal(r.replied, false);
  assert.equal(r.mentioned, false);
  assert.equal(r.answer.code, "SEND_FAILED");
  assert.deepEqual(z.calls, []);
});

test("pauseRetry 回 true + RATE_LIMITED：不退避、不重送", async () => {
  const s = scripted([ERR("RATE_LIMITED"), SENT]);
  const z = sleeper();
  const r = await sendNotice(s.send, { ...BASE, sleep: z.sleep, pauseRetry: () => true });
  assert.equal(s.frames.length, 1);
  assert.equal(r.held, true);
  assert.deepEqual(z.calls, []);
  assert.deepEqual(r.tried.map((t) => t.result), ["RATE_LIMITED"]);
});

test("pauseRetry 第二階段才回 true：不引用重送失敗（限流）後不再退避", async () => {
  const s = scripted([ERR("SEND_FAILED"), ERR("RATE_LIMITED"), SENT]);
  const z = sleeper();
  let n = 0;
  const r = await sendNotice(s.send, { ...BASE, sleep: z.sleep, pauseRetry: () => { n += 1; return n >= 2; } });
  assert.equal(s.frames.length, 2);
  assert.equal(n, 2);
  assert.equal(r.held, true);
  assert.deepEqual(z.calls, [2500]);
});

for (const [label, extra] of [["未帶", {}], ["回 false", { pauseRetry: () => false }]]) {
  test(`pauseRetry ${label}：SEND_FAILED → 不引用重送一次（與原行為相同）`, async () => {
    const s = scripted([ERR("SEND_FAILED")]);
    const z = sleeper();
    const r = await sendNotice(s.send, { ...BASE, ...extra, sleep: z.sleep });
    assert.deepEqual(r.tried.map((t) => t.result), ["SEND_FAILED", "SEND_FAILED"]);
    assert.equal(s.frames.length, 2);
    assert.equal(s.frames[0].replyTo, "m-test-1");
    assert.equal(s.frames[1].replyTo, undefined);
    assert.deepEqual(z.calls, [2500]);
    assert.equal("held" in r, false);
  });

  test(`pauseRetry ${label}：RATE_LIMITED → 退避後送同一則`, async () => {
    const s = scripted([ERR("RATE_LIMITED"), SENT]);
    const z = sleeper();
    const r = await sendNotice(s.send, { ...BASE, ...extra, sleep: z.sleep });
    assert.deepEqual(r.tried.map((t) => t.result), ["RATE_LIMITED", "sent"]);
    assert.deepEqual(s.frames[0], s.frames[1]);
    assert.deepEqual(z.calls, [5000]);
    assert.equal(r.replied, true);
    assert.equal("held" in r, false);
  });

  test(`pauseRetry ${label}：第一次就成功`, async () => {
    const s = scripted([SENT]);
    const z = sleeper();
    const r = await sendNotice(s.send, { ...BASE, ...extra, sleep: z.sleep });
    assert.equal(s.frames.length, 1);
    assert.equal(r.answer.type, "sent");
    assert.deepEqual(z.calls, []);
    assert.equal("held" in r, false);
  });
}

test("pauseRetry 第一次送出前不會被問（計數器）", async () => {
  let n = 0;
  const pauseRetry = () => { n += 1; return false; };
  await sendNotice(scripted([SENT]).send, { ...BASE, sleep: sleeper().sleep, pauseRetry });
  assert.equal(n, 0);
  await sendNotice(scripted([ERR("SEND_FAILED")]).send, { ...BASE, sleep: sleeper().sleep, pauseRetry });
  assert.equal(n, 1);
});

// ── noticeFrames 與 sendNotice 送出的一致 ───────────────────
test("noticeFrames：帶 @ 與 canMention 過濾時，與 sendNotice 實送的兩個 frame 相同", async () => {
  const text = "⚠️ 反詐小幫手：@甲 @乙 這則疑似詐騙";
  const a = text.indexOf("@甲");
  const b = text.indexOf("@乙");
  const mentions = [{ userId: "u-test-a", start: a, end: a + 2 }, { userId: "u-test-b", start: b, end: b + 2 }];
  const opts = { chatId: "c-test-1", text, mentions, replyTo: "m-test-1", canMention: (id) => id === "u-test-a", aboutName: "測試者" };
  const f = noticeFrames(opts);
  const s = scripted([ERR("SEND_FAILED")]);
  await sendNotice(s.send, { ...opts, sleep: async () => {} });
  assert.deepEqual(s.frames[0], f.first);
  // 11/28：有 @ 時第一次補送是「只拿掉引用、保留 @」（noQuoteMentions），再失敗才是拿掉 @ 的 noQuote。
  assert.deepEqual(s.frames[1], f.noQuoteMentions);
  assert.deepEqual(s.frames[2], f.noQuote);
  assert.equal(s.frames.length, 3);
  assert.equal(f.noQuoteMentions.mentions.length, 1);
  assert.equal(f.noQuoteMentions.replyTo, undefined);
  assert.equal(f.first.mentions.length, 1);
  assert.equal(f.first.mentions[0].userId, "u-test-a");
  assert.equal(f.first.replyTo, "m-test-1");
  assert.equal(f.noQuote.replyTo, undefined);
  assert.equal(f.noQuote.mentions, undefined);
  assert.ok(f.noQuote.text.includes("（對象：「測試者」）"));
});

test("noticeFrames：沒有 @ 時，與 sendNotice 實送的兩個 frame 相同", async () => {
  const opts = { chatId: "c-test-1", text: "⚠️ 反詐小幫手：這則疑似詐騙", replyTo: "m-test-2", aboutName: "測試者" };
  const f = noticeFrames(opts);
  const s = scripted([ERR("SEND_FAILED")]);
  await sendNotice(s.send, { ...opts, sleep: async () => {} });
  assert.deepEqual(s.frames[0], f.first);
  assert.deepEqual(s.frames[1], f.noQuote);
  assert.equal(f.first.mentions, undefined);
  assert.equal(f.first.replyTo, "m-test-2");
  assert.equal(f.noQuote.replyTo, undefined);
  assert.ok(f.noQuote.text.includes("（對象：「測試者」）"));
});

// ── NotifyResendQueue ───────────────────────────────────────
const item = (messageId, kind = "k-test", chatId = "c-test-1") => ({ chatId, messageId, kind, text: "t" });

test("佇列：同 chatId|messageId|kind 去重", () => {
  const q = new NotifyResendQueue({ max: 5 });
  assert.equal(q.add(item("m-1")).added, true);
  assert.equal(q.add(item("m-1")).added, false);
  assert.equal(q.add(item("m-1", "k-other")).added, true);
  assert.equal(q.add(item("m-1", "k-test", "c-test-2")).added, true);
  assert.equal(q.size, 3);
  assert.equal(q.add(item(undefined)).added, true);
  assert.equal(q.add(item(undefined)).added, false);
});

test("佇列：超過 max 丟最舊的並回傳被丟的項目；take 依加入順序", () => {
  const q = new NotifyResendQueue({ max: 2 });
  assert.equal(q.add(item("m-1")).dropped, undefined);
  q.add(item("m-2"));
  const r = q.add(item("m-3"));
  assert.equal(r.added, true);
  assert.equal(r.dropped.messageId, "m-1");
  assert.equal(q.size, 2);
  assert.deepEqual(q.take().map((x) => x.messageId), ["m-2", "m-3"]);
  assert.equal(q.size, 0);
  assert.deepEqual(q.take(), []);
});

test("佇列：take 後同一個鍵不能再加（冷卻後只補送一次）", () => {
  const q = new NotifyResendQueue();
  q.add(item("m-1"));
  assert.equal(q.take().length, 1);
  const r = q.add(item("m-1"));
  assert.equal(r.added, false);
  assert.equal(q.size, 0);
  assert.equal(q.add(item("m-2")).added, true);
});

test("佇列：已補送集合上限 2000，淘汰最舊的", () => {
  const q = new NotifyResendQueue();
  for (let i = 0; i < 2005; i += 1) {
    q.add(item(`m-${i}`));
    q.take();
  }
  assert.equal(q.add(item("m-2004")).added, false);
  assert.equal(q.add(item("m-0")).added, true);
});

// ── resendHeldNotice ────────────────────────────────────────
const QUOTED = { type: "message:send", chatId: "c-test-1", text: "通知（AI代理）", mentions: [{ userId: "u-test-a", start: 0, end: 2 }], replyTo: "m-test-1" };
const PLAIN = { type: "message:send", chatId: "c-test-1", text: "通知（對象：「測試者」）（AI代理）" };

test("補送：第一次就成功 → 只送 1 次", async () => {
  const s = scripted([SENT]);
  const r = await resendHeldNotice(s.send, { quotedFrame: QUOTED, unquotedFrame: PLAIN, quotedGone: async () => true });
  assert.equal(s.frames.length, 1);
  assert.equal(r.fallback, false);
  assert.equal(r.answer.type, "sent");
  assert.deepEqual(r.tried.map((t) => t.result), ["sent"]);
});

test("補送：NOT_FOUND → 恰好 2 次，第二次沒有 replyTo 也沒有 mentions", async () => {
  const s = scripted([ERR("NOT_FOUND"), SENT]);
  const r = await resendHeldNotice(s.send, { quotedFrame: QUOTED, unquotedFrame: PLAIN });
  assert.equal(s.frames.length, 2);
  assert.equal(s.frames[1].replyTo, undefined);
  assert.equal(s.frames[1].mentions, undefined);
  assert.equal(r.fallback, true);
  assert.equal(r.answer.type, "sent");
});

test("補送：SEND_FAILED 且 quotedGone 為 true → 2 次", async () => {
  const s = scripted([ERR("SEND_FAILED"), SENT]);
  const r = await resendHeldNotice(s.send, { quotedFrame: QUOTED, unquotedFrame: PLAIN, quotedGone: async () => true });
  assert.equal(s.frames.length, 2);
  assert.equal(r.fallback, true);
});

for (const [label, quotedGone] of [["false", async () => false], ["undefined", async () => undefined], ["丟錯", async () => { throw new Error("x"); }], ["未提供", undefined]]) {
  test(`補送：SEND_FAILED 且 quotedGone ${label} → 只送 1 次`, async () => {
    const s = scripted([ERR("SEND_FAILED"), SENT]);
    const r = await resendHeldNotice(s.send, { quotedFrame: QUOTED, unquotedFrame: PLAIN, quotedGone });
    assert.equal(s.frames.length, 1);
    assert.equal(r.fallback, false);
    assert.equal(r.answer.code, "SEND_FAILED");
  });
}

test("補送：RATE_LIMITED → 只送 1 次", async () => {
  const s = scripted([ERR("RATE_LIMITED"), SENT]);
  await resendHeldNotice(s.send, { quotedFrame: QUOTED, unquotedFrame: PLAIN, quotedGone: async () => true });
  assert.equal(s.frames.length, 1);
});

test("補送：第二次也失敗 → 仍只送 2 次", async () => {
  const s = scripted([ERR("NOT_FOUND"), ERR("SEND_FAILED"), SENT]);
  const r = await resendHeldNotice(s.send, { quotedFrame: QUOTED, unquotedFrame: PLAIN, quotedGone: async () => true });
  assert.equal(s.frames.length, 2);
  assert.equal(r.fallback, true);
  assert.equal(r.answer.code, "SEND_FAILED");
});

test("補送：quotedFrame 沒有 replyTo → 送 1 次就停", async () => {
  const { replyTo, ...noReply } = QUOTED;
  const s = scripted([ERR("NOT_FOUND"), SENT]);
  const r = await resendHeldNotice(s.send, { quotedFrame: noReply, unquotedFrame: PLAIN, quotedGone: async () => true });
  assert.equal(s.frames.length, 1);
  assert.equal(r.fallback, false);
});

// ── holdNotifyRetryOn ───────────────────────────────────────
test("holdNotifyRetryOn：沒設預設開，明確 false 才關", () => {
  assert.equal(holdNotifyRetryOn(undefined), true);
  assert.equal(holdNotifyRetryOn({}), true);
  assert.equal(holdNotifyRetryOn({ holdNotifyRetry: true }), true);
  assert.equal(holdNotifyRetryOn({ holdNotifyRetry: false }), false);
});

// ── 原始碼守門 ──────────────────────────────────────────────
test("原始碼：notifyAdmins 只在 holdNotifyRetry 開時才帶 pauseRetry", () => {
  const b = body("async function notifyAdmins(");
  assert.ok(b.includes("...(holdNotifyRetry ? { pauseRetry: () => deletePacer.coolingDown() } : {})"));
  assert.equal(count(b, "pauseRetry"), 1);
  assert.ok(guardSrc.includes("const holdNotifyRetry = holdNotifyRetryOn(deletePaceCfg);"));
});

test("原始碼：held 時先判 COOLDOWN_QUIET_KINDS 再排隊", () => {
  const b = body("async function notifyAdmins(");
  const held = b.indexOf("held === true");
  assert.ok(held > 0);
  assert.ok(b.includes("notify-held-cooldown"));
  const quiet = b.indexOf("COOLDOWN_QUIET_KINDS.has(kind)", held);
  const queue = b.indexOf("queueNoticeAfterCooldown(", held);
  assert.ok(quiet > held && queue > quiet);
  assert.ok(b.includes("quiet-kind"));
});

test("原始碼：補送執行器的跳過條件與不呼叫失敗計數", () => {
  const b = body("async function runNoticeResend()");
  for (const reason of ["kill-switch", "learn-only", "excluded", "dry-run", "notify-disabled", "chat-not-allowed", "account-cooldown", "ws-not-open"]) {
    assert.ok(b.includes(`"${reason}"`), `缺少 ${reason}`);
  }
  assert.ok(!b.includes("warn-only"));
  assert.ok(!b.includes("no-delete"));
  assert.ok(!b.includes("noteSendFailure"));
  assert.ok(b.includes("resendHeldNotice("));
  assert.ok(b.includes("notifyResendCfg.gapMs"));
  assert.ok(b.includes("resend: true"));
});

test("原始碼：notify-cooldown.mjs 不碰刪除與踢人", () => {
  assert.ok(!coolSrc.includes("member:remove"));
  assert.ok(!coolSrc.includes("message:delete"));
});

test("原始碼：exchange-nolink.mjs 註解改為根因 R1", () => {
  assert.ok(exchangeSrc.includes("// 反詐根因 R1（依士軒 11/14 11:52「漏刪的原因要學習」）：招人加當沖群／跟單的引流圖不算「沒連結的交易所截圖」"));
  assert.ok(!exchangeSrc.includes("// 士軒 11/14 11:45–11:50：招人加當沖群"));
});
