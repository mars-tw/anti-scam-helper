// 12/3 反思後續（Grok Bot 23:17 交辦 5／6／7）：
//  5. 冒名路徑與記事本路徑的短網址展開補 curl 備援（比照 12/2 is.gd）；展開後的判斷不變。
//  6. 「只通知一次」依同群同人計、重啟後仍有效（上井 07:33／07:34 是守衛 07:34:22 重啟清空記憶體）；同一則不同時發「處理中」＋「已刪除」。
//  7. 生圖 HTTP 5xx 失敗不算進冷卻。
// 全部只用 mock：不連網、不呼叫 Agnes、不開 LINE。
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandUrlSafe } from "../guard/shop.mjs";
import { withCurlFallback } from "../guard/link-read.mjs";
import { curlBackedExpander } from "../guard/short-expand.mjs";
import { inviteExpandOutcome, probeInviteShortUrl } from "../guard/invite-expand.mjs";
import { shortUrlExpandOutcome } from "../guard/short-url-outcome.mjs";
import { noteLinkOutcome } from "../guard/note-link.mjs";
import { NotifyOnceState, NOTIFY_ONCE_PERSIST_MAX_MS, isSupersededDeletePreview, notifyOnceApplies } from "../guard/notify-once.mjs";
import { ImageGenLimiter, generateImage, imageGenConfig, imageGenFailureReleasesCooldown } from "../guard/image-gen.mjs";
import { VideoGenLimiter } from "../guard/video-gen.mjs";
import { SHORTENERS } from "../guard/rules.mjs";
import { WebSocketServer } from "../guard/node_modules/ws/wrapper.mjs";

const SRC = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
const SHORT_RE = new RegExp(`(?:https?:\\/\\/)?(?<![\\w.-])(?:[a-z0-9-]+\\.)*(?:${SHORTENERS.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\/[\\w\\/?=&%.~-]+`, "i");

// ───────────── 5. 短網址展開 curl 備援 ─────────────
const publicResolve = async (host) => (host === "localhost" ? [{ address: "127.0.0.1" }] : /^(127\.|10\.|192\.168\.)/.test(host) ? [{ address: host }] : [{ address: "93.184.216.34" }]);
const CF_HTML = "<html><head><title>Just a moment...</title></head><body>Checking your browser<script src=\"/cdn-cgi/challenge-platform/h/b/orchestrate\"></script></body></html>";
const cfBlock = () => new Response(CF_HTML, { status: 403, headers: { "content-type": "text/html", server: "cloudflare", "cf-mitigated": "challenge", "cf-ray": "abc" } });
const redirect = (to, status = 302) => new Response(null, { status, headers: { location: to } });
const page = (html = "<html><title>ok</title></html>") => new Response(html, { status: 200, headers: { "content-type": "text/html" } });
/** Node 端行為由 nodeMap 決定、curl 端行為由 curlMap 決定（key＝URL 字串）；回報呼叫次數。 */
function rig({ node, curl, anyError = true }) {
  const calls = { node: [], curl: [] };
  const mk = (map, list) => async (input) => {
    const u = String(input?.href ?? input); list.push(u);
    const h = map[u] ?? map["*"];
    if (typeof h === "function") return h();
    if (h instanceof Error) throw h;
    if (!h) throw new Error("no mock for " + u);
    return h.clone();
  };
  const nodeFetch = mk(node, calls.node), curlFetch = mk(curl ?? {}, calls.curl);
  const sinks = [];
  const fetchFor = (sink) => { sinks.push(sink); return withCurlFallback(nodeFetch, curlFetch, { anyError, onFallback: (x) => sink.push(x) }); };
  return { calls, fetchFor, sinks, nodeFetch };
}
const plainExpand = (fetchImpl) => (url) => expandUrlSafe(url, { fetchImpl, resolve: publicResolve, timeoutMs: 500 });
const curlExpand = (fetchFor) => curlBackedExpander((url, o) => expandUrlSafe(url, { ...o, resolve: publicResolve, timeoutMs: 500 }), fetchFor);
const SHORT = "https://shorturl.at/TestCode1";

test("5 基線：只有 Node 且被 Cloudflare 擋 → cf-challenge、看不到邀請（12/3 上井／Robin 群的實況）", async () => {
  const { nodeFetch } = rig({ node: { "*": cfBlock() } });
  const r = await plainExpand(nodeFetch)(SHORT);
  assert.equal(r.kind, "cf-challenge"); assert.equal(r.invite, false); assert.equal(r.html, "");
});

