import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ProcessedIds, Watermarks, selectCatchUp } from "../guard/catchup.mjs";

const now = 1_800_000_000_000;
const msg = (id, minutesAgo, extra = {}) => ({ messageId: id, channelId: "c1", senderId: "u1", createdAt: now - minutesAgo * 60_000, contentType: "NONE", text: "x", ...extra });

test("沒有水位：只建立基準，不補掃", () => {
  const result = selectCatchUp([msg("a", 5), msg("b", 1)], { watermark: undefined, now, maxAgeMs: 30 * 60_000 });
  assert.deepEqual(result.toScan, []);
  assert.equal(result.watermark, now - 60_000);
});

test("補掃斷線期間（水位之後、時限內）的訊息，依時間排序", () => {
  const messages = [msg("old", 60), msg("seen", 20), msg("gap2", 2), msg("gap1", 8)];
  // 剛好在水位上的那則代表已被即時處理，放進 handled 以保持原意。
  const result = selectCatchUp(messages, { watermark: now - 20 * 60_000, now, maxAgeMs: 30 * 60_000, handled: new Set(["seen"]) });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["gap1", "gap2"]);
  assert.equal(result.watermark, now - 2 * 60_000);
});

test("超過時限、已處理、收回、系統事件、自己的訊息都不補掃", () => {
  const messages = [msg("tooOld", 45), msg("handled", 5), msg("unsent", 4, { unsent: true }), msg("event", 3, { contentType: "CHATEVENT" }), msg("mine", 2, { senderId: "me" }), msg("ok", 1)];
  const result = selectCatchUp(messages, { watermark: now - 60 * 60_000, now, maxAgeMs: 30 * 60_000, handled: new Set(["handled"]), isSelf: (m) => m.senderId === "me" });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["ok"]);
});

test("水位只往前推並存成 600 權限的檔案", () => {
  const file = join(mkdtempSync(join(tmpdir(), "wm-")), "wm.json");
  const marks = new Watermarks(file, { saveDelayMs: 1 });
  marks.bump("c1", 100);
  marks.bump("c1", 50);
  assert.equal(marks.get("c1"), 100);
  marks.save();
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { c1: 100 });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(new Watermarks(file).get("c1"), 100);
});

test("主機暫停 1 小時以上：6 小時上限內，水位之後的訊息全部補掃", () => {
  const messages = [msg("before", 130), msg("gap-early", 110), msg("gap-mid", 70), msg("gap-late", 40), msg("after", 1)];
  // 水位之前的 before 視為已即時處理過。
  const result = selectCatchUp(messages, { watermark: now - 120 * 60_000, now, maxAgeMs: 360 * 60_000, handled: new Set(["before"]) });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["gap-early", "gap-mid", "gap-late", "after"]);
  // 舊的 30 分鐘上限會漏掉大半。
  const old = selectCatchUp(messages, { watermark: now - 120 * 60_000, now, maxAgeMs: 30 * 60_000 });
  assert.deepEqual(old.toScan.map((m) => m.messageId), ["after"]);
});

const minute = 60_000;
const idsFile = () => join(mkdtempSync(join(tmpdir(), "pid-")), "processed-ids.json");

test("補洞：水位被較新的本人回覆推過去，舊的未處理訊息仍補掃、本人那則不掃、水位不回退", () => {
  const messages = [msg("handledOld", 50), msg("gap", 30), msg("mine", 10, { senderId: "me" })];
  const result = selectCatchUp(messages, { watermark: now - 10 * minute, now, maxAgeMs: 360 * minute, handled: new Set(["handledOld"]), isSelf: (m) => m.senderId === "me" });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["gap"]);
  assert.equal(result.watermark, now - 10 * minute);
  // 這一頁只有更舊的訊息時，水位也不會退回去。
  const older = selectCatchUp([msg("gap", 30)], { watermark: now - 10 * minute, now, maxAgeMs: 360 * minute });
  assert.deepEqual(older.toScan.map((m) => m.messageId), ["gap"]);
  assert.equal(older.watermark, now - 10 * minute);
});

test("對抗誤重掃：已在 handled 的即使在水位之前或之後都不再掃（含持久化 ID 型態的 handled）", () => {
  const persisted = new Set(["h-before"]);
  const handled = { has: (id) => persisted.has(id) || id === "h-after" };
  const messages = [msg("h-before", 30), msg("gap", 20), msg("h-after", 1)];
  const result = selectCatchUp(messages, { watermark: now - 5 * minute, now, maxAgeMs: 360 * minute, handled });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["gap"]);
});

test("補洞也遵守收回、CHATEVENT、超時限與本人排除", () => {
  const messages = [
    msg("unsent", 30, { unsent: true }),
    msg("event", 25, { contentType: "CHATEVENT" }),
    msg("tooOld", 400),
    msg("mine", 22, { senderId: "me" }),
    msg("ok", 20),
  ];
  const result = selectCatchUp(messages, { watermark: now - 5 * minute, now, maxAgeMs: 360 * minute, isSelf: (m) => m.senderId === "me" });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["ok"]);
});

test("maxAge 邊界：剛好等於時限的洞要補，超過 1 毫秒的不補", () => {
  const edge = msg("edge", 360);
  const over = { ...msg("over", 360), createdAt: now - 360 * minute - 1 };
  const result = selectCatchUp([over, edge], { watermark: now - minute, now, maxAgeMs: 360 * minute });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["edge"]);
});

