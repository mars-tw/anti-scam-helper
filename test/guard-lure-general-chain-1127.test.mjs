// 士軒 11/27 10:13／10:14：看圖一般引流只刪一則不連刪；確定詐騙照舊連刪；Robin 週報群茶會報名截圖放行（全假資料）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import QRCode from "qrcode";
import { WebSocketServer } from "../guard/node_modules/ws/wrapper.mjs";
import { HAO_FIXTURE as HAO_NO_AUTO_KICK, haoPolicies, ROBIN_FIXTURE } from "./hao-fixture.mjs";
import { exchangeImageNoLink } from "../guard/exchange-nolink.mjs";
import { LureSenderState, VISION_DAYTRADE_LURE, VISION_GENERAL_LURE, VISION_HASHRATE_LURE, generalLureSignal, lureGateAllows, lureWindowMs, visionLureDecision, visionLureKind, visionLureTopic } from "../guard/lure-kick.mjs";

function solidPng() {
  function crc32(data) {
    let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
    return (crc ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const name = Buffer.from(type);
    const length = Buffer.alloc(4);
    const crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([length, name, data, crc]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64, 0); header.writeUInt32BE(64, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(64 * (1 + 64 * 3), 255);
  for (let y = 0; y < 64; y++) rows[y * (1 + 64 * 3)] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

function readJsonl(dir) {
  const out = [];
  const walk = (d) => {
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl")) for (const line of readFileSync(p, "utf8").split("\n")) { if (!line.trim()) continue; try { out.push({ ...JSON.parse(line), __file: e.name }); } catch {} }
    }
  };
  walk(dir);
  return out;
}

async function runGuard(extraConfig, live, { history = [], waitMs = 3500, visionAnswer, reviewAnswer, textAnswer, media, setup, channels, invites = {}, deleteReply, removeReply } = {}) {
  const llm = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const image = body.includes("image_url");
      const isReview = body.includes('"model":"fake-review"');
      const content = image ? (isReview ? (reviewAnswer ?? visionAnswer) : visionAnswer) ?? "SCAM\n測試" : textAnswer ?? "SCAM\n測試";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise((done) => llm.listen(0, "127.0.0.1", done));
  const llmCloud = createServer((req, res) => llm.emit("request", req, res));
  await new Promise((done) => llmCloud.listen(llm.address().port, "127.0.0.2", done));
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((done) => wss.on("listening", done));
  const frames = [];
  let seq = 0;
  wss.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "auth:ready", profile: { userId: "uMe", displayName: "bot" } }));
    socket.send(JSON.stringify({ type: "channels", channels: channels ?? [{ channelId: "cA", name: "社群甲", kind: "square" }, { channelId: "cB", name: "社群乙", kind: "square" }] }));
    socket.on("message", (data) => {
      const f = JSON.parse(data.toString());
      frames.push(f);
      if (f.type === "history:fetch") socket.send(JSON.stringify({ type: "history", requestId: f.requestId, chatId: f.chatId, messages: history.filter((m) => m.channelId === f.chatId), hasMore: false }));
      else if (f.type === "message:send") socket.send(JSON.stringify({ type: "sent", requestId: f.requestId, messageId: `sent${++seq}` }));
      else if (f.type === "member:remove") { const c = removeReply?.(f); socket.send(JSON.stringify(c ? { ...c, requestId: f.requestId } : { type: "member:removed", requestId: f.requestId, chatId: f.chatId, messageId: f.messageId, memberId: "x", messageDeleted: true })); }
      else if (f.type === "media:fetch") socket.send(JSON.stringify(media ? { type: "media", requestId: f.requestId, mime: "image/png", data: media } : { type: "error", requestId: f.requestId, code: "NOT_FOUND" }));
      else if (f.type === "message:delete") { const c = deleteReply?.(f); socket.send(JSON.stringify(c ? { ...c, requestId: f.requestId } : { type: "message:deleted", requestId: f.requestId })); }
      else if (f.type === "invite:own") socket.send(JSON.stringify({ type: "invite:own", requestId: f.requestId, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: invites.own ?? [] }));
      else if (f.type === "invite:lookup") socket.send(JSON.stringify(invites.lookup?.[f.ticket] ? { type: "invite:lookup", requestId: f.requestId, chatId: f.chatId, found: true, squareMid: invites.lookup[f.ticket] } : { type: "invite:lookup", requestId: f.requestId, chatId: f.chatId, found: false }));
    });
    for (const { at, ...m } of live) setTimeout(() => socket.send(JSON.stringify({ type: "message", message: { contentType: "NONE", channelKind: "square", createdAt: Date.now(), ...m } })), at ?? 600);
  });
  const dir = mkdtempSync(join(tmpdir(), "guard-lure-kick-"));
  const model = { backend: "openai", baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: "fake", apiKeyEnv: "" };
  const config = {
    dryRun: false, localScreenAll: true, kickPolicy: "strict", strongScore: 6, reviewScore: 3, notifyScore: 3, deleteMessage: true,
    llm: model, review: model, patterns: { enabled: false }, qr: { enabled: false }, logDir: join(dir, "logs"),
    notify: { enabled: true, chats: ["cA", "cB"], cooldownSeconds: 0, beforeActionMs: 10 }, scamLink: { deleteOnConfirmed: true },
    catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false }, deletePace: { minGapMs: 0 }, ...extraConfig,
  };
  if (setup) setup(dir, config);
  writeFileSync(join(dir, "guard.config.json"), JSON.stringify(config));
  const child = spawn(process.execPath, ["guard/guard.mjs", join(dir, "guard.config.json")], { env: { ...process.env, LINEJS_TOKEN: "test", GUARD_NO_KICK_FILE: join(dir, "no-GUARD_NO_KICK"), GUARD_NO_KICK_CHATS_FILE: join(dir, "no-GUARD_NO_KICK_CHATS"), LINEJS_URL: `ws://127.0.0.1:${wss.address().port}` }, stdio: "ignore" });
  await new Promise((done) => setTimeout(done, waitMs));
  const exited = child.exitCode !== null ? Promise.resolve() : new Promise((done) => child.once("exit", done));
  child.kill();
  await Promise.race([exited, new Promise((done) => setTimeout(done, 3000))]);
  const logs = readJsonl(join(dir, "logs"));
  wss.close(); llm.close(); llmCloud.close();
  rmSync(dir, { recursive: true, force: true });
  return { frames, logs, ops: logs.filter((l) => l.__file === "ops-failures.jsonl"), removes: frames.filter((f) => f.type === "member:remove"), deletes: frames.filter((f) => f.type === "message:delete"), sends: frames.filter((f) => f.type === "message:send") };
}

