// P2 端對端（Grok Bot 11/29 09:40 准離線開工）：真的啟動 guard.mjs，接假的 LINE.js WebSocket 伺服器與假的模型（一律回 SAFE）。
// 1. 即時訊息一直有在來（沒有靜默），某群單則漏推 → 探測找到、只對那一群快速補掃，不判停推。
// 2. catchUp.probe=false → 不探測（對照，確認測試分得出來）。
// 3. 疑似停推時不探測（加密補掃已涵蓋）；收到 message:edit／note:status 也算恢復；channels 不算。
// 4. 等價：同一則漏推訊息，經探測補到與經定期補掃補到，後續動作與對 LINE 服務送出的 frame 完全相同。
// 5. 本人訊息、系統事件、太新的訊息不觸發快速補掃。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocketServer } from "../guard/node_modules/ws/wrapper.mjs";

const NET_MOCK = new URL("./fixtures/net-mock-e2e-line-invite.mjs", import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(fn, timeoutMs = 20_000) { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > timeoutMs) return false; await sleep(50); } return true; }

async function startGuard(catchUp, { history = () => [] } = {}) {
  const llm = createServer((req, res) => { req.resume(); req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: "SAFE\n測試" } }] })); }); });
  await new Promise((done) => llm.listen(0, "127.0.0.1", done));
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((done) => wss.on("listening", done));
  const state = { frames: [], closes: [], socket: undefined };
  wss.on("connection", (socket) => {
    state.socket = socket;
    socket.on("close", (code, reason) => state.closes.push({ code, reason: reason.toString() }));
    socket.send(JSON.stringify({ type: "auth:ready", profile: { userId: "uMe", displayName: "bot" } }));
    socket.send(JSON.stringify({ type: "channels", channels: [{ channelId: "cA", name: "社群甲", kind: "square" }, { channelId: "cB", name: "社群乙", kind: "square" }] }));
    socket.on("message", (data) => {
      const f = JSON.parse(data.toString());
      state.frames.push({ ...f, receivedAt: Date.now() });
      if (f.type === "history:fetch") socket.send(JSON.stringify({ type: "history", requestId: f.requestId, chatId: f.chatId, messages: history().filter((m) => m.channelId === f.chatId), hasMore: false }));
      else if (f.type === "message:send") socket.send(JSON.stringify({ type: "sent", requestId: f.requestId, messageId: `sent${state.frames.length}` }));
      else if (f.type === "message:delete") socket.send(JSON.stringify({ type: "message:deleted", requestId: f.requestId }));
      else if (f.type === "member:remove") socket.send(JSON.stringify({ type: "member:removed", requestId: f.requestId, chatId: f.chatId, memberId: "x", messageDeleted: true }));
      else if (f.requestId) socket.send(JSON.stringify({ type: "error", requestId: f.requestId, code: "NOT_FOUND" }));
    });
  });
  const dir = mkdtempSync(join(tmpdir(), "guard-p2-"));
  const logDir = join(dir, "logs");
  mkdirSync(logDir, { recursive: true });
  // 已有水位（斷線前看過的最新訊息），補掃才會真的掃水位之後的訊息。
  writeFileSync(join(logDir, "scan-watermarks.json"), JSON.stringify({ cA: Date.now() - 120_000, cB: Date.now() - 120_000 }));
  const model = { backend: "openai", baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: "fake", apiKeyEnv: "" };
  const config = {
    dryRun: false, localScreenAll: true, kickPolicy: "strict", strongScore: 6, reviewScore: 3, notifyScore: 3, deleteMessage: true,
    llm: model, review: model, patterns: { enabled: false }, qr: { enabled: false }, logDir,
    notify: { enabled: true, chats: ["cA", "cB"], cooldownSeconds: 0, beforeActionMs: 10 }, knowledge: { enabled: false, prefetch: false },
    deletePace: { minGapMs: 0 }, catchUp,
  };
  writeFileSync(join(dir, "guard.config.json"), JSON.stringify(config));
  const child = spawn(process.execPath, ["--import", NET_MOCK, "guard/guard.mjs", join(dir, "guard.config.json")], {
    env: { ...process.env, LINEJS_TOKEN: "test", GUARD_NO_KICK_FILE: join(dir, "no-GUARD_NO_KICK"), GUARD_NO_KICK_CHATS_FILE: join(dir, "no-GUARD_NO_KICK_CHATS"), LINEJS_URL: `ws://127.0.0.1:${wss.address().port}` },
    stdio: "ignore",
  });
  const exited = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal, at: Date.now() })));
  const events = () => {
    const out = [];
    for (const name of readdirSync(logDir).filter((n) => /^guard-.*\.jsonl$/.test(n))) {
      for (const line of readFileSync(join(logDir, name), "utf8").split("\n")) { if (line.trim()) { try { out.push(JSON.parse(line)); } catch {} } }
    }
    return out;
  };
  let stopped;
  // 一定會收掉：先 SIGTERM，5 秒沒結束就 SIGKILL（每個測試都在 finally 呼叫，斷言失敗也不留子程序）。
  const stop = (signal = "SIGTERM") => stopped ??= (async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    const result = await Promise.race([exited, sleep(5000).then(() => ({ code: "timeout" }))]);
    if (result.code === "timeout") { child.kill("SIGKILL"); await Promise.race([exited, sleep(2000)]); }
    wss.close(); llm.close();
    rmSync(dir, { recursive: true, force: true });
    return result;
  })();
  return { state, child, events, stop, exited };
}

