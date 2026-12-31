// P2（Grok Bot 11/29 09:40 准離線開工）：各群最新訊息探測＋單則漏推快速補掃＋任何推播都算恢復。單元與範圍測試。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PUSH_FRAME_TYPES, PUSH_PROBE_DEFAULTS, pickProbeMissed, probeCallsPerHour, pushProbeOptions } from "../guard/push-probe.mjs";

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const msg = (id, ageSec, extra = {}) => ({ messageId: id, channelId: "cA", senderId: "pA", contentType: "NONE", text: "x", createdAt: NOW - ageSec * 1000, ...extra });

test("預設：每 3 分鐘、每群 5 則、至少 60 秒、群間隔 500ms；補掃開著才啟用", () => {
  assert.deepEqual(PUSH_PROBE_DEFAULTS, { intervalMinutes: 3, limit: 5, minAgeSeconds: 60, gapMs: 500 });
  assert.deepEqual(pushProbeOptions({ scanMinutes: 360 }), { enabled: true, intervalMs: 3 * MIN, limit: 5, minAgeMs: 60_000, gapMs: 500, maxAgeMs: 360 * MIN });
  assert.equal(pushProbeOptions({}).enabled, false);
  assert.equal(pushProbeOptions({ scanMinutes: 0 }).enabled, false);
  assert.equal(pushProbeOptions({ scanMinutes: 360, probe: false }).enabled, false, "catchUp.probe=false 是關閉開關");
  assert.equal(pushProbeOptions({ scanMinutes: 360, probeIntervalMinutes: 0 }).enabled, false);
});

test("config 覆寫；不合法值退回預設；limit 夾在 1–20 的整數", () => {
  const o = pushProbeOptions({ scanMinutes: 30, probeIntervalMinutes: 0.5, probeLimit: 3, probeMinAgeSeconds: 0, probeGapMs: 0 });
  assert.deepEqual(o, { enabled: true, intervalMs: 30_000, limit: 3, minAgeMs: 0, gapMs: 0, maxAgeMs: 30 * MIN });
  const bad = pushProbeOptions({ scanMinutes: 30, probeIntervalMinutes: -1, probeLimit: 999, probeMinAgeSeconds: "x", probeGapMs: null });
  assert.deepEqual(bad, { enabled: true, intervalMs: 3 * MIN, limit: 5, minAgeMs: 60_000, gapMs: 500, maxAgeMs: 30 * MIN });
  assert.equal(pushProbeOptions({ scanMinutes: 30, probeLimit: 0 }).limit, 5);
  assert.equal(pushProbeOptions({ scanMinutes: 30, probeLimit: 2.9 }).limit, 2);
});

test("pickProbeMissed：只挑沒處理過、夠舊、在範圍內的一般訊息，舊到新排序", () => {
  const page = [
    msg("ok2", 90), msg("ok1", 300),
    msg("handled", 200),
    msg("self", 200, { senderId: "uMe" }),
    msg("event", 200, { contentType: "CHATEVENT" }),
    msg("unsent", 200, { unsent: true }),
    msg("young", 30),
    msg("tooOld", 3 * 3600),
    msg("beforeStart", 1000),
    { messageId: 123, channelId: "cA", createdAt: NOW - 200_000 },
    { messageId: "noTime", channelId: "cA" },
    null,
  ];
  const got = pickProbeMissed(page, { handled: new Set(["handled"]), isSelf: (m) => m.senderId === "uMe", now: NOW, minAgeMs: 60_000, maxAgeMs: 2 * 3600_000, sinceMs: NOW - 600_000 });
  assert.deepEqual(got.map((m) => m.messageId), ["ok1", "ok2"]);
});

test("pickProbeMissed 對抗：非陣列、空頁、全部處理過 → 不觸發", () => {
  assert.deepEqual(pickProbeMissed(undefined), []);
  assert.deepEqual(pickProbeMissed({ length: 1, 0: msg("a", 100) }, { now: NOW }), []);
  assert.deepEqual(pickProbeMissed([], { now: NOW }), []);
  assert.deepEqual(pickProbeMissed([msg("a", 100), msg("b", 100)], { now: NOW, handled: new Set(["a", "b"]) }), []);
  // 剛好等於 minAge 算夠舊；差 1ms 不算
  assert.equal(pickProbeMissed([msg("e", 60)], { now: NOW, minAgeMs: 60_000 }).length, 1);
  assert.equal(pickProbeMissed([{ ...msg("f", 60), createdAt: NOW - 59_999 }], { now: NOW, minAgeMs: 60_000 }).length, 0);
});

