// 11/28 11:16（Grok Bot 准）：通知送出失敗後分階段重送——階段 1 只拿掉引用、保留 @；階段 2 才拿掉 @。
// 起因：11/28 00:01 Codex、00:13 Codex（移出通知）、03:43 上井三則 9.9 通知首送 SEND_FAILED，重送成功但 mentioned=false。
// 全部假 ID、假暱稱，純函式＋假 send，不連網。端對端（整個守衛）在 guard-misjudge-1105.test.mjs 末段。
import assert from "node:assert/strict";
import test from "node:test";
import { noticeFrames, sendNotice, stripMentions } from "../guard/notice.mjs";

const ERR = (code) => ({ type: "error", code });
const SENT = { type: "sent", messageId: "m-sent" };
function scripted(answers, { gone = () => false } = {}) {
  const frames = [];
  const send = async (frame) => {
    frames.push(frame);
    const answer = answers[Math.min(frames.length - 1, answers.length - 1)];
    // 假伺服器：引用的原訊息已刪時，帶 replyTo 的一律 SEND_FAILED（03:43 的情況）。
    if (frame.replyTo && gone(frame)) return ERR("SEND_FAILED");
    return answer;
  };
  return { frames, send };
}
const sleeper = () => { const calls = []; return { calls, sleep: async (ms) => { calls.push(ms); } }; };
const shape = (frames) => frames.map((f) => [Boolean(f.replyTo), Boolean(f.mentions)]);

// 9.9 通知（HR9 類）：文字尾端 @ 管理員；aboutName 不帶（HR9 kinds 不帶對象）。
function notice(names, { label = "（AI代理）" } = {}) {
  const head = "⚠️ 9.9 分詐騙：疑似換群詐騙（超高詐騙評分）。\n";
  let text = head;
  const mentions = [];
  names.forEach((name, i) => {
    const tag = `@${name}`;
    mentions.push({ userId: `u-test-${i + 1}`, start: text.length, end: text.length + tag.length });
    text += `${tag} `;
  });
  text += `請管理員留意${label}`;
  return { text, mentions };
}
const BASE = (extra = {}) => ({ chatId: "c-test-1", replyTo: "m-test-1", sleep: async () => {}, ...extra });
const labelsOf = (frame) => (frame.mentions ?? []).map((m) => frame.text.slice(m.start, m.end));

// ── 三種實際情境 ────────────────────────────────────────────

test("00:01 Codex：原訊息仍在、首送 SEND_FAILED → 階段 1 保留 @、拿掉引用，成功（mentioned=true、replied=false）", async () => {
  const n = notice(["管理甲", "管理乙", "管理丙", "管理丁"]); // 4 位管理員，最多 @ 3 位
  const s = scripted([ERR("SEND_FAILED"), SENT]);
  const z = sleeper();
  const failures = [];
  const r = await sendNotice(s.send, BASE({ ...n, sleep: z.sleep, retryDelayMs: 2500, onFailure: (f) => failures.push(f) }));
  assert.deepEqual(shape(s.frames), [[true, true], [false, true]]);
  assert.equal(r.answer.type, "sent");
  assert.equal(r.mentioned, true, "@ 有帶出去");
  assert.equal(r.replied, false);
  assert.deepEqual(r.tried.map((t) => t.result), ["SEND_FAILED", "sent"]);
  assert.deepEqual(z.calls, [2500], "只等一次 2.5 秒");
  // 兩次 @ 的人完全相同（最多 3 位），標籤位置對得上文字
  assert.deepEqual(s.frames[1].mentions.map((m) => m.userId), s.frames[0].mentions.map((m) => m.userId));
  assert.equal(s.frames[1].mentions.length, 3);
  assert.deepEqual(labelsOf(s.frames[1]), ["@管理甲", "@管理乙", "@管理丙"]);
  assert.ok(!s.frames[1].text.includes("@管理丁"));
  assert.ok(s.frames[1].text.endsWith("（AI代理）"));
  assert.deepEqual(failures.map((f) => [f.code, f.attempt, f.replied]), [["SEND_FAILED", 1, true]]);
});

