// 維護者 11/14 11:45–11:50 規則測試：看圖引流／QR 判詐騙 → 刪文踢人，同人只標注一次、其餘靜默刪（全假資料）。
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
import { TAO_FIXTURE as TAO_NO_AUTO_KICK, taoPolicies } from "./tao-fixture.mjs";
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

// ───────── 1. 單元 ─────────
test("單元：visionLureTopic 正例與反例", () => {
  assert.equal(visionLureTopic("圖中宣傳算力租賃投資，邀請加入群組帶你賺收益"), "hashrate");
  assert.equal(visionLureTopic("圖中招人加當沖群，宣稱新手可跟單，展示單日獲利20萬"), "daytrade");
  assert.equal(visionLureTopic("圖中以當沖收益截圖招人加入群組並跟單"), "daytrade");
  for (const r of ["新聞報導：算力價格上漲", "算力租賃價格表，每單位 10 元", "一般當沖討論，分享心得", "當沖損益截圖，今日賺 5000", "LINE 對話截圖，有人聊天", "單獨短線操作心得，獲利 5%", "交易所跟單功能介面，獲利 12%", "圖中沒有加群連結", ""]) assert.equal(visionLureTopic(r), undefined, r);
});

test("單元：generalLureSignal／visionLureKind", () => {
  assert.equal(generalLureSignal("圖中有加群連結、投資明牌與保證獲利話術"), true);
  assert.equal(generalLureSignal("圖中沒有加群連結"), false);
  assert.equal(generalLureSignal("報名QR碼，收費NT$200"), false);
  assert.equal(visionLureKind({ verdict: "SCAM", reason: "圖中有加群連結、投資明牌與保證獲利話術" }), "general");
  assert.equal(visionLureKind({ verdict: "SCAM_WEAK", reason: "圖中有加群連結、投資明牌與保證獲利話術" }), undefined);
  assert.equal(visionLureKind({ verdict: "SCAM_WEAK", reason: "圖中以「當沖群」招人入群，附獲利截圖並鼓勵新手跟單。" }), "daytrade");
  assert.equal(visionLureKind({ verdict: "OK", reason: "圖中招人加當沖群，宣稱新手可跟單，展示單日獲利20萬" }), undefined);
  assert.equal(visionLureKind({ verdict: "SCAM", reason: "報名QR碼，收費NT$200" }), undefined);
});

test("單元：visionLureDecision 需要複審 SCAM", () => {
  const reason = "圖中宣傳算力租賃投資，邀請加入群組帶你賺收益";
  const ok = visionLureDecision({ verdict: "SCAM", reason, review: "SCAM" });
  assert.equal(ok.lure, true);
  assert.equal(ok.label, VISION_HASHRATE_LURE);
  assert.equal(ok.noKick, false);
  for (const review of ["OK", "UNSURE", undefined]) assert.equal(visionLureDecision({ verdict: "SCAM", reason, review }).lure, false);
  const day = visionLureDecision({ verdict: "SCAM_WEAK", reason: "圖中招人加當沖群，宣稱新手可跟單，展示單日獲利20萬", review: "SCAM" });
  assert.equal(day.lure, true);
  assert.equal(day.label, VISION_DAYTRADE_LURE);
  const gen = visionLureDecision({ verdict: "SCAM", reason: "圖中有加群連結、投資明牌與保證獲利話術", review: "SCAM" });
  assert.equal(gen.lure, true);
  assert.equal(gen.noKick, true);
  assert.equal(gen.label, VISION_GENERAL_LURE);
  assert.equal(visionLureDecision({ verdict: "SCAM", reason: "報名QR碼，收費NT$200", review: "SCAM" }).lure, false);
});

test("單元：lureGateAllows 窄例外", () => {
  const e = { lureKickRule: true, review: "SCAM", names: [VISION_HASHRATE_LURE] };
  for (const k of ["suspect", "link-delete", "done-deleted", "done-removed", "failed", "link-delete-failed"]) assert.equal(lureGateAllows(e, k), true, k);
  assert.equal(lureGateAllows(e, "removed"), false);
  assert.equal(lureGateAllows({ ...e, review: "OK" }, "suspect"), false);
  assert.equal(lureGateAllows({ ...e, lureKickRule: false }, "suspect"), false);
  assert.equal(lureGateAllows({ ...e, names: ["別的"] }, "suspect"), false);
  assert.equal(lureGateAllows(undefined, "suspect"), false);
});

