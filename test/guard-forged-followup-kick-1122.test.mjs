// 11/22 士軒 18:03–18:10：礦工群冒名刪後再貼連結／QR 可踢；三機器人 ID 與活躍度達標不踢；改暱稱成名單名字仍踢。
// 假資料、假 LLM、假 WS，不連外網、不打付費 API。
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
import { HAO_FIXTURE as HAO_NO_AUTO_KICK, haoPolicies } from "./hao-fixture.mjs";
import { kickScopeDecision, KICK_FORGED_FOLLOWUP } from "../guard/kick-scope.mjs";
import {
  followupKickActivityExempt,
  forgedFollowupInKickChat,
  forgedFollowupNeverNameHit,
  forgedFollowupNeverUser,
  makeFollowupActivityStore,
  parseFollowupKickActiveExempt,
  taipeiNoonMs,
} from "../guard/forged-followup-kick.mjs";
import { makeForgedFollowupLedger, forgedNameFollowupDecision } from "../guard/forged-name-delete.mjs";

const INVITE = "https://line.me/ti/g2/FakeFollowupToken1122";
const SHORT = "https://bit.ly/FollowupZz9";
const HAO = HAO_NO_AUTO_KICK[0].chatId;
const NEVER_NAMES = ["好春", "好冷", "星語"];

const noon = (day) => taipeiNoonMs(day);
const now0 = noon("2026-11-22");

test("活躍度純函式：39 則不過、40 則過（lifetime）", () => {
  const ts = Array.from({ length: 40 }, (_, i) => now0 - i * 86_400_000);
  assert.equal(followupKickActivityExempt({ timestampsMs: ts.slice(0, 39), now: now0 }).exempt, false);
  const hit = followupKickActivityExempt({ timestampsMs: ts, now: now0 });
  assert.equal(hit.exempt, true);
  assert.equal(hit.reason, "active-lifetime");
});

test("活躍度純函式：14 天內 20 則且 5 個不同日才過；4 日或 19 則不過", () => {
  const days5 = ["2026-11-10", "2026-11-12", "2026-11-14", "2026-11-16", "2026-11-18"];
  const ts20 = days5.flatMap((d) => Array(4).fill(noon(d)));
  const win = followupKickActivityExempt({ timestampsMs: ts20, now: now0, lifetimeMinMessages: 40 });
  assert.equal(win.exempt, true);
  assert.equal(win.reason, "active-window");
  assert.equal(win.windowCount, 20);
  assert.equal(win.windowDaysHit, 5);
  const ts19 = ts20.slice(0, 19);
  assert.equal(followupKickActivityExempt({ timestampsMs: ts19, now: now0 }).exempt, false);
  const days4 = days5.slice(0, 4).flatMap((d) => Array(5).fill(noon(d)));
  assert.equal(followupKickActivityExempt({ timestampsMs: days4, now: now0 }).exempt, false);
});

test("活躍度純函式：同一 userId 的時間戳合併算，與顯示名稱無關；dayCounts 亦可", () => {
  const dayCounts = { "2026-11-01": 40 };
  const hit = followupKickActivityExempt({ dayCounts, now: now0, lifetimeTotal: 40 });
  assert.equal(hit.exempt, true);
  assert.equal(hit.reason, "active-lifetime");
});

test("活躍度純函式：僅 dayCounts（不展開 timestamps）亦可走 14 天窗口達標", () => {
  const dayCounts = { "2026-11-10": 4, "2026-11-12": 4, "2026-11-14": 4, "2026-11-16": 4, "2026-11-18": 4 };
  const hit = followupKickActivityExempt({ dayCounts, lifetimeTotal: 20, now: now0 });
  assert.equal(hit.exempt, true);
  assert.equal(hit.reason, "active-window");
  assert.equal(hit.windowCount, 20);
  assert.equal(hit.windowDaysHit, 5);
});

test("活躍度設定：enabled=false 關閉；非法數字回預設", () => {
  const off = parseFollowupKickActiveExempt({ enabled: false, lifetimeMinMessages: 0 });
  assert.equal(off.enabled, false);
  assert.equal(off.lifetimeMinMessages, 40);
  assert.equal(followupKickActivityExempt({ timestampsMs: Array(40).fill(now0), now: now0, enabled: false }).exempt, false);
});

