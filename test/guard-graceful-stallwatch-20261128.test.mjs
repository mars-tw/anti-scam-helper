// 11/28 Grok Bot 12:43 裁示：A（守衛正常關閉 WS）＋B（即時推播停擺偵測，只加密補掃）單元測試。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LIVE_STALL_DEFAULTS, LiveStallWatch, liveStallOptions } from "../guard/live-stall.mjs";
import { installGracefulShutdown } from "../guard/shutdown.mjs";

const MIN = 60_000;
const clock = (start = 1_800_000_000_000) => { const c = { t: start, now: () => c.t, add: (ms) => { c.t += ms; } }; return c; };
const watch = (c, catchUp = { scanMinutes: 360 }) => new LiveStallWatch(liveStallOptions(catchUp), c.now);

// ── liveStallOptions ──
test("預設：靜默 10 分、至少 120 秒、加密補掃每 3 分；補掃開著才啟用", () => {
  assert.deepEqual(LIVE_STALL_DEFAULTS, { silentMinutes: 10, minAgeSeconds: 120, fastIntervalMinutes: 3 });
  assert.deepEqual(liveStallOptions({ scanMinutes: 360 }), { enabled: true, silentMs: 10 * MIN, minAgeSeconds: 120, fastMs: 3 * MIN });
  assert.equal(liveStallOptions({ scanMinutes: 0 }).enabled, false);
  assert.equal(liveStallOptions({}).enabled, false);
  assert.equal(liveStallOptions({ scanMinutes: 360, stallWatch: false }).enabled, false);
  assert.equal(liveStallOptions({ scanMinutes: 360, stallIntervalMinutes: 0 }).enabled, false);
});

test("config 覆寫與不合法值退回預設", () => {
  const o = liveStallOptions({ scanMinutes: 30, stallSilentMinutes: 0.5, stallMinAgeSeconds: 0, stallIntervalMinutes: 0.25 });
  assert.deepEqual(o, { enabled: true, silentMs: 30_000, minAgeSeconds: 0, fastMs: 15_000 });
  const bad = liveStallOptions({ scanMinutes: 30, stallSilentMinutes: -1, stallMinAgeSeconds: "x", stallIntervalMinutes: null });
  assert.deepEqual(bad, { enabled: true, silentMs: 10 * MIN, minAgeSeconds: 120, fastMs: 3 * MIN });
});

// ── LiveStallWatch：判定 ──
test("11/28 情境：最後即時 04:10:12，05:39 補掃找到 05:33:54 建立的訊息 → 疑似停推", () => {
  const c = clock(); const w = watch(c);
  w.noteLive();                         // 04:10:12 最後一則即時
  const last = c.t;
  c.add(89 * MIN);                      // 05:39:05
  const created = last + 83.7 * MIN;    // 05:33:54
  const r = w.noteCatchUpFound(created, Math.round((c.t - created) / 1000));
  assert.deepEqual(r, { suspected: true, silentMinutes: 89, missed: 1 });
  assert.equal(w.suspected, true);
  // 同一段停推再找到不會重複回報，只累計
  assert.equal(w.noteCatchUpFound(created + 1000, 300), null);
  assert.equal(w.missed, 2);
});

test("靜默不到 10 分：補掃找到的漏網訊息（平時約 1.6% 零星漏推）不算停推", () => {
  const c = clock(); const w = watch(c);
  w.noteLive(); c.add(9 * MIN + 59_000);
  assert.equal(w.noteCatchUpFound(c.t - 5 * MIN, 300), null);
  assert.equal(w.suspected, false);
  assert.equal(w.missed, 0);
});

test("剛好靜默 10 分（邊界）就算", () => {
  const c = clock(); const w = watch(c);
  w.noteLive(); c.add(10 * MIN);
  assert.ok(w.noteCatchUpFound(c.t - 3 * MIN, 180));
});

test("建立時間早於最後一則即時訊息（守衛停機期間的訊息）不算", () => {
  const c = clock(); const w = watch(c);
  const before = c.t - 1000;
  w.noteLive(); c.add(30 * MIN);
  assert.equal(w.noteCatchUpFound(before, 1801), null);
  assert.equal(w.noteCatchUpFound(c.t - 30 * MIN, 1800), null, "等於最後即時時間也不算");
  assert.equal(w.suspected, false);
});

test("建立未滿 120 秒（推播可能還在路上）不算；滿 120 秒算", () => {
  const c = clock(); const w = watch(c);
  w.noteLive(); c.add(20 * MIN);
  assert.equal(w.noteCatchUpFound(c.t - 119_000, 119), null);
  assert.ok(w.noteCatchUpFound(c.t - 120_000, 120));
});

