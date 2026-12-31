// 端對端（11/28 Grok Bot 12:43 裁示）：真的啟動 guard.mjs，接假的 LINE.js WebSocket 伺服器與假的模型（一律回 SAFE）。
// A：SIGTERM 時 LINE 服務端看到 close 1001 "guard restart"（舊版是沒有 close frame 的 1006），守衛 exit 0。
// B：即時訊息靜默後補掃找到 LINE 服務沒推來的訊息 → 記 live-push-stall-suspected、補掃加密；收到即時訊息 → live-push-recovered。
//    補到的普通訊息照舊只走一般流程（不踢、不刪）。
// C（12/16）：守衛自己送出、LINE 服務轉回的訊息不算恢復。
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
  const dir = mkdtempSync(join(tmpdir(), "guard-gsw-"));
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

test("A：SIGTERM → LINE 服務端收到 close 1001「guard restart」，守衛 exit 0、很快結束", async () => {
  const g = await startGuard({ scanMinutes: 30, intervalMinutes: 0 });
  try {
  assert.ok(await connected(g), "守衛有連上並開始補掃");
  await sleep(300);
  const t0 = Date.now();
  g.child.kill("SIGTERM");
  const exit = await Promise.race([g.exited, sleep(5000).then(() => ({ code: "timeout" }))]);
  assert.ok(await until(() => g.state.closes.length === 1, 3000));
  assert.deepEqual(g.state.closes, [{ code: 1001, reason: "guard restart" }]);
  assert.equal(exit.code, 0);
  assert.ok(exit.at - t0 < 3000, `結束花了 ${exit.at - t0} ms`);
  } finally { await g.stop(); }
});

test("A 對照：強制結束（SIGKILL，等同舊版沒送 close frame）→ LINE 服務端是 1006（確認測試分得出來）", async () => {
  const g = await startGuard({ scanMinutes: 30, intervalMinutes: 0 });
  try {
  assert.ok(await connected(g));
  await sleep(300);
  g.child.kill("SIGKILL");
  assert.ok(await until(() => g.state.closes.length === 1, 3000));
  assert.equal(g.state.closes[0].code, 1006);
  } finally { await g.stop(); }
});

const fetchesOf = (g, chat, from, to) => g.state.frames.filter((f) => f.type === "history:fetch" && f.chatId === chat && f.receivedAt >= from && f.receivedAt < to).length;
const STALL = { scanMinutes: 30, intervalMinutes: 0.04, stallSilentMinutes: 0.02, stallMinAgeSeconds: 0, stallIntervalMinutes: 0.008 };

test("B：靜默後補掃找到沒推來的訊息 → 疑似停推、補掃加密；即時訊息到 → 恢復；補到的普通訊息不踢不刪", async () => {
  const missed = [];
  const g = await startGuard(STALL, { history: () => missed });
  try {
  assert.ok(await connected(g));
  await sleep(1500);
  // LINE 上有新訊息，但「LINE 服務沒推來」：只出現在 history。
  missed.push({ messageId: "mStall1", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "我剛剛醒，睡很久", createdAt: Date.now() - 50 });
  assert.ok(await until(() => g.events().some((e) => e.action === "live-push-stall-suspected"), 25_000), "應記 live-push-stall-suspected");
  const suspected = g.events().find((e) => e.action === "live-push-stall-suspected");
  assert.ok(suspected.silentMinutes >= 0 && suspected.missed >= 1);
  assert.ok(g.events().some((e) => e.action === "catch-up-scan" && e.messageId === "mStall1"), "補掃有掃到那則");
  const t1 = Date.now();
  await sleep(3000);
  const during = fetchesOf(g, "cA", t1, Date.now());
  assert.ok(during >= 3, `疑似停推期間 3 秒內補掃 cA ${during} 次，應加密（≥3）；原本間隔 2.4 秒最多 2 次`);
  g.state.socket.send(JSON.stringify({ type: "message", message: { messageId: "mLive1", channelId: "cB", channelKind: "square", senderId: "pB", senderName: "阿乙", contentType: "NONE", text: "早安", createdAt: Date.now() } }));
  assert.ok(await until(() => g.events().some((e) => e.action === "live-push-recovered"), 5000), "應記 live-push-recovered");
  await sleep(300);
  const t2 = Date.now();
  await sleep(3000);
  const after = fetchesOf(g, "cA", t2, Date.now());
  assert.ok(after <= 2, `恢復後 3 秒內補掃 cA ${after} 次，應回到原本間隔（≤2）`);
  const frames = g.state.frames;
  assert.equal(frames.filter((f) => f.type === "member:remove").length, 0);
  assert.equal(frames.filter((f) => f.type === "message:delete").length, 0);
  assert.equal(g.events().filter((e) => e.action === "live-push-stall-suspected").length, 1, "同一段停推只記一次");
  } finally { await g.stop(); }
});

