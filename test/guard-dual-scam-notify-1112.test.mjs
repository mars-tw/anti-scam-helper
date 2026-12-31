import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { WebSocketServer } from "../guard/node_modules/ws/wrapper.mjs";
import { dualScamNotifyReason, outboundGate, strongFeature, effectiveScore } from "../guard/strong-gate.mjs";
import { makeRuleScorer } from "../guard/rules.mjs";
import { decideAction, hasLink } from "../guard/policy.mjs";
import { kickScopeDecision } from "../guard/kick-scope.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NET_MOCK = new URL("./fixtures/net-mock-1110.mjs", import.meta.url).href;
const DUAL = { verdict: "SCAM", review: "SCAM" };
const scoreRules = makeRuleScorer(undefined, { scamDomains: ["known-scam.example"] });

// cases.json 的重建文案與必要欄位直接內嵌；不讀外部 Temp 檔案或正式設定。
const CASES = [
  { id: "0047", senderId: "user-0047", senderName: "阿凱", channelId: "chat-warnonly-0047", messageId: "msg-0047", text: "各位看一下這個 https://known-scam.example/promo 活動頁。", notify: true, warnOnly: true },
  { id: "0300", senderId: "user-0300", senderName: "小巴", channelId: "chat-nokick-0300", messageId: "msg-0300", text: "這是我做的小工具，說明寫在 https://member-site.example/tools ，歡迎試用再給意見。", notify: false },
  { id: "0511", senderId: "user-0511", senderName: "管理員小周", channelId: "chat-normal-0511", messageId: "msg-0511", text: "請各位注意一下，本群要關閉請移到新群", notify: true },
  { id: "1723", senderId: "user-1723", senderName: "小李", channelId: "chat-normal-1723", messageId: "msg-1723", text: "這篇評測寫得不錯，來看 https://benchmark.example/reviews 的比較表。", notify: false },
  { id: "ADMIN_OWNER", senderId: "user-owner-1", senderName: "群主阿明", senderRole: "admin", channelId: "chat-normal-admin", messageId: "msg-admin-owner", text: "【本群公告】請遵守群規：禁止廣告、禁止來路不明連結。有問題請在群內發問。", notify: false },
  { id: "ADMIN_RELAY", senderId: "user-relay-1", senderName: "小陳", channelId: "chat-normal-relay", messageId: "msg-admin-relay", text: "剛剛管理員說本群禁止廣告，請大家遵守群規，有問題再問。", notify: false },
  { id: "1224", senderId: "user-1224", senderName: "路人甲", channelId: "chat-unnamed-1224", messageId: "msg-1224", text: "今天天氣不錯，下午有空的話一起討論一下這個題目的細節吧！", notify: false },
];
const known = CASES.find((c) => c.id === "0047");
const fakeAdmin = CASES.find((c) => c.id === "0511");
const entryFor = (c, layers = DUAL) => ({ ...scoreRules(c, c.text), link: hasLink(c.text), ...layers });
const variant = (c, id, overrides) => ({ ...c, id, messageId: `msg-${id}`, senderId: `user-${id}`, ...overrides });

test("11/12 通知例外：(a) 已知網域＋雙 SCAM；(b) 無連結＋公告與管理員暱稱＋至少 6 分", () => {
  const a = entryFor(known);
  assert.equal(a.score, 4);
  assert.deepEqual(a.names, ["網址", "已知詐騙網域"]);
  assert.equal(dualScamNotifyReason(a, known), "dual-scam-domain");
  const b = entryFor(fakeAdmin);
  assert.ok(b.score >= 6);
  assert.ok(b.names.includes("假群組公告"));
  assert.ok(b.names.includes("暱稱自稱管理員"));
  assert.equal(b.link, false);
  assert.equal(dualScamNotifyReason(b, fakeAdmin), "dual-scam-fake-admin");
  for (const c of CASES.filter((c) => !c.notify)) assert.equal(dualScamNotifyReason(entryFor(c), c), undefined, c.id);
  // 原重建文案還命中「假群組連結」；這個變體對齊當時只有兩個特徵、8 分的紀錄。
  const score8 = { ...fakeAdmin, text: "請各位注意一下，請移到新群" };
  assert.deepEqual(scoreRules(score8, score8.text), { score: 8, names: ["假群組公告", "暱稱自稱管理員"] });
  assert.equal(dualScamNotifyReason(entryFor(score8), score8), "dual-scam-fake-admin");
});