test("00:13 Codex（移出通知）：5 位管理員候選、canMention 只准其中幾位 → 重送仍只 @ 准的那幾位", async () => {
  const n = notice(["管理甲", "管理乙", "管理丙", "管理丁", "管理戊"]);
  const allow = new Set(["u-test-1", "u-test-3", "u-test-4", "u-test-5"]);
  const s = scripted([ERR("SEND_FAILED"), SENT]);
  const r = await sendNotice(s.send, BASE({ ...n, canMention: (id) => allow.has(id) }));
  assert.deepEqual(shape(s.frames), [[true, true], [false, true]]);
  assert.equal(r.mentioned, true);
  const ids = s.frames[1].mentions.map((m) => m.userId);
  assert.deepEqual(ids, ["u-test-1", "u-test-3", "u-test-4"], "最多 3 位、順序不變、不 @ 不准的人（u-test-2）");
  assert.ok(!ids.includes("u-test-2") && !ids.includes("u-test-5"));
  assert.deepEqual(labelsOf(s.frames[1]), ["@管理甲", "@管理丙", "@管理丁"]);
  assert.ok(!s.frames[1].text.includes("@管理乙"), "被濾掉的人名整段不留");
});

test("03:43 上井（warnOnly）：原訊息已不在（帶引用一律 SEND_FAILED）→ 階段 1 不引用、保留 @，成功", async () => {
  const n = notice(["管理甲", "管理乙"]);
  const s = scripted([SENT], { gone: () => true });
  const failures = [];
  const r = await sendNotice(s.send, BASE({ ...n, onFailure: (f) => failures.push(f) }));
  assert.deepEqual(shape(s.frames), [[true, true], [false, true]]);
  assert.equal(r.answer.type, "sent");
  assert.equal(r.mentioned, true);
  assert.equal(r.replied, false);
  assert.equal(s.frames[1].mentions.length, 2);
  assert.deepEqual(failures.map((f) => [f.code, f.replied, f.replyTo]), [["SEND_FAILED", true, "m-test-1"]]);
});

// ── 兩階段 ──────────────────────────────────────────────────

test("階段 1 也失敗 → 階段 2 才拿掉 @（文字不留「@名字」）；共 3 次、等 2 次", async () => {
  const n = notice(["管理甲", "管理乙"]);
  const s = scripted([ERR("SEND_FAILED"), ERR("SEND_FAILED"), SENT]);
  const z = sleeper();
  const r = await sendNotice(s.send, BASE({ ...n, sleep: z.sleep, retryDelayMs: 2500 }));
  assert.deepEqual(shape(s.frames), [[true, true], [false, true], [false, false]]);
  assert.equal(r.answer.type, "sent");
  assert.equal(r.mentioned, false);
  assert.equal(r.replied, false);
  assert.ok(!s.frames[2].text.includes("@"), s.frames[2].text);
  assert.ok(s.frames[2].text.endsWith("（AI代理）"));
  assert.deepEqual(z.calls, [2500, 2500]);
  assert.deepEqual(r.tried.map((t) => t.result), ["SEND_FAILED", "SEND_FAILED", "sent"]);
});

test("兩階段都失敗 → 停，共 3 次，不再送第四次；回傳最後的錯誤", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("SEND_FAILED"), ERR("SEND_FAILED"), ERR("NOT_FOUND"), SENT]);
  const r = await sendNotice(s.send, BASE({ ...n }));
  assert.equal(s.frames.length, 3);
  assert.equal(r.answer.type, "error");
  assert.equal(r.answer.code, "NOT_FOUND");
  assert.equal(r.mentioned, false);
  assert.equal(r.replied, false);
});

test("第一階段成功就停：只重送 1 次，不會再送階段 2", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("SEND_FAILED"), SENT, SENT]);
  await sendNotice(s.send, BASE({ ...n }));
  assert.equal(s.frames.length, 2);
});

test("第一次就成功：只送 1 次、帶引用與 @，沒有等待", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([SENT]);
  const z = sleeper();
  const r = await sendNotice(s.send, BASE({ ...n, sleep: z.sleep }));
  assert.deepEqual(shape(s.frames), [[true, true]]);
  assert.equal(r.replied, true);
  assert.equal(r.mentioned, true);
  assert.deepEqual(z.calls, []);
});

// ── 沒變的行為（對抗：不改既有規則）────────────────────────────