test("fillGapsSince：只補指定時間之後的洞，水位之後的照常補掃", () => {
  const messages = [msg("beforeCover", 100), msg("atCover", 60), msg("afterCover", 50), msg("afterWm", 2)];
  const result = selectCatchUp(messages, { watermark: now - 10 * minute, now, maxAgeMs: 360 * minute, fillGapsSince: now - 60 * minute });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["atCover", "afterCover", "afterWm"]);
  // 水位之後的訊息即使早於 fillGapsSince 也照常補掃。
  const late = selectCatchUp([msg("afterWm", 2)], { watermark: now - 10 * minute, now, maxAgeMs: 360 * minute, fillGapsSince: now });
  assert.deepEqual(late.toScan.map((m) => m.messageId), ["afterWm"]);
});

test("沒有水位時，即使有 fillGapsSince 也只建立基準、不補掃", () => {
  const result = selectCatchUp([msg("a", 50), msg("b", 5)], { watermark: undefined, now, maxAgeMs: 360 * minute, fillGapsSince: now - 120 * minute });
  assert.deepEqual(result.toScan, []);
  assert.equal(result.watermark, now - 5 * minute);
});

test("持久化 ProcessedIds：寫入、重啟後讀同一個檔，已記下的不掃、沒記下的洞仍掃，檔案 600，只存 id 與時間", () => {
  const file = idsFile();
  const first = new ProcessedIds(file, { saveDelayMs: 1, now: () => now - 100 * minute });
  assert.equal(first.fresh, true);
  first.add("m1", now - 60 * minute);
  first.add("pushed", now - 10 * minute);
  first.flush();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), ["coverageStart", "ids"]);
  assert.deepEqual(Object.keys(raw.ids).sort(), ["m1", "pushed"]);
  assert.ok(Object.values(raw.ids).every(Number.isFinite));
  assert.equal(raw.coverageStart, now - 100 * minute);

  const second = new ProcessedIds(file, { now: () => now });
  assert.equal(second.fresh, false);
  assert.equal(second.has("m1"), true);
  assert.equal(second.has("pushed"), true);
  assert.equal(second.has("gap"), false);
  const handled = { has: (id) => second.has(id) };
  const messages = [msg("preCover", 150), msg("m1", 60), msg("gap", 40), msg("mine", 30, { senderId: "me" }), msg("pushed", 10)];
  const result = selectCatchUp(messages, { watermark: now - 10 * minute, now, maxAgeMs: 360 * minute, handled, fillGapsSince: second.coverageStart, isSelf: (m) => m.senderId === "me" });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["gap"]);
});

test("coverageStart：第一次就寫檔（600、還沒有 id 也寫），再次重啟沿用，只可往回擴大", () => {
  const file = idsFile();
  const first = new ProcessedIds(file, { now: () => now - 90 * minute });
  assert.equal(first.fresh, true);
  assert.equal(first.coverageStart, now - 90 * minute);
  // 建構完立刻就有檔，不必等 add 或延遲存檔。
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { coverageStart: now - 90 * minute, ids: {} });
  assert.equal(statSync(file).mode & 0o777, 0o600);

  // 第一次寫檔後再重啟：不是 fresh，coverageStart 不會被改成重啟時間，也不是 -Infinity。
  const second = new ProcessedIds(file, { now: () => now });
  assert.equal(second.fresh, false);
  assert.equal(second.coverageStart, now - 90 * minute);
  const messages = [msg("beforeDeploy", 200), msg("afterDeploy", 80)];
  const result = selectCatchUp(messages, { watermark: now - 5 * minute, now, maxAgeMs: 360 * minute, fillGapsSince: second.coverageStart });
  assert.deepEqual(result.toScan.map((m) => m.messageId), ["afterDeploy"]);

  // 只可往回擴大：較晚的值與非數字忽略，較早的值生效並持久化。
  second.extendCoverage(now);
  second.extendCoverage(Number.NaN);
  assert.equal(second.coverageStart, now - 90 * minute);
  second.extendCoverage(now - 120 * minute);
  second.flush();
  assert.equal(new ProcessedIds(file, { now: () => now + minute }).coverageStart, now - 120 * minute);
});

test("舊格式檔（直接是 id→時間）載入：coverageStart 取最舊那筆，並轉成新格式", () => {
  const file = idsFile();
  writeFileSync(file, JSON.stringify({ a: now - 30 * minute, b: now - 10 * minute }));
  const ids = new ProcessedIds(file, { now: () => now });
  assert.equal(ids.fresh, false);
  assert.equal(ids.has("a"), true);
  assert.equal(ids.coverageStart, now - 30 * minute);
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(raw.coverageStart, now - 30 * minute);
  assert.deepEqual(Object.keys(raw.ids).sort(), ["a", "b"]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("檔案壞掉視為第一次：fresh、coverageStart 為載入時間", () => {
  const file = idsFile();
  writeFileSync(file, "{not json");
  const ids = new ProcessedIds(file, { now: () => now });
  assert.equal(ids.fresh, true);
  assert.equal(ids.coverageStart, now);
  assert.equal(ids.size, 0);
});

test("ProcessedIds.add() 超過 max 會淘汰最舊，重複加入視為最新；重載也只留最新 max 筆", () => {
  const file = idsFile();
  let tick = 0;
  const ids = new ProcessedIds(file, { max: 3, saveDelayMs: 1, now: () => ++tick });
  for (const id of ["a", "b", "c", "d"]) ids.add(id);
  assert.equal(ids.size, 3);
  assert.equal(ids.has("a"), false);
  assert.equal(ids.has("d"), true);
  ids.add("b"); // 刷新 b：現在最舊是 c
  ids.add("e");
  assert.equal(ids.size, 3);
  assert.equal(ids.has("c"), false);
  assert.equal(ids.has("b"), true);
  assert.equal(ids.has("e"), true);
  ids.flush();
  const reloaded = new ProcessedIds(file, { max: 2, now: () => ++tick });
  assert.equal(reloaded.size, 2);
  assert.equal(reloaded.has("e"), true);
  assert.equal(reloaded.has("d"), false);
});