test("單元：lureWindowMs", () => {
  assert.equal(lureWindowMs(undefined), 30 * 60_000);
  assert.equal(lureWindowMs({ followupMinutes: 10 }), 10 * 60_000);
  for (const v of [0, -5, "abc", null]) assert.equal(lureWindowMs({ followupMinutes: v }), 30 * 60_000);
  assert.equal(lureWindowMs({ followupMinutes: 999 }), 180 * 60_000);
});

test("單元：LureSenderState 到期與上限淘汰", () => {
  let t = 1000;
  const s = new LureSenderState({ now: () => t });
  s.mark("c", "u", { anchorMessageId: "m", tag: "vision-lure", until: 2000 });
  assert.equal(s.active("c", "u")?.anchorMessageId, "m");
  assert.equal(s.active("c", "other"), undefined);
  assert.equal(s.active("c2", "u"), undefined);
  assert.equal(s.noticeSent("c", "u"), false);
  s.markNoticeSent("c", "u");
  assert.equal(s.noticeSent("c", "u"), true);
  t = 2000;
  assert.equal(s.active("c", "u"), undefined);
  const small = new LureSenderState({ now: () => 0, max: 3 });
  for (const id of ["a", "b", "c", "d"]) small.mark("c", id, { until: 10 });
  assert.equal(small.active("c", "a"), undefined);
  for (const id of ["b", "c", "d"]) assert.ok(small.active("c", id));
});

test("單元：exchangeImageNoLink 對 R1 理由回 false，普通交易所截圖仍 true", () => {
  for (const r of ["圖中招人加「當沖群」，宣傳高獲利並要新手跟單", "招人加當沖群、跟單，宣稱單日獲利近20萬", "圖中邀請加入當沖群、宣稱新手可跟單並展示單日獲利12.25萬美元"]) assert.equal(exchangeImageNoLink(r), false, r);
  assert.equal(exchangeImageNoLink("Pionex交易所截圖，顯示網格機器人獲利 +500 USDT"), true);
});

// ───────── 2. 漏刪根因回歸 ─────────
for (const [name, answer] of [["U1 SCAM_WEAK 類當沖招人", U1], ["U2", U2], ["U3", U3], ["U4", U4], ["U5", U5]]) {
  test(`根因回歸 ${name}：有權限群踢一次、無權限群刪一次`, async () => {
    const admin = await runGuard({ kickMode: "notify" }, [image()], { ...lureOpts(answer), history: adminHist("cA") });
    assert.equal(admin.removes.length, 1);
    assert.equal(admin.deletes.length, 0);
    assert.ok(acts(admin, "lure-kick-exception").length >= 1);
    const plain = await runGuard({ kickMode: "notify" }, [image({ channelId: "cB" })], lureOpts(answer));
    assert.equal(plain.removes.length, 0);
    assert.deepEqual(plain.deletes.map((f) => f.messageId), ["m1"]);
  });
}

test("根因回歸 STARLANG（Tao 類群、一般引流）：只刪不踢、1 則標注", async () => {
  const tao = TAO_NO_AUTO_KICK[0].chatId;
  const r = await runGuard({ kickMode: "notify", groupPolicies: taoPolicies(), notify: { enabled: true, chats: [tao], cooldownSeconds: 0, beforeActionMs: 10 } }, [image({ channelId: tao })], { ...lureOpts(STAR), channels: [{ channelId: tao, name: "社群H", kind: "square" }], history: adminHist(tao) });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.equal(r.sends.length, 1);
  assert.ok(acts(r, "lure-kick-blocked").some((l) => l.reason === "general-lure-no-kick"));
});

test("根因回歸 DAOSHEN：覆核 OK → 不刪不踢", async () => {
  const r = await runGuard({ kickMode: "notify" }, [image()], { ...lureOpts("SCAM\n報名QR碼，收費NT$200", "OK\n活動報名"), history: adminHist("cA") });
  assert.equal(r.deletes.length, 0);
  assert.equal(r.removes.length, 0);
});

test("根因回歸 BENQIAN：learnOnly 群 0 刪 0 send", async () => {
  const r = await runGuard({ kickMode: "notify", groupPolicies: { cA: { learnOnly: true } } }, [image()], lureOpts("SCAM\n圖中有「充值任務≥100 USDT」與獎勵空投"));
  assert.equal(r.deletes.length, 0);
  assert.equal(r.sends.length, 0);
  assert.equal(r.removes.length, 0);
});

