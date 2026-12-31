import assert from "node:assert/strict";
import test from "node:test";
import { safeMentionTargets, safeName, scrubNotice, sendNotice, stripMentions } from "../guard/notice.mjs";

test("禁字「換群」（含空白拆字）會被替換", () => {
  assert.equal(scrubNotice("請不要換群"), "請不要假群組");
  assert.equal(scrubNotice("換 群了"), "假群組了");
  assert.equal(scrubNotice("違規字", ["違規"]), "＊字");
  assert.equal(scrubNotice("沒事"), "沒事");
});

test("暱稱去掉網址、ID 樣式與禁字，限制長度", () => {
  assert.equal(safeName("管理員小美"), "管理員小美");
  assert.equal(safeName("小美 bit.ly/abc"), "小美");
  assert.equal(safeName("加我 id1234567"), "加我");
  assert.equal(safeName("換群通知"), "假群組通知");
  assert.equal(safeName(""), "某位成員");
  assert.ok(safeName("很".repeat(40)).length <= 20);
});

function fakeServer(results) {
  const frames = [];
  return { frames, send: async (frame) => { frames.push(frame); return results.shift() ?? { type: "error", code: "X" }; } };
}

test("通知先引用那則訊息並 @；成功就只送一次", async () => {
  const server = fakeServer([{ type: "sent", messageId: "1" }]);
  const result = await sendNotice(server.send, { chatId: "c", text: "t", mentions: [{ userId: "u", start: 0, end: 2 }], replyTo: "999" });
  assert.equal(server.frames.length, 1);
  assert.equal(server.frames[0].replyTo, "999");
  assert.ok(server.frames[0].mentions);
  assert.equal(result.replied, true);
});

test("伺服器拒絕時只補送一次：帶 @ 被拒（INVALID_REQUEST）→ 保留引用、拿掉 @", async () => {
  const server = fakeServer([{ type: "error", code: "INVALID_REQUEST" }, { type: "sent", messageId: "2" }, { type: "sent" }]);
  const result = await sendNotice(server.send, { chatId: "c", text: "@u t", mentions: [{ userId: "u", start: 0, end: 2 }], replyTo: "999" });
  assert.deepEqual(server.frames.map((f) => [Boolean(f.replyTo), Boolean(f.mentions)]), [[true, true], [true, false]]);
  assert.equal(result.answer.type, "sent");
  assert.equal(result.replied, true);
  assert.ok(server.frames[1].text.endsWith("（AI代理）"));
});

test("補送也失敗就停，不再送第三次", async () => {
  const server = fakeServer([{ type: "error", code: "INVALID_REQUEST" }, { type: "error", code: "SEND_FAILED" }, { type: "sent" }]);
  const result = await sendNotice(server.send, { chatId: "c", text: "@u t", mentions: [{ userId: "u", start: 0, end: 2 }], replyTo: "999" });
  assert.equal(server.frames.length, 2);
  assert.equal(result.answer.type, "error");
});

// 11/28 11:16（Grok Bot 准）：原本一次就拿掉 @ 與引用；改成階段 1 只拿掉引用、保留 @，再失敗才拿掉 @。完整情境見 guard-notice-retry-mention-20261128.test.mjs。
test("LINE 端 SEND_FAILED：第一次補送只拿掉引用、保留 @", async () => {
  const server = fakeServer([{ type: "error", code: "SEND_FAILED" }, { type: "sent" }]);
  await sendNotice(server.send, { chatId: "c", text: "@u t", mentions: [{ userId: "u", start: 0, end: 2 }], replyTo: "999" });
  assert.deepEqual(server.frames.map((f) => [Boolean(f.replyTo), Boolean(f.mentions)]), [[true, true], [false, true]]);
});