test("INVALID_REQUEST（@ 被伺服器拒絕）：不做階段 1，照舊保留引用、拿掉 @ 補送 1 次", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("INVALID_REQUEST"), SENT]);
  const r = await sendNotice(s.send, BASE({ ...n }));
  assert.deepEqual(shape(s.frames), [[true, true], [true, false]]);
  assert.equal(r.replied, true);
  assert.equal(r.mentioned, false);
});

test("INVALID_REQUEST 補送也失敗：仍只補送 1 次（共 2 次）", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("INVALID_REQUEST"), ERR("SEND_FAILED"), SENT]);
  await sendNotice(s.send, BASE({ ...n }));
  assert.equal(s.frames.length, 2);
});

test("錯誤碼含 MENTION（例如 MENTION_DENIED，@ 本身被拒）：不做階段 1，照舊一次拿掉引用與 @ 補送（共 2 次）", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("MENTION_DENIED"), SENT]);
  const r = await sendNotice(s.send, BASE({ ...n }));
  assert.deepEqual(shape(s.frames), [[true, true], [false, false]]);
  assert.equal(r.mentioned, false);
  assert.equal(r.replied, false);
  const s2 = scripted([ERR("MENTION_DENIED"), ERR("SEND_FAILED"), SENT]);
  await sendNotice(s2.send, BASE({ ...n }));
  assert.equal(s2.frames.length, 2, "補送也失敗仍只補送 1 次（與 17dedac 相同）");
});

test("本來就沒有 @：照舊補送 1 次（拿掉引用），沒有階段 1", async () => {
  const s = scripted([ERR("SEND_FAILED"), SENT]);
  await sendNotice(s.send, BASE({ text: "⚠️ 疑似詐騙" }));
  assert.deepEqual(shape(s.frames), [[true, false], [false, false]]);
});

test("canMention 把 @ 全濾掉：等於沒有 @，照舊補送 1 次", async () => {
  const n = notice(["管理甲", "管理乙"]);
  const s = scripted([ERR("SEND_FAILED"), SENT, SENT]);
  await sendNotice(s.send, BASE({ ...n, canMention: () => false }));
  assert.deepEqual(shape(s.frames), [[true, false], [false, false]]);
});

test("第一次就沒有引用（例如刪除後通知）但有 @：沒有「只拿掉引用」可做 → 照舊拿掉 @ 補送 1 次", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("SEND_FAILED"), SENT, SENT]);
  await sendNotice(s.send, BASE({ ...n, replyTo: undefined }));
  assert.deepEqual(shape(s.frames), [[false, true], [false, false]]);
});

test("逾時（TIMEOUT）仍照舊：先對同一 frame 退避 1 次，之後才進階段", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("TIMEOUT"), SENT]);
  const z = sleeper();
  await sendNotice(s.send, BASE({ ...n, sleep: z.sleep, backoffMs: 5000 }));
  assert.deepEqual(shape(s.frames), [[true, true], [true, true]]);
  assert.deepEqual(z.calls, [5000]);
});

test("階段 1 遇 TIMEOUT：對階段 1 的 frame 退避後再送（仍保留 @）", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("SEND_FAILED"), ERR("TIMEOUT"), SENT]);
  const r = await sendNotice(s.send, BASE({ ...n, backoffMs: 5000 }));
  assert.deepEqual(shape(s.frames), [[true, true], [false, true], [false, true]]);
  assert.equal(r.mentioned, true);
});

// ── 暱稱標記與 @ 位置 ────────────────────────────────────────

test("aboutName：階段 1 文字接上「（對象：「暱稱」）」，@ 位置不變、（AI代理）仍在結尾且只出現一次", async () => {
  const n = notice(["管理甲", "管理乙"]);
  const s = scripted([ERR("SEND_FAILED"), SENT]);
  await sendNotice(s.send, BASE({ ...n, aboutName: "測試者" }));
  const f = s.frames[1];
  assert.ok(f.text.includes("（對象：「測試者」）"));
  assert.ok(f.text.endsWith("（AI代理）"));
  assert.equal(f.text.split("（AI代理）").length - 1, 1);
  assert.deepEqual(labelsOf(f), ["@管理甲", "@管理乙"]);
  assert.deepEqual(f.mentions.map((m) => m.userId), s.frames[0].mentions.map((m) => m.userId));
});