test("11/12 例外不變成強特徵、不拉分、不改原有處置門檻", () => {
  for (const c of [known, fakeAdmin]) {
    const entry = entryFor(c);
    assert.equal(strongFeature(entry, c), undefined);
    assert.deepEqual(outboundGate(entry, c), { send: false, reason: "no-strong-feature", score: entry.score });
    assert.equal(effectiveScore(entry, strongFeature(entry, c)), entry.score);
    assert.equal(kickScopeDecision({ ...entry, text: c.text, chatId: c.channelId }).kick, false);
  }
  assert.equal(decideAction({ score: 5, ...DUAL }), "notice");
  assert.equal(decideAction({ score: 6, ...DUAL }), "kick");
  assert.equal(decideAction({ score: 6, verdict: "SCAM", review: "OK" }), "none");
  assert.equal(dualScamNotifyReason({ ...DUAL, score: 99, names: ["投資帶單", "私下聯繫"] }), undefined);
});

test("11/12 單層 SCAM、非 SCAM、缺覆核均不適用；同後端雙 SCAM 仍適用", () => {
  for (const c of [known, fakeAdmin]) {
    for (const [verdict, review] of [["SCAM", "OK"], ["SCAM", "UNSURE"], ["SCAM", "UNAVAILABLE"], ["OK", "SCAM"], ["UNSURE", "SCAM"], ["OK", "OK"], ["SCAM", undefined]]) {
      assert.equal(dualScamNotifyReason(entryFor(c, { verdict, review }), c), undefined, `${c.id}: ${verdict}/${review}`);
    }
    assert.ok(dualScamNotifyReason({ ...entryFor(c), model: "grok-4.7-build-fast", reviewModel: "grok-4.7-build-fast" }, c));
  }
});

test("11/12 假管理員公告必須兩種特徵都有，6 分邊界與早期 0 分路徑不放寬", () => {
  for (const nickname of ["暱稱自稱管理員", "暱稱冒稱群管", "暱稱自稱管理員／官方／小幫手"]) {
    const e = { ...DUAL, score: 6, names: ["假群組公告", nickname] };
    assert.equal(dualScamNotifyReason(e, fakeAdmin), "dual-scam-fake-admin");
    for (const score of [5, 0, undefined, NaN]) assert.equal(dualScamNotifyReason({ ...e, score }, fakeAdmin), undefined);
    for (const names of [[nickname], ["假群組公告"], ["假冒管理員", nickname], []]) assert.equal(dualScamNotifyReason({ ...e, names }, fakeAdmin), undefined);
  }
  assert.equal(dualScamNotifyReason({ verdict: "FAKE_ADMIN", review: "SCAM", score: 0, names: ["假冒管理員", "暱稱自稱管理員／官方／小幫手"] }, fakeAdmin), undefined);
});

