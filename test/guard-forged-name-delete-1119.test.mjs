// 11/19 07:32／07:35／07:36 士軒：偽造受保護名＋群邀／短網址／QR 只刪不踢；假名人＋LINE@ 只刪不踢。
// 07:35 已取代 07:32 的範圍（改以 impersonationNamesOf 判定）；07:36 規則 D 仍在（protectedNamesOf）。
// 單元測試為主；假 ID、假網址，不連外網。
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "../guard/node_modules/ws/wrapper.mjs";
import { classifyProtectedName, makeEnforcementGate } from "../guard/enforcement-gate.mjs";
import {
  fakeCelebLineOaDecision,
  forgedNameBait,
  forgedNameDecision,
  impersonationNamesOf,
  makeForgedRepostLedger,
} from "../guard/forged-name-delete.mjs";
import { SHORTENERS } from "../guard/rules.mjs";

const NAMES = ["BotStar", "AdminA"];
const INVITE = "https://line.me/ti/g2/FakeInviteToken1119";
const SHORT = "https://bit.ly/Abc123zz";

// ---- classify ----
test("classify：exact", () => {
  for (const n of ["BotStar", "BotStar ", "BOTSTAR", "ＢｏｔＳｔａｒ"]) {
    assert.equal(classifyProtectedName(n, NAMES).kind, "exact", n);
  }
});

test("classify：forged（塞入空白／符號／不可見字元）", () => {
  for (const n of ["Bot Star", "Bot-Star", "BotStar\u200B", "BotStar\u3164", "BotStar\uFFFC", "B\u200Bot Star"]) {
    const r = classifyProtectedName(n, NAMES);
    assert.equal(r.kind, "forged", JSON.stringify(n));
    assert.equal(r.matched, "BotStar");
  }
});

test("classify：similar 與 none", () => {
  assert.equal(classifyProtectedName("BotStarr", NAMES).kind, "similar");
  assert.equal(classifyProtectedName("BotStar官方", NAMES).kind, "similar");
  assert.equal(classifyProtectedName("AdminB", ["AdminA"]).kind, "similar");
  assert.equal(classifyProtectedName("完全無關的人", NAMES).kind, "none");
  assert.equal(classifyProtectedName("", NAMES).kind, "none");
});

// ---- bait ----
test("bait：群邀／短網址／QR 與子字串不誤中", () => {
  assert.equal(forgedNameBait({ text: `來 ${INVITE}` }).invite, true);
  const s = forgedNameBait({ text: `看 ${SHORT}` });
  assert.equal(s.shortUrl, true);
  assert.deepEqual(s.hosts, ["bit.ly"]);
  assert.equal(forgedNameBait({ text: "", qrContent: INVITE }).qrInvite, true);
  assert.equal(forgedNameBait({ text: "今天天氣很好" }).bait, false);
  assert.equal(forgedNameBait({ text: "visit https://notbit.ly.example.org/x" }).shortUrl, false);
});

// ---- 規則 A ----
test("規則 A：各種偽造名＋餌 → act", () => {
  for (const name of ["BotStar\u200B", "Bot Star", "Bot-Star", "BotStar\u3164", "BotStar\uFFFC"]) {
    for (const text of [INVITE, SHORT]) {
      assert.equal(forgedNameDecision({ senderName: name, protectedNames: NAMES, text }).act, true, `${JSON.stringify(name)} ${text}`);
    }
    assert.equal(forgedNameDecision({ senderName: name, protectedNames: NAMES, text: "", qrContent: INVITE }).act, true);
  }
});

test("規則 A：純文字不因本規則刪", () => {
  assert.equal(forgedNameDecision({ senderName: "Bot Star", protectedNames: NAMES, text: "大家早安" }).act, false);
});

test("規則 B（07:35 取代 07:32）：完全同名（含尾空白、大小寫）＋群邀 → 動作；純文字與 similar 不動作", () => {
  for (const name of ["BotStar", "BotStar ", "BOTSTAR"]) {
    const d = forgedNameDecision({ senderName: name, protectedNames: NAMES, text: INVITE });
    assert.equal(d.act, true);
    assert.equal(d.kind, "exact");
    assert.equal(forgedNameDecision({ senderName: name, protectedNames: NAMES, text: "嗨" }).act, false);
  }
  assert.equal(forgedNameDecision({ senderName: "BotStarr", protectedNames: NAMES, text: INVITE }).act, false);
});