test("5 正例：Node 被擋、curl 讀同一跳拿到 302 → LINE 群邀請：展開成功、invite=true", async () => {
  const { fetchFor, calls, sinks } = rig({ node: { "*": cfBlock() }, curl: { [SHORT]: redirect("https://line.me/ti/g2/AbCdEf?utm_source=invitation") } });
  const r = await curlExpand(fetchFor)(SHORT);
  assert.equal(r.invite, true); assert.match(r.url, /^https:\/\/line\.me\/ti\/g2\//);
  assert.equal(calls.curl.length, 1); assert.equal(sinks[0][0].used, "curl");
});

test("5 正例：Node 連線例外、curl 成功 → 一樣展開", async () => {
  const { fetchFor } = rig({ node: { "*": new Error("ECONNRESET") }, curl: { [SHORT]: redirect("https://openchat.line.me/tw/cover/AbCd") } });
  const r = await curlExpand(fetchFor)(SHORT);
  assert.equal(r.invite, true);
});

test("5 冒名路徑：probeInviteShortUrl 經 curl 備援 → inviteExpanded（沒有備援時不會）", async () => {
  const mapCurl = { [SHORT]: redirect("https://line.me/ti/g2/AbCdEf") };
  const withCurl = rig({ node: { "*": cfBlock() }, curl: mapCurl });
  const a = await probeInviteShortUrl(`加入 ${SHORT}`, { shortUrlRe: SHORT_RE, expand: curlExpand(withCurl.fetchFor) });
  assert.equal(a.inviteExpanded, true); assert.equal(a.expandFailed, false);
  const without = rig({ node: { "*": cfBlock() } });
  const b = await probeInviteShortUrl(`加入 ${SHORT}`, { shortUrlRe: SHORT_RE, expand: plainExpand(without.nodeFetch) });
  assert.equal(b.inviteExpanded, false);
});

test("5 判斷不變：同一個展開結果，不管是 Node 直接拿到或 curl 拿到，inviteExpandOutcome／shortUrlExpandOutcome／noteLinkOutcome 完全相同", async () => {
  const direct = rig({ node: { [SHORT]: redirect("https://line.me/ti/g2/AbCdEf") } });
  const viaCurl = rig({ node: { "*": cfBlock() }, curl: { [SHORT]: redirect("https://line.me/ti/g2/AbCdEf") } });
  const e1 = await curlExpand(direct.fetchFor)(SHORT); const e2 = await curlExpand(viaCurl.fetchFor)(SHORT);
  assert.deepEqual({ ...e1 }, { ...e2 });
  assert.deepEqual(inviteExpandOutcome(e1), inviteExpandOutcome(e2));
  assert.deepEqual(shortUrlExpandOutcome({ expanded: e1 }), shortUrlExpandOutcome({ expanded: e2 }));
  assert.deepEqual(noteLinkOutcome({ expanded: e1 }), noteLinkOutcome({ expanded: e2 }));
  assert.equal(direct.calls.curl.length, 0);
});

test("5 反例：Node 成功 → 完全不叫 curl（不多一次讀取）", async () => {
  const { fetchFor, calls } = rig({ node: { [SHORT]: redirect("https://example.org/post/1"), "https://example.org/post/1": page() } });
  const r = await curlExpand(fetchFor)(SHORT);
  assert.equal(calls.curl.length, 0); assert.equal(r.invite, false);
  assert.equal(r.url, "https://example.org/post/1");
});

test("5 反例：curl 讀到一般頁 → 不是邀請，不誤標（judgement 不變）", async () => {
  const { fetchFor } = rig({ node: { "*": cfBlock() }, curl: { [SHORT]: redirect("https://docs.example.org/guide"), "https://docs.example.org/guide": page("<title>Guide</title>") } });
  const out = await probeInviteShortUrl(SHORT, { shortUrlRe: SHORT_RE, expand: curlExpand(fetchFor) });
  assert.equal(out.inviteExpanded, false); assert.equal(out.expandFailed, false);
});

test("5 對抗：curl 也被擋（cf-mitigated）或也丟例外 → 維持原本 cf-challenge／失敗結果，不當成邀請", async () => {
  const both = rig({ node: { "*": cfBlock() }, curl: { "*": cfBlock() } });
  const r1 = await curlExpand(both.fetchFor)(SHORT);
  assert.equal(r1.kind, "cf-challenge"); assert.equal(r1.invite, false);
  const err = rig({ node: { "*": cfBlock() }, curl: { "*": new Error("curl exit 7") } });
  const r2 = await curlExpand(err.fetchFor)(SHORT);
  assert.equal(r2.kind, "cf-challenge");
  const nodeDeadCurlDead = rig({ node: { "*": new Error("x") }, curl: { "*": new Error("y") } });
  assert.equal(await curlExpand(nodeDeadCurlDead.fetchFor)(SHORT).catch(() => undefined), undefined);
});

test("5 對抗（SSRF）：curl 讀到的轉址指向內網／本機／帶帳密 → 一律擋掉（undefined），不當邀請", async () => {
  for (const evil of ["http://127.0.0.1/admin", "http://10.0.0.5/x", "http://192.168.1.1/", "http://localhost:8080/", "https://user:pw@evil.example/", "file:///etc/passwd", "ftp://example.org/x"]) {
    const { fetchFor } = rig({ node: { "*": cfBlock() }, curl: { [SHORT]: redirect(evil) } });
    const r = await curlExpand(fetchFor)(SHORT);
    assert.equal(r, undefined, evil);
  }
});

test("5 對抗：curl 轉址迴圈／超過 5 跳 → 停止（undefined），不無限讀", async () => {
  const loop = { [SHORT]: redirect("https://shorturl.at/loop2"), "https://shorturl.at/loop2": redirect(SHORT) };
  const { fetchFor, calls } = rig({ node: { "*": cfBlock() }, curl: loop });
  assert.equal(await curlExpand(fetchFor)(SHORT), undefined);
  assert.ok(calls.node.length <= 6 && calls.curl.length <= 6);
});

test("5 對抗：curl 落地是 LINE 官方帳號 → lineOa（照舊交給帶單老師 LINE@ 流程）、非 LINE 網域偽裝（line.me.evil）不當邀請", async () => {
  const oa = rig({ node: { "*": cfBlock() }, curl: { [SHORT]: redirect("https://line.me/R/ti/p/@abc123") } });
  const r = await curlExpand(oa.fetchFor)(SHORT);
  assert.equal(r.lineOa, true); assert.equal(r.invite ?? false, false);
  const fake = rig({ node: { "*": cfBlock() }, curl: { [SHORT]: redirect("https://line.me.evil.example/ti/g2/AbC"), "https://line.me.evil.example/ti/g2/AbC": page("<title>x</title>") } });
  const f = await curlExpand(fake.fetchFor)(SHORT);
  assert.equal(f.invite, false);
});

test("5 curlBackedExpander：fetchFor 丟例外或沒給 → 退回原本的 expand（行為與修改前相同）；expand 不是函式 → TypeError；opts 保留", async () => {
  const seen = [];
  const expand = async (url, opts) => { seen.push({ url, opts }); return { url }; };
  await curlBackedExpander(expand, () => { throw new Error("boom"); })("https://a.example/x", { timeoutMs: 123 });
  await curlBackedExpander(expand, undefined)("https://a.example/y");
  assert.equal(seen[0].opts.fetchImpl, undefined); assert.equal(seen[0].opts.timeoutMs, 123); assert.equal(seen[1].opts.fetchImpl, undefined);
  const f = () => 1; await curlBackedExpander(expand, () => f)("https://a.example/z", { timeoutMs: 9 });
  assert.equal(seen[2].opts.fetchImpl, f); assert.equal(seen[2].opts.timeoutMs, 9);
  assert.throws(() => curlBackedExpander(undefined, () => f), TypeError);
});

test("5 每次呼叫各自一個 sink（curl 紀錄不互相污染）", async () => {
  const { fetchFor, sinks } = rig({ node: { "*": cfBlock() }, curl: { "*": redirect("https://line.me/ti/g2/AbC") } });
  const ex = curlExpand(fetchFor);
  await ex(SHORT); await ex(SHORT);
  assert.equal(sinks.length >= 2, true); assert.notEqual(sinks[0], sinks[1]);
});

test("5 原始碼：冒名路徑（2 處）與記事本路徑改用 expandShortCurl；主流程其他展開（一般短網址／psce／疑似短網址）不動；沒動判斷檔", () => {
  assert.match(SRC, /const expandShortCurl = curlBackedExpander\(expandUrlSafe, \(sink\) => hr9FetchFor\(sink\)\);/);
  assert.match(SRC, /expand: \(url\) => expandShortCurl\(url\),/);
  assert.match(SRC, /const expanded = await expandShortCurl\(\/\^https\?:\/i\.test\(redir\)/);
  assert.match(SRC, /expanded = await expandShortCurl\(\/\^https\?:\/i\.test\(shortUrl\) \? shortUrl : `https:\/\/\$\{shortUrl\}`\)\.catch\(\(\) => undefined\);\n    const stillShortener = Boolean\(expanded\?\.url && SHORT_LINK\.test\(expanded\.url\)\);\n    const noteOutcome/);
  assert.equal((SRC.match(/expandShortCurl\(/g) ?? []).length, 3);
  // 主流程（handle 的一般短網址／psce／疑似短網址）仍是原本的 expandUrlSafe（這次不擴大範圍）
  assert.match(SRC, /const expanded = await expandUrlSafe\(\/\^https\?:\/i\.test\(shortUrl\) \? shortUrl : `https:\/\/\$\{shortUrl\}`\)\.catch\(\(\) => undefined\);\n      const stillShortener/);
  assert.match(SRC, /const expanded = await expandUrlSafe\(\/\^https\?:\/i\.test\(psceUrl\)/);
  assert.match(SRC, /const expanded = await expandUrlSafe\(\/\^https\?:\/i\.test\(susUrl\.trim\(\)\)/);
});

// ───────────── 6a. 只通知一次：同群同人，重啟後仍有效 ─────────────
const WIN = 30 * 60_000;
function tmpState() { const dir = mkdtempSync(join(tmpdir(), "noticeonce-")); return { dir, file: join(dir, "notify-once-state.json"), done: () => rmSync(dir, { recursive: true, force: true }) }; }

test("6a 重啟重現（上井 07:33→07:34）：第一則通知後守衛重啟，同群同人另一則（不同 messageId）仍被擋，同一則放行", () => {
  const t = tmpState();
  try {
    let now = 1_000_000;
    const s1 = new NotifyOnceState({ now: () => now, file: t.file });
    s1.markSent("cChat", "pAmy", "m-0733");
    now += 51_000; // 07:34:22 重啟
    const s2 = new NotifyOnceState({ now: () => now, file: t.file });
    assert.equal(s2.loaded, 1);
    const r = s2.check("cChat", "pAmy", "m-0734", WIN);
    assert.equal(r.allow, false); assert.equal(r.firstMessageId, "m-0733");
    assert.equal(s2.check("cChat", "pAmy", "m-0733", WIN).allow, true);
    // 沒有存檔就會重現 bug：新狀態不認得
    assert.equal(new NotifyOnceState({ now: () => now }).check("cChat", "pAmy", "m-0734", WIN).allow, true);
  } finally { t.done(); }
});

test("6a 同群同人才算：不同人、不同群在重啟後都不受影響", () => {
  const t = tmpState();
  try {
    const s1 = new NotifyOnceState({ file: t.file }); s1.markSent("cA", "pX", "m1");
    const s2 = new NotifyOnceState({ file: t.file });
    assert.equal(s2.check("cA", "pY", "m2", WIN).allow, true);
    assert.equal(s2.check("cB", "pX", "m3", WIN).allow, true);
    assert.equal(s2.check("cA", "pX", "m4", WIN).allow, false);
  } finally { t.done(); }
});

test("6a 視窗：重啟後過了視窗就放行；超過 180 分鐘的紀錄不讀回；紀錄不因讀回而延長", () => {
  const t = tmpState();
  try {
    let now = 5_000_000;
    new NotifyOnceState({ now: () => now, file: t.file }).markSent("cA", "pX", "m1");
    now += WIN - 1;
    const near = new NotifyOnceState({ now: () => now, file: t.file });
    assert.equal(near.check("cA", "pX", "m2", WIN).allow, false);
    now += 2;
    assert.equal(new NotifyOnceState({ now: () => now, file: t.file }).check("cA", "pX", "m2", WIN).allow, true);
    now = 5_000_000 + NOTIFY_ONCE_PERSIST_MAX_MS;
    const old = new NotifyOnceState({ now: () => now, file: t.file });
    assert.equal(old.loaded, 0); assert.equal(old.size(), 0);
  } finally { t.done(); }
});

test("6a 對抗：壞檔、空檔、錯版本、非陣列、欄位亂填、未來時間、超長字串 → 全部當沒有紀錄，不丟例外", () => {
  const t = tmpState();
  try {
    const now = 9_000_000;
    const bad = [
      "", "not json", "{", "null", "[]", '{"version":2,"items":[]}', '{"version":1,"items":"x"}', '{"version":1}',
      JSON.stringify({ version: 1, items: [["c", "p", "m"], ["c", "p", "m", "x"], [1, 2, 3, 4], [null, "p", "m", now], ["c", "p", "m", now + 3_600_000], ["c", "p", "m", NaN], ["c".repeat(300), "p", "m", now], { a: 1 }, "str"] }),
    ];
    for (const raw of bad) {
      writeFileSync(t.file, raw);
      const s = new NotifyOnceState({ now: () => now, file: t.file });
      assert.equal(s.size(), 0, raw.slice(0, 40));
      assert.equal(s.check("c", "p", "m2", WIN).allow, true);
    }
    assert.doesNotThrow(() => new NotifyOnceState({ now: () => now, file: join(t.dir, "nope", "missing.json") }));
  } finally { t.done(); }
});

test("6a 存檔：600、不留暫存檔、只有 ID／時間（沒有訊息內容），寫不進去不影響記憶體裡的判斷", () => {
  const t = tmpState();
  try {
    const s = new NotifyOnceState({ file: t.file });
    s.markSent("cChat", "pPerson", "mMsg");
    assert.equal((statSync(t.file).mode & 0o777), 0o600);
    assert.deepEqual(readdirSync(t.dir), ["notify-once-state.json"]);
    const j = JSON.parse(readFileSync(t.file, "utf8"));
    assert.deepEqual(Object.keys(j).sort(), ["items", "savedAt", "version"]);
    assert.deepEqual(j.items[0].slice(0, 3), ["cChat", "pPerson", "mMsg"]);
    const broken = new NotifyOnceState({ file: join(t.dir, "no-such-dir", "x.json") });
    assert.doesNotThrow(() => broken.markSent("cA", "pA", "m1"));
    assert.equal(broken.check("cA", "pA", "m2", WIN).allow, false);
    assert.equal(broken.save(), false);
  } finally { t.done(); }
});

test("6a 第一則不被覆蓋：重啟後再登記同群同人其他訊息，仍以最早那則為準；過期後才被取代", () => {
  const t = tmpState();
  try {
    let now = 100;
    new NotifyOnceState({ now: () => now, file: t.file }).markSent("cA", "pX", "m1");
    now = 200;
    const s = new NotifyOnceState({ now: () => now, file: t.file });
    s.markSent("cA", "pX", "m2", WIN);
    assert.equal(s.check("cA", "pX", "m3", WIN).firstMessageId, "m1");
    now = 100 + WIN + 1; s.markSent("cA", "pX", "m9", WIN);
    assert.equal(s.check("cA", "pX", "m10", WIN).firstMessageId, "m9");
    assert.equal(new NotifyOnceState({ now: () => now, file: t.file }).check("cA", "pX", "m10", WIN).firstMessageId, "m9");
  } finally { t.done(); }
});

test("6a 上限：讀回超過 max 筆只留最後 max 筆；沒給 file 時完全不碰檔案（維持原行為）", () => {
  const t = tmpState();
  try {
    const now = 1000;
    writeFileSync(t.file, JSON.stringify({ version: 1, savedAt: now, items: [["c1", "p", "m1", now - 3], ["c2", "p", "m2", now - 2], ["c3", "p", "m3", now - 1]] }));
    const s = new NotifyOnceState({ now: () => now, file: t.file, max: 2 });
    assert.equal(s.size(), 2);
    const plain = new NotifyOnceState(); plain.markSent("c", "p", "m");
    assert.equal(plain.file, undefined); assert.equal(plain.save(), false);
    assert.equal(notifyOnceApplies({ chatId: "c", senderId: "p", names: [], verdict: "LINK" }, "suspect"), true);
  } finally { t.done(); }
});

test("6a 原始碼：guard.mjs 用 logs/notify-once-state.json 建立狀態（重啟讀回）；通知流程其餘不變", () => {
  assert.match(SRC, /const notifyOnce = new NotifyOnceState\(\{ file: join\(logDir, "notify-once-state\.json"\) \}\);/);
  assert.match(SRC, /const once = notifyOnce\.check\(entry\.chatId, entry\.senderId, entry\.messageId, notifyOnceWindowMs\(notifyOnceCfg, config\.lureKick\)\);/);
  assert.match(SRC, /if \(reply\.type === "sent" && applies\) notifyOnce\.markSent\(entry\.chatId, entry\.senderId, entry\.messageId\);/);
});


// ───────────── 6a 端對端：真的守衛程式跑兩次（同一個 logs 目錄），第二次＝重啟後 ─────────────
// 假 LINE（loopback ws）＋假模型（一律回 SCAM）；全部假 ID，不連外網、不呼叫 Agnes。
async function runGuardOn(dir, live, { waitMs = 2600, removeStateFirst = false } = {}) {
  const llm = createServer((req, res) => { req.resume(); req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: "SCAM\n測試" } }] })); }); });
  await new Promise((done) => llm.listen(0, "127.0.0.1", done));
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((done) => wss.on("listening", done));
  const frames = []; let seq = 0;
  const chats = ["cWarnOnlyTest"];
  wss.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "auth:ready", profile: { userId: "uMe", displayName: "bot" } }));
    socket.send(JSON.stringify({ type: "channels", channels: chats.map((channelId) => ({ channelId, name: "測試群", kind: "square" })) }));
    socket.on("message", (data) => {
      const f = JSON.parse(data.toString()); frames.push(f);
      if (f.type === "history:fetch") socket.send(JSON.stringify({ type: "history", requestId: f.requestId, chatId: f.chatId, messages: [], hasMore: false }));
      else if (f.type === "message:send") socket.send(JSON.stringify({ type: "sent", requestId: f.requestId, messageId: `sent${++seq}` }));
      else if (f.type === "invite:own") socket.send(JSON.stringify({ type: "invite:own", requestId: f.requestId, chatId: f.chatId, links: [] }));
      else if (f.type === "invite:lookup") socket.send(JSON.stringify({ type: "invite:lookup", requestId: f.requestId, chatId: f.chatId, found: false }));
      else if (f.requestId) socket.send(JSON.stringify({ type: "error", requestId: f.requestId, code: "NOT_FOUND" }));
    });
    setTimeout(() => { for (const m of live) socket.send(JSON.stringify({ type: "message", message: { contentType: "NONE", channelKind: "square", createdAt: Date.now(), ...m } })); }, 600);
  });
  const model = { backend: "openai", baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: "claude-fake", apiKeyEnv: "" };
  const logDir = join(dir, "logs");
  if (removeStateFirst) rmSync(join(logDir, "notify-once-state.json"), { force: true });
  const config = {
    dryRun: false, localScreenAll: true, kickPolicy: "strict", strongScore: 6, reviewScore: 3, notifyScore: 3, deleteMessage: true, kickMode: "notify",
    llm: model, review: model, patterns: { enabled: false }, qr: { enabled: false }, logDir,
    notify: { enabled: true, chats, cooldownSeconds: 0, beforeActionMs: 10, retryDelayMs: 10, backoffMs: 10 }, scamLink: { deleteOnConfirmed: true },
    catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false }, mediaRetryDelayMs: 10,
    groupPolicies: { cWarnOnlyTest: { warnOnly: true } }, highRisk9: { impersonationNarrowScope: false },
  };
  writeFileSync(join(dir, "guard.config.json"), JSON.stringify(config));
  const child = spawn(process.execPath, ["guard/guard.mjs", join(dir, "guard.config.json")], { env: { ...process.env, LINEJS_TOKEN: "test", GUARD_NO_KICK_FILE: join(dir, "no-GUARD_NO_KICK"), GUARD_NO_KICK_CHATS_FILE: join(dir, "no-chats"), LINEJS_URL: `ws://127.0.0.1:${wss.address().port}` }, stdio: "ignore" });
  await new Promise((done) => setTimeout(done, waitMs));
  const exited = child.exitCode !== null ? Promise.resolve() : new Promise((done) => child.once("exit", done));
  child.kill();
  await Promise.race([exited, new Promise((done) => setTimeout(done, 3000))]);
  wss.close(); llm.close();
  const logs = readdirSync(logDir).filter((f) => /^guard-.*\.jsonl$/.test(f)).flatMap((f) => readFileSync(join(logDir, f), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }));
  return { logs, sends: frames.filter((f) => f.type === "message:send") };
}
const SWAP = "通知：本群明天要刪除了，請大家加入新群 https://line.me/ti/g2/FakeGroup0001 快點";
const M = (id, sender) => ({ messageId: id, channelId: "cWarnOnlyTest", senderId: sender, senderName: "陌生人", text: SWAP });