test("11/12 無連結條件檢查原文與特徵，不能因 link=false 或一般網站不加分而放行", () => {
  const e = { ...DUAL, score: 8, link: false, names: ["假群組公告", "暱稱自稱管理員"] };
  for (const url of ["https://example.test/a", "www.example.test/a", "example.test", "example.test/", "bit.ly/a", "go.pse.is/a", "line.me/ti/g2/a", "lin.ee/a", "https://github.com/example", "ｈｔｔｐｓ：／／example.test/a", "h t t p s : / / example.test/a"]) {
    assert.equal(dualScamNotifyReason(e, { text: `${fakeAdmin.text} ${url}` }), undefined, url);
  }
  for (const n of ["網址", "短網址", "疑似短網址", "子網域短網址", "LINE 邀請／加好友", "群組邀請連結", "短網址導向群組邀請", "LINE 官方帳號連結"]) {
    assert.equal(dualScamNotifyReason({ ...e, names: [...e.names, n] }, fakeAdmin), undefined, n);
  }
  assert.equal(dualScamNotifyReason({ ...e, link: true }, fakeAdmin), undefined);
  assert.equal(dualScamNotifyReason(e, { ...fakeAdmin, qrContent: "https://line.me/ti/g2/a" }), undefined);
  assert.equal(dualScamNotifyReason(e, { ...fakeAdmin, fileInvite: true }), undefined);
});

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
function readLogs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^guard-.*\.jsonl$/.test(f)).flatMap((f) =>
    readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function waitFor(check, child, label) {
  const until = Date.now() + 12000;
  while (!check()) {
    assert.equal(child.exitCode, null, `guard 提早結束：${label}`);
    assert.ok(Date.now() < until, `等待逾時：${label}`);
    await sleep(30);
  }
}

// 真正啟動 guard 程序；只連 loopback 假 LINE／假 LLM，既有 NET_MOCK 阻擋外網。
async function runGuard({ live = CASES, verdict = "SCAM", review = "SCAM", fallback = false, admins = {}, whitelist = [], config: extraConfig = {}, processed } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "guard-dual-notify-1112-"));
  const logDir = join(dir, "logs");
  const requests = [];
  const frames = [];
  const llm = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const payload = JSON.parse(body);
      const layer = req.url.startsWith("/judge/") ? "judge" : "review";
      requests.push({ layer, model: payload.model });
      const answer = layer === "judge" ? verdict : review;
      if (payload.model.startsWith("unavailable-") || answer === "UNAVAILABLE") {
        res.writeHead(503).end();
      } else {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content: `${answer}\n測試判定` } }] }));
      }
    });
  });
  let child;
  let wss;
  let exited;
  try {
    await new Promise((done) => llm.listen(0, "127.0.0.1", done));
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((done) => wss.once("listening", done));
    let socket;
    let seq = 0;
    wss.on("connection", (s) => {
      socket = s;
      s.send(JSON.stringify({ type: "auth:ready", profile: { userId: "uMe", displayName: "bot" } }));
      s.send(JSON.stringify({ type: "channels", channels: [...new Set(live.map((m) => m.channelId))].map((channelId) => ({ channelId, name: channelId, kind: "square" })) }));
      s.on("message", (data) => {
        const f = JSON.parse(data.toString());
        frames.push(f);
        let reply;
        if (f.type === "history:fetch") reply = { type: "history", chatId: f.chatId, messages: [], hasMore: false };
        else if (f.type === "message:send") reply = { type: "sent", messageId: `sent-${++seq}` };
        else if (f.type === "member:remove") reply = { type: "member:removed", memberId: "removed", messageDeleted: true };
        else if (f.type === "message:delete") reply = { type: "message:deleted" };
        else if (f.type === "invite:own") reply = { type: "invite:own", chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] };
        else reply = { type: "error", code: "NOT_FOUND" };
        s.send(JSON.stringify({ requestId: f.requestId, ...reply }));
      });
    });
    const model = (layer) => {
      const base = { backend: "openai", baseUrl: `http://127.0.0.1:${llm.address().port}/${layer}/v1`, apiKeyEnv: "", model: layer === "judge" ? "claude-haiku-5-5" : "grok-4.7-build-fast" };
      return fallback ? { ...base, model: `unavailable-${layer}`, fallback: { ...base, model: "grok-4.7-build-fast" } } : base;
    };
    const config = {
      dryRun: false, localScreenAll: true, localSkipNoSignal: false, localBacklog: 100,
      kickPolicy: "strict", strongScore: 6, reviewScore: 3, notifyScore: 3, deleteMessage: true, kickMode: "notify",
      llm: model("judge"), review: model("review"), scamDomains: ["known-scam.example"], whitelist,
      patterns: { enabled: false }, qr: { enabled: false }, logDir,
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      notify: { enabled: true, chats: [...new Set(live.map((m) => m.channelId))], admins, cooldownSeconds: 30, beforeActionMs: 10, retryDelayMs: 10, backoffMs: 10 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      groupPolicies: { "chat-warnonly-0047": { warnOnly: true }, "chat-unnamed-1224": { noteLinks: true } },
      splitMove: { kickImpersonators: false }, // 12/25 起冒用管理員名字＋假換群會連人踢（guard-impersonator-kick-20261225）；本檔驗的是標注，固定關掉
      ...extraConfig,
    };
    const cfg = join(dir, "guard.config.json");
  config.highRisk9 = { impersonationNarrowScope: false, ...(config.highRisk9 ?? {}) }; // 12:07 收窄版預設開；本檔驗的是 9e3b292 舊冒名規則，所以測試設定關掉收窄（新規則見 guard-impinvite-5cat-1127.test.mjs）
    writeFileSync(cfg, JSON.stringify(config));
    child = spawn(process.execPath, ["--import", NET_MOCK, "guard/guard.mjs", cfg], {
      cwd: ROOT, stdio: "ignore",
      env: { ...process.env, LINEJS_TOKEN: "test", LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`,
        GUARD_NO_KICK_FILE: join(dir, "no-GUARD_NO_KICK"), GUARD_NO_KICK_CHATS_FILE: join(dir, "no-GUARD_NO_KICK_CHATS") },
    });
    exited = new Promise((done) => child.once("exit", done));
    await waitFor(() => socket, child, "假 LINE 連線");
    for (const m of live) {
      socket.send(JSON.stringify({ type: "message", message: { contentType: "NONE", channelKind: "square", ...m, createdAt: Date.now() } }));
      const staffFixture = m.senderRole || whitelist.includes(m.senderId) || Object.values(admins).flat().some((a) => a.id === m.senderId) || live.some((x) => x.senderId === m.senderId && x.senderRole);
      if (!staffFixture) {
        await waitFor(() => readLogs(logDir).some((l) => l.messageId === m.messageId && (processed ? processed(l, m) : ["none", "suspect-flag", "link-score-only", "protected-skip"].includes(l.action))), child, m.id);
      }
      await sleep(80);
    }
    if (verdict === "SCAM" && review === "SCAM") {
      const expected = live.filter((m) => m.notify && !m.senderRole && !whitelist.includes(m.senderId) && !Object.values(admins).flat().some((a) => a.id === m.senderId) && !live.some((x) => x.senderId === m.senderId && x.senderRole));
      await waitFor(() => expected.every((m) => readLogs(logDir).some((l) => l.action === "notified" && l.messageId === m.messageId)), child, "群內標注 ACK");
    }
    // 等待非同步 sendNotice 的本機 ACK；通知數量與內容在測試本身斷言。
    await sleep(250);
    child.kill();
    await exited;
    return { frames, logs: readLogs(logDir), requests };
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await exited; }
    for (const s of wss?.clients ?? []) s.terminate();
    if (wss) await new Promise((done) => wss.close(done));
    llm.closeAllConnections();
    await new Promise((done) => llm.close(done));
    rmSync(dir, { recursive: true, force: true });
  }
}

function assertAnnotateOnly(r) {
  assert.deepEqual(r.frames.filter((f) => ["member:remove", "message:delete", "message:unsend"].includes(f.type)), []);
  assert.deepEqual(r.logs.filter((l) => l.action === "kicked" || /(?:^|[-:])(deleted|removed)$/.test(l.action ?? "") || ["member:remove", "message:delete"].includes(l.action) || l.deleted === true || l.messageDeleted === true), []);
}
function assertNotifications(r, live, expected) {
  for (const c of live) {
    const notices = r.logs.filter((l) => l.action === "notified" && l.messageId === c.messageId);
    const sends = r.frames.filter((f) => f.type === "message:send" && f.replyTo === c.messageId);
    assert.equal(notices.length, expected.includes(c.id) ? 1 : 0, `${c.id}: notified`);
    assert.equal(sends.length, expected.includes(c.id) ? 1 : 0, `${c.id}: 群內引用標注`);
    for (const f of sends) assert.equal(f.chatId, c.channelId);
  }
  assert.equal(r.frames.filter((f) => f.type === "message:send").length, expected.length, "沒有額外或非群內通知");
  assertAnnotateOnly(r);
}

for (const fallback of [false, true]) {
  test(`11/12 實際 guard：0047／0511 標注，三則誤判與正常公告不標${fallback ? "（兩層實際回退同一 grok）" : ""}`, async () => {
    const score8 = variant(fakeAdmin, "0511-score8", { text: "請各位注意一下，請移到新群" });
    const live = [...CASES, score8];
    // 測試離線：0300 的一般網址展開必然失敗；本則驗雙模型標注，把 11/26 highRisk9「任何連結展開失敗都人工審核」切回 short-only（預設 all 的行為見 guard-high-risk9-1126／guard-e2e）。
    const r = await runGuard({ live, fallback, config: { highRisk9: { unrecognizedReview: { onExpandFail: "short-only" } } } });
    assertNotifications(r, live, ["0047", "0511", "0511-score8"]);
    const decision = r.logs.find((l) => l.messageId === known.messageId && l.action === "none" && l.verdict === "SCAM");
    assert.equal(decision.score, 4);
    assert.equal(decision.review, "SCAM");
    // 11/26 13:44：自稱管理員公告＝冒充管理員 9.9 分（不受第一層 Claude 閘），由 highRisk9 先接走（原本早期 fake-admin 路徑 outbound-gated）。
    assert.ok(r.logs.some((l) => l.messageId === fakeAdmin.messageId && l.action === "high-risk9-impersonation" && l.categories?.includes("冒充管理員")), "highRisk9 冒充管理員先接走");
    assert.ok(r.logs.some((l) => l.messageId === fakeAdmin.messageId && l.action === "notified" && l.kind === "high-risk-99"), "通知換成 9.9 分");
    assert.ok(r.logs.some((l) => l.messageId === score8.messageId && l.action === "suspect-flag" && l.score === 8));
    for (const c of [known, fakeAdmin, score8, CASES.find((x) => x.id === "ADMIN_RELAY")]) {
      assert.ok(r.logs.some((l) => l.messageId === c.messageId && l.verdict === "SCAM" && l.review === "SCAM"), `${c.id}: 兩層確實完成`);
    }
    if (fallback) {
      for (const c of [known, fakeAdmin, ...CASES.filter((x) => ["0300", "1723", "1224"].includes(x.id))]) {
        assert.ok(r.logs.some((l) => l.messageId === c.messageId && l.model === "grok-4.7-build-fast" && l.reviewModel === "grok-4.7-build-fast"));
      }
      for (const layer of ["judge", "review"]) assert.ok(r.requests.some((r) => r.layer === layer && r.model === `unavailable-${layer}`));
    }
  });
}

for (const [verdict, review] of [["SCAM", "OK"], ["SCAM", "UNSURE"], ["SCAM", "UNAVAILABLE"], ["OK", "SCAM"], ["OK", "OK"]]) {
  test(`11/12 實際 guard：${verdict}／${review} 的已知網域不標；假管理員公告改為冒充管理員 9.9 分（11/26 13:44 不看模型），不刪、不踢`, async () => {
    const live = [known, fakeAdmin];
    const r = await runGuard({ live, verdict, review });
    assertNotifications(r, live, ["0511"]);
    const note = r.frames.find((f) => f.type === "message:send" && f.replyTo === fakeAdmin.messageId);
    assert.match(note.text, /9\.9/);
    assert.ok(!note.text.includes(fakeAdmin.senderName), "不點名");
    for (const c of live) assert.ok(r.logs.some((l) => l.messageId === c.messageId && l.verdict === verdict && l.review === review), `${c.id}: 兩層結果已經實際處理`);
    assert.ok(r.requests.some((r) => r.layer === "judge"));
    assert.ok(r.requests.some((r) => r.layer === "review"));
  });
}

test("11/12 實際 guard：單獨暱稱、單獨公告與既有管理員排除均不標", async () => {
  const live = [
    variant(fakeAdmin, "nickname-only", { text: "大家早安，今天一起聊天。", notify: false }),
    variant(fakeAdmin, "announcement-only", { senderName: "小周", text: "請各位注意一下，請移到新群", notify: false }),
    variant(fakeAdmin, "raw-score4", { text: "有人說要移到新群，這是詐騙嗎？", notify: false }),
    variant(fakeAdmin, "real-admin", { senderName: "管理員小王", senderRole: "admin" }),
    variant(fakeAdmin, "whitelisted-admin", { senderName: "管理員小林" }),
    variant(fakeAdmin, "notify-admin", { senderName: "管理員小花" }),
    variant(fakeAdmin, "learned-admin-role", { senderId: "learned-admin", senderName: "管理員小陳", senderRole: "admin", text: "請遵守群規。" }),
    variant(fakeAdmin, "learned-admin-no-role", { senderId: "learned-admin", senderName: "管理員小陳" }),
    CASES.find((c) => c.id === "1224"), // 佇列尾端的可觀測判定，確認前面受保護訊息已處理完。
  ];
  const r = await runGuard({ live, whitelist: ["user-whitelisted-admin"], admins: { [fakeAdmin.channelId]: [{ id: "user-notify-admin", name: "正式管理甲" }] } });
  assertNotifications(r, live, []);
  const low = live.find((c) => c.id === "raw-score4");
  assert.equal(scoreRules(low, low.text).score, 4);
  assert.ok(r.logs.some((l) => l.messageId === low.messageId && l.action === "outbound-gated" && l.score === 6), "forced 拉高到 6 仍不能代替原始規則分數");
  for (const id of ["notify-admin", "learned-admin-no-role"]) assert.ok(r.logs.some((l) => l.messageId === `msg-${id}` && l.action === "outbound-gated" && l.score >= 6), `${id}: 既有管理員排除仍擋住通知例外`);
});

function dualCases(label, notify = false) {
  return [known, fakeAdmin].map((c) => variant(c, `v2-${label}-${c.id}`, {
    channelId: `chat-v2-${label}-${c.id}`, notify,
  }));
}
const policiesFor = (live, policy) => Object.fromEntries(live.map((c) => [c.channelId, policy]));
// 既有 WS 最終閘只讓 botCamp 發文字；測試另開既有 allowReply，避免只學習閘掩蓋通知閘。
// 訊息沒有 @ 或回覆觸發，不會叫起 botCamp 回覆；純 learnOnly 案例不套這個權限。
const scanPolicy = { learnOnly: true, scanNotify: true, allowReply: true };
// 等到完整判定走到通知閘；不能把 fake-admin 的早期 0 分擋下誤當成測試完成。
const dualGated = (log, message) => log.action === "outbound-gated" && log.score >= entryFor(message).score;
function assertDualGated(r, live, { scanNotify = false } = {}) {
  assertNotifications(r, live, []);
  for (const c of live) {
    assert.ok(r.logs.some((l) => l.messageId === c.messageId && l.verdict === "SCAM" && l.review === "SCAM" && (!scanNotify || l.scanNotify === true)), `${c.id}: 已完成雙 SCAM 判定`);
    assert.ok(r.logs.some((l) => l.messageId === c.messageId && dualGated(l, c)), `${c.id}: 完整判定仍被通知閘擋下`);
  }
}

for (const scanNotify of [false, true]) {
  test(`11/12 v2：excludeChats 與 notify.chats 同群，(a)(b) 不通知${scanNotify ? "（learnOnly＋scanNotify）" : "（一般群）"}`, async () => {
    const live = dualCases(scanNotify ? "exclude-scan" : "exclude-normal");
    const r = await runGuard({ live, processed: dualGated, config: {
      kickScope: { excludeChats: live.map((c) => c.channelId) },
      ...(scanNotify ? { groupPolicies: policiesFor(live, scanPolicy) } : {}),
    } });
    // runGuard 的 notify.chats 一律包含 live 的每個群，排除只來自 kickScope.excludeChats。
    assertDualGated(r, live, { scanNotify });
  });
}

test("11/12 v2：純 learnOnly 群即使在 notify.chats，(a)(b) 仍只學習、不判斷不通知", async () => {
  const live = dualCases("learn-only");
  const r = await runGuard({ live, processed: (l) => l.action === "learn-only", config: {
    groupPolicies: policiesFor(live, { learnOnly: true }),
  } });
  assertNotifications(r, live, []);
  assert.deepEqual(r.requests, [], "learnOnly 不應進入模型判斷");
  for (const c of live) assert.ok(r.logs.some((l) => l.messageId === c.messageId && l.action === "learn-only"));
});

for (const scanNotify of [false, true]) {
  test(`11/12 v2：enforcement.killSwitch 開啟，(a)(b) 不通知${scanNotify ? "（learnOnly＋scanNotify）" : "（一般群）"}`, async () => {
    const live = dualCases(scanNotify ? "kill-scan" : "kill-normal");
    const r = await runGuard({ live, processed: dualGated, config: {
      enforcement: { killSwitch: true },
      ...(scanNotify ? { groupPolicies: policiesFor(live, scanPolicy) } : {}),
    } });
    assertDualGated(r, live, { scanNotify });
  });
}

test("11/12 v2：暫設 kickMode=kick，正常群與 warnOnly 群的 (a)(b) 都只標注", async () => {
  const normal = dualCases("kick-normal", true);
  const warned = dualCases("kick-warn", true);
  const live = [...normal, ...warned];
  const r = await runGuard({ live, processed: (l) => l.action === "notified", config: {
    kickMode: "kick", groupPolicies: policiesFor(warned, { warnOnly: true }),
    highRisk9: { blacklistDelete: false }, // 12/31 規則 1 起黑名單網域在能刪的群會刪文（另有測試）；這裡驗 11/12 原行為
  } });
  assertNotifications(r, live, live.map((c) => c.id));
  assert.doesNotMatch(JSON.stringify(r.logs), /member:remove|message:delete/, "日誌也不得出現刪文或踢人請求");
});

for (const [label, excluded, killSwitch] of [["excludeChats", true, false], ["killSwitch", false, true], ["excludeChats＋killSwitch", true, true]]) {
  test(`11/12 v2：${label} 保留 scanNotify 既有強特徵通知一次，不刪不踢`, async () => {
    const c = variant(fakeAdmin, `v2-strong-${excluded}-${killSwitch}`, {
      channelId: "chat-v2-strong-scan", senderName: "一般成員", notify: true,
      text: "請登入交易所帳號 https://okx-login.example/verify",
    });
    assert.equal(outboundGate(entryFor(c), c).send, true, "控制案例須原本就符合強特徵通知");
    assert.equal(dualScamNotifyReason(entryFor(c), c), undefined, "控制案例不得依賴 (a)(b) 例外");
    const r = await runGuard({ live: [c], processed: (l) => l.action === "notified", config: {
      kickMode: "kick", enforcement: { killSwitch },
      kickScope: { excludeChats: excluded ? [c.channelId] : [] },
      groupPolicies: { [c.channelId]: scanPolicy },
    } });
    assertNotifications(r, [c], [c.id]);
    assert.ok(r.logs.some((l) => l.messageId === c.messageId && l.scanNotify === true && l.action === "link-score-only"));
  });
}
