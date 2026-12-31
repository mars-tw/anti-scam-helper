// 11/26 Grok Bot 裁定（士軒 13:44／13:48 類別）：看圖（雙模型 SCAM）判出超高分類別的引流圖 → 有權限群踢→回報→刪；其他一般看圖引流維持刪不踢（全假資料）。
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
import { HAO_FIXTURE as HAO_NO_AUTO_KICK, haoPolicies } from "./hao-fixture.mjs";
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
      else if (f.type === "member:remove") { const c = removeReply?.(f); socket.send(JSON.stringify(c ? { ...c, requestId: f.requestId } : { type: "member:removed", requestId: f.requestId, chatId: f.chatId, messageId: f.messageId, memberId: "x", messageDeleted: f.deleteMessage === true })); }
      else if (f.type === "media:fetch") socket.send(JSON.stringify(media ? { type: "media", requestId: f.requestId, mime: "image/png", data: media } : { type: "error", requestId: f.requestId, code: "NOT_FOUND" }));
      else if (f.type === "message:delete") { const c = deleteReply?.(f); socket.send(JSON.stringify(c ? { ...c, requestId: f.requestId } : { type: "message:deleted", requestId: f.requestId })); }
      else if (f.type === "invite:own") socket.send(JSON.stringify({ type: "invite:own", requestId: f.requestId, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: invites.own ?? [] }));
      else if (f.type === "invite:lookup") socket.send(JSON.stringify(invites.lookup?.[f.ticket] ? { type: "invite:lookup", requestId: f.requestId, chatId: f.chatId, found: true, squareMid: invites.lookup[f.ticket] } : { type: "invite:lookup", requestId: f.requestId, chatId: f.chatId, found: false }));
    });
    for (const { at, ...m } of live) setTimeout(() => socket.send(JSON.stringify({ type: "message", message: { contentType: "NONE", channelKind: "square", createdAt: Date.now(), ...m } })), at ?? 600);
  });
  const dir = mkdtempSync(join(tmpdir(), "guard-hr9-vision-"));
  const model = { backend: "openai", baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: "fake", apiKeyEnv: "" };
  const config = {
    dryRun: false, localScreenAll: true, kickPolicy: "strict", strongScore: 6, reviewScore: 3, notifyScore: 3, deleteMessage: true,
    llm: model, review: model, patterns: { enabled: false }, qr: { enabled: false }, logDir: join(dir, "logs"),
    notify: { enabled: true, chats: ["cA", "cB"], cooldownSeconds: 0, beforeActionMs: 10 }, scamLink: { deleteOnConfirmed: true },
    catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false }, deletePace: { minGapMs: 0 }, ...extraConfig,
  };
  if (setup) setup(dir, config);
  config.groupPolicies = haoPolicies(config.groupPolicies); // 線上 Hao 三群由 config autoKick=false 指定（真實 ID 不放 git）
  config.highRisk9 = { silentKick: false, purgeSender: false, ...(config.highRisk9 ?? {}) }; // 12/10 起 9 分詐騙踢後不公告、刪光該人訊息（預設開）；本檔驗舊行為，關掉。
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

import { hr9VisionCategories } from "../guard/high-risk9.mjs";

const KICK = { kickMode: "notify", groupPolicies: { cA: { kickMode: "kick" } } };
const idx = (r, pred) => r.frames.findIndex(pred);
function assertVisionKick(r, category) {
  const kick = idx(r, (f) => f.type === "member:remove" && f.messageId === "m1");
  assert.ok(kick >= 0, JSON.stringify(r.logs.map((l) => l.action)));
  assert.equal(r.frames[kick].deleteMessage, false);
  const note = idx(r, (f) => f.type === "message:send" && f.text.includes(category) && /已將發訊者移出群組/.test(f.text) && (/這是詐騙/.test(f.text) || /AI 辨識為 9\.9 分詐騙/.test(f.text)));
  assert.ok(note > kick, JSON.stringify(r.sends));
  const del = idx(r, (f) => f.type === "message:delete" && f.messageId === "m1");
  assert.ok(del > note, "刪圖要在回報之後");
  assert.equal(r.sends.length, 1, JSON.stringify(r.sends));
  assert.ok(acts(r, "high-risk9-vision-flag").length === 1);
  assert.ok(!acts(r, "lure-kick-blocked").some((l) => l.reason === "general-lure-no-kick"));
}

test("單元：看圖理由 → 類別（11/26 13:32 那張：LINE QR 加好友＋保證股票翻倍）", () => {
  assert.deepEqual(hr9VisionCategories("LINE QR加好友，保證股票翻倍"), ["股票推薦群"]);
  assert.deepEqual(hr9VisionCategories("圖中是旅行社優惠機票群QR，招人加入"), ["假旅行團社群"]);
  assert.deepEqual(hr9VisionCategories("7-11贈點群QR碼邀請加入"), ["假便利商店社群"]);
  assert.deepEqual(hr9VisionCategories("高仿名牌包，加LINE購買"), ["假精品"]);
  assert.deepEqual(hr9VisionCategories("群已滿，請大家掃QR加入新群"), ["新群"]);
  assert.ok(hr9VisionCategories("成人影片外流，掃QR加入群").includes("色情"));
  for (const r of ["圖中要大家私訊領取贈品", "圖中招人加入群組，未提股票", "防詐宣導海報：不要加陌生人LINE買股票", "股票K線截圖，未見加好友或連結"]) assert.deepEqual(hr9VisionCategories(r), [], r);
});

for (const [answer, category] of [
  ["SCAM\n圖中有 LINE QR加好友，保證股票翻倍", "股票推薦群"],
  ["SCAM\n圖中是旅行社優惠機票群 QR，招人加群", "假旅行團社群"],
  ["SCAM\n圖中是超商會員贈點群 QR，招人加群", "假便利商店社群"],
  ["SCAM\n圖中賣高仿名牌包，加LINE購買", "假精品"],
]) {
  test(`看圖超高分類別「${category}」（踢人群、有權限）→ 踢→回報→刪`, async () => {
    const r = await runGuard(KICK, [image()], { ...lureOpts(answer), history: adminHist("cA"), waitMs: 4000 });
    assertVisionKick(r, category);
  });
}
test("看圖一般引流（不在超高分類別）→ 維持刪不踢", async () => {
  const r = await runGuard(KICK, [image()], { ...lureOpts("SCAM\n圖中要大家私訊領取贈品"), history: adminHist("cA"), waitMs: 4000 });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.ok(acts(r, "lure-kick-blocked").some((l) => l.reason === "general-lure-no-kick"));
  assert.equal(acts(r, "high-risk9-vision-flag").length, 0);
});
test("看圖股票引流在非踢人群 → 照舊刪不踢", async () => {
  const r = await runGuard(KICK, [image({ channelId: "cB" })], { ...lureOpts("SCAM\n圖中有 LINE QR加好友，保證股票翻倍"), history: adminHist("cB"), waitMs: 4000 });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
});
test("highRisk9.vision=false：看圖股票引流回到刪不踢", async () => {
  const r = await runGuard({ ...KICK, highRisk9: { vision: false } }, [image()], { ...lureOpts("SCAM\n圖中有 LINE QR加好友，保證股票翻倍"), history: adminHist("cA"), waitMs: 4000 });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
});