test("仿「小幫手」（內建助手名）：完全相同、塞入字元、反詐小幫手＋群邀 → 動作；純文字與 similar 不動作", () => {
  const names = impersonationNamesOf({});
  assert.ok(names.includes("小幫手") && names.includes("反詐小幫手"));
  for (const name of ["小幫手", "小 幫\u200B手", "小\u3164幫手", "小幫手★", "反詐小幫手"]) {
    assert.equal(forgedNameDecision({ senderName: name, protectedNames: names, text: INVITE }).act, true, name);
    assert.equal(forgedNameDecision({ senderName: name, protectedNames: names, text: "嗨" }).act, false, name);
  }
  assert.equal(forgedNameDecision({ senderName: "小幫手-小美", protectedNames: names, text: INVITE }).act, false);
});

// ---- 規則 C ----
test("規則 C：視窗內換一家短網址 → 刪；逾時、不同人、同一家不觸發", () => {
  let t = 1_000_000;
  const ledger = makeForgedRepostLedger({ windowMs: 30 * 60 * 1000, max: 2000, now: () => t });
  ledger.record({ senderId: "pFake", hosts: ["bit.ly"] });
  assert.equal(ledger.due({ senderId: "pFake", hosts: ["tinyurl.com"] }), true);
  assert.equal(ledger.due({ senderId: "pFake", hosts: ["bit.ly"] }), false);
  assert.equal(ledger.due({ senderId: "pOther", hosts: ["tinyurl.com"] }), false);
  t += 31 * 60 * 1000;
  assert.equal(ledger.due({ senderId: "pFake", hosts: ["tinyurl.com"] }), false);
});

test("規則 C：第一則是群邀（無主機）→ 視窗內任何短網址都刪", () => {
  let t = 5_000;
  const ledger = makeForgedRepostLedger({ now: () => t });
  ledger.record({ senderId: "pFake", hosts: [] });
  assert.equal(ledger.due({ senderId: "pFake", hosts: ["bit.ly"] }), true);
  assert.equal(ledger.due({ senderId: "pFake", hosts: [] }), false);
});

test("規則 C：上限約 2000，過期丟掉", () => {
  let t = 0;
  const ledger = makeForgedRepostLedger({ windowMs: 1000, max: 5, now: () => t });
  for (let i = 0; i < 20; i += 1) { t += 1; ledger.record({ senderId: `p${i}`, hosts: ["bit.ly"] }); }
  assert.ok(ledger.size() <= 5);
  t += 5000;
  assert.equal(ledger.due({ senderId: "p19", hosts: ["tinyurl.com"] }), false);
});

// ---- gate ----
function gate(extra = {}) {
  return makeEnforcementGate({
    kickModeOf: () => "kick",
    protectedIds: new Set(["pAdm"]),
    protectedNames: NAMES,
    self: "me",
    ...extra,
  });
}

test("gate：不帶 hint 時 forged 名仍 hold（回歸）", () => {
  const g = gate();
  for (const type of ["message:delete", "member:remove"]) {
    const r = g.check({ type, chatId: "cA", messageId: "m1" }, { senderId: "pFake", senderName: "Bot Star" });
    assert.equal(r.allow, false);
    assert.equal(r.reason, "protected-name-hold");
  }
});

test("gate：帶 hint 時 exact／forged 刪文放行、踢人仍擋、similar 仍 hold；不帶 hint 仍 hold", () => {
  const g = gate();
  const hint = (name) => ({ senderId: "pFake", senderName: name, forgedNameDelete: true });
  assert.equal(g.check({ type: "message:delete", chatId: "cA", messageId: "m1" }, hint("Bot Star")).allow, true);
  assert.equal(g.check({ type: "message:unsend", chatId: "cA", messageId: "m1" }, hint("BotStar\u200B")).allow, true);
  assert.equal(g.check({ type: "message:delete", chatId: "cA", messageId: "m1" }, hint("BotStar")).allow, true);
  assert.equal(g.check({ type: "member:remove", chatId: "cA", userId: "pFake" }, hint("Bot Star")).allow, false);
  assert.equal(g.check({ type: "member:remove", chatId: "cA", userId: "pFake" }, hint("BotStar")).allow, false);
  assert.equal(g.check({ type: "message:delete", chatId: "cA", messageId: "m1" }, hint("BotStarr")).allow, false);
  assert.equal(g.check({ type: "message:delete", chatId: "cA", messageId: "m1" }, { senderId: "pFake", senderName: "BotStar" }).allow, false);
});