test("非數字的 createdAt／ageSeconds 不算；補掃關閉時不判斷", () => {
  const c = clock(); const w = watch(c);
  w.noteLive(); c.add(20 * MIN);
  assert.equal(w.noteCatchUpFound(undefined, 300), null);
  assert.equal(w.noteCatchUpFound(c.t - 5 * MIN, NaN), null);
  const off = watch(c, { scanMinutes: 0 });
  c.add(20 * MIN);
  assert.equal(off.noteCatchUpFound(c.t - 5 * MIN, 300), null);
  assert.equal(off.dueFastCatchUp(), false);
});

test("守衛剛啟動：最後即時時間從啟動算起（不會把啟動前的訊息當停推）", () => {
  const c = clock(); const started = c.t; const w = watch(c);
  c.add(15 * MIN);
  assert.equal(w.noteCatchUpFound(started - 60_000, 16 * 60), null);
  assert.ok(w.noteCatchUpFound(started + 2 * MIN, 13 * 60));
});

// ── 加密補掃節拍與恢復 ──
test("疑似停推後每 3 分鐘才到期一次；恢復後不再到期", () => {
  const c = clock(); const w = watch(c);
  w.noteLive(); c.add(20 * MIN);
  assert.equal(w.dueFastCatchUp(), false, "還沒判定停推");
  w.noteCatchUpFound(c.t - 5 * MIN, 300);
  assert.equal(w.dueFastCatchUp(), false, "剛補掃完，不立刻再跑");
  c.add(3 * MIN - 1); assert.equal(w.dueFastCatchUp(), false);
  c.add(1); assert.equal(w.dueFastCatchUp(), true);
  assert.equal(w.dueFastCatchUp(), false, "同一刻不重複");
  c.add(3 * MIN); assert.equal(w.dueFastCatchUp(), true);
  c.add(MIN);
  assert.deepEqual(w.noteLive(), { recovered: true, stalledMinutes: 7 });
  assert.equal(w.suspected, false);
  c.add(10 * MIN); assert.equal(w.dueFastCatchUp(), false);
  assert.equal(w.noteLive(), null, "沒停推時收到即時訊息不回報恢復");
});

test("tickMs：fastMs 的三分之一，夾在 200 ms～30 秒", () => {
  assert.equal(watch(clock()).tickMs(), 30_000);
  assert.equal(watch(clock(), { scanMinutes: 1, stallIntervalMinutes: 0.01 }).tickMs(), 200);
  assert.equal(watch(clock(), { scanMinutes: 1, stallIntervalMinutes: 0.05 }).tickMs(), 1000);
});

// ── installGracefulShutdown ──
class FakeWs extends EventEmitter {
  constructor(state = 1, { echo = true } = {}) { super(); this.readyState = state; this.closed = []; this.echo = echo; }
  close(code, reason) { this.closed.push([code, reason]); this.readyState = 2; if (this.echo) setImmediate(() => { this.readyState = 3; this.emit("close", code, reason); }); }
}
const fakeProc = () => new EventEmitter();
const waitFor = (fn, ms = 2000) => new Promise((done, fail) => { const t0 = Date.now(); const tick = () => fn() ? done() : Date.now() - t0 > ms ? fail(new Error("timeout")) : setTimeout(tick, 5); tick(); });

test("SIGTERM：先存檔、再送 1001 guard restart，收到 close 立即 exit(0)", async () => {
  const proc = fakeProc(); const ws = new FakeWs(); const order = []; const exits = [];
  installGracefulShutdown({ proc, getWs: () => ws, save: () => order.push("save"), exit: (c) => { order.push("exit"); exits.push(c); }, delayMs: 5000 });
  const t0 = Date.now();
  proc.emit("SIGTERM");
  await waitFor(() => exits.length === 1);
  assert.deepEqual(ws.closed, [[1001, "guard restart"]]);
  assert.deepEqual(order, ["save", "exit"]);
  assert.deepEqual(exits, [0]);
  assert.ok(Date.now() - t0 < 1000, "不用等到 delayMs");
});

test("對方不回 close：最多等 delayMs 就 exit(0)，只 exit 一次", async () => {
  const proc = fakeProc(); const ws = new FakeWs(1, { echo: false }); const exits = [];
  installGracefulShutdown({ proc, getWs: () => ws, exit: (c) => exits.push(c), delayMs: 50 });
  proc.emit("SIGTERM");
  assert.deepEqual(exits, []);
  await waitFor(() => exits.length === 1);
  await new Promise((d) => setTimeout(d, 80));
  assert.deepEqual(exits, [0]);
});