const connected = (g) => until(() => g.state.frames.some((f) => f.type === "history:fetch"));
const probes = (g, from = 0) => g.state.frames.filter((f) => f.type === "history:fetch" && f.limit === 5 && f.receivedAt >= from);
const gaps = (g, chat, from = 0) => g.state.frames.filter((f) => f.type === "history:fetch" && f.limit === 100 && f.chatId === chat && f.receivedAt >= from);
const PROBE = { scanMinutes: 30, intervalMinutes: 0, probeIntervalMinutes: 0.01, probeMinAgeSeconds: 0.3, probeGapMs: 0, stallSilentMinutes: 0.05, stallMinAgeSeconds: 0, stallIntervalMinutes: 0.008 };
const live = (g, id, chat = "cB") => g.state.socket?.send(JSON.stringify({ type: "message", message: { messageId: id, channelId: chat, channelKind: "square", senderId: "pB", senderName: "阿乙", contentType: "NONE", text: `嗨 ${id}`, createdAt: Date.now() } }));

test("1：即時一直在來、cA 單則漏推 → 探測找到 → 只補 cA；不判停推、不踢不刪", async () => {
  const missed = [];
  const g = await startGuard(PROBE, { history: () => missed });
  let n = 0; let timer;
  try {
    assert.ok(await connected(g));
    timer = setInterval(() => live(g, `mL${++n}`), 300);
    await sleep(1500);
    const t0 = Date.now();
    missed.push({ messageId: "mOne", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "我晚點到", createdAt: Date.now() - 50 });
    assert.ok(await until(() => g.events().some((e) => e.action === "catch-up-scan" && e.messageId === "mOne"), 15_000), "應補到 mOne");
    const ev = g.events();
    const miss = ev.find((e) => e.action === "push-probe-missed");
    assert.equal(miss.chatId, "cA"); assert.equal(miss.count, 1);
    assert.ok(ev.some((e) => e.action === "push-probe-quick-scan" && e.chatId === "cA" && e.reason === "probe"));
    assert.ok(gaps(g, "cA", t0).length >= 1, "對 cA 跑了補掃");
    assert.equal(gaps(g, "cB", t0).length, 0, "沒漏推的 cB 不補掃");
    assert.ok(probes(g).some((f) => f.chatId === "cA") && probes(g).some((f) => f.chatId === "cB"), "兩個守護群都有探測");
    await sleep(1500);
    assert.equal(g.events().filter((e) => e.action === "catch-up-scan" && e.messageId === "mOne").length, 1, "同一則只補一次");
    assert.equal(g.events().filter((e) => e.action === "live-push-stall-suspected").length, 0);
    assert.equal(g.state.frames.filter((f) => f.type === "member:remove" || f.type === "message:delete").length, 0);
  } finally { clearInterval(timer); await g.stop(); }
});

test("2 對照：catchUp.probe=false → 沒有探測、單則漏推在定期補掃關閉時不會被補", async () => {
  const missed = [];
  const g = await startGuard({ ...PROBE, probe: false }, { history: () => missed });
  let n = 0; let timer;
  try {
    assert.ok(await connected(g));
    timer = setInterval(() => live(g, `mL${++n}`), 300);
    await sleep(1000);
    missed.push({ messageId: "mOff", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "我晚點到", createdAt: Date.now() - 50 });
    await sleep(4000);
    assert.equal(probes(g).length, 0);
    assert.equal(g.events().filter((e) => e.action === "catch-up-scan" && e.messageId === "mOff").length, 0);
    assert.equal(g.events().filter((e) => /^push-probe/.test(e.action)).length, 0);
  } finally { clearInterval(timer); await g.stop(); }
});

test("3：疑似停推期間不探測；message:edit 算恢復；channels 不算", async () => {
  const missed = [];
  const g = await startGuard({ ...PROBE, intervalMinutes: 0.03 }, { history: () => missed });
  try {
    assert.ok(await connected(g));
    await sleep(3500); // 靜默超過 stallSilentMinutes（3 秒）
    missed.push({ messageId: "mS", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "大家好", createdAt: Date.now() - 50 });
    assert.ok(await until(() => g.events().some((e) => e.action === "live-push-stall-suspected"), 15_000), "應判疑似停推");
    await sleep(300);
    const t1 = Date.now();
    await sleep(2500);
    assert.equal(probes(g, t1).length, 0, "疑似停推期間不送探測");
    g.state.socket.send(JSON.stringify({ type: "channels", channels: [{ channelId: "cA", name: "社群甲", kind: "square" }, { channelId: "cB", name: "社群乙", kind: "square" }] }));
    await sleep(800);
    assert.equal(g.events().filter((e) => e.action === "live-push-recovered").length, 0, "channels 清單不算推播");
    g.state.socket.send(JSON.stringify({ type: "message:edit", message: { messageId: "mS", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "大家好！", createdAt: Date.now() - 2000 } }));
    assert.ok(await until(() => g.events().some((e) => e.action === "live-push-recovered"), 5000), "message:edit 應算恢復");
    const t2 = Date.now();
    assert.ok(await until(() => probes(g, t2).length > 0, 5000), "恢復後探測重新開始");
  } finally { await g.stop(); }
});