const acts = (r, action) => r.logs.filter((l) => l.action === action);
const image = (o = {}) => ({ messageId: "m1", channelId: "cA", senderId: "pBad", senderName: "陌生人", contentType: "IMAGE", ...o });
const text = (o = {}) => ({ messageId: "t1", channelId: "cA", senderId: "pBad", senderName: "陌生人", text: "來聊聊", ...o });
const adminHist = (chatId = "cA") => [{ messageId: `hAdm-${chatId}`, channelId: chatId, senderId: "uMe", senderName: "bot", senderRole: "coAdmin", contentType: "NONE", channelKind: "square", createdAt: Date.now() - 3_600_000 }];
const lureSetup = (user) => (dir, c) => {
  // 看圖模型放在 127.0.0.2（守衛視為雲端），第一層 SCAM 才不會被「本機模型需雲端複判」降級。
  const cloud = { ...c.llm, baseUrl: c.llm.baseUrl.replace("127.0.0.1", "127.0.0.2") };
  c.vision = { enabled: true, action: "report", ...c.vision, llm: cloud, reviewLlm: { ...cloud, model: "fake-review" } };
  c.qr = { ...c.qr, enabled: true }; // 圖片只在 qr.enabled 時進 checkImage → 看圖
  user?.(dir, c);
};
const lureOpts = (first, review = first, extra = {}) => ({ media: solidPng(), visionAnswer: first, reviewAnswer: review, textAnswer: "OK\n正常", ...extra, setup: lureSetup(extra.setup) });
const invite = "https://line.me/ti/g2/FakeGroup0001";
const qrPng = async (url = invite) => (await QRCode.toBuffer(url, { width: 300 })).toString("base64");
const qrOpts = async (extra = {}) => ({ media: await qrPng(), invites: { lookup: { FakeGroup0001: "s-elsewhere" } }, ...extra });
const qrConfig = { kickMode: "notify", qr: { enabled: true, kickOnConfirmed: false } };
const HASH = "SCAM\n圖中宣傳算力租賃投資，邀請加入群組帶你賺收益";
const U1 = "SCAM\n圖中以「當沖群」招人入群，附獲利截圖並鼓勵新手跟單。";
const U2 = "SCAM\n圖中招人加「當沖群」，宣傳高獲利並要新手跟單";
const U3 = "SCAM\n招人加當沖群、跟單，宣稱單日獲利近20萬";
const U4 = "SCAM\n圖中以當沖收益截圖招人加入群組並跟單";
const U5 = "SCAM\n圖中邀請加入當沖群、宣稱新手可跟單並展示單日獲利12.25萬美元";
const STAR = "SCAM\n圖中有加群連結、投資明牌與保證獲利話術";