test("WS 沒連上／已關閉／沒有 WS：立刻 exit(0)，不呼叫 close", () => {
  for (const ws of [new FakeWs(0), new FakeWs(3), undefined]) {
    const proc = fakeProc(); const exits = [];
    installGracefulShutdown({ proc, getWs: () => ws, exit: (c) => exits.push(c) });
    proc.emit("SIGTERM");
    assert.deepEqual(exits, [0]);
    if (ws) assert.deepEqual(ws.closed, []);
  }
});

test("存檔丟錯、getWs 丟錯（暫時性死區）、close 丟錯：照樣 exit(0)", () => {
  const exits = [];
  const p1 = fakeProc();
  installGracefulShutdown({ proc: p1, getWs: () => { throw new ReferenceError("tdz"); }, save: () => { throw new Error("disk"); }, exit: (c) => exits.push(c) });
  p1.emit("SIGTERM");
  const p2 = fakeProc(); const ws = new FakeWs(); ws.close = () => { throw new Error("boom"); };
  installGracefulShutdown({ proc: p2, getWs: () => ws, exit: (c) => exits.push(c) });
  p2.emit("SIGINT");
  assert.deepEqual(exits, [0, 0]);
});

test("重複訊號（SIGTERM 後又 SIGINT）只處理一次", async () => {
  const proc = fakeProc(); const ws = new FakeWs(); const exits = []; let saves = 0;
  installGracefulShutdown({ proc, getWs: () => ws, save: () => saves++, exit: (c) => exits.push(c) });
  proc.emit("SIGTERM"); proc.emit("SIGINT"); proc.emit("SIGTERM");
  await waitFor(() => exits.length >= 1);
  await new Promise((d) => setTimeout(d, 30));
  assert.equal(saves, 1); assert.equal(ws.closed.length, 1); assert.deepEqual(exits, [0]);
});

// ── 範圍守門：B 只改補掃間隔，不碰踢／刪／計分 ──
const src = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
const liveSrc = readFileSync(new URL("../guard/live-stall.mjs", import.meta.url), "utf8");
const shutdownSrc = readFileSync(new URL("../guard/shutdown.mjs", import.meta.url), "utf8");

test("guard.mjs 的停推區塊只呼叫 periodicCatchUp 與 record／console，不碰踢／刪／計分", () => {
  const start = src.indexOf("const liveStall = new LiveStallWatch(");
  const end = src.indexOf("\n}\n", src.indexOf("if (liveStall.options.enabled)")) + 3;
  assert.ok(start > 0 && end > start);
  const block = src.slice(start, end);
  assert.match(block, /void periodicCatchUp\(\)/);
  assert.doesNotMatch(block, /kick|remove|delete|score|enforce|handle\(|queue\.push|message:send|notify|verdict/i);
  assert.doesNotMatch(liveSrc + shutdownSrc, /kick|member:remove|message:delete|score|verdict|send\(/i);
});

test("guard.mjs 接線：即時訊息一進來就 noteLiveFrame（12/16 起守衛自己送出、LINE 服務轉回的不算）；catch-up-scan 記錄後 noteCatchUpFound；檔尾安裝正常關閉", () => {
  assert.match(src, /case "message": \{\n\s+const \{ message \} = frame;\n\s+noteLiveFrame\(message\);/);
  // noteLiveFrame 沒有 messageId 就照舊算即時；有的話只認 LINE 服務回的 sent id（sentByBot／sentWaiting），不看暱稱或內容。
  assert.match(src, /function noteLiveFrame\(message\) \{\n\s+const messageId = message\?\.messageId;\n\s+if \(!messageId\) \{ noteLiveMessage\(\); return; \}/);
  assert.match(src, /function isGuardSentId\(messageId\) \{\n\s+return Boolean\(messageId\) && \(sentByBot\.has\(messageId\) \|\| sentWaiting\.has\(messageId\)\);/);
  assert.match(src, /record\(\{ action: "catch-up-scan"[^\n]*\n\s+noteCatchUpFound\(message, Math\.round\(\(Date\.now\(\) - message\.createdAt\) \/ 1000\)\);\n\s+queue\.push\(message\);/);
  assert.match(src.trimEnd(), /installGracefulShutdown\(\{ getWs: \(\) => currentWs, save: \(\) => memory\?\.save\(\), openState: WebSocket\.OPEN \}\);$/);
  assert.doesNotMatch(src, /process\.on\(signal, \(\) => \{ try \{ memory\.save\(\); \} catch \{\} process\.exit\(0\); \}\)/, "舊的直接 exit 訊號處理已移除");
  assert.equal((src.match(/process\.on\("SIG(INT|TERM)"/g) ?? []).length, 0, "guard.mjs 不再自己註冊 SIGINT／SIGTERM");
  assert.doesNotMatch(src, /\["SIGINT", "SIGTERM"\]\) process\.on/);
});