test("3b：note:status 也算恢復", async () => {
  const missed = [];
  const g = await startGuard({ ...PROBE, intervalMinutes: 0.03 }, { history: () => missed });
  try {
    assert.ok(await connected(g));
    await sleep(3500);
    missed.push({ messageId: "mN", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "大家好", createdAt: Date.now() - 50 });
    assert.ok(await until(() => g.events().some((e) => e.action === "live-push-stall-suspected"), 15_000));
    g.state.socket.send(JSON.stringify({ type: "note:status", chatIds: ["cZ"] }));
    assert.ok(await until(() => g.events().some((e) => e.action === "live-push-recovered"), 5000));
  } finally { await g.stop(); }
});

function trail(g, id) {
  const skip = new Set(["catch-up-scan", "push-probe-missed", "push-probe-quick-scan", "live-push-stall-suspected", "live-push-recovered"]);
  const actions = g.events().filter((e) => e.messageId === id && !skip.has(e.action)).map((e) => {
    // 時間類欄位（at、ageSeconds、各種 *Ms）每次跑都不同，不比。
    return Object.fromEntries(Object.entries(e).filter(([k]) => k !== "at" && k !== "ageSeconds" && !/Ms$/.test(k)));
  });
  const out = g.state.frames.filter((f) => ["message:send", "message:delete", "member:remove", "message:unsend"].includes(f.type)).map((f) => ({ type: f.type, chatId: f.chatId, messageId: f.messageId, text: f.text }));
  return { actions, out };
}
const SCAMMY = "加我賴 abc12345 帶你投資保證獲利，每天穩賺 5000，名額有限快私訊我";

const MOVE = "通知：本群明天要刪除了，請大家加入新群 https://line.me/ti/g2/FakeGroup0001 快點";
for (const [label, text, mustAct] of [["投資引流文字（模型不可用路徑）", SCAMMY, false], ["假換群公告＋群邀請（會刪／踢／通知的路徑）", MOVE, true]]) {
  test(`4 等價（${label}）：同一則漏推，經探測補到 vs 經定期補掃補到 → 後續紀錄與送出的 frame 相同（P2 不改處置）`, async () => {
    const run = async (catchUp) => {
      const missed = [];
      const g = await startGuard(catchUp, { history: () => missed });
      let n = 0; let timer;
      try {
        assert.ok(await connected(g));
        timer = setInterval(() => live(g, `mL${++n}`), 300);
        await sleep(1200);
        missed.push({ messageId: "mEq", channelId: "cA", channelKind: "square", senderId: "pX", senderName: "路人", contentType: "NONE", text, createdAt: Date.now() - 50 });
        assert.ok(await until(() => g.events().some((e) => e.action === "catch-up-scan" && e.messageId === "mEq"), 20_000));
        await sleep(5000);
        return trail(g, "mEq");
      } finally { clearInterval(timer); await g.stop(); }
    };
    const viaProbe = await run(PROBE);
    const viaPeriodic = await run({ ...PROBE, probe: false, intervalMinutes: 0.02 });
    const norm = (t) => JSON.stringify({ actions: t.actions, out: t.out.map((f) => ({ ...f, text: f.text?.replace(/mL\d+/g, "") })) });
    if (mustAct) assert.ok(viaProbe.out.length > 0, `這則應有送出動作（刪／踢／通知），實際 ${JSON.stringify(viaProbe.out.map((f) => f.type))}`);
    assert.equal(norm(viaProbe), norm(viaPeriodic));
  });
}

test("5：本人訊息、系統事件、太新的訊息不觸發快速補掃", async () => {
  const missed = [];
  const g = await startGuard({ ...PROBE, probeMinAgeSeconds: 30 }, { history: () => missed });
  let n = 0; let timer;
  try {
    assert.ok(await connected(g));
    timer = setInterval(() => live(g, `mL${++n}`), 300);
    await sleep(1000);
    missed.push(
      { messageId: "mSelf", channelId: "cA", channelKind: "square", senderId: "uMe", senderName: "bot", contentType: "NONE", text: "我自己", createdAt: Date.now() - 60_000 },
      { messageId: "mEvt", channelId: "cA", channelKind: "square", senderId: "pA", contentType: "CHATEVENT", createdAt: Date.now() - 60_000 },
      { messageId: "mYoung", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "剛發", createdAt: Date.now() },
    );
    await sleep(3000);
    assert.ok(probes(g).length >= 2, "有在探測");
    assert.equal(g.events().filter((e) => /^push-probe-(missed|quick-scan)$/.test(e.action)).length, 0);
  } finally { clearInterval(timer); await g.stop(); }
});