test("名單：非陣列的 kickChats 全不當；never user 只比 ID；名字命中不能單獨當豁免", () => {
  assert.equal(forgedFollowupInKickChat("cMiner", ["cMiner"]), true);
  assert.equal(forgedFollowupInKickChat("cMiner", []), false);
  assert.equal(forgedFollowupInKickChat("cMiner", "cMiner"), false);
  assert.equal(forgedFollowupNeverUser("pBotQiu", ["pBotQiu", "pBotLeng"]), true);
  assert.equal(forgedFollowupNeverUser("pFake", ["pBotQiu"]), false);
  assert.equal(forgedFollowupNeverNameHit("好春", NEVER_NAMES), true);
  assert.equal(forgedFollowupNeverNameHit("星語", NEVER_NAMES), true);
  // 名字命中 ≠ 豁免：本函式只回 boolean，呼叫端不可只靠它擋踢
  assert.equal(forgedFollowupNeverUser("pImpersonator", ["pBotQiu"]), false);
});

test("帳本：跨群不共用；同名不同 userId 無紀錄", () => {
  const ledger = makeForgedFollowupLedger({ now: () => 1000 });
  ledger.record({ chatId: "cMiner", senderId: "pFake" });
  assert.equal(forgedNameFollowupDecision({ chatId: "cMiner", senderId: "pFake", text: INVITE, ledger }).act, true);
  assert.equal(forgedNameFollowupDecision({ chatId: "cOther", senderId: "pFake", text: INVITE, ledger }).act, false);
  assert.equal(forgedNameFollowupDecision({ chatId: "cMiner", senderId: "pOther", text: INVITE, ledger }).act, false);
});

test("kick-scope：只有明示 forgedFollowupKick 才屬新類別", () => {
  const yes = kickScopeDecision({ chatId: "cMiner", forgedFollowupKick: true });
  assert.equal(yes.kick, true);
  assert.equal(yes.category, KICK_FORGED_FOLLOWUP);
  const no = kickScopeDecision({ chatId: "cMiner" });
  assert.equal(no.kick, false);
});

test("關卡：forgedFollowupKick 只放行 exact／forged 的踢人；forgedNameDelete 仍不放行踢人；similar／受保護 ID 仍擋", () => {
  const g = makeEnforcementGate({
    kickModeOf: () => "kick",
    protectedIds: new Set(["pAdm"]),
    protectedNames: ["BotStar"],
    self: "me",
  });
  const who = { senderId: "pFake", senderName: "BotStar" };
  assert.equal(g.check({ type: "member:remove", chatId: "cMiner", messageId: "m2" }, { ...who, forgedNameDelete: true }).allow, false);
  assert.equal(g.check({ type: "member:remove", chatId: "cMiner", messageId: "m2" }, { ...who, forgedFollowupKick: true }).allow, true);
  assert.equal(g.check({ type: "message:delete", chatId: "cMiner", messageId: "m2" }, { ...who, forgedFollowupKick: true }).reason, "protected-name-hold");
  assert.equal(g.check({ type: "member:remove", chatId: "cMiner", messageId: "m2" }, { senderId: "pAdm", senderName: "BotStar", forgedFollowupKick: true }).reason, "protected-id");
  const similar = g.check({ type: "member:remove", chatId: "cMiner", messageId: "m2" }, { senderId: "pFake", senderName: "BotStarX", forgedFollowupKick: true });
  // BotStarX 可能被 similarName 判成 similar 或 none；若 similar 必須 hold
  if (similar.reason === "protected-name-hold") assert.equal(similar.allow, false);
});