import { lureChainDeleteAllowed, visionEventAllow, EVENT_ALLOW_CHATS } from "../guard/lure-kick.mjs";

const ROBIN = ROBIN_FIXTURE; // 真實 ID 只在主機 config lureKick.eventAllowChats
const ROBIN_CFG = { eventAllowChats: [ROBIN] };
const GEN = "SCAM\n圖中有加群連結、投資明牌與保證獲利話術";
const EVENT = "SCAM\n報名完成後按鈕要加入LINE群組";
const TEA = "SCAM\nPortaly 報名 AI工作流茶會，報名後加入LINE群組";

test("單元：lureChainDeleteAllowed——一般引流不連刪、確定詐騙連刪、config 可恢復", () => {
  assert.equal(lureChainDeleteAllowed({ lureNoKick: true }, false), false);
  assert.equal(lureChainDeleteAllowed({ lureNoKick: true }, {}), false);
  assert.equal(lureChainDeleteAllowed({ lureNoKick: true }, { generalChainDelete: true }), true);
  assert.equal(lureChainDeleteAllowed({}, false), true);
  assert.equal(lureChainDeleteAllowed({ lureKickRule: true }, undefined), true);
});

test("單元：visionEventAllow——只限 Robin 群＋茶會／報名特徵＋無強引流訊號", () => {
  // 程式內建名單為空（真實群 ID 不放 git）；Robin 由 config 傳入（extraChats），沒設就不放行。
  assert.deepEqual([...EVENT_ALLOW_CHATS], []);
  assert.equal(visionEventAllow({ chatId: ROBIN, reason: "報名完成後按鈕要加入LINE群組" }), false);
  const visionEventAllowCfg = visionEventAllow;
  { const visionEventAllow = (o) => visionEventAllowCfg({ extraChats: [ROBIN], ...o });
  assert.equal(visionEventAllow({ chatId: ROBIN, reason: "報名完成後按鈕要加入LINE群組" }), true);
  assert.equal(visionEventAllow({ chatId: ROBIN, reason: "Portaly購買成功通知，AI工作流茶會收據" }), true);
  assert.equal(visionEventAllow({ chatId: "cOther", reason: "報名完成後按鈕要加入LINE群組" }), false);
  assert.equal(visionEventAllow({ chatId: "cA", reason: "報名完成後按鈕要加入LINE群組", extraChats: ["cA"] }), true);
  assert.equal(visionEventAllow({ chatId: ROBIN, reason: "圖中有加群連結、投資明牌與保證獲利話術" }), false);
  assert.equal(visionEventAllow({ chatId: ROBIN, reason: "報名課程後加老師 LINE ID 帶單" }), false);
  assert.equal(visionEventAllow({ chatId: ROBIN, reason: "報名投資群，加入LINE群組領紅包" }), false);
  assert.equal(visionEventAllow({ chatId: ROBIN, reason: "圖中邀請加入LINE群組" }), false);
  assert.equal(visionEventAllow({ chatId: ROBIN, reason: "" }), false);
  assert.equal(visionEventAllow({}), false);
  }
});

const later = (n) => Date.now() + n * 120_000; // 後續發言放在不同分鐘，避開 11/12 同分鐘規則（另一條、不在本次範圍）
// 11/27 09:20 案例：同人先貼收據、再貼報名截圖（判一般引流）、之後又發話。
test("一般引流（無權限群）：只刪引流那一則；前面舊文不連刪、後續發言不刪", async () => {
  const r = await runGuard({ kickMode: "notify" }, [text({ channelId: "cB", messageId: "old1", text: "13", at: 500, createdAt: Date.now() - 5 * 60_000 }), image({ channelId: "cB", at: 1500 }), text({ channelId: "cB", messageId: "t2", text: "hi", at: 2600, createdAt: later(2) }), text({ channelId: "cB", messageId: "t3", text: "13", at: 3200, createdAt: later(3) })], { ...lureOpts(GEN), waitMs: 5000 });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.equal(acts(r, "lure-followup-deleted").length, 0);
  assert.equal(acts(r, "warmup-deleted").length, 0);
  assert.ok(acts(r, "lure-kick-blocked").some((l) => l.reason === "general-lure-no-kick"));
});