test("根因回歸 WARNONLY QR：只通知不刪不踢", async () => {
  const r = await runGuard({ ...qrConfig, groupPolicies: { cA: { warnOnly: true } } }, [image()], { ...(await qrOpts()), history: adminHist("cA") });
  assert.equal(r.deletes.length, 0);
  assert.equal(r.removes.length, 0);
  assert.equal(r.sends.length, 1);
});

test("根因回歸 NODEL QR：noDeleteChats 只標不刪", async () => {
  const r = await runGuard({ ...qrConfig, questionRedact: { noDeleteChats: ["cA"] } }, [image()], await qrOpts());
  assert.equal(r.deletes.length, 0);
  assert.equal(r.removes.length, 0);
  assert.equal(r.sends.length, 1);
});

test("根因回歸 D1：QR 刪除 MESSAGE_DELETE_FAILED → 不重試、進日報待補刪", async () => {
  const r = await runGuard(qrConfig, [image()], { ...(await qrOpts()), deleteReply: () => ({ type: "error", code: "MESSAGE_DELETE_FAILED" }) });
  assert.equal(r.deletes.length, 1);
  assert.equal(r.removes.length, 0);
  assert.ok(r.ops.some((o) => o.kind === "delete-deferred-cooldown" && o.messageId === "m1"));
});

// ───────── 3~7 看圖引流整合 ─────────
test("有權限群（全域 notify、GUARD_NO_KICK 檔存在）：踢 1 次、1 則 send；同人後續靜默刪", async () => {
  const r = await runGuard({ kickMode: "notify" }, [image(), text({ messageId: "t2", at: 2000 }), image({ messageId: "m2", at: 2300 }), text({ messageId: "o1", senderId: "pOther", senderName: "路人", text: "大家好", at: 2600 })], {
    ...lureOpts(HASH, HASH, { setup: (dir) => writeFileSync(join(dir, "no-GUARD_NO_KICK"), "1") }), history: adminHist("cA"), waitMs: 4500,
  });
  assert.equal(r.removes.length, 1);
  assert.equal(r.sends.length, 1);
  assert.ok(acts(r, "lure-kick-exception").length >= 1);
  assert.deepEqual(r.deletes.map((f) => f.messageId).sort(), ["m2", "t2"]);
  assert.equal(acts(r, "lure-followup-deleted").length, 2);
});

test("無權限群：0 踢、刪一次、1 則標注；同人第二張圖靜默刪", async () => {
  const r = await runGuard({ kickMode: "notify" }, [image({ channelId: "cB" }), image({ channelId: "cB", messageId: "m2", at: 2000 })], { ...lureOpts(HASH), waitMs: 4000 });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1", "m2"]);
  assert.equal(r.sends.length, 1);
});

test("踢人失敗 NO_PERMISSION：不重試、1 則 failed、靜默刪一次", async () => {
  const r = await runGuard({ kickMode: "notify" }, [image()], { ...lureOpts(HASH), history: adminHist("cA"), removeReply: () => ({ type: "error", code: "NO_PERMISSION" }) });
  assert.equal(r.removes.length, 1);
  assert.equal(r.sends.length, 1);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.ok(acts(r, "lure-kick-failed-delete").length >= 1);
});

test("Tao 類群（有權限）：0 踢、刪一次、1 則標注；同人第二則靜默刪", async () => {
  const tao = TAO_NO_AUTO_KICK[1].chatId;
  const r = await runGuard({ kickMode: "notify", groupPolicies: taoPolicies(), notify: { enabled: true, chats: [tao], cooldownSeconds: 0, beforeActionMs: 10 } }, [image({ channelId: tao }), text({ channelId: tao, messageId: "t2", at: 2000 })], { ...lureOpts(HASH), channels: [{ channelId: tao, name: "社群H", kind: "square" }], history: adminHist(tao), waitMs: 4000 });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1", "t2"]);
  assert.equal(r.sends.length, 1);
  assert.ok(acts(r, "lure-kick-blocked").some((l) => l.reason === "recorded-kick-note"));
});

test("例外：warnOnly 不刪不踢、1 則通知；同人第二則 0 刪 0 額外 send", async () => {
  const r = await runGuard({ kickMode: "notify", groupPolicies: { cA: { warnOnly: true } } }, [image(), text({ messageId: "t2", at: 2000 })], { ...lureOpts(HASH), history: adminHist("cA"), waitMs: 4000 });
  assert.equal(r.deletes.length, 0);
  assert.equal(r.removes.length, 0);
  assert.equal(r.sends.length, 1);
});