test("LINE 端 SEND_FAILED：階段 1 又失敗，第二次補送才拿掉 @ 與引用", async () => {
  const server = fakeServer([{ type: "error", code: "SEND_FAILED" }, { type: "error", code: "SEND_FAILED" }, { type: "sent" }]);
  await sendNotice(server.send, { chatId: "c", text: "@u t", mentions: [{ userId: "u", start: 0, end: 2 }], replyTo: "999" });
  assert.deepEqual(server.frames.map((f) => [Boolean(f.replyTo), Boolean(f.mentions)]), [[true, true], [false, true], [false, false]]);
});

test("canMention：只 @ 最近發過言的人，其餘名字拿掉、位置平移", async () => {
  const text = "注意\n@甲 @乙 @丙 請管理員留意";
  const at = (n) => text.indexOf(n) - 1;
  const mentions = [{ userId: "a", start: at("甲"), end: at("甲") + 2 }, { userId: "b", start: at("乙"), end: at("乙") + 2 }, { userId: "c", start: at("丙"), end: at("丙") + 2 }];
  const server = fakeServer([{ type: "sent" }]);
  const result = await sendNotice(server.send, { chatId: "c", text, mentions, replyTo: "9", canMention: (id) => id !== "b" });
  const f = server.frames[0];
  assert.equal(server.frames.length, 1);
  assert.equal(f.text, "注意\n@甲 @丙 請管理員留意（AI代理）");
  assert.deepEqual(f.mentions.map((m) => [m.userId, f.text.slice(m.start, m.end)]), [["a", "@甲"], ["c", "@丙"]]);
  assert.equal(result.mentioned, true);
});

test("canMention 全部不准：直接送引用＋不帶 @ 版本，不留 @ 純文字", async () => {
  const server = fakeServer([{ type: "sent" }]);
  await sendNotice(server.send, { chatId: "c", text: "x\n@甲 請留意", mentions: [{ userId: "a", start: 2, end: 4 }], replyTo: "9", canMention: () => false });
  assert.equal(server.frames.length, 1);
  assert.ok(!server.frames[0].mentions);
  assert.equal(server.frames[0].replyTo, "9");
  assert.ok(!server.frames[0].text.includes("@"));
});

test("11/5：逾時或限流各退避一次（5 秒）再送同一則；同一種不退避第二次", async () => {
  for (const code of ["TIMEOUT", "RATE_LIMITED"]) {
    const waits = [];
    const server = fakeServer([{ type: "error", code }, { type: "sent" }]);
    const r = await sendNotice(server.send, { chatId: "c", text: "t", replyTo: "9", sleep: async (ms) => { waits.push(ms); } });
    assert.equal(server.frames.length, 2, code);
    assert.deepEqual(waits, [5000], code);
    assert.equal(server.frames[1].replyTo, "9", "退避後送同一則");
    assert.equal(r.answer.type, "sent");
    const again = fakeServer([{ type: "error", code }, { type: "error", code }, { type: "sent" }]);
    await sendNotice(again.send, { chatId: "c", text: "t", replyTo: "9", sleep: async () => {} });
    assert.equal(again.frames.length, 2, `${code} 只退避一次`);
  }
});

test("沒有 replyTo／mentions 時不產生重複嘗試", async () => {
  const server = fakeServer([{ type: "error", code: "X" }, { type: "sent" }]);
  await sendNotice(server.send, { chatId: "c", text: "t" });
  assert.equal(server.frames.length, 1);
});

import { notifyThenAct } from "../guard/notice.mjs";

test("先通知、等一下、再處置（刪除／踢人）", async () => {
  const order = [];
  const notified = await notifyThenAct(async () => { order.push("notify"); return true; }, async (ok) => { order.push(`act:${ok}`); }, 2000, async (ms) => { order.push(`sleep:${ms}`); });
  assert.deepEqual(order, ["notify", "sleep:2000", "act:true"]);
  assert.equal(notified, true);
});