test("一般引流（Hao 類群有權限）：同樣只刪一則、後續發言不刪", async () => {
  const hao = HAO_NO_AUTO_KICK[0].chatId;
  const r = await runGuard({ kickMode: "notify", groupPolicies: haoPolicies(), notify: { enabled: true, chats: [hao], cooldownSeconds: 0, beforeActionMs: 10 } }, [image({ channelId: hao }), text({ channelId: hao, messageId: "t2", at: 2200, createdAt: later(2) })], { ...lureOpts(STAR), channels: [{ channelId: hao, name: "社群H", kind: "square" }], history: adminHist(hao), waitMs: 4500 });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.equal(acts(r, "lure-followup-deleted").length, 0);
});

test("確定詐騙（算力租賃）無權限群：仍連刪——後續發言靜默刪", async () => {
  const r = await runGuard({ kickMode: "notify" }, [image({ channelId: "cB" }), text({ channelId: "cB", messageId: "t2", at: 2200, createdAt: later(2) })], { ...lureOpts(HASH), waitMs: 4500 });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1", "t2"]);
  assert.equal(acts(r, "lure-followup-deleted").length, 1);
});

test("確定詐騙（當沖跟單）有權限群：踢 1 次、後續發言仍靜默刪", async () => {
  const r = await runGuard({ kickMode: "notify" }, [image(), text({ messageId: "t2", at: 2200, createdAt: later(2) })], { ...lureOpts(U5, U5, { setup: (dir) => writeFileSync(join(dir, "no-GUARD_NO_KICK"), "1") }), history: adminHist("cA"), waitMs: 4500 });
  assert.equal(r.removes.length, 1);
  assert.ok(r.deletes.some((f) => f.messageId === "t2"));
  assert.equal(acts(r, "lure-followup-deleted").length, 1);
});

test("config.lureKick.generalChainDelete:true 恢復舊行為（一般引流連刪）", async () => {
  const r = await runGuard({ kickMode: "notify", lureKick: { generalChainDelete: true } }, [image({ channelId: "cB" }), text({ channelId: "cB", messageId: "t2", at: 2200, createdAt: later(2) })], { ...lureOpts(GEN), waitMs: 4500 });
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1", "t2"]);
});

test("Robin 群茶會報名截圖：放行——不刪、不踢、不通知、不開連刪、後續發言不刪", async () => {
  const ch = [{ channelId: ROBIN, name: "ChatGPT/Claude AI 代理與自動化｜Robin AI 週報 @ Substack", kind: "square" }];
  for (const answer of [EVENT, TEA]) {
    const r = await runGuard({ kickMode: "notify", lureKick: ROBIN_CFG, notify: { enabled: true, chats: [ROBIN], cooldownSeconds: 0, beforeActionMs: 10 } }, [image({ channelId: ROBIN }), text({ channelId: ROBIN, messageId: "t2", text: "13", at: 2200, createdAt: later(2) })], { ...lureOpts(answer), channels: ch, history: adminHist(ROBIN), waitMs: 4500 });
    assert.equal(r.deletes.length, 0, answer);
    assert.equal(r.removes.length, 0);
    assert.equal(r.sends.length, 0);
    assert.equal(acts(r, "lure-followup-deleted").length, 0);
    assert.ok(acts(r, "vision-event-allow").length >= 1);
  }
});

test("Robin 群放行很窄：理由有強引流訊號（投資明牌／保證獲利）仍照一般引流只刪一則", async () => {
  const r = await runGuard({ kickMode: "notify", lureKick: ROBIN_CFG }, [image({ channelId: ROBIN }), text({ channelId: ROBIN, messageId: "t2", at: 2200, createdAt: later(2) })], { ...lureOpts(GEN), channels: [{ channelId: ROBIN, name: "Robin", kind: "square" }], history: adminHist(ROBIN), waitMs: 4500 });
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.equal(acts(r, "vision-event-allow").length, 0);
});

test("其他群同樣的報名截圖：照舊判一般引流（只刪一則，不放行）", async () => {
  const r = await runGuard({ kickMode: "notify" }, [image({ channelId: "cB" }), text({ channelId: "cB", messageId: "t2", at: 2200, createdAt: later(2) })], { ...lureOpts(EVENT), waitMs: 4500 });
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.equal(acts(r, "vision-event-allow").length, 0);
});

test("Robin 群一般文字報名連結（Portaly 網址）：不刪不踢", async () => {
  const r = await runGuard({ kickMode: "notify", lureKick: ROBIN_CFG }, [text({ channelId: ROBIN, text: "AI工作流茶會報名 https://portaly.cc/ai-workflow-tea" })], { channels: [{ channelId: ROBIN, name: "Robin", kind: "square" }], history: adminHist(ROBIN), textAnswer: "OK\n正常", waitMs: 3500 });
  assert.equal(r.deletes.length, 0);
  assert.equal(r.removes.length, 0);
});