test("每小時額外呼叫數：12 個守護群 × 每 3 分鐘 = 240；關閉或 0 群 = 0", () => {
  const o = pushProbeOptions({ scanMinutes: 360 });
  assert.equal(probeCallsPerHour(12, o), 240);
  assert.equal(probeCallsPerHour(13, o), 260);
  assert.equal(probeCallsPerHour(12, pushProbeOptions({ scanMinutes: 360, probeIntervalMinutes: 5 })), 144);
  assert.equal(probeCallsPerHour(12, pushProbeOptions({ scanMinutes: 360, probe: false })), 0);
  assert.equal(probeCallsPerHour(0, o), 0);
});

test("算「推播活著」的 frame 只限 LINE 服務主動推的；請求回應、踢人回應、清單不算", () => {
  assert.deepEqual([...PUSH_FRAME_TYPES].sort(), ["message", "message:edit", "message:unsend", "note:status"]);
  for (const t of ["member:removed", "history", "sent", "error", "channels", "auth:ready", "auth:state", "message:deleted"]) assert.equal(PUSH_FRAME_TYPES.has(t), false, t);
});

// ── 範圍：P2 只動「什麼時候補掃」，不碰踢／刪／計分／判決 ──
const guardSrc = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
const probeSrc = readFileSync(new URL("../guard/push-probe.mjs", import.meta.url), "utf8");
function p2Block() {
  const start = guardSrc.indexOf("// 各群最新訊息探測（guard/push-probe.mjs，P2，11/29）");
  const end = guardSrc.indexOf("// ── 生圖指令", start);
  assert.ok(start > 0 && end > start, "找得到 P2 區塊");
  return guardSrc.slice(start, end);
}
const FORBIDDEN = [/member:remove/, /message:delete/, /message:unsend"\s*,\s*requestId/, /sendKick/, /hr9Dispose/, /ruleScore/, /notifyAdmins/, /queue\.push/, /markSeen/, /kicked\./, /deleteMessage/, /score/i, /verdict/];

test("P2 區塊與 push-probe.mjs 不呼叫任何踢／刪／通知／計分／入佇列；補到的訊息只交給既有 processHistory", () => {
  const block = p2Block();
  for (const re of FORBIDDEN) { assert.equal(re.test(block), false, `guard.mjs P2 區塊不該出現 ${re}`); assert.equal(re.test(probeSrc), false, `push-probe.mjs 不該出現 ${re}`); }
  assert.match(block, /processHistory\(ws, page, base\)/);
  assert.match(block, /fetchGap\(ws, chatId, base\)/);
  // 探測送出的 frame 只有 history:fetch
  const types = [...(block + probeSrc).matchAll(/type:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(types)], ["history:fetch"]);
});

test("P2 在 guard.mjs 只加兩處：import 一行、frame 進來先記推播，其餘都在 P2 區塊內", () => {
  assert.equal((guardSrc.match(/from "\.\/push-probe\.mjs"/g) ?? []).length, 1);
  // 12/16 推播恢復修正：message:edit 改走 noteLiveFrame（守衛自己那則的編輯轉回不算），其餘推播 frame 照舊 noteLiveMessage。
  assert.equal((guardSrc.match(/PUSH_FRAME_TYPES\.has\(frame\.type\)\) \{ if \(frame\.type === "message:edit"\) noteLiveFrame\(frame\.message\); else noteLiveMessage\(\); \}/g) ?? []).length, 1);
  assert.equal((guardSrc.match(/probeRound|quickScanChat|pushProbe\b/g) ?? []).length, (p2Block().match(/probeRound|quickScanChat|pushProbe\b/g) ?? []).length, "P2 函式只在 P2 區塊內被呼叫");
});
