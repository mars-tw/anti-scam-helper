// 11/22 Grok Bot 核准窄版：同群同一人因冒名刪文成功後，視窗內後續帶連結／QR 餌才刪（只刪不踢、不加公告）；
// 純文字無餌維持暫緩；暫緩時不先預告「要刪」。假 ID、假網址，不連外網。
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "../guard/node_modules/ws/wrapper.mjs";
import { makeEnforcementGate } from "../guard/enforcement-gate.mjs";
import {
  FORGED_FOLLOWUP_WINDOW_MS,
  forgedNameBait,
  forgedNameFollowupDecision,
  makeForgedFollowupLedger,
  shouldAnnounceDeletePreNotice,
} from "../guard/forged-name-delete.mjs";

const INVITE = "https://line.me/ti/g2/FakeFollowupToken1122";
const SHORT = "https://bit.ly/FollowupZz9";

// ---- 純函式 ----
test("後續判斷：無先前刪文、純文字、缺欄位都不刪", () => {
  const ledger = makeForgedFollowupLedger({ now: () => 1_000 });
  assert.equal(forgedNameFollowupDecision({ chatId: "cA", senderId: "pFake", text: INVITE, ledger }).act, false);
  ledger.record({ chatId: "cA", senderId: "pFake" });
  assert.equal(forgedNameFollowupDecision({ chatId: "cA", senderId: "pFake", text: "大家好", ledger }).act, false);
  assert.equal(forgedNameFollowupDecision({ chatId: "cA", senderId: "pFake", text: "大家好", ledger }).reason, "no-bait");
  assert.equal(forgedNameFollowupDecision({ chatId: "cA", senderId: "", text: INVITE, ledger }).act, false);
  assert.equal(forgedNameFollowupDecision({ chatId: "", senderId: "pFake", text: INVITE, ledger }).act, false);
  assert.equal(forgedNameBait({ text: "大家好" }).bait, false);
});

test("後續判斷：同群同帳號已刪成功，後續 line.me 或 QR 餌要刪", () => {
  const ledger = makeForgedFollowupLedger({ now: () => 1_000 });
  ledger.record({ chatId: "cA", senderId: "pFake" });
  const link = forgedNameFollowupDecision({ chatId: "cA", senderId: "pFake", text: `來 ${INVITE}`, ledger });
  assert.equal(link.act, true);
  assert.equal(link.reason, "forged-name-followup");
  const qr = forgedNameFollowupDecision({ chatId: "cA", senderId: "pFake", text: "", qrContent: INVITE, ledger });
  assert.equal(qr.act, true);
  const short = forgedNameFollowupDecision({ chatId: "cA", senderId: "pFake", text: SHORT, ledger });
  assert.equal(short.act, true);
});

test("後續判斷：同名不同 userId 不刪；跨群不誤用", () => {
  const ledger = makeForgedFollowupLedger({ now: () => 1_000 });
  ledger.record({ chatId: "cA", senderId: "pFake" });
  assert.equal(forgedNameFollowupDecision({ chatId: "cA", senderId: "pOther", text: INVITE, ledger }).act, false);
  assert.equal(forgedNameFollowupDecision({ chatId: "cA", senderId: "pOther", text: INVITE, ledger }).reason, "no-prior-delete");
  assert.equal(forgedNameFollowupDecision({ chatId: "cB", senderId: "pFake", text: INVITE, ledger }).act, false);
});

test("後續判斷：窗口過期不刪；視窗內再 record 會續期", () => {
  let t = 10_000;
  const ledger = makeForgedFollowupLedger({ windowMs: FORGED_FOLLOWUP_WINDOW_MS, now: () => t });
  ledger.record({ chatId: "cA", senderId: "pFake" });
  t += FORGED_FOLLOWUP_WINDOW_MS - 1;
  assert.equal(forgedNameFollowupDecision({ chatId: "cA", senderId: "pFake", text: INVITE, ledger }).act, true);
  t += 2;
  assert.equal(forgedNameFollowupDecision({ chatId: "cA", senderId: "pFake", text: INVITE, ledger }).act, false);
  t = 50_000;
  ledger.record({ chatId: "cA", senderId: "pFake" });
  t += 1_000;
  ledger.record({ chatId: "cA", senderId: "pFake" });
  t += FORGED_FOLLOWUP_WINDOW_MS - 500;
  assert.equal(ledger.has({ chatId: "cA", senderId: "pFake" }), true);
  t += 1_000;
  assert.equal(ledger.has({ chatId: "cA", senderId: "pFake" }), false);
});

