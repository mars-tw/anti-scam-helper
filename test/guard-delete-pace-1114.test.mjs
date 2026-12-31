// 反詐 11/14 提案，Grok Bot 06:53 准開工：刪除節奏與帳號限制冷卻（假時鐘、原始碼守門，不連網）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DeletePacer, RestrictionGuess, pacedFrame, restrictedReply, cooldownReportLine, deferredReportLine } from "../guard/delete-pace.mjs";

const guardSrc = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
const paceSrc = readFileSync(new URL("../guard/delete-pace.mjs", import.meta.url), "utf8");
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
function fakeClock(start = 1_000_000) {
  let t = start;
  const sleeps = [];
  return { now: () => t, advance: (ms) => { t += ms; }, sleeps, sleep: async (ms) => { sleeps.push(ms); t += ms; } };
}

// ── DeletePacer 節流 ─────────────────────────────────────────
test("節流：三次 slot() 放行時間間隔 ≥ minGapMs", async () => {
  const c = fakeClock();
  const p = new DeletePacer({ minGapMs: 3000, cooldownMs: 600_000, now: c.now, sleep: c.sleep });
  const t0 = c.now();
  const times = await Promise.all([p.slot(), p.slot(), p.slot()]);
  assert.equal(times[0], t0);
  assert.ok(times[1] - times[0] >= 3000);
  assert.ok(times[2] - times[1] >= 3000);
});

test("節流：閒置夠久後下一次不等待", async () => {
  const c = fakeClock();
  const p = new DeletePacer({ minGapMs: 3000, now: c.now, sleep: c.sleep });
  await p.slot();
  c.advance(5000);
  await p.slot();
  assert.deepEqual(c.sleeps, []);
});

test("節流：minGapMs=0 不等待", async () => {
  const c = fakeClock();
  const p = new DeletePacer({ minGapMs: 0, now: c.now, sleep: c.sleep });
  await Promise.all([p.slot(), p.slot(), p.slot()]);
  assert.deepEqual(c.sleeps, []);
});

// ── DeletePacer 冷卻 ─────────────────────────────────────────
test("冷卻：trip 後 coolingDown，時間到自動恢復", () => {
  const c = fakeClock();
  const p = new DeletePacer({ minGapMs: 0, cooldownMs: 600_000, now: c.now, sleep: c.sleep });
  assert.equal(p.coolingDown(), false);
  assert.equal(p.trip("message:delete"), true);
  assert.equal(p.coolingDown(), true);
  assert.equal(p.until(), 1_000_000 + 600_000);
  c.advance(599_999);
  assert.equal(p.coolingDown(), true);
  c.advance(1);
  assert.equal(p.coolingDown(), false);
});

test("冷卻：冷卻中再 trip 回 false 且不延長；到期後可再次 trip", () => {
  const c = fakeClock();
  const p = new DeletePacer({ cooldownMs: 600_000, now: c.now, sleep: c.sleep });
  assert.equal(p.trip("message:delete"), true);
  const until = p.until();
  c.advance(300_000);
  assert.equal(p.trip("message:send"), false);
  assert.equal(p.until(), until);
  c.advance(300_000);
  assert.equal(p.coolingDown(), false);
  assert.equal(p.trip("message:send"), true);
  assert.equal(p.until(), c.now() + 600_000);
});

test("節流與冷卻互不干擾：冷卻中 slot() 仍照節流放行（由 call() 決定要不要送）", async () => {
  const c = fakeClock();
  const p = new DeletePacer({ minGapMs: 3000, cooldownMs: 600_000, now: c.now, sleep: c.sleep });
  p.trip("message:send");
  const times = await Promise.all([p.slot(), p.slot()]);
  assert.ok(times[1] - times[0] >= 3000);
});

// ── 純函式 ───────────────────────────────────────────────────
test("restrictedReply：只有 detail === ACCOUNT_RESTRICTED 才算", () => {
  assert.equal(restrictedReply({ type: "error", code: "MESSAGE_DELETE_FAILED", detail: "ACCOUNT_RESTRICTED" }), true);
  assert.equal(restrictedReply({ type: "error", code: "SEND_FAILED", detail: "ACCOUNT_RESTRICTED" }), true);
});