test("gate：受保護 ID 優先於名字規則；kill switch 不變", () => {
  const g = gate();
  const r = g.check({ type: "message:delete", chatId: "cA", messageId: "m1" }, { senderId: "pAdm", senderName: "Bot Star", forgedNameDelete: true });
  assert.equal(r.allow, false);
  assert.equal(r.reason, "protected-id");
  const k = gate({ killSwitch: () => true }).check({ type: "message:delete", chatId: "cA", messageId: "m1" }, { senderId: "pFake", senderName: "Bot Star", forgedNameDelete: true });
  assert.equal(k.allow, false);
  assert.equal(k.reason, "kill-switch");
});

// ---- 規則 D ----
test("規則 D：假名人名稱或自稱＋LINE@／@ID／官方帳號 → act", () => {
  assert.equal(fakeCelebLineOaDecision({ senderName: "黃仁勳", text: "加 LINE@ @nvda888 領名單" }).act, true);
  assert.equal(fakeCelebLineOaDecision({ senderName: "路人甲", text: "我是巴菲特，加入官方帳號 @buffett88 帶你賺" }).act, true);
  assert.equal(fakeCelebLineOaDecision({ senderName: "黃 仁 勳", text: "加 line@ @abc12345" }).act, true);
  assert.equal(fakeCelebLineOaDecision({ senderName: "路人乙", text: "加 LINE@ @abc12345", verdict: "IMPERSONATION", review: "IMPERSONATION" }).act, false);
  assert.equal(fakeCelebLineOaDecision({ senderName: "路人丙", text: "馬斯克 加 LINE@ @abc12345", verdict: "IMPERSONATION" }).act, true);
});

test("規則 D：只提名人、無引流 → 不刪；管理員不處置；防詐提醒不刪", () => {
  assert.equal(fakeCelebLineOaDecision({ senderName: "路人", text: "巴菲特今天又買了股票" }).act, false);
  assert.equal(fakeCelebLineOaDecision({ senderName: "黃仁勳", text: "今天天氣好" }).act, false);
  assert.equal(fakeCelebLineOaDecision({ senderName: "黃仁勳", text: "加 LINE@ @nvda888", protectedSender: true }).act, false);
  assert.equal(fakeCelebLineOaDecision({ senderName: "黃仁勳", text: "小心詐騙！有人冒充要你加 LINE@ @nvda888" }).act, false);
  assert.equal(fakeCelebLineOaDecision({ senderName: "路人", text: "加 LINE@ @abc12345 看股票" }).act, false);
});

// ---- deleteOnly 分叉（模擬）----
function simulateDeleteOnly({ learnOnly = false, excluded = false, warnOnly = false, killSwitch = false, deleteMessage = true }) {
  if (learnOnly || excluded) return { deleted: false, notified: false, kicked: false };
  if (warnOnly || killSwitch || deleteMessage === false) return { deleted: false, notified: true, kicked: false };
  return { deleted: true, notified: true, kicked: false };
}

test("learnOnly／excludeChats：只記錄不刪不通知；warnOnly／kill switch：通知不刪；皆不踢", () => {
  assert.deepEqual(simulateDeleteOnly({ learnOnly: true }), { deleted: false, notified: false, kicked: false });
  assert.deepEqual(simulateDeleteOnly({ excluded: true }), { deleted: false, notified: false, kicked: false });
  assert.deepEqual(simulateDeleteOnly({ warnOnly: true }), { deleted: false, notified: true, kicked: false });
  assert.deepEqual(simulateDeleteOnly({ killSwitch: true }), { deleted: false, notified: true, kicked: false });
  assert.equal(simulateDeleteOnly({}).kicked, false);
});

test("SHORTENERS 清單可供比對", () => {
  assert.ok(Array.isArray(SHORTENERS) && SHORTENERS.length > 0);
});