test("例外：noDeleteChats＋mentionExclude 只標不刪、不 @ 被排除者", async () => {
  const hist = [...adminHist("cA"), { messageId: "hX", channelId: "cA", senderId: "uAdmX", senderName: "管理甲", senderRole: "admin", contentType: "NONE", channelKind: "square", createdAt: Date.now() - 3_600_000 }];
  const r = await runGuard({ kickMode: "notify", questionRedact: { noDeleteChats: ["cA"] }, groupPolicies: { cA: { mentionExclude: ["uAdmX"] } } }, [image()], { ...lureOpts(HASH), history: hist });
  assert.equal(r.deletes.length, 0);
  assert.equal(r.removes.length, 0);
  assert.equal(r.sends.length, 1);
  assert.ok(!JSON.stringify(r.sends[0]).includes("uAdmX"));
});

test("例外：learnOnly／excludeChats 0 send 0 刪 0 踢", async () => {
  for (const extra of [{ groupPolicies: { cA: { learnOnly: true } } }, { kickScope: { excludeChats: ["cA"] } }]) {
    const r = await runGuard({ kickMode: "notify", ...extra }, [image()], { ...lureOpts(HASH), history: adminHist("cA") });
    assert.equal(r.sends.length, 0);
    assert.equal(r.deletes.length, 0);
    assert.equal(r.removes.length, 0);
  }
});

test("例外：管理員發文、kill switch 不動", async () => {
  const a = await runGuard({ kickMode: "notify" }, [image({ senderRole: "coAdmin" })], { ...lureOpts(HASH), history: adminHist("cA") });
  assert.equal(a.deletes.length + a.removes.length, 0);
  const k = await runGuard({ kickMode: "notify", enforcement: { killSwitch: true } }, [image()], { ...lureOpts(HASH), history: adminHist("cA") });
  assert.equal(k.deletes.length + k.removes.length, 0);
});

// ───────── 8. QR ─────────
test("QR 覆核 SCAM：有權限群踢 1 次 1 則 send；無權限群刪 1 次 1 則標注", async () => {
  const admin = await runGuard(qrConfig, [image()], { ...(await qrOpts()), history: adminHist("cA") });
  assert.equal(admin.removes.length, 1);
  assert.equal(admin.sends.length, 1);
  const plain = await runGuard(qrConfig, [image()], await qrOpts());
  assert.equal(plain.removes.length, 0);
  assert.deepEqual(plain.deletes.map((f) => f.messageId), ["m1"]);
  assert.equal(plain.sends.length, 1);
});

test("QR 覆核 OK 不動；自家群 QR 不動", async () => {
  const ok = await runGuard(qrConfig, [image()], { ...(await qrOpts({ textAnswer: "OK\n正常" })), history: adminHist("cA") });
  assert.equal(ok.deletes.length + ok.removes.length, 0);
  const own = await runGuard(qrConfig, [image()], { ...(await qrOpts({ invites: { own: [invite] } })), history: adminHist("cA") });
  assert.equal(own.deletes.length + own.removes.length, 0);
});