test("對抗：NO_PERMISSION／NOT_FOUND／無 detail／RATE_LIMITED／TIMEOUT 不觸發冷卻", () => {
  assert.equal(restrictedReply({ type: "error", code: "NO_PERMISSION" }), false);
  assert.equal(restrictedReply({ type: "error", code: "NOT_FOUND" }), false);
  assert.equal(restrictedReply({ type: "error", code: "MESSAGE_DELETE_FAILED" }), false);
  assert.equal(restrictedReply({ type: "error", code: "SEND_FAILED" }), false);
  assert.equal(restrictedReply({ type: "error", code: "RATE_LIMITED" }), false);
  assert.equal(restrictedReply({ type: "error", code: "TIMEOUT" }), false);
  assert.equal(restrictedReply({ type: "error", code: "ACCOUNT_COOLDOWN" }), false);
  assert.equal(restrictedReply({ type: "error", code: "MESSAGE_DELETE_FAILED", detail: "OTHER" }), false);
  assert.equal(restrictedReply({ type: "message:deleted" }), false);
  assert.equal(restrictedReply(undefined), false);
  assert.equal(restrictedReply(null), false);
  assert.equal(restrictedReply("ACCOUNT_RESTRICTED"), false);
});

test("pacedFrame：只有 message:delete 要節流", () => {
  assert.equal(pacedFrame({ type: "message:delete", chatId: "c", messageId: "m" }), true);
  assert.equal(pacedFrame({ type: "member:remove", chatId: "c", messageId: "m" }), false);
  assert.equal(pacedFrame({ type: "message:send", chatId: "c", text: "x" }), false);
  assert.equal(pacedFrame({ type: "history:fetch" }), false);
  assert.equal(pacedFrame(undefined), false);
});

test("日報列不含訊息內容，待人工刪除清單要有 chatId／messageId", () => {
  const row = JSON.parse(deferredReportLine({ chatId: "c1", messageId: "m1", senderId: "u1", until: 1_600_000 }));
  assert.equal(row.kind, "delete-deferred-cooldown");
  assert.equal(row.chatId, "c1");
  assert.equal(row.messageId, "m1");
  assert.equal(deferredReportLine({ messageId: "m1" }), null);
  const cool = JSON.parse(cooldownReportLine({ until: 1_600_000, source: "message:delete" }));
  assert.equal(cool.kind, "account-restricted-cooldown");
  assert.equal(cool.source, "message:delete");
});

// ── 原始碼守門 ───────────────────────────────────────────────
test("守門：call() 內節流只套在 message:delete，踢人不進 slot()、不被冷卻擋", () => {
  const call = body("function call(ws, frame, timeoutMs = 30_000, hint) {");
  assert.ok(call.includes("const paced = pacedFrame(frame);"));
  assert.ok(call.includes("paced ? deletePacer.slot()"));
  assert.ok(call.includes("if (paced && deletePacer.coolingDown())"));
  // 士軒 11/14 11:45–11:50「所有刪除走 B1 節流」規則的刻意例外（需 Grok Bot 審）：
  // 刪文踢人送 member:remove（會連帶刪該則訊息）前也排 slot()，所以全檔恰好 2 次：call() 內 1 次、handleLureKick 內 1 次。
  assert.equal(count(guardSrc, "deletePacer.slot()"), 2);
  assert.equal(count(call, "deletePacer.slot()"), 1);
  const lureKick = body("async function handleLureKick(");
  assert.equal(count(lureKick, "deletePacer.slot()"), 1);
  assert.ok(!call.includes("member:remove"));
  const sendKick = body("function sendKick(ws, frame, hint) {");
  assert.ok(!sendKick.includes("slot("));
  assert.ok(!sendKick.includes("coolingDown"));
  assert.ok(!sendKick.includes("deletePacer"));
});

test("守門：trip 只來自 ACCOUNT_RESTRICTED 標記或 RestrictionGuess 推斷，NO_PERMISSION 不在觸發條件", () => {
  const call = body("function call(ws, frame, timeoutMs = 30_000, hint) {");
  assert.ok(call.includes('restrictedReply(reply) ? "detail" : paced && restrictionGuess.failed(frame.chatId, reply.code) ? "inferred" : undefined'));
  assert.ok(call.includes("restricted && deletePacer.trip("));
  assert.ok(call.includes('if (paced && reply.type === "message:deleted") restrictionGuess.ok(frame.chatId);'));
  assert.ok(!call.includes("NO_PERMISSION"));
  assert.equal(count(guardSrc, "deletePacer.trip("), 1);
  assert.ok(paceSrc.includes('detail === "ACCOUNT_RESTRICTED"'));
  const fnStart = paceSrc.indexOf("export function restrictedReply");
  const fnEnd = paceSrc.indexOf(END, fnStart);
  assert.ok(!paceSrc.slice(fnStart, fnEnd).includes("NO_PERMISSION"));
  assert.ok(call.includes('record({ action: "account-restricted-cooldown", until, source, basis: restricted })'));
});

