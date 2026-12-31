// 12/24 夜間備援：模型額度確定全部用完時，當場問雲端（第一層 claude、覆核 dot），答案照守衛原本的兩層規則處理。
// 單元：confirmedOutage（一般 429／逾時不算）、冷卻存檔帶原因、NightFallback 問答與保護。
// 端對端：真的啟動 guard.mjs，接假的 LINE.js 伺服器與假的模型端點（額度用完／限流／混合）；入口程式和判讀者用讀寫檔案模擬。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocketServer } from "../guard/node_modules/ws/wrapper.mjs";
import { complete, resetLlmCooldown, setLlmCooldownNow } from "../guard/llm.mjs";
import { confirmedOutage, enableCooldownPersistence } from "../guard/llm-cooldown.mjs";
import { NightFallback } from "../guard/night-fallback.mjs";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(fn, ms = 15_000) { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(40); } return undefined; }
const tempDir = (t) => { const dir = mkdtempSync(join(tmpdir(), "guard-nf-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

const NO_CREDIT = [400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }];
const NO_QUOTA = [429, { error: { type: "insufficient_quota", message: "You exceeded your current quota, please check your plan and billing details." } }];
const RATE = [429, { error: { type: "rate_limit_error", message: "Too many requests, please slow down." } }];
const BAD_KEY = [401, { error: { type: "authentication_error", message: "invalid x-api-key" } }];
const DOWN = [503, { error: { type: "overloaded_error", message: "Overloaded" } }];
/** 假的模型端點：依模型名稱回不同結果；函式回傳字串＝正常回答。 */
async function models(replies) {
  const server = createServer((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const { model } = JSON.parse(body); const r = replies[model] ?? "OK\n正常";
      res.setHeader("content-type", "application/json");
      if (Array.isArray(r)) { res.statusCode = r[0]; return res.end(JSON.stringify(r[1])); }
      res.end(JSON.stringify(req.url.endsWith("/messages") ? { content: [{ type: "text", text: r }] } : { choices: [{ message: { content: r } }] }));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const node = (backend, model, apiKeyEnv, fallback) => ({ backend, baseUrl, model, apiKeyEnv, ...(fallback ? { fallback } : {}) });
  return { replies, close: () => server.close(), llm: node("anthropic", "claude-a", "NF_A", node("openai", "gpt-b", "NF_B")), review: node("openai", "muse-c", "NF_C", node("openai", "muse-d", "NF_D")) };
}
const KEYS = { NF_A: "a", NF_B: "b", NF_C: "c", NF_D: "d" };
Object.assign(process.env, KEYS);
const ask = async (m) => { await complete(m.llm, "s", "u", 10); await complete(m.review, "s", "u", 10); return confirmedOutage([m.llm, m.review]); };

test("confirmedOutage：主模型額度用完、其餘都確定不能用才算；任何一個是一般 429／5xx／有回答就不算", async (t) => {
  const quiet = console.error; console.error = () => {}; t.after(() => { console.error = quiet; resetLlmCooldown(); });
  const all = { "claude-a": NO_CREDIT, "gpt-b": NO_QUOTA, "muse-c": BAD_KEY, "muse-d": NO_QUOTA };
  const m = await models({ ...all }); t.after(m.close);
  const check = async (replies) => { resetLlmCooldown(); m.replies = Object.assign(m.replies, all, replies); return ask(m); };
  assert.equal(await check({}), true, "第一次用完就算，不用等連續幾輪");
  for (const id of Object.keys(all)) for (const [name, reply] of [["一般 429", RATE], ["503", DOWN], ["有回答", "OK\n正常"], ["空回答", ""]]) assert.equal(await check({ [id]: reply }), false, `${id} 是${name}`);
  assert.equal(await check({ "claude-a": BAD_KEY }), false, "主模型是金鑰無效，不是額度用完");
  await check({}); assert.equal(confirmedOutage([m.llm, m.review], { now: Date.now() + 90 * 60_000 }), false, "冷卻過了還沒重試，不能當成還是用完");
  resetLlmCooldown(); assert.equal(confirmedOutage([m.llm, m.review]), false, "還沒問過，不算");
  assert.equal(confirmedOutage([]), false); assert.equal(confirmedOutage([undefined]), false);
  await check({}); delete process.env.NF_D; t.after(() => { process.env.NF_D = "d"; });
  assert.equal(confirmedOutage([m.llm, m.review]), true, "沒設金鑰的節點本來就不能用");
});

test("冷卻存檔帶原因；三次一般失敗的冷卻不會被當成用完；舊存檔的主模型分不出原因就不算", async (t) => {
  const quiet = console.error; console.error = () => {}; t.after(() => { console.error = quiet; resetLlmCooldown(); });
  const file = join(tempDir(t), "cd.json"); const m = await models({ "claude-a": NO_CREDIT, "gpt-b": NO_QUOTA, "muse-c": NO_QUOTA, "muse-d": NO_QUOTA }); t.after(m.close);
  resetLlmCooldown(); enableCooldownPersistence(file); assert.equal(await ask(m), true);
  const saved = JSON.parse(readFileSync(file, "utf8")); assert.deepEqual(Object.values(saved.nodes).map((n) => n.kind), ["quota", "quota", "quota", "quota"]);
  resetLlmCooldown(); enableCooldownPersistence(file); assert.equal(confirmedOutage([m.llm, m.review]), true, "重啟後還認得");
  for (const n of Object.values(saved.nodes)) delete n.kind; writeFileSync(file, JSON.stringify(saved));
  resetLlmCooldown(); enableCooldownPersistence(file); assert.equal(confirmedOutage([m.llm, m.review]), false, "舊存檔：主模型不知道是不是額度");
  resetLlmCooldown(); m.replies["muse-d"] = RATE; for (let i = 0; i < 4; i++) await ask(m);
  assert.equal(confirmedOutage([m.llm, m.review]), false, "限流到進入冷卻也不算");
});

const box = (t, options = {}) => { const dir = tempDir(t), late = []; const nf = new NightFallback({ dir, pollMs: 15, timeoutMs: 250, onLate: (x) => late.push(x), ...options }); t.after(() => nf.close());
  const file = join(dir, "ready-verdicts.jsonl"), items = () => readdirSync(nf.inbox).filter((n) => n.endsWith(".json")).map((n) => JSON.parse(readFileSync(join(nf.inbox, n), "utf8")));
  return { nf, late, file, items, put: (itemId, verdict) => appendFileSync(file, `${JSON.stringify({ itemId, verdict, by: "x", reason: "中文理由" })}\n`) }; };
const JOB = { text: "加我好友帶你賺", hosts: ["a.example"], chatId: "c-secret-chat", senderId: "p-secret-user", score: 6 };

test("NightFallback.ask：放件只有雜湊和去識別化文字；兩個判讀者各一件、各等各的答案", async (t) => {
  const { nf, items, put } = box(t, { timeoutMs: 3000 }); const both = Promise.all([nf.ask("claude", JOB), nf.ask("dot", { ...JOB, text: "長".repeat(2000) })]);
  const [c, d] = ["claude", "dot"].map((judge) => items().find((i) => i.judge === judge)); assert.ok(c && d); assert.ok(!JSON.stringify([c, d]).includes("secret")); assert.equal(d.snippet.length, 1500);
  assert.match(c.itemId, /^[A-Za-z0-9][A-Za-z0-9-]{7,79}$/, "編號要符合觸發端的格式"); assert.deepEqual([c.testMode, c.status, c.ruleScore, c.messageType], [false, "pending", 6, "link"]);
  put(d.itemId, "UNSURE"); put(c.itemId, "SCAM"); const got = await both; assert.deepEqual(got.map((g) => [g.verdict, g.model]), [["SCAM", "claude-sonnet-5-6"], ["UNSURE", "gpt-dot"]]);
});
test("NightFallback.ask：同一段文字只問一次；沒寫完的行、壞掉的行、怪判定、陌生編號不出錯", async (t) => {
  const { nf, items, put, file } = box(t, { timeoutMs: 3000 }); writeFileSync(file, ""); const first = nf.ask("claude", JOB), same = nf.ask("claude", { ...JOB, chatId: "別的群" }); const [item] = items(); assert.equal(items().length, 1);
  appendFileSync(file, `壞掉的行\n${JSON.stringify({ itemId: item.itemId, verdict: "BAN" })}\n${JSON.stringify({ itemId: "gf-unknown-1", verdict: "SCAM" })}\nnull\n`);
  const bytes = Buffer.from(`${JSON.stringify({ itemId: item.itemId, verdict: "OK", reason: "中文" })}\n`); appendFileSync(file, bytes.subarray(0, bytes.length - 6)); await sleep(80); appendFileSync(file, bytes.subarray(bytes.length - 6));
  assert.equal((await first).verdict, "OK"); assert.equal(await same, await first); assert.equal((await nf.ask("claude", JOB)).verdict, "OK", "之後同一段文字沿用"); assert.equal(items().length, 1);
});
test("NightFallback.ask：等不到回 undefined、連兩次就暫停；晚到的只通知一次、不當成即時答案；換檔不重做", async (t) => {
  const { nf, items, put, late, file } = box(t); assert.equal(await nf.ask("claude", JOB), undefined); assert.equal(await nf.ask("claude", { ...JOB, text: "第二則" }), undefined);
  const started = Date.now(); assert.equal(await nf.ask("claude", { ...JOB, text: "第三則" }), undefined); assert.ok(Date.now() - started < 60, "暫停中不等"); assert.equal(items().length, 2, "暫停中不放件");
  const id = items().find((i) => i.snippet === JOB.text).itemId; put(id, "SCAM"); await until(() => late.length); assert.deepEqual([late[0].itemId, late[0].verdict, late[0].judge], [id, "SCAM", "claude"]);
  writeFileSync(file, `${JSON.stringify({ itemId: id, verdict: "SCAM" })}\n`); await sleep(80); assert.equal(late.length, 1);
  assert.equal((await nf.ask("claude", JOB)).verdict, "SCAM", "晚到的答案，同一段文字再出現時可以用"); const next = nf.ask("claude", { ...JOB, text: "第四則" }); assert.equal(items().length, 3, "有回應就解除暫停"); put(items().find((i) => i.snippet === "第四則").itemId, "OK"); assert.equal((await next).verdict, "OK");
});
test("NightFallback：啟動前的判定不看", async (t) => { const dir = tempDir(t); writeFileSync(join(dir, "ready-verdicts.jsonl"), `${JSON.stringify({ itemId: "gf-old-1", verdict: "SCAM" })}\n`); const nf = new NightFallback({ dir }); t.after(() => nf.close()); nf.poll(); assert.equal(nf.offset > 0, true); assert.equal(nf.waiting.size, 0); });

const NET_MOCK = new URL("./fixtures/net-mock-e2e-line-invite.mjs", import.meta.url).href;
async function startGuard(t, replies, { night = { enabled: true, judges: ["claude", "dot"], waitSeconds: 8 }, answers = {} } = {}) {
  const m = await models(replies); const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await new Promise((done) => wss.on("listening", done));
  const frames = []; let socket;
  wss.on("connection", (s) => {
    socket = s;
    s.send(JSON.stringify({ type: "auth:ready", profile: { userId: "uMe", displayName: "bot" } }));
    s.send(JSON.stringify({ type: "channels", channels: ["cN", "cK"].map((id) => ({ channelId: id, name: id, kind: "square" })) }));
    s.on("message", (data) => {
      const f = JSON.parse(data.toString()); frames.push(f); const ok = (o) => s.send(JSON.stringify({ requestId: f.requestId, chatId: f.chatId, ...o }));
      if (f.type === "history:fetch") ok({ type: "history", messages: [], hasMore: false }); else if (f.type === "message:send") ok({ type: "sent", messageId: `s${frames.length}` });
      else if (f.type === "member:remove") ok({ type: "member:removed", messageId: f.messageId, memberId: "x", messageDeleted: true }); else if (f.type === "message:delete") ok({ type: "message:deleted" });
      else if (f.requestId) ok({ type: "error", code: "NOT_FOUND" });
    });
  });
  const dir = tempDir(t), logDir = join(dir, "logs"), box = join(dir, "box"); mkdirSync(logDir);
  writeFileSync(join(dir, "guard.config.json"), JSON.stringify({
    dryRun: false, localScreenAll: true, kickPolicy: "strict", kickMode: "notify", strongScore: 6, reviewScore: 3, notifyScore: 3, deleteMessage: true, llm: m.llm, review: m.review, patterns: { enabled: false }, qr: { enabled: false }, logDir,
    groupPolicies: { cK: { kickMode: "kick" } }, notify: { enabled: true, chats: ["cN", "cK"], cooldownSeconds: 0, beforeActionMs: 10 }, scamDomains: ["bad-invest.example"], scamLink: { deleteOnConfirmed: true }, highRisk9: { blacklistDelete: false }, /* 12/31 規則 1（黑名單照刪）另有測試；這裡驗備援判定本身會不會刪踢 */
    catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false }, deletePace: { minGapMs: 0 }, nightFallback: { ...night, dir: box }, kickScope: { excludeChats: [] },
  }));
  const child = spawn(process.execPath, ["--import", NET_MOCK, "guard/guard.mjs", join(dir, "guard.config.json")], { env: { ...process.env, ...KEYS, LINEJS_TOKEN: "test", GUARD_NO_KICK_FILE: join(dir, "no1"), GUARD_NO_KICK_CHATS_FILE: join(dir, "no2"), LINEJS_URL: `ws://127.0.0.1:${wss.address().port}` }, stdio: "ignore" });
  t.after(async () => { const gone = new Promise((done) => child.once("exit", done)); child.kill(); await Promise.race([gone, sleep(4000)]); if (child.exitCode === null) child.kill("SIGKILL"); wss.close(); m.close(); });
  const g = {
    frames, box, sent: () => frames.filter((f) => f.type === "message:send"), acts: () => frames.filter((f) => f.type === "member:remove" || f.type === "message:delete"),
    events: () => readdirSync(logDir).filter((n) => /^guard-.*\.jsonl$/.test(n)).flatMap((n) => readFileSync(join(logDir, n), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))),
    inbox: () => { try { return readdirSync(join(box, "inbox")).filter((n) => n.endsWith(".json")).map((n) => JSON.parse(readFileSync(join(box, "inbox", n), "utf8"))); } catch { return []; } },
    say: (id, channelId, text, senderId = `p-${id}`) => socket.send(JSON.stringify({ type: "message", message: { messageId: id, channelId, channelKind: "square", senderId, senderName: "路人", contentType: "NONE", text, createdAt: Date.now() } })),
    seen: (id) => until(() => g.events().find((e) => e.messageId === id && e.verdict !== undefined && e.score !== undefined && e.action !== "night-fallback")),
    night: (id) => until(() => g.events().find((e) => e.action === "night-fallback" && e.messageId === id)),
  };
  // 模擬入口程式和判讀者：收走新件，照 answers[judge] 回判定（函式可以看內容；undefined＝不回）
  const asked = g.asked = []; const judge = setInterval(() => { for (const item of g.inbox()) { renameSync(join(box, "inbox", `${item.itemId}.json`), join(box, `${item.itemId}.taken`)); asked.push(item); const a = answers[item.judge]; const verdict = typeof a === "function" ? a(item) : a; if (verdict) appendFileSync(join(box, "ready-verdicts.jsonl"), `${JSON.stringify({ itemId: item.itemId, verdict })}\n`); } }, 60); t.after(() => clearInterval(judge));
  assert.ok(await until(() => frames.some((f) => f.type === "history:fetch")), "守衛要連上"); await sleep(200); return g;
}
const OUT = { "claude-a": NO_CREDIT, "gpt-b": NO_QUOTA, "muse-c": NO_QUOTA, "muse-d": NO_QUOTA };
const LINK = "這個平台大家可以參考 https://bad-invest.example/user/aa12 我的手機 0912345678"; // 已知詐騙網域，4 分
const LURE = "老師帶單保證獲利，想賺的加我LINE：abc12345 領飆股名單"; // 只有文字關鍵字，踢人群要兩個模型確認才踢

test("端對端：兩個判讀者都判 SCAM 時，對外動作和一般模型自己回答完全一樣；放件去識別化；同一段文字在別群再貼不重問", async (t) => {
  const native = await startGuard(t, Object.fromEntries(Object.keys(OUT).map((k) => [k, "SCAM\n詐騙"]))), g = await startGuard(t, OUT, { answers: { claude: "SCAM", dot: "SCAM" } });
  const view = (x) => x.frames.filter((f) => ["message:send", "message:delete", "member:remove"].includes(f.type)).map((f) => JSON.stringify([f.type, f.chatId, f.messageId, f.text])).sort();
  for (const x of [native, g]) { x.say("mL1", "cN", LINK); x.say("mK1", "cK", LURE); assert.ok(await until(() => x.sent().length && x.frames.some((f) => f.type === "member:remove"))); } await sleep(700);
  assert.deepEqual(view(g), view(native)); assert.equal(native.asked.length, 0, "一般模型能用就不問備援"); const e = await g.night("mL1"); assert.deepEqual([e.verdict, e.model, e.review, e.reviewModel], ["SCAM", "claude-sonnet-5-6", "SCAM", "gpt-dot"]);
  const link = g.asked.filter((i) => i.urls.length); assert.equal(link.length, 2); assert.ok(!/0912345678|user\/aa12|cN|p-mL1/.test(JSON.stringify(link)), "不能有手機、網址路徑、聊天室或使用者編號"); assert.deepEqual(link[0].urls, ["bad-invest.example"]);
  const before = g.asked.length; g.say("mL2", "cK", LINK); await g.night("mL2"); assert.equal(g.asked.length, before);
});
for (const [name, answers, expected] of [["只有 claude 判 SCAM、dot 沒回", { claude: "SCAM" }, ["SCAM", "UNAVAILABLE"]], ["意見不一", { claude: "SCAM", dot: "OK" }, ["SCAM", "OK"]], ["都不確定", { claude: "UNSURE", dot: "UNSURE" }, ["UNSURE", "UNSURE"]], ["都沒回", {}, ["UNAVAILABLE", "UNAVAILABLE"]]]) {
  test(`端對端：${name} → 不刪不踢，只記錄`, async (t) => { const g = await startGuard(t, OUT, { answers, night: { enabled: true, judges: ["claude", "dot"], waitSeconds: 1.5 } }); g.say("mU1", "cN", LINK); const e = await g.night("mU1"); assert.deepEqual([e.verdict, e.review], expected); assert.ok(await g.seen("mU1")); await sleep(500); assert.equal(g.acts().length, 0); });
}
for (const [name, answers, kicked] of [["兩個都判 SCAM → 踢", { claude: "SCAM", dot: "SCAM" }, 1], ["只有 claude → 不踢，交人工", { claude: "SCAM" }, 0], ["claude 判 OK → 不踢", { claude: "OK" }, 0]]) {
  test(`端對端：踢人群的文字引流，${name}`, async (t) => { const g = await startGuard(t, OUT, { answers, night: { enabled: true, judges: ["claude", "dot"], waitSeconds: 1.5 } }); g.say("mK1", "cK", LURE); assert.ok(await g.night("mK1"), "要問備援"); if (kicked) assert.ok(await until(() => g.frames.some((f) => f.type === "member:remove"))); await sleep(900); assert.equal(g.frames.filter((f) => f.type === "member:remove").length, kicked); });
}
for (const [name, replies, options] of [["全部限流", Object.fromEntries(Object.keys(OUT).map((k) => [k, RATE])), {}], ["只有最後一個限流", { ...OUT, "muse-d": RATE }, {}], ["沒開備援", OUT, { night: { enabled: false } }]]) {
  test(`端對端：${name} → 不問`, async (t) => { const g = await startGuard(t, replies, { answers: { claude: "SCAM", dot: "SCAM" }, ...options }); g.say("mX1", "cN", LINK); g.say("mX2", "cK", LURE); assert.equal((await g.seen("mX1"))?.verdict, "MODEL_UNAVAILABLE"); assert.ok(await g.seen("mX2")); await sleep(500); assert.equal(g.asked.length, 0); assert.equal(g.acts().length, 0); assert.ok(!g.events().some((e) => /^night-fallback/.test(e.action ?? ""))); });
}