test("6a 端對端：第一次啟動通知一次 → 重啟後同群同人另一則不再通知（notify-once-suppressed）；換人、刪掉存檔則照常通知", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-noticeonce-"));
  try {
    const first = await runGuardOn(dir, [M("e2e-m1", "pRepeat")]);
    assert.ok(first.sends.length >= 1, "第一次要有通知");
    assert.ok(existsSync(join(dir, "logs", "notify-once-state.json")), "有存檔");
    assert.equal((statSync(join(dir, "logs", "notify-once-state.json")).mode & 0o777), 0o600);
    const again = await runGuardOn(dir, [M("e2e-m2", "pRepeat")]);
    assert.equal(again.sends.length, 0, JSON.stringify(again.sends.map((f) => f.text)));
    assert.ok(again.logs.some((l) => l.action === "notify-once-suppressed" && l.messageId === "e2e-m2"));
    const other = await runGuardOn(dir, [M("e2e-m3", "pOtherPerson")]);
    assert.ok(other.sends.length >= 1, "換一個人要照常通知");
    const cleared = await runGuardOn(dir, [M("e2e-m4", "pRepeat")], { removeStateFirst: true });
    assert.ok(cleared.sends.length >= 1, "沒有存檔＝舊行為（重啟後當第一則）");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ───────────── 6b. 同一則不同時發「處理中」和「已刪除」 ─────────────
test("6b 只有刪文預告（link-delete）被取代；踢人預告、已刪除、無法刪除、其他通知都不受影響", () => {
  assert.equal(isSupersededDeletePreview("link-delete"), true);
  for (const k of ["done-deleted", "link-delete-failed", "done-removed", "removed", "repeat", "suspect", "high-risk-99", "unrecognized-review", "done-deleted-batch", "lure-warn", "", undefined, null, "LINK-DELETE", "link-delete "]) {
    assert.equal(isSupersededDeletePreview(k), false, String(k));
  }
});

test("6b 原始碼：notifyAdmins 對 link-delete 直接略過（先登記這則已處理、記 done-notice-follows），位置在任何送出與登記 notify-once 之前", () => {
  const i = SRC.indexOf("if (isSupersededDeletePreview(kind)) {");
  assert.ok(i > 0);
  const block = SRC.slice(i, i + 400);
  assert.match(block, /noticeSeenBefore\(entry\.chatId, entry\.messageId\);/);
  assert.match(block, /reason: "done-notice-follows"/);
  assert.match(block, /return false;/);
  const fnStart = SRC.indexOf("async function notifyAdmins(");
  assert.ok(fnStart > 0 && fnStart < i);
  for (const later of ["notifyOnce.check(", "lastNotified.set(", "sendNotice(", "notifyOnce.markSent("]) {
    assert.ok(SRC.indexOf(later, fnStart) > i, `${later} 應在略過預告之後`);
  }
  // 結果通知仍在：刪成功 done-deleted、刪失敗 link-delete-failed 的呼叫沒被拿掉
  assert.ok((SRC.match(/"done-deleted", \{ force: true \}/g) ?? []).length >= 3);
  assert.ok((SRC.match(/"link-delete-failed", \{ force: true \}/g) ?? []).length >= 3);
  assert.match(SRC, /const DONE_KINDS = new Set\(\["done-removed", "done-deleted", "done-deleted-batch", "lure-warn"\]\);/);
});

test("6b 模擬一則訊息的通知序列：預告略過 → 只剩 done-deleted 一則（同一則放行、同群同人第二則被擋）", () => {
  const s = new NotifyOnceState();
  const sent = [];
  // 與 notifyAdmins 同一個順序：預告略過；其餘走 notify-once
  const send = (kind, msg) => {
    if (isSupersededDeletePreview(kind)) return;
    if (!s.check("cCodex", "pWu", msg, WIN).allow) return;
    sent.push(`${kind}:${msg}`); s.markSent("cCodex", "pWu", msg);
  };
  send("link-delete", "m1"); send("done-deleted", "m1");
  send("link-delete", "m2"); send("done-deleted", "m2"); // 同人另一則：不再通知
  assert.deepEqual(sent, ["done-deleted:m1"]);
  // 刪不掉：只發「無法刪除」一則
  const s2 = new NotifyOnceState(); const sent2 = [];
  for (const k of ["link-delete", "link-delete-failed"]) { if (isSupersededDeletePreview(k)) continue; if (s2.check("c", "p", "m", WIN).allow) { sent2.push(k); s2.markSent("c", "p", "m"); } }
  assert.deepEqual(sent2, ["link-delete-failed"]);
});

// ───────────── 7. 生圖 HTTP 5xx 不算進冷卻 ─────────────
const IG = () => imageGenConfig({ enabled: true, chats: ["cA"], cooldownSeconds: 60, dailyLimitPerChat: 30, allowedImageHosts: ["img.example.com"], endpoint: "https://api.example.invalid/v1/images/generations" });
const noNet = () => { const f = globalThis.fetch; globalThis.fetch = () => { throw new Error("測試不得連網"); }; return () => { globalThis.fetch = f; }; };
const mockFetch = (status, body = "{}") => async () => new Response(body, { status, headers: { "content-type": "application/json" } });

test("7 判斷：只有 HTTP 5xx（500–599）撤冷卻；4xx、逾時、網路、壞回應、網址不合、沒金鑰、成功都不撤", () => {
  for (const status of [500, 501, 502, 503, 504, 599]) assert.equal(imageGenFailureReleasesCooldown({ ok: false, code: "HTTP", status }), true, String(status));
  for (const status of [400, 401, 403, 404, 408, 413, 429, 499, 600, 200, 0, -500, 500.5, "500", null, undefined, NaN]) assert.equal(imageGenFailureReleasesCooldown({ ok: false, code: "HTTP", status }), false, String(status));
  for (const code of ["TIMEOUT", "NETWORK", "BAD_JSON", "NO_URL", "BAD_URL", "HOST_NOT_ALLOWED", "NO_KEY", "http", undefined]) assert.equal(imageGenFailureReleasesCooldown({ ok: false, code, status: 500 }), false, String(code));
  assert.equal(imageGenFailureReleasesCooldown({ ok: true, code: "HTTP", status: 500 }), false);
  assert.equal(imageGenFailureReleasesCooldown(undefined), false);
  assert.equal(imageGenFailureReleasesCooldown(null), false);
  assert.equal(imageGenFailureReleasesCooldown("HTTP 500"), false);
});

test("7 重現 12/3 04:21：HTTP 500 失敗後 30 秒同一人再發 → 不再被冷卻擋（mock Agnes，不連網）", async () => {
  const restore = noNet();
  try {
    let t = 1_000_000;
    const L = new ImageGenLimiter({ cooldownSeconds: 60, dailyLimitPerChat: 30, now: () => t });
    assert.equal(L.check("cA", "pU").ok, true);
    const prev = L.lastAccepted("cA", "pU"); L.accept("cA", "pU"); const at = L.lastAccepted("cA", "pU"); L.take("cA");
    const res = await generateImage({ fetchImpl: mockFetch(500), cfg: IG(), apiKey: "k", prompt: "貓" });
    assert.deepEqual({ ok: res.ok, code: res.code, status: res.status }, { ok: false, code: "HTTP", status: 500 });
    L.refund("cA");
    assert.equal(imageGenFailureReleasesCooldown(res) && L.release("cA", "pU", at, prev), true);
    t += 30_000;
    assert.deepEqual(L.check("cA", "pU"), { ok: true });
    assert.equal(L.used("cA"), 0);
  } finally { restore(); }
});

test("7 對抗：HTTP 429／400／逾時失敗仍套冷卻；成功也套冷卻（只有 5xx 例外）", async () => {
  const restore = noNet();
  try {
    for (const status of [400, 429]) {
      let t = 0; const L = new ImageGenLimiter({ cooldownSeconds: 60, now: () => t });
      const prev = L.lastAccepted("cA", "pU"); L.accept("cA", "pU"); const at = L.lastAccepted("cA", "pU");
      const res = await generateImage({ fetchImpl: mockFetch(status), cfg: IG(), apiKey: "k", prompt: "貓" });
      if (imageGenFailureReleasesCooldown(res)) L.release("cA", "pU", at, prev);
      t += 30_000; assert.equal(L.check("cA", "pU").ok, false, String(status));
    }
    let t = 0; const L = new ImageGenLimiter({ cooldownSeconds: 60, now: () => t });
    L.accept("cA", "pU");
    const timeout = await generateImage({ fetchImpl: async () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; }, cfg: IG(), apiKey: "k", prompt: "x" });
    assert.equal(timeout.code, "TIMEOUT"); assert.equal(imageGenFailureReleasesCooldown(timeout), false);
    const ok = await generateImage({ fetchImpl: mockFetch(200, JSON.stringify({ data: [{ url: "https://img.example.com/a.png" }] })), cfg: IG(), apiKey: "k", prompt: "x" });
    assert.equal(ok.ok, true); assert.equal(imageGenFailureReleasesCooldown(ok), false);
    t += 30_000; assert.equal(L.check("cA", "pU").ok, false);
  } finally { restore(); }
});

test("7 release 邊界：先前成功的冷卻還在就回到那個值；別人／後來的指令不受影響；重複撤只算一次", () => {
  let t = 1_000;
  const L = new ImageGenLimiter({ cooldownSeconds: 60, now: () => t });
  // 先前成功的一次（冷卻中）；冷卻中其實進不了 accept，這裡直接驗 release 回到 prev
  L.accept("cA", "pU"); const ok1 = L.lastAccepted("cA", "pU");
  t += 61_000;
  const prev = L.lastAccepted("cA", "pU"); L.accept("cA", "pU"); const at = L.lastAccepted("cA", "pU");
  assert.equal(L.release("cA", "pU", at, prev), true);
  assert.equal(L.lastAccepted("cA", "pU"), ok1);
  assert.equal(L.release("cA", "pU", at, prev), false);           // 已不是這次的戳記
  assert.equal(L.release("cA", "pU", undefined, undefined), false);
  // 另一人不受影響
  L.accept("cA", "pV"); const atV = L.lastAccepted("cA", "pV");
  assert.equal(L.release("cA", "pU", atV, undefined), false);      // 戳記對不上
  assert.equal(L.check("cA", "pV").ok, false);
  // 後來別的指令 accept 過就不動
  t += 120_000; const p2 = L.lastAccepted("cA", "pU"); L.accept("cA", "pU"); const a2 = L.lastAccepted("cA", "pU");
  t += 100; L.accept("cA", "pU");
  assert.equal(L.release("cA", "pU", a2, p2), false);
  // 不同群同一人不連動
  t += 7; L.accept("cB", "pU"); assert.equal(L.release("cA", "pU", L.lastAccepted("cB", "pU"), undefined), false);
});

test("7 release 後冷卻提示可再回（coolNoticed 也清掉）；影片限流器行為不變", () => {
  let t = 0; const L = new ImageGenLimiter({ cooldownSeconds: 60, now: () => t });
  const prev = L.lastAccepted("cA", "pU"); L.accept("cA", "pU"); const at = L.lastAccepted("cA", "pU");
  t += 5; assert.equal(L.check("cA", "pU").notify, true);
  assert.equal(L.release("cA", "pU", at, prev), true);
  assert.deepEqual(L.check("cA", "pU"), { ok: true });
  const V = new VideoGenLimiter({ cooldownSeconds: 60, now: () => t });
  const vp = V.lastAccepted("cA", "pU"); V.accept("cA", "pU"); const va = V.lastAccepted("cA", "pU");
  assert.equal(V.release("cA", "pU", va, vp), true); assert.deepEqual(V.check("cA", "pU"), { ok: true });
});

// 12/10（士軒「生圖限制5分鐘一張」「依率先發出排隊」）：imageGenRun 拆成「收指令」（imageGenRun）、「排隊」（imageGenEnqueue）、「真的去生」（imageGenGenerate）。
test("7 原始碼：imageGenRun 先記冷卻戳記；生圖只在 !result.ok 且是 HTTP 5xx 時撤；排隊只在「已經在排」「隊伍滿」時撤；其他失敗分支與 refund 不變；不呼叫 Agnes 的測試", () => {
  const run = SRC.slice(SRC.indexOf("async function imageGenRun("), SRC.indexOf("async function imageGenEnqueue("));
  const enq = SRC.slice(SRC.indexOf("async function imageGenEnqueue("), SRC.indexOf("async function imageGenPumpQueue("));
  const gen = SRC.slice(SRC.indexOf("async function imageGenGenerate("), SRC.indexOf("async function imageGenSendPicture("));
  assert.ok(run.length > 0 && enq.length > 0 && gen.length > 0);
  assert.match(run, /const coolPrev = imageGenLimiter\.lastAccepted\(message\.channelId, message\.senderId\);\n\s*imageGenLimiter\.accept\(message\.channelId, message\.senderId\);\n\s*const coolAt = imageGenLimiter\.lastAccepted\(message\.channelId, message\.senderId\);/);
  // 用法／太長／拒絕字詞（accept 之後直接 return）沒有 release
  assert.equal((run.match(/imageGenLimiter\.release\(/g) ?? []).length, 0);
  assert.equal((gen.match(/imageGenLimiter\.release\(/g) ?? []).length, 1);
  assert.match(gen, /if \(!result\.ok\) \{\n\s*imageGenLimiter\.refund\(message\.channelId\); imageGenSaveState\(\);\n\s*const coolReleased = imageGenFailureReleasesCooldown\(result\) && imageGenLimiter\.release\(message\.channelId, message\.senderId, coolAt, coolPrev\);/);
  assert.match(gen, /record\(\{ action: "image-gen-failed", \.\.\.base, code: result\.code, status: result\.status, \.\.\.\(coolReleased \? \{ cooldownReleased: true \} : \{\}\) \}\);/);
  // 排隊：被擋下（已經在排／隊伍滿）不是這個人的錯，撤回這次的冷卻；兩處以外不撤。
  assert.equal((enq.match(/imageGenLimiter\.release\(/g) ?? []).length, 1);
  assert.equal((enq.match(/releaseCool\(\);/g) ?? []).length, 2);
  assert.ok(enq.indexOf("image-gen-already-queued") > 0 && enq.indexOf("image-gen-queue-full") > 0);
  assert.doesNotMatch(readFileSync(new URL(import.meta.url), "utf8").replace(/\/\/.*$/gm, "").replace(/'[^']*'|"[^"]*"|`[^`]*`/g, ""), /agnes\.(?:ai|com)/i);
});