test("通知失敗（或丟錯）也照樣處置，並回報沒通知到", async () => {
  const order = [];
  const notified = await notifyThenAct(async () => { throw new Error("boom"); }, async (ok) => { order.push(`act:${ok}`); }, 10, async () => {});
  assert.deepEqual(order, ["act:false"]);
  assert.equal(notified, false);
});

test("@ 送不出去時，退回的版本不留「@名字」純文字", async () => {
  const text = "⚠️ 反詐小幫手：「Abe ⠀⠀⠀⠀」的訊息疑似詐騙\n@Abe 請群主與管理員留意";
  const start = text.indexOf("@Abe");
  const mentions = [{ userId: "pOWNER", start, end: start + 4 }];
  const server = fakeServer([{ type: "error", code: "INVALID_REQUEST" }, { type: "sent", messageId: "3" }]);
  const result = await sendNotice(server.send, { chatId: "c", text, mentions, replyTo: "9" });
  assert.equal(server.frames[0].text, `${text}（AI代理）`);
  assert.ok(!server.frames[1].mentions);
  assert.ok(!server.frames[1].text.includes("@"));
  assert.ok(server.frames[1].text.endsWith("\n請群主與管理員留意（AI代理）"));
  assert.equal(result.mentioned, false);
  assert.equal(result.replied, true);
});

test("stripMentions 刪掉多個 @ 段落", () => {
  const text = "x\n@A @B 請留意";
  assert.equal(stripMentions(text, [{ userId: "a", start: 2, end: 4 }, { userId: "b", start: 5, end: 7 }]), "x\n請留意");
});

test("@ 對象排除被判詐騙者本人與暱稱含隱形字元者，只留真群主 mid", () => {
  const admins = [["pOWNER", { name: "Abe", role: "admin" }], ["pFAKE", { name: "Abe ⠀⠀⠀⠀", role: "coAdmin" }], ["pSCAM", { name: "小美", role: "coAdmin" }], ["pZW", { name: "Abe\u200b", role: "coAdmin" }]];
  assert.deepEqual(safeMentionTargets(admins, { excludeIds: ["pSCAM"] }).map(([id]) => id), ["pOWNER"]);
});

import { SpeakerBook } from "../guard/notice.mjs";

test("SpeakerBook：超過有效期就不能 @，也會被淘汰", () => {
  let now = 1_000_000;
  const book = new SpeakerBook({ ttlMs: 1000, maxPerChat: 10, now: () => now });
  book.note("c", "a", now);
  assert.ok(book.has("c", "a"));
  now += 1001;
  assert.equal(book.has("c", "a"), false);
  book.note("c", "b", now);
  assert.equal(book.size("c"), 1);
  book.note("c", "old", now - 5000);
  assert.equal(book.has("c", "old"), false);
});

test("SpeakerBook：每群上限，滿了淘汰最久沒發言的", () => {
  let now = 0;
  const book = new SpeakerBook({ ttlMs: 1e9, maxPerChat: 3, now: () => now });
  for (const id of ["a", "b", "c", "d"]) { now += 1; book.note("c1", id, now); }
  assert.equal(book.size("c1"), 3);
  assert.equal(book.has("c1", "a"), false);
  assert.ok(book.has("c1", "d"));
  book.note("c2", "a", now);
  assert.ok(book.has("c2", "a"));
});

test("SpeakerBook：重新發言會刷新時間，不被當成最舊淘汰", () => {
  let now = 0;
  const book = new SpeakerBook({ ttlMs: 100, maxPerChat: 2, now: () => now });
  book.note("c", "a", now); now = 10; book.note("c", "b", now);
  now = 90; book.note("c", "a", now);
  now = 95; book.note("c", "x", now);
  assert.ok(book.has("c", "a"));
  assert.equal(book.has("c", "b"), false);
  now = 150;
  assert.ok(book.has("c", "a"));
  assert.equal(book.has("c", "x"), true);
  now = 191;
  assert.equal(book.has("c", "a"), false);
});