test("aboutName 已經寫在通知文字裡：不重複加標記（與階段 2 的規則一致）", async () => {
  const n = notice(["管理甲"]);
  n.text = n.text.replace("疑似", "測試者疑似");
  const s = scripted([ERR("SEND_FAILED"), SENT]);
  await sendNotice(s.send, BASE({ ...n, aboutName: "測試者" }));
  assert.ok(!s.frames[1].text.includes("（對象："));
});

test("aboutName 與管理員同名（冒名者的名字剛好出現在 @ 標籤裡）：標籤不算「已寫對象」，仍加對象標記", async () => {
  const n = notice(["假小編"]);
  const s = scripted([ERR("SEND_FAILED"), SENT]);
  await sendNotice(s.send, BASE({ ...n, aboutName: "假小編" }));
  assert.ok(s.frames[1].text.includes("（對象：「假小編」）"));
  assert.deepEqual(labelsOf(s.frames[1]), ["@假小編"]);
});

// ── 冷卻暫停（pauseRetry）與失敗回報 ───────────────────────────

test("pauseRetry：首次失敗後就暫停 → 一次都不重送，held", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("SEND_FAILED"), SENT]);
  const r = await sendNotice(s.send, BASE({ ...n, pauseRetry: () => true }));
  assert.equal(s.frames.length, 1);
  assert.equal(r.held, true);
});

test("pauseRetry：階段 1 失敗後才進冷卻 → 不送階段 2，held，共 2 次", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("SEND_FAILED"), ERR("SEND_FAILED"), SENT]);
  let calls = 0;
  const r = await sendNotice(s.send, BASE({ ...n, pauseRetry: () => ++calls >= 2 }));
  assert.equal(s.frames.length, 2);
  assert.equal(r.held, true);
  assert.equal(r.answer.type, "error");
});

test("onFailure：每次失敗都回報；階段 1 的 replied=false", async () => {
  const n = notice(["管理甲"]);
  const s = scripted([ERR("SEND_FAILED"), ERR("SEND_FAILED"), SENT]);
  const failures = [];
  await sendNotice(s.send, BASE({ ...n, onFailure: (f) => failures.push([f.code, f.attempt, f.replied]) }));
  assert.deepEqual(failures, [["SEND_FAILED", 1, true], ["SEND_FAILED", 2, false]]);
});

// ── noticeFrames（冷卻後補送用的純函式）─────────────────────────

test("noticeFrames：有 @ 且有引用才有 noQuoteMentions；first／noQuote 不變", () => {
  const n = notice(["管理甲"]);
  const f = noticeFrames({ chatId: "c", replyTo: "m", ...n, aboutName: "測試者" });
  assert.ok(f.noQuoteMentions);
  assert.equal(f.noQuoteMentions.replyTo, undefined);
  assert.equal(f.noQuoteMentions.mentions.length, 1);
  assert.equal(f.first.replyTo, "m");
  assert.equal(f.noQuote.mentions, undefined);
  assert.equal(f.noQuote.replyTo, undefined);
  assert.equal(noticeFrames({ chatId: "c", replyTo: "m", text: "t" }).noQuoteMentions, undefined);
  assert.equal(noticeFrames({ chatId: "c", ...n }).noQuoteMentions, undefined);
});

test("noticeFrames：noQuoteMentions 與 sendNotice 階段 1 實送的 frame 相同", async () => {
  const n = notice(["管理甲", "管理乙"]);
  const opts = { chatId: "c", replyTo: "m", ...n, aboutName: "測試者" };
  const f = noticeFrames(opts);
  const s = scripted([ERR("SEND_FAILED"), ERR("SEND_FAILED"), SENT]);
  await sendNotice(s.send, { ...opts, sleep: async () => {} });
  assert.deepEqual(s.frames[0], f.first);
  assert.deepEqual(s.frames[1], f.noQuoteMentions);
  assert.deepEqual(s.frames[2], f.noQuote);
});

test("對抗：階段 1 的文字拿掉 @ 標籤後，與階段 2 的文字（扣掉對象標記）相同——沒有多出內容", async () => {
  const n = notice(["管理甲", "管理乙"]);
  const s = scripted([ERR("SEND_FAILED"), ERR("SEND_FAILED"), SENT]);
  await sendNotice(s.send, BASE({ ...n }));
  assert.equal(stripMentions(s.frames[1].text, s.frames[1].mentions), s.frames[2].text);
});