test("守門：冷卻中 message:delete 在 call() 短路，回 ACCOUNT_COOLDOWN 並記 delete-deferred-cooldown", () => {
  const defer = body("function deferDeleteInCooldown(frame, hint) {");
  assert.ok(defer.includes('code: "ACCOUNT_COOLDOWN"'));
  assert.ok(defer.includes('action: "delete-deferred-cooldown"'));
  assert.ok(defer.includes("appendOpsReport("));
});

test("守門：gateHeld 含 ACCOUNT_COOLDOWN，且原本兩個碼不變；ACCOUNT_COOLDOWN 只由刪除短路產生", () => {
  const gate = body("function gateHeld(answer) {");
  assert.ok(gate.includes("ACCOUNT_COOLDOWN"));
  assert.ok(gate.includes("ENFORCEMENT_BLOCKED"));
  assert.ok(gate.includes("NO_KICK_SWITCH"));
  const defer = body("function deferDeleteInCooldown(frame, hint) {");
  assert.ok(defer.includes("ACCOUNT_COOLDOWN"));
  const sendKick = body("function sendKick(ws, frame, hint) {");
  assert.ok(!sendKick.includes("ACCOUNT_COOLDOWN"));
});

test("守門：deleteOnlyOnce 只在同分鐘整波（有 wave）才不預告、不逐則 done-deleted／link-delete-failed；單則晚到照舊逐則標", () => {
  const fn = body("async function deleteOnlyOnce(");
  assert.ok(fn.includes('const sameMinute = tag === "same-minute" && Boolean(wave);'));
  assert.ok(fn.includes('const anchor = deleted && tag !== "same-minute" ? rememberDeletionAnchor(message) : undefined;'));
  const single = body("async function deleteSameMinute(");
  assert.ok(single.includes('await deleteOnly(ws, message, entry, "same-minute", "suspect", wave);'));
  assert.ok(!single.includes("newSameMinuteWave()"));
  assert.ok(fn.includes("const preNotice = !sameMinute;"));
  assert.equal(count(fn, 'preNotify(ws, entry, "link-delete")'), 1);
  assert.ok(fn.includes('preNotice ? preNotify(ws, entry, "link-delete")'));
  assert.ok(fn.includes('if (!sameMinute) await notifyAdmins(ws, entry, "done-deleted"'));
  assert.ok(fn.includes('if (!sameMinute) await notifyAdmins(ws, entry, "link-delete-failed"'));
  assert.ok(!fn.includes('skip = "account-cooldown"'));
});

test("守門：同波合併成一則 done-deleted-batch，並加入 DONE_KINDS", () => {
  const doneLine = guardSrc.split(NL).find((l) => l.startsWith("const DONE_KINDS"));
  assert.ok(doneLine && doneLine.includes('"done-deleted-batch"'));
  assert.ok(doneLine.includes('"done-deleted"'));
  const batch = body("async function notifySameMinuteBatch(");
  assert.ok(batch.includes('"done-deleted-batch"'));
  assert.ok(batch.includes('"link-delete-failed"'));
  assert.ok(batch.includes("coolingDown()"));
  const neighbors = body("async function deleteAnchorNeighbors(ws, anchor) {");
  assert.ok(neighbors.includes("notifySameMinuteBatch(ws, anchor, wave)"));
  assert.ok(guardSrc.includes('kind === "done-deleted-batch"'));
});

test("守門：冷卻中同分鐘連鎖／踢後清理／暖身清理不再挑新目標", () => {
  const neighbors = body("async function deleteAnchorNeighbors(ws, anchor) {");
  assert.ok(neighbors.includes("deletePacer.coolingDown()"));
  assert.ok(neighbors.includes('"account-cooldown"'));
  const afterKick = body("async function sameMinuteAfterKick(ws, entry) {");
  assert.ok(afterKick.includes("deletePacer.coolingDown()"));
  assert.ok(afterKick.includes('"account-cooldown"'));
  const warmup = body("async function deleteWarmupBefore(ws, lureMessage, tag) {");
  assert.ok(warmup.includes("deletePacer.coolingDown()"));
  assert.ok(warmup.includes('"account-cooldown"'));
});

test("對抗：冷卻中強特徵判定／flag 記錄不受冷卻影響", () => {
  const same = body("async function deleteSameMinute(");
  assert.ok(!same.includes("coolingDown"));
  const flagAt = same.indexOf('action: "same-minute-flag"');
  const deleteAt = same.indexOf("deleteOnly(");
  assert.ok(flagAt > 0 && deleteAt > flagAt);
  const scam = body("async function deleteScamLinkOnce(ws, message, entry) {");
  assert.ok(!scam.includes("coolingDown"));
  assert.ok(scam.includes('action: "scam-link-flag"'));
});

