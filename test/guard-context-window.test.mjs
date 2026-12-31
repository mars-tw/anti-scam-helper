import assert from "node:assert/strict";
import test from "node:test";
import { addToWindow, buildContext, pruneWindow } from "../guard/context-window.mjs";

const now = 1_800_000_000_000;
const H = 3_600_000;
const e = (id, hoursAgo, line = `n：${id}`) => ({ id, at: now - hoursAgo * H, name: "n", line });

test("48 小時內的都留著，超過的丟掉", () => {
  const list = [];
  for (const [id, h] of [["a", 50], ["b", 47], ["c", 24], ["d", 1]]) addToWindow(list, e(id, h), { hours: 48, now });
  assert.deepEqual(list.map((i) => i.id), ["b", "c", "d"]);
});

test("晚到的舊訊息依時間插入，同 id 只記一次", () => {
  const list = [];
  addToWindow(list, e("new", 1), { now });
  assert.equal(addToWindow(list, e("old", 30), { now }), true);
  assert.equal(addToWindow(list, e("new", 1), { now }), false);
  assert.deepEqual(list.map((i) => i.id), ["old", "new"]);
});

test("則數與總字數上限：從最舊的丟", () => {
  const list = [];
  for (let i = 0; i < 10; i++) addToWindow(list, e(`m${i}`, 10 - i), { now, maxMessages: 5 });
  assert.deepEqual(list.map((i) => i.id), ["m5", "m6", "m7", "m8", "m9"]);
  const chars = [];
  for (let i = 0; i < 5; i++) addToWindow(chars, e(`x${i}`, 5 - i, "x".repeat(100)), { now, maxChars: 250 });
  assert.deepEqual(chars.map((i) => i.id), ["x3", "x4"]);
});

test("回答上下文：只用時間窗內、排除發問那則、保留最新、字數超過丟最舊", () => {
  const list = [e("a", 60), e("b", 40), e("c", 10), e("q", 0)];
  const all = buildContext(list, { hours: 48, maxChars: 1000, now, excludeId: "q" });
  assert.equal(all.text, "n：b\nn：c\n");
  const short = buildContext(list, { hours: 48, maxChars: 5, now, excludeId: "q" });
  assert.equal(short.text, "n：c\n");
  const narrow = buildContext(list, { hours: 24, maxChars: 1000, now, excludeId: "q" });
  assert.equal(narrow.text, "n：c\n");
});

test("hours=0 維持舊行為（不看時間，只看則數）", () => {
  const list = [];
  for (let i = 0; i < 4; i++) addToWindow(list, e(`o${i}`, 500 - i), { hours: 0, now, maxMessages: 3 });
  assert.deepEqual(list.map((i) => i.id), ["o1", "o2", "o3"]);
  assert.equal(buildContext(list, { hours: 0, maxChars: 100, now }).lines, 3);
  pruneWindow(list, { hours: 48, now });
  assert.equal(list.length, 0);
});