test("活動檔：依 userId 計數，改名不影響；壞檔不崩", () => {
  const dir = mkdtempSync(join(tmpdir(), "ffk-act-"));
  try {
    const store = makeFollowupActivityStore({ filePath: join(dir, "a.json"), now: () => now0, autoLoad: false });
    for (let i = 0; i < 5; i += 1) store.record({ chatId: "cMiner", senderId: "pFake", at: now0 - i * 3600_000 });
    assert.equal(store.snapshot({ chatId: "cMiner", senderId: "pFake" }).total, 5);
    assert.equal(store.save(), true);
    const again = makeFollowupActivityStore({ filePath: join(dir, "a.json"), now: () => now0 });
    assert.equal(again.snapshot({ chatId: "cMiner", senderId: "pFake" }).total, 5);
    writeFileSync(join(dir, "bad.json"), "{not-json");
    const bad = makeFollowupActivityStore({ filePath: join(dir, "bad.json"), now: () => now0 });
    assert.equal(bad.snapshot({ chatId: "cMiner", senderId: "pFake" }).total, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- e2e ----
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NET_MOCK = new URL("./fixtures/net-mock-text-invite-1110.mjs", import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (id, o = {}) => ({ messageId: id, channelId: "cMiner", senderId: "pFake", senderName: "BotStar", ...o });

function readLogs(logDir) {
  if (!existsSync(logDir)) return [];
  const out = [];
  for (const name of readdirSync(logDir)) {
    if (!name.startsWith("guard-") || !name.endsWith(".jsonl")) continue;
    for (const line of readFileSync(join(logDir, name), "utf8").split("\n")) if (line.trim()) { try { out.push(JSON.parse(line)); } catch { /* 寫到一半的 log 行：略過，下一輪輪詢再讀 */ } }
  }
  return out;
}

async function runGuard({ live = [], config: extra = {}, waitMs = 8000, gapMs = 400, kickMode = "notify", activity, chatsFile, kickError = false } = {}) {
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
  const channelSet = new Set(["cMiner", "cOther", "cA", HAO, ...live.map((m) => m.channelId)]);
  wss.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "auth:ready", profile: { userId: "uMe", displayName: "bot" } }));
    socket.send(JSON.stringify({ type: "channels", channels: [...channelSet].map((channelId) => ({ channelId, name: `社群${channelId.slice(0, 4)}`, kind: "square" })) }));
    socket.on("message", (data) => {
      const f = JSON.parse(data.toString());
      frames.push(f);
      if (f.type === "history:fetch") socket.send(JSON.stringify({ type: "history", requestId: f.requestId, chatId: f.chatId, messages: [], hasMore: false }));
      else if (f.type === "message:send") socket.send(JSON.stringify({ type: "sent", requestId: f.requestId, messageId: `sent${++seq}` }));
      else if (f.type === "member:remove") {
        if (kickError) socket.send(JSON.stringify({ type: "error", requestId: f.requestId, code: "KICK_FAILED" }));
        else socket.send(JSON.stringify({ type: "member:removed", requestId: f.requestId, chatId: f.chatId, messageId: f.messageId, memberId: "x", messageDeleted: true }));
      } else if (f.type === "message:delete") socket.send(JSON.stringify({ type: "message:deleted", requestId: f.requestId }));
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
          if (m._delayMs) await sleep(m._delayMs);
          socket.send(JSON.stringify({ type: "message", message: { contentType: "NONE", channelKind: "square", ...m, createdAt: m.createdAt ?? Date.now() } }));
          await sleep(gapMs);
        }
      })();
    }
  });
  const dir = mkdtempSync(join(tmpdir(), "guard-forged-followup-kick-1122-"));
  const model = { backend: "openai", baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: "fake", apiKeyEnv: "" };
  const logDir = join(dir, "logs");
  writeFileSync(join(dir, "mkdir-placeholder"), "");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(logDir, { recursive: true });
  if (activity) writeFileSync(join(logDir, "followup-kick-activity.json"), JSON.stringify({ version: 1, users: activity }));
  if (chatsFile) writeFileSync(join(dir, "no-kick-chats"), chatsFile);
  const config = {
    dryRun: false, localScreenAll: true, kickPolicy: "strict", strongScore: 6, reviewScore: 3, notifyScore: 3,
    deleteMessage: true, kickMode,
    llm: model, review: model, patterns: { enabled: false }, qr: { enabled: false }, logDir,
    protectedIds: [{ id: "pAdm", name: "BotStar" }],
    whitelist: ["pWL"],
    notify: { enabled: true, chats: [...channelSet], cooldownSeconds: 0, beforeActionMs: 10.5, retryDelayMs: 10, backoffMs: 10 },
    deletePace: { minGapMs: 50, restrictedCooldownMs: 600_000, retryAfterCooldown: false },
    catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
    forgedNameDelete: { followupKickChats: ["cMiner"] },
    ...extra,
  };
  if (extra.forgedNameDelete) config.forgedNameDelete = { followupKickChats: ["cMiner"], ...extra.forgedNameDelete };
  config.groupPolicies = haoPolicies(config.groupPolicies); // 線上 Hao 三群由 config autoKick=false 指定（真實 ID 不放 git）
  const cfgPath = join(dir, "guard.config.json");
  config.highRisk9 = { impersonationNarrowScope: false, ...(config.highRisk9 ?? {}) }; // 12:07 收窄版（Grok Bot 13:35 也套到 forged-name-delete）預設開；本檔驗的是舊的偽造名刪文規則，所以測試設定關掉收窄（新規則見 guard-impinvite-5cat-1127.test.mjs F 段）
  writeFileSync(cfgPath, JSON.stringify(config));
  const child = spawn(process.execPath, ["--import", NET_MOCK, "guard/guard.mjs", cfgPath], {
    cwd: ROOT,
    env: {
      ...process.env, LINEJS_TOKEN: "test",
      GUARD_NO_KICK_FILE: join(dir, "no-GUARD_NO_KICK"),
      GUARD_NO_KICK_CHATS_FILE: join(dir, chatsFile != null ? "no-kick-chats" : "no-GUARD_NO_KICK_CHATS"),
      LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`,
    },
    stdio: "ignore",
  });
  try {
    await sleep(waitMs);
    const exited = child.exitCode !== null ? Promise.resolve() : new Promise((done) => child.once("exit", done));
    child.kill();
    await exited;
    return {
      removes: frames.filter((f) => f.type === "member:remove"),
      deletes: frames.filter((f) => f.type === "message:delete"),
      sends: frames.filter((f) => f.type === "message:send"),
      logs: readLogs(logDir),
    };
  } finally {
    child.kill();
    llm.closeAllConnections?.();
    wss.close();
    llm.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const deleteIds = (r) => r.deletes.map((f) => f.messageId);
const removeIds = (r) => r.removes.map((f) => f.messageId);

function lifetimeActivity(chatId, senderId, n = 40) {
  const days = {};
  days["2026-10-01"] = n;
  return { [`${chatId}\n${senderId}`]: { total: n, days } };
}
function windowActivity(chatId, senderId) {
  // 以「現在」往回取 5 個台北日曆日，避免測試日一換就掉出 14 天窗。
  const days = {};
  for (let i = 1; i <= 5; i += 1) {
    const key = new Date(Date.now() + 8 * 3600_000 - i * 86_400_000).toISOString().slice(0, 10);
    days[key] = 4;
  }
  return { [`${chatId}\n${senderId}`]: { total: 20, days } };
}

test("E1 名單內＋帳本有紀錄＋line.me：第一則只刪不踢，第二則刪＋踢且有紀錄", async () => {
  const r = await runGuard({
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(removeIds(r).includes("m1"), false);
  assert.ok(deleteIds(r).includes("m1"));
  assert.ok(removeIds(r).includes("m2"));
  assert.ok(hasLog(r, "forged-name-followup-kick", "m2"));
  assert.ok(hasLog(r, "forged-name-followup-kick-exception", "m2"));
  assert.ok(hasLog(r, "kick-in-scope", "m2"));
});

test("E1b 已知短網址與 QR 餌同樣刪＋踢", async () => {
  const short = await runGuard({
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: SHORT })],
    waitMs: 9000,
  });
  assert.ok(removeIds(short).includes("m2"));
  const qr = await runGuard({
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { contentType: "IMAGE", text: "", qrContent: INVITE })],
    waitMs: 9000,
  });
  assert.ok(removeIds(qr).includes("m2"));
});

test("E2 非名單群、空名單：只刪不踢", async () => {
  const other = await runGuard({
    live: [
      msg("m1", { channelId: "cOther", text: `來 ${INVITE}` }),
      msg("m2", { channelId: "cOther", text: `再來 ${INVITE}` }),
    ],
    waitMs: 9000,
  });
  assert.equal(other.removes.length, 0);
  assert.ok(deleteIds(other).includes("m1"));
  assert.ok(deleteIds(other).includes("m2"));

  const empty = await runGuard({
    config: { forgedNameDelete: { followupKickChats: [] } },
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(empty.removes.length, 0);
  assert.ok(deleteIds(empty).includes("m2"));
});

test("E3 純文字無餌：不刪不踢", async () => {
  const r = await runGuard({
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m3", { text: "大家早安" })],
    waitMs: 9000,
  });
  assert.equal(r.removes.length, 0);
  assert.ok(deleteIds(r).includes("m1"));
  assert.equal(deleteIds(r).includes("m3"), false);
});

test("E4 超過窗口不踢", async () => {
  const r = await runGuard({
    config: { forgedNameDelete: { followupKickChats: ["cMiner"], followupWindowMs: 800 } },
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}`, _delayMs: 2000 })],
    waitMs: 11000,
    gapMs: 200,
  });
  assert.equal(removeIds(r).includes("m2"), false);
});