// ---- e2e（假 LLM、假 WS、NET_MOCK；kickMode kick 也不踢）----
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NET_MOCK = new URL("./fixtures/net-mock-text-invite-1110.mjs", import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (id, o = {}) => ({ messageId: id, channelId: "cA", senderId: "pFake", senderName: "Bot Star", ...o });

function readLogs(logDir) {
  if (!existsSync(logDir)) return [];
  const out = [];
  for (const name of readdirSync(logDir)) {
    if (!name.startsWith("guard-") || !name.endsWith(".jsonl")) continue;
    for (const line of readFileSync(join(logDir, name), "utf8").split("\n")) if (line.trim()) { try { out.push(JSON.parse(line)); } catch { /* 寫到一半的 log 行：略過，下一輪輪詢再讀 */ } }
  }
  return out;
}

async function runGuard({ live = [], config: extra = {}, waitMs = 6000, gapMs = 300 } = {}) {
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
          socket.send(JSON.stringify({ type: "message", message: { contentType: "NONE", channelKind: "square", ...m, createdAt: Date.now() } }));
          await sleep(gapMs);
        }
      })();
    }
  });
  const dir = mkdtempSync(join(tmpdir(), "guard-forged-1119-"));
  const model = { backend: "openai", baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: "fake", apiKeyEnv: "" };
  const logDir = join(dir, "logs");
  const config = {
    dryRun: false, localScreenAll: true, kickPolicy: "strict", strongScore: 6, reviewScore: 3, notifyScore: 3,
    deleteMessage: true, kickMode: "kick",
    llm: model, review: model, patterns: { enabled: false }, qr: { enabled: false }, logDir,
    protectedNames: ["BotStar"], whitelist: ["pWL"],
    notify: { enabled: true, chats: ["cA"], cooldownSeconds: 30, beforeActionMs: 10.5, retryDelayMs: 10, backoffMs: 10 },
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

test("E1 偽造名＋群邀 → 刪文、不踢、日誌 forged-name-deleted", async () => {
  for (const [id, name] of [["m1", "Bot Star"], ["m2", "BotStar\u200B"]]) {
    const r = await runGuard({ live: [msg(id, { senderName: name, text: `來 ${INVITE}` })] });
    assert.equal(r.removes.length, 0, name);
    assert.deepEqual(r.deletes.map((f) => f.messageId), [id], name);
    assert.ok(hasLog(r, "forged-name-deleted", id), name);
  }
});

test("E2 完全同名、不同 ID、同樣群邀 → 刪文、不踢（07:35）", async () => {
  const r = await runGuard({ live: [msg("m1", { senderName: "BotStar", senderId: "pOther", text: `來 ${INVITE}` })] });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.ok(hasLog(r, "forged-name-deleted", "m1"));
});

test("E2b 仿「小幫手」（完全相同、塞入空白）＋群邀 → 刪文、不踢；純文字不刪", async () => {
  for (const [id, name] of [["m1", "小幫手"], ["m2", "小 幫手"]]) {
    const r = await runGuard({ live: [msg(id, { senderName: name, senderId: "pHelperFake", text: `來 ${INVITE}` })] });
    assert.equal(r.removes.length, 0, name);
    assert.deepEqual(r.deletes.map((f) => f.messageId), [id], name);
  }
  const plain = await runGuard({ live: [msg("m3", { senderName: "小幫手", senderId: "pHelperFake", text: "嗨" })] });
  assert.equal(plain.removes.length, 0);
  assert.equal(plain.deletes.filter((f) => f.messageId === "m3").length, 0);
});

test("E3 白名單 ID／coAdmin 即使偽造名＋群邀 → 不刪不踢", async () => {
  const r = await runGuard({
    live: [
      msg("m1", { senderId: "pWL", senderName: "Bot Star", text: `來 ${INVITE}` }),
      msg("m2", { senderId: "pCo", senderName: "Bot Star", senderRole: "coAdmin", text: `來 ${INVITE}` }),
    ],
    waitMs: 7000,
  });
  assert.equal(r.removes.length, 0);
  assert.equal(r.deletes.length, 0);
  assert.ok(!hasLog(r, "forged-name-deleted", "m1"));
  assert.ok(!hasLog(r, "forged-name-deleted", "m2"));
});

test("E4 黃仁勳＋LINE@ 引流 → 刪文、不踢、日誌 fake-celeb-lineoa-deleted", async () => {
  const r = await runGuard({ live: [msg("m1", { senderId: "pCeleb", senderName: "黃仁勳", text: "加 LINE@ @nvda888 領名單" })] });
  assert.equal(r.removes.length, 0);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ["m1"]);
  assert.ok(hasLog(r, "fake-celeb-lineoa-deleted", "m1"));
});

test("E5 只提到巴菲特、無 LINE 引流 → 不刪不踢", async () => {
  const r = await runGuard({ live: [msg("m1", { senderId: "pChat", senderName: "路人", text: "巴菲特今天又買了股票" })] });
  assert.equal(r.removes.length, 0);
  assert.equal(r.deletes.length, 0);
  assert.ok(!hasLog(r, "fake-celeb-lineoa-deleted", "m1"));
});

test("E6 excludeChats 含該群：不送 message:delete、不踢", async () => {
  const r = await runGuard({
    config: { kickScope: { excludeChats: ["cA"] } },
    live: [msg("m1", { senderName: "Bot Star", text: `來 ${INVITE}` })],
  });
  assert.equal(r.removes.length, 0);
  assert.equal(r.deletes.length, 0);
  assert.ok(!hasLog(r, "forged-name-deleted", "m1"));
});