// ───────── 9. 冷卻 ─────────
test("冷卻：成立的引流圖不踢、記延後、群內 0 send；同人後續不重試", async () => {
  const restricted = (f) => (f.messageId === "m0" ? { type: "error", code: "MESSAGE_DELETE_FAILED", detail: "ACCOUNT_RESTRICTED" } : undefined);
  const r = await runGuard({ kickMode: "notify" }, [image({ messageId: "m0", channelId: "cB", senderId: "pFirst" }), image({ messageId: "m1", at: 1800 }), text({ messageId: "t2", at: 2800 })], { ...lureOpts(HASH), history: adminHist("cA"), deleteReply: restricted, waitMs: 4500 });
  assert.equal(r.removes.length, 0);
  assert.ok(acts(r, "lure-kick-deferred-cooldown").length >= 1);
  assert.equal(r.sends.filter((f) => f.chatId === "cA").length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m0"]);
  assert.ok(acts(r, "delete-deferred-cooldown").length >= 1);
});

// ───────── 10. 回歸 ─────────
test("lureKick.enabled=false：看圖回原流程不踢；QR 照 11/7 只刪不踢", async () => {
  const v = await runGuard({ kickMode: "notify", lureKick: { enabled: false } }, [image()], { ...lureOpts(HASH), history: adminHist("cA") });
  assert.equal(v.removes.length, 0);
  assert.equal(acts(v, "lure-kick").length, 0);
  const q = await runGuard({ ...qrConfig, lureKick: { enabled: false } }, [image()], { ...(await qrOpts()), history: adminHist("cA") });
  assert.equal(q.removes.length, 0);
  assert.deepEqual(q.deletes.map((f) => f.messageId), ["m1"]);
});

// ───────── 11. R7 冷卻後補刪／未處置 SCAM 圖紀錄（反詐 11/14 提案；維護者 11/14 11:53「漏刪的原因要學習」）─────────
const RESTRICTED = { type: "error", code: "MESSAGE_DELETE_FAILED", detail: "ACCOUNT_RESTRICTED" };
const cooldownLive = () => [image({ messageId: "m0", channelId: "cB", senderId: "pFirst" }), image({ messageId: "m1", at: 1000 }), text({ messageId: "t2", at: 1500 })];
const countDeletes = (r, id) => r.deletes.filter((f) => f.messageId === id).length;

test("R7 補刪：冷卻期間延後，冷卻結束後補刪恰好一次", async () => {
  let n = 0;
  const r = await runGuard({ kickMode: "notify", deletePace: { minGapMs: 0, restrictedCooldownMs: 1500 } }, cooldownLive(), { ...lureOpts(HASH), deleteReply: () => (++n === 1 ? RESTRICTED : undefined), waitMs: 4500 });
  assert.ok(acts(r, "delete-deferred-cooldown").length >= 1);
  assert.equal(countDeletes(r, "m1"), 1);
  assert.ok(countDeletes(r, "t2") <= 1);
  assert.ok(acts(r, "delete-after-cooldown-deleted").length >= 1);
});

test("R7 補刪：retryAfterCooldown=false 冷卻後不補刪", async () => {
  let n = 0;
  const r = await runGuard({ kickMode: "notify", deletePace: { minGapMs: 0, restrictedCooldownMs: 1500, retryAfterCooldown: false } }, cooldownLive(), { ...lureOpts(HASH), deleteReply: () => (++n === 1 ? RESTRICTED : undefined), waitMs: 4500 });
  assert.equal(countDeletes(r, "m1"), 0);
  assert.ok(acts(r, "delete-deferred-cooldown").length >= 1);
  assert.equal(acts(r, "delete-after-cooldown-deleted").length, 0);
});

test("R7 補刪：補刪失敗不重試，只記 delete-after-cooldown-failed", async () => {
  let n = 0;
  const reply = (f) => (++n === 1 ? RESTRICTED : f.messageId === "m1" ? { type: "error", code: "INVALID_REQUEST" } : undefined);
  const r = await runGuard({ kickMode: "notify", deletePace: { minGapMs: 0, restrictedCooldownMs: 1500 } }, cooldownLive(), { ...lureOpts(HASH), deleteReply: reply, waitMs: 4500 });
  assert.equal(countDeletes(r, "m1"), 1);
  assert.ok(acts(r, "delete-after-cooldown-failed").some((l) => l.messageId === "m1" && l.code === "INVALID_REQUEST"));
});

test("R7 未處置 SCAM 圖：寫去識別化 jsonl；已刪的引流圖不寫", async () => {
  const r = await runGuard({ vision: { unhandledCheckSeconds: 1 } }, [image()], { ...lureOpts("SCAM\n圖中有中獎通知要求填寫資料", "OK\n正常"), waitMs: 4000 });
  const rows = r.logs.filter((l) => l.__file.startsWith("scam-unhandled-"));
  assert.equal(rows.length, 1);
  assert.match(rows[0].imageSha256, /^[0-9a-f]{16}$/);
  assert.match(rows[0].thumbSha256, /^[0-9a-f]{16}$/);
  assert.ok(!("senderName" in rows[0]));
  assert.ok(!JSON.stringify(rows[0]).includes("陌生人"));
  assert.equal(acts(r, "scam-unhandled-image").length, 1);
  const lure = await runGuard({ kickMode: "notify", vision: { unhandledCheckSeconds: 1 } }, [image({ channelId: "cB" })], { ...lureOpts(HASH), waitMs: 4000 });
  assert.deepEqual(lure.deletes.map((f) => f.messageId), ["m1"]);
  assert.equal(lure.logs.filter((l) => l.__file.startsWith("scam-unhandled-")).length, 0);
});