test("E5 真管理員／白名單不踢", async () => {
  const adm = await runGuard({
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m5", { senderId: "pAdm", senderName: "BotStar", text: `來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(removeIds(adm).includes("m5"), false);
  assert.equal(deleteIds(adm).includes("m5"), false);
  const wl = await runGuard({
    live: [msg("m1", { senderId: "pWL", senderName: "BotStar", text: `來 ${INVITE}` })],
    waitMs: 7000,
  });
  assert.equal(wl.removes.length, 0);
  assert.equal(deleteIds(wl).includes("m1"), false);
});

test("E6 Hao 群即使在名單也不踢；GUARD_NO_KICK_CHATS 不踢", async () => {
  const hao = await runGuard({
    config: { forgedNameDelete: { followupKickChats: ["cMiner", HAO] } },
    live: [
      msg("m1", { channelId: HAO, text: `來 ${INVITE}` }),
      msg("m2", { channelId: HAO, text: `再來 ${INVITE}` }),
    ],
    waitMs: 9000,
  });
  assert.equal(hao.removes.length, 0);

  const flag = await runGuard({
    chatsFile: "cMiner\n",
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(flag.removes.length, 0);
  assert.ok(hasLog(flag, "forged-name-followup-kick-blocked", "m2"));
});

test("E7 killSwitch／learnOnly／excludeChats／warnOnly／noDeleteChats／deleteMessage=false／dryRun：不踢", async () => {
  const cases = [
    { config: { enforcement: { killSwitch: true } } },
    { config: { groupPolicies: { cMiner: { learnOnly: true } } } },
    { config: { kickScope: { excludeChats: ["cMiner"] } } },
    { config: { groupPolicies: { cMiner: { warnOnly: true } } } },
    { config: { questionRedact: { noDeleteChats: ["cMiner"] } } },
    { config: { deleteMessage: false } },
    { config: { dryRun: true } },
  ];
  for (const c of cases) {
    const r = await runGuard({
      ...c,
      live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
      waitMs: 8000,
    });
    assert.equal(r.removes.length, 0, JSON.stringify(c.config));
  }
});

test("E8 同名不同 userId、跨群、沒被刪過的人：不走這條踢", async () => {
  const r = await runGuard({
    live: [
      msg("m1", { text: `來 ${INVITE}` }),
      msg("m6", { senderId: "pOther", senderName: "BotStar", text: `來 ${INVITE}` }),
    ],
    waitMs: 9000,
  });
  assert.equal(removeIds(r).includes("m6"), false);
  assert.ok(deleteIds(r).includes("m6") || hasLog(r, "forged-name-deleted", "m6")); // 走規則 A 只刪

  const first = await runGuard({
    live: [msg("m7", { text: `來 ${INVITE}` })],
    waitMs: 7000,
  });
  assert.equal(first.removes.length, 0);
});

test("E9 踢成功後再貼不重複踢；踢失敗不崩且有紀錄", async () => {
  const ok = await runGuard({
    live: [
      msg("m1", { text: `來 ${INVITE}` }),
      msg("m2", { text: `再來 ${INVITE}` }),
      msg("m3", { text: `又來 ${INVITE}` }),
    ],
    waitMs: 11000,
  });
  assert.ok(removeIds(ok).includes("m2"));
  assert.equal(removeIds(ok).filter((id) => id === "m2" || id === "m3").length, 1);

  const fail = await runGuard({
    kickError: true,
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.ok(fail.removes.length >= 1);
  assert.ok(fail.logs.some((x) => String(x.action ?? "").includes("fail") || x.code === "KICK_FAILED" || x.action === "failed"));
});

test("E10 三個機器人 userId 永不踢", async () => {
  const r = await runGuard({
    config: { forgedNameDelete: { followupKickChats: ["cMiner"], followupKickNeverUserIds: ["pBotQiu", "pBotLeng", "pBotXing"] } },
    live: [
      msg("m1", { senderId: "pBotQiu", senderName: "BotStar", text: `來 ${INVITE}` }),
      msg("m2", { senderId: "pBotQiu", senderName: "好春", text: `再來 ${INVITE}` }),
    ],
    waitMs: 9000,
  });
  assert.equal(r.removes.length, 0);
  assert.ok(hasLog(r, "forged-name-followup-kick-blocked", "m2"));
  assert.equal(r.logs.find((x) => x.action === "forged-name-followup-kick-blocked" && x.messageId === "m2").reason, "never-user");
});

test("E11 累計 ≥40 則或 14 天窗口達標：不踢", async () => {
  const life = await runGuard({
    activity: lifetimeActivity("cMiner", "pFake", 40),
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(life.removes.length, 0);
  assert.ok(hasLog(life, "forged-name-followup-kick-blocked", "m2"));
  assert.equal(life.logs.find((x) => x.action === "forged-name-followup-kick-blocked" && x.messageId === "m2").reason, "active-lifetime");

  const win = await runGuard({
    activity: windowActivity("cMiner", "pFake"),
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.equal(win.removes.length, 0);
  assert.equal(win.logs.find((x) => x.action === "forged-name-followup-kick-blocked" && x.messageId === "m2").reason, "active-window");
});

test("E12 剛進群低活躍、灌水一兩則：仍踢", async () => {
  const low = await runGuard({
    activity: lifetimeActivity("cMiner", "pFake", 2),
    live: [msg("m1", { text: `來 ${INVITE}` }), msg("m2", { text: `再來 ${INVITE}` })],
    waitMs: 9000,
  });
  assert.ok(removeIds(low).includes("m2"));

  const flood = await runGuard({
    live: [
      msg("m1", { text: `來 ${INVITE}` }),
      msg("p1", { text: "哈囉" }),
      msg("p2", { text: "在嗎" }),
      msg("m2", { text: `再來 ${INVITE}` }),
    ],
    waitMs: 11000,
    gapMs: 300,
  });
  assert.ok(removeIds(flood).includes("m2"));
});

test("E13 冒名者改暱稱成好春／好冷／星語，ID 不在永不踢名單：仍踢", async () => {
  const r = await runGuard({
    config: { forgedNameDelete: { followupKickChats: ["cMiner"], followupKickNeverNames: NEVER_NAMES, followupKickNeverUserIds: ["pBotQiu"] } },
    live: [
      msg("m1", { text: `來 ${INVITE}` }),
      msg("m2", { senderName: "好春", text: `再來 ${INVITE}` }),
    ],
    waitMs: 9000,
  });
  assert.ok(removeIds(r).includes("m2"));
  assert.ok(hasLog(r, "forged-name-followup-never-name-alias", "m2"));
});