test("守門：冷卻中只靜音刪除預告與刪除失敗通知，其他通知照常", () => {
  const line = guardSrc.split(NL).find((l) => l.startsWith("const COOLDOWN_QUIET_KINDS"));
  assert.ok(line);
  assert.ok(line.includes('"link-delete"') && line.includes('"link-delete-failed"'));
  assert.ok(!line.includes('"failed"') && !line.includes('"removed"') && !line.includes("done-deleted"));
  const notify = body("async function notifyAdmins(ws, entry, kind, { force = false } = {}) {");
  assert.ok(notify.includes("COOLDOWN_QUIET_KINDS.has(kind)"));
});

test("守門：link-score-only 那筆 record 帶 downgraded 與原決策", () => {
  const line = guardSrc.split(NL).find((l) => l.includes('action: "link-score-only"'));
  assert.ok(line);
  assert.ok(line.includes('downgraded: "link-score-only"'));
  assert.ok(line.includes('decision: entry.action ?? "delete"'));
});

test("守門：設定預設值與註解標示", () => {
  assert.ok(guardSrc.includes("restrictedCooldownMs: 600_000"));
  assert.ok(guardSrc.includes("minGapMs: 3000"));
  assert.ok(guardSrc.includes("config.deletePace"));
  assert.ok(paceSrc.includes("反詐 11/14 提案，Grok Bot 06:53 准開工"));
  assert.ok(!paceSrc.includes("士軒說"));
});

// ── 反詐 11/14：守衛端推斷帳號限制（不改 LINE 服務）──
function guessClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

test("推斷：同群 2 分鐘內剛成功刪 2 則，再 MESSAGE_DELETE_FAILED → 推斷為帳號限制（11/13–14 事故樣子）", () => {
  const c = guessClock();
  const g = new RestrictionGuess({ now: c.now });
  for (let i = 0; i < 5; i += 1) { g.ok("cA"); c.advance(6_000); }
  assert.equal(g.failed("cA", "MESSAGE_DELETE_FAILED"), true);
});

test("對抗：真的沒管理權限（前面沒有成功刪文，11/10 07:58 樣子）連三次失敗都不推斷", () => {
  const c = guessClock();
  const g = new RestrictionGuess({ now: c.now });
  for (let i = 0; i < 3; i += 1) { assert.equal(g.failed("cA", "MESSAGE_DELETE_FAILED"), false); c.advance(1_000); }
});

test("對抗：只成功 1 則、成功在別群、成功已超過 2 分鐘，都不推斷", () => {
  const c = guessClock();
  const g = new RestrictionGuess({ now: c.now });
  g.ok("cA");
  assert.equal(g.failed("cA", "MESSAGE_DELETE_FAILED"), false, "只 1 則");
  g.ok("cB"); g.ok("cB");
  assert.equal(g.failed("cC", "MESSAGE_DELETE_FAILED"), false, "別群");
  g.ok("cA");
  c.advance(120_001);
  assert.equal(g.failed("cA", "MESSAGE_DELETE_FAILED"), false, "超過視窗");
});

test("對抗：同群剛連刪成功，但錯誤碼是 NO_PERMISSION／RATE_LIMITED／TIMEOUT／ACCOUNT_COOLDOWN／SEND_FAILED 都不推斷", () => {
  const c = guessClock();
  const g = new RestrictionGuess({ now: c.now });
  g.ok("cA"); g.ok("cA");
  for (const code of ["NO_PERMISSION", "RATE_LIMITED", "TIMEOUT", "ACCOUNT_COOLDOWN", "SEND_FAILED", "NOT_FOUND", undefined]) assert.equal(g.failed("cA", code), false, String(code));
  assert.equal(g.failed(undefined, "MESSAGE_DELETE_FAILED"), false);
});

test("推斷參數可調：minRecentOk=3、windowMs=30 秒", () => {
  const c = guessClock();
  const g = new RestrictionGuess({ windowMs: 30_000, minRecentOk: 3, now: c.now });
  g.ok("cA"); g.ok("cA");
  assert.equal(g.failed("cA", "MESSAGE_DELETE_FAILED"), false);
  g.ok("cA");
  assert.equal(g.failed("cA", "MESSAGE_DELETE_FAILED"), true);
  c.advance(30_001);
  assert.equal(g.failed("cA", "MESSAGE_DELETE_FAILED"), false);
});

test("守門：本分支不改 LINE 服務（src/ 不引用 ACCOUNT_RESTRICTED）", () => {
  const hub = readFileSync(new URL("../src/ws/hub.ts", import.meta.url), "utf8");
  assert.ok(!hub.includes("ACCOUNT_RESTRICTED"));
  assert.ok(!hub.includes("isAccountRestricted"));
});