test("後續帳本：缺欄位不寫入；上限約 max，過期丟掉", () => {
  let t = 0;
  const ledger = makeForgedFollowupLedger({ windowMs: 1000, max: 5, now: () => t });
  assert.equal(ledger.record({ chatId: "cA" }), false);
  assert.equal(ledger.record({ senderId: "pFake" }), false);
  for (let i = 0; i < 20; i += 1) { t += 1; ledger.record({ chatId: "cA", senderId: `p${i}` }); }
  assert.ok(ledger.size() <= 5);
  t += 5000;
  assert.equal(ledger.has({ chatId: "cA", senderId: "p19" }), false);
});

test("暫緩時不發預告；整波、安靜刪也不發；其餘才發", () => {
  assert.equal(shouldAnnounceDeletePreNotice({ wouldHold: true }), false);
  assert.equal(shouldAnnounceDeletePreNotice({ sameMinuteWave: true }), false);
  assert.equal(shouldAnnounceDeletePreNotice({ quiet: true }), false);
  assert.equal(shouldAnnounceDeletePreNotice({ wouldHold: true, quiet: false, sameMinuteWave: false }), false);
  assert.equal(shouldAnnounceDeletePreNotice({}), true);
  assert.equal(shouldAnnounceDeletePreNotice({ wouldHold: false, quiet: false, sameMinuteWave: false }), true);
});

test("gate：後續帶 hint 才放行刪文；不帶 hint 仍暫緩；踢人仍擋", () => {
  const g = makeEnforcementGate({
    kickModeOf: () => "kick",
    protectedIds: new Set(["pAdm"]),
    protectedNames: ["BotStar"],
    self: "me",
  });
  const who = { senderId: "pFake", senderName: "BotStar" };
  assert.equal(g.check({ type: "message:delete", chatId: "cA", messageId: "m2" }, who).reason, "protected-name-hold");
  assert.equal(g.check({ type: "message:delete", chatId: "cA", messageId: "m2" }, { ...who, forgedNameDelete: true }).allow, true);
  assert.equal(g.check({ type: "member:remove", chatId: "cA", userId: "pFake" }, { ...who, forgedNameDelete: true }).allow, false);
  assert.equal(g.check({ type: "message:delete", chatId: "cA", messageId: "m2" }, { senderId: "pAdm", senderName: "BotStar", forgedNameDelete: true }).reason, "protected-id");
});

