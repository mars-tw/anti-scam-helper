import { test } from "node:test";
import assert from "node:assert/strict";
import { makeEnforcementGate, similarName, asciiWords, normalizeGuardName } from "../guard/enforcement-gate.mjs";

// 以下全部使用虛構名稱，不含真實 ID。

const delFrame = (messageId) => ({ type: "message:delete", chatId: "cFAKE", messageId });
const mkGate = (options = {}) => makeEnforcementGate({ protectedIds: new Set(), protectedNames: ["AI"], kickModeOf: () => "kick", ...options });

test("asciiWords：NFKC、小寫，非 [a-z0-9] 一律當分隔", () => {
  assert.deepEqual(asciiWords("Kx9aiQ7"), ["kx9aiq7"]);
  assert.deepEqual(asciiWords("AI助理"), ["ai"]);
  assert.deepEqual(asciiWords("股市ＡＩ老師 dk2aio"), ["ai", "dk2aio"]);
  assert.deepEqual(asciiWords("A.I."), ["a", "i"]);
  assert.deepEqual(asciiWords(undefined), []);
  // normalizeGuardName 行為不變
  assert.equal(normalizeGuardName("A.I."), "ai");
});

test("受保護名 AI：整個單字才算相似", () => {
  for (const name of ["AI", "ai 助理", "AI助理", "小AI", "A.I.", "ＡＩ", "股市ＡＩ老師", "ai"]) {
    assert.equal(similarName(name, "AI"), true, name);
    assert.equal(similarName("AI", name), true, `對稱 ${name}`);
  }
  for (const name of ["Kx9aiQ7", "股市老師 dk2aio", "dk2aio", "Jaimie", "MyAI"]) {
    assert.equal(similarName(name, "AI"), false, name);
    assert.equal(similarName("AI", name), false, `對稱 ${name}`);
  }
});

test("關卡：亂碼含 ai 的暱稱照常放行刪文；AI 與 AI 助理仍暫緩", () => {
  const g = mkGate();
  g.note({ messageId: "m1", senderId: "pSCAM1", senderName: "Kx9aiQ7 老師" });
  g.note({ messageId: "m2", senderId: "pSCAM2", senderName: "AI" });
  g.note({ messageId: "m3", senderId: "pSCAM3", senderName: "AI 助理" });
  assert.equal(g.check(delFrame("m1")).allow, true);
  const r2 = g.check(delFrame("m2"));
  assert.equal(r2.allow, false);
  assert.equal(r2.reason, "protected-name-hold");
  const r3 = g.check(delFrame("m3"));
  assert.equal(r3.allow, false);
  assert.equal(r3.reason, "protected-name-hold");
});

test("中文受保護名不變：子字串規則照舊", () => {
  assert.equal(similarName("星光小幫手", "星光"), true);
  assert.equal(similarName("星", "星光"), false);
});

test("長 ASCII（>4）不變：仍以子字串比對", () => {
  assert.equal(similarName("xxBotStarxx", "BotStar"), true);
});

test("短 ASCII 3~4 字：整字比對；編輯距離規則不變", () => {
  assert.equal(similarName("Kev 陳", "Kev"), true);
  // 長度差 >1，編輯距離不適用，且 kev 不是整個單字
  assert.equal(similarName("kevlar99", "Kev"), false);
  // 編輯距離 ≤1（規則不變）
  assert.equal(similarName("Kevi", "Kev"), true);
  assert.equal(similarName("Mikey", "Mike"), true);
});

test("對抗：senderId 在 protectedIds 內，一律 protected-id，與名稱無關", () => {
  const g = mkGate({ protectedIds: new Set(["pFAKEPROT"]) });
  g.note({ messageId: "m9", senderId: "pFAKEPROT", senderName: "Kx9aiQ7" });
  const r = g.check(delFrame("m9"));
  assert.equal(r.allow, false);
  assert.equal(r.reason, "protected-id");
});