test("B 對照：catchUp.stallWatch=false → 同樣情境不判停推、補掃維持原間隔", async () => {
  const missed = [];
  const g = await startGuard({ ...STALL, stallWatch: false }, { history: () => missed });
  try {
  assert.ok(await connected(g));
  await sleep(1500);
  missed.push({ messageId: "mStall2", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "我剛剛醒，睡很久", createdAt: Date.now() - 50 });
  assert.ok(await until(() => g.events().some((e) => e.action === "catch-up-scan" && e.messageId === "mStall2"), 25_000), "定期補掃照樣補到");
  const t1 = Date.now();
  await sleep(3000);
  const during = fetchesOf(g, "cA", t1, Date.now());
  assert.ok(during <= 2, `沒開偵測時 3 秒內補掃 cA ${during} 次（≤2）`);
  assert.equal(g.events().filter((e) => e.action === "live-push-stall-suspected").length, 0);
  } finally { await g.stop(); }
});

// C（12/16 推播恢復修正，Grok Bot 准做）：守衛自己送出的訊息，LINE 服務會直接轉回守衛（先轉回 message、再回 sent＋同一個 messageId）。
// 這不是 LINE 推來的，不算恢復；只比對 LINE 服務回的 messageId，別人的即時訊息照舊算。
test("C：疑似停推時，守衛自己送出的訊息轉回來不算恢復（先 message 後 sent、先 sent 後 message、編輯）；別人的即時訊息才算", async () => {
  const missed = [];
  const g = await startGuard(STALL, { history: () => missed });
  try {
  assert.ok(await connected(g));
  await sleep(1500);
  missed.push({ messageId: "mStall3", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "我剛剛醒，睡很久", createdAt: Date.now() - 50 });
  assert.ok(await until(() => g.events().some((e) => e.action === "live-push-stall-suspected"), 25_000), "應記 live-push-stall-suspected");
  const echo = (messageId, text) => ({ messageId, channelId: "cA", channelKind: "square", senderId: "uMe", senderName: "bot", contentType: "NONE", text, createdAt: Date.now() });
  // 1. LINE 服務實際的順序：先轉回 message，再回 sent（requestId 對不到＝不經 call 等待、直接 ws.send 的送出）
  g.state.socket.send(JSON.stringify({ type: "message", message: echo("mEcho1", "提醒：請勿點陌生連結") }));
  await sleep(100);
  g.state.socket.send(JSON.stringify({ type: "sent", requestId: "hub-direct-1", messageId: "mEcho1" }));
  // 2. sent 先到、message 後到
  g.state.socket.send(JSON.stringify({ type: "sent", requestId: "hub-direct-2", messageId: "mEcho2" }));
  await sleep(50);
  g.state.socket.send(JSON.stringify({ type: "message", message: echo("mEcho2", "提醒：請勿加陌生好友") }));
  // 3. 守衛自己那則的編輯事件
  g.state.socket.send(JSON.stringify({ type: "message:edit", message: echo("mEcho1", "提醒：請勿點陌生連結（已更正）") }));
  assert.ok(await until(() => ["mEcho1", "mEcho2"].every((id) => g.events().some((e) => e.action === "live-push-own-echo-ignored" && e.messageId === id)), 5000), "轉回的兩則都記 live-push-own-echo-ignored");
  await sleep(2000); // 超過 OWN_ECHO_WAIT_MS（1.5 秒），先 message 後 sent 那則的延後檢查也跑完了
  assert.equal(g.events().filter((e) => e.action === "live-push-recovered").length, 0, "守衛自己的訊息轉回來不算恢復");
  // 別人的即時訊息：等 OWN_ECHO_WAIT_MS 確認不是守衛送出的，才算恢復
  g.state.socket.send(JSON.stringify({ type: "message", message: { messageId: "mLive3", channelId: "cB", channelKind: "square", senderId: "pB", senderName: "阿乙", contentType: "NONE", text: "早安", createdAt: Date.now() } }));
  assert.ok(await until(() => g.events().some((e) => e.action === "live-push-recovered"), 5000), "別人的即時訊息照舊算恢復");
  assert.equal(g.events().filter((e) => e.action === "live-push-own-echo-ignored" && e.messageId === "mLive3").length, 0);
  const frames = g.state.frames;
  assert.equal(frames.filter((f) => f.type === "member:remove").length, 0);
  assert.equal(frames.filter((f) => f.type === "message:delete").length, 0);
  } finally { await g.stop(); }
});

test("B：即時訊息一直有在來 → 不判停推（零星漏推不誤報）", async () => {
  const missed = [];
  const g = await startGuard(STALL, { history: () => missed });
  try {
  assert.ok(await connected(g));
  let n = 0;
  const timer = setInterval(() => { g.state.socket?.send(JSON.stringify({ type: "message", message: { messageId: `mL${++n}`, channelId: "cB", channelKind: "square", senderId: "pB", senderName: "阿乙", contentType: "NONE", text: `嗨 ${n}`, createdAt: Date.now() } })); }, 400);
  await sleep(1000);
  missed.push({ messageId: "mStray", channelId: "cA", channelKind: "square", senderId: "pA", senderName: "阿甲", contentType: "NONE", text: "零星漏推", createdAt: Date.now() - 50 });
  assert.ok(await until(() => g.events().some((e) => e.action === "catch-up-scan" && e.messageId === "mStray"), 25_000));
  await sleep(500);
  clearInterval(timer);
  assert.equal(g.events().filter((e) => e.action === "live-push-stall-suspected").length, 0);
  } finally { await g.stop(); }
});