// ---- e2e（假 LLM、假 WS、NET_MOCK）----
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NET_MOCK = new URL("./fixtures/net-mock-text-invite-1110.mjs", import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (id, o = {}) => ({ messageId: id, channelId: "cA", senderId: "pFake", senderName: "BotStar", ...o });

function readLogs(logDir) {
  if (!existsSync(logDir)) return [];
  const out = [];
  for (const name of readdirSync(logDir)) {
    if (!name.startsWith("guard-") || !name.endsWith(".jsonl")) continue;
    for (const line of readFileSync(join(logDir, name), "utf8").split("\n")) if (line.trim()) { try { out.push(JSON.parse(line)); } catch { /* 寫到一半的 log 行：略過，下一輪輪詢再讀 */ } }
  }
  return out;
}

async function runGuard({ live = [], config: extra = {}, waitMs = 8000, gapMs = 400, kickMode = "notify" } = {}) {
  const llm = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: "OK\n正常" } }] })); });
  });
  await new Promise((done) => llm.listen(0, "127.0.0.1", done));
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((done) => wss.on("listening", done));
  const frames = [];
  let seq = 0;
  let liveSent = false;
  wss.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "auth:ready", profile: { userId: "uMe", displayName: "bot" } }));
    socket.send(JSON.stringify({ type: "channels", channels: [{ channelId: "cA", name: "社群甲", kind: "square" }] }));
    socket.on("message", (data) => {
      const f = JSON.parse(data.toString());
      frames.push(f);
      if (f.type === "history:fetch") socket.send(JSON.stringify({ type: "history", requestId: f.requestId, chatId: f.chatId, messages: [], hasMore: false }));
      else if (f.type === "message:send") socket.send(JSON.stringify({ type: "sent", requestId: f.requestId, messageId: `sent${++seq}` }));
      else if (f.type === "member:remove") socket.send(JSON.stringify({ type: "member:removed", requestId: f.requestId, chatId: f.chatId, messageId: f.messageId, memberId: "x", messageDeleted: true }));
      else if (f.type === "message:delete") socket.send(JSON.stringify({ type: "message:deleted", requestId: f.requestId }));
      else if (f.type === "invite:own") socket.send(JSON.stringify({ type: "invite:own", requestId: f.requestId, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] }));
      else if (f.type === "invite:lookup") socket.send(JSON.stringify({ type: "invite:lookup", requestId: f.requestId, chatId: f.chatId, found: false }));
      else if (f.type === "media:fetch") socket.send(JSON.stringify({ type: "error", requestId: f.requestId, code: "NOT_FOUND" }));
    });
    if (!liveSent) {
      liveSent = true;
      (async () => {
        await sleep(500);
        for (const m of live) {
          if (socket.readyState !== 1) break;
          socket.send(JSON.stringify({ type: "message", message: { contentType: "NONE", channelKind: "square", ...m, createdAt: m.createdAt ?? Date.now() } }));
          await sleep(gapMs);
        }
      })();
    }
  });
  const dir = mkdtempSync(join(tmpdir(), "guard-forged-followup-1122-"));
  const model = { backend: "openai", baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: "fake", apiKeyEnv: "" };
  const logDir = join(dir, "logs");
  const config = {
    dryRun: false, localScreenAll: true, kickPolicy: "strict", strongScore: 6, reviewScore: 3, notifyScore: 3,
    deleteMessage: true, kickMode,
    llm: model, review: model, patterns: { enabled: false }, qr: { enabled: false }, logDir,
    // 名字只放在 protectedIds（與線上受保護管理員相近），不放 protectedNames，才能走到同分鐘路徑。
    protectedIds: [{ id: "pAdm", name: "BotStar" }],
    whitelist: ["pWL"],
    notify: { enabled: true, chats: ["cA"], cooldownSeconds: 0, beforeActionMs: 10.5, retryDelayMs: 10, backoffMs: 10 },
    deletePace: { minGapMs: 50, restrictedCooldownMs: 600_000, retryAfterCooldown: false },
    catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
    ...extra,
  };
  const cfgPath = join(dir, "guard.config.json");
  config.highRisk9 = { impersonationNarrowScope: false, ...(config.highRisk9 ?? {}) }; // 12:07 收窄版（Grok Bot 13:35 也套到 forged-name-delete）預設開；本檔驗的是舊的偽造名刪文規則，所以測試設定關掉收窄（新規則見 guard-impinvite-5cat-1127.test.mjs F 段）
  writeFileSync(cfgPath, JSON.stringify(config));
  const child = spawn(process.execPath, ["--import", NET_MOCK, "guard/guard.mjs", cfgPath], {
    cwd: ROOT,
    env: {
      ...process.env, LINEJS_TOKEN: "test",
      GUARD_NO_KICK_FILE: join(dir, "no-GUARD_NO_KICK"),
      GUARD_NO_KICK_CHATS_FILE: join(dir, "no-GUARD_NO_KICK_CHATS"),
      LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`,
    },
    stdio: "ignore",
  });
  try {
    await sleep(waitMs);
    const exited = child.exitCode !== null ? Promise.resolve() : new Promise((done) => child.once("exit", done));
    child.kill();
    await exited;
    const logs = readLogs(logDir);
    return {
      removes: frames.filter((f) => f.type === "member:remove"),
      deletes: frames.filter((f) => f.type === "message:delete"),
      sends: frames.filter((f) => f.type === "message:send"),
      logs,
    };
  } finally {
    child.kill();
    llm.closeAllConnections?.();
    wss.close();
    llm.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && x.messageId === id);
const notifiedKind = (r, kind, id) => r.logs.some((x) => x.action === "notified" && x.kind === kind && x.messageId === id);
const deleteIds = (r) => r.deletes.map((f) => f.messageId);

test("E1 已刪過帳號後續帶 line.me：要刪、不踢、不加後續公告", async () => {
  const r = await runGuard({
    live: [
      msg("m1", { text: `來 ${INVITE}` }),
      msg("m2", { text: `再來 ${INVITE}` }),
    ],
    waitMs: 9000,
  });
  assert.equal(r.removes.length, 0);
  assert.ok(deleteIds(r).includes("m1"));
  assert.ok(deleteIds(r).includes("m2"));
  assert.ok(hasLog(r, "forged-name-deleted", "m1"));
  assert.ok(hasLog(r, "forged-name-followup-deleted", "m2") || hasLog(r, "forged-name-deleted", "m2"));
  assert.equal(notifiedKind(r, "link-delete", "m2"), false);
  assert.equal(notifiedKind(r, "done-deleted", "m2"), false);
});

test("E2 已刪過帳號後續純文字無餌：不刪；暫緩時不發預告", async () => {
  const r = await runGuard({
    live: [
      msg("m1", { text: `來 ${INVITE}` }),
      msg("m3", { text: "大家早安" }),
    ],
    waitMs: 9000,
  });
  assert.equal(r.removes.length, 0);
  assert.ok(deleteIds(r).includes("m1"));
  assert.equal(deleteIds(r).includes("m3"), false);
  assert.equal(hasLog(r, "forged-name-followup-deleted", "m3"), false);
  assert.equal(notifiedKind(r, "link-delete", "m3"), false);
  const hold = r.logs.some((x) => x.messageId === "m3" && (x.action === "enforcement-hold" || x.reason === "protected-name-hold" || x.action === "same-minute-delete-failed"));
  assert.ok(hold || r.logs.some((x) => x.messageId === "m3" && x.action === "same-minute-flag") || r.logs.some((x) => x.messageId === "m3" && String(x.action ?? "").includes("hold")), "plain follow-up should be deferred or not deleted");
});

test("E3 已刪過帳號後續 QR 餌：要刪、不踢", async () => {
  const r = await runGuard({
    live: [
      msg("m1", { text: `來 ${INVITE}` }),
      msg("m4", { contentType: "IMAGE", text: "", qrContent: INVITE }),
    ],
    waitMs: 9000,
  });
  assert.equal(r.removes.length, 0);
  assert.ok(deleteIds(r).includes("m1"));
  assert.ok(deleteIds(r).includes("m4"));
  assert.equal(notifiedKind(r, "link-delete", "m4"), false);
});

test("E4 真管理員 ID 的後續訊息不刪不踢", async () => {
  const r = await runGuard({
    live: [
      msg("m1", { text: `來 ${INVITE}` }),
      msg("m5", { senderId: "pAdm", senderName: "BotStar", text: `來 ${INVITE}` }),
    ],
    waitMs: 9000,
  });
  assert.equal(r.removes.length, 0);
  assert.ok(deleteIds(r).includes("m1"));
  assert.equal(deleteIds(r).includes("m5"), false);
  assert.equal(hasLog(r, "forged-name-deleted", "m5"), false);
  assert.equal(hasLog(r, "forged-name-followup-deleted", "m5"), false);
});

test("E5 同名不同 userId：不會只因別人被刪過就刪他的純文字；他自己帶餌仍走既有規則 A", async () => {
  const plain = await runGuard({
    live: [
      msg("m1", { senderId: "pFake", text: `來 ${INVITE}` }),
      msg("m6", { senderId: "pOther", senderName: "BotStar", text: "嗨" }),
    ],
    waitMs: 9000,
  });
  assert.equal(plain.removes.length, 0);
  assert.ok(deleteIds(plain).includes("m1"));
  assert.equal(deleteIds(plain).includes("m6"), false);
  assert.equal(notifiedKind(plain, "link-delete", "m6"), false);

  const bait = await runGuard({
    live: [msg("m7", { senderId: "pOther", senderName: "BotStar", text: `來 ${INVITE}` })],
    waitMs: 8000,
  });
  assert.equal(bait.removes.length, 0);
  assert.ok(deleteIds(bait).includes("m7"));
  assert.ok(hasLog(bait, "forged-name-deleted", "m7"));
});

test("E6 白名單／excludeChats／warnOnly／kill switch：既有跳過規則照舊，且不踢", async () => {
  const wl = await runGuard({
    live: [msg("m1", { senderId: "pWL", senderName: "BotStar", text: `來 ${INVITE}` })],
    waitMs: 7000,
  });
  assert.equal(wl.removes.length, 0);
  assert.equal(deleteIds(wl).includes("m1"), false);

  const ex = await runGuard({
    config: { kickScope: { excludeChats: ["cA"] } },
    live: [msg("m1", { text: `來 ${INVITE}` })],
    waitMs: 7000,
  });
  assert.equal(ex.removes.length, 0);
  assert.equal(ex.deletes.length, 0);

  const warn = await runGuard({
    config: { groupPolicies: { cA: { warnOnly: true } } },
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(warn.removes.length, 0);
  assert.equal(warn.deletes.length, 0);

  const kill = await runGuard({
    config: { enforcement: { killSwitch: true } },
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(kill.removes.length, 0);
  assert.equal(kill.deletes.length, 0);

  const learn = await runGuard({
    config: { groupPolicies: { cA: { learnOnly: true } } },
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 7000,
  });
  assert.equal(learn.removes.length, 0);
  assert.equal(learn.deletes.length, 0);

  const nodel = await runGuard({
    config: { questionRedact: { noDeleteChats: ["cA"] } },
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(nodel.removes.length, 0);
  assert.equal(nodel.deletes.length, 0);
});
