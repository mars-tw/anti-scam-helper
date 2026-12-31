// 12/2 每日學習回歸樣本（全部假資料：假暱稱、假群名、假網域 *.test 或已知公開短網址服務名、假 ID）。
// 只鎖住「現行規定已經做對」的行為，不新增處置、不改通知閘：
//  - 17:42 仿群名暱稱＋假群組公告（無管理員／小編字樣）→ 不算冒名、不走雙模型冒名通知例外、出站閘擋（11/27 收窄＋strong-gate 不放寬）。
//  - 同則附短網址被 Cloudflare 擋 → 人工審核新用語（6ed2872），不寫「這是詐騙」、不帶連結／ID／分數。
//  - x.gd／is.gd／pse.is 子網域仍算短網址；x.com/search 不加「疑似短網址」分。
import assert from "node:assert/strict";
import test from "node:test";
import { hr9Impersonation } from "../guard/high-risk9.mjs";
import { makeRuleScorer, SHORTENERS } from "../guard/rules.mjs";
import { outboundGate, dualScamNotifyReason } from "../guard/strong-gate.mjs";
import { noticeConfirmation, unrecognizedReviewHead, CF_CHALLENGE_REVIEW_HEAD } from "../guard/notice-wording.mjs";

const ADMINS = ["測試礦工挖挖-Ann", "測試生魚片小編A"];
const GROUP_NICK = "測試礦工挖挖礦-Ann🌤️";   // 仿群名＋人名，沒有「管理員／小編」
const FAKE_NOTICE = "【群組公告】本群即將關閉，請大家儘快加入新群";
const ruleScore = makeRuleScorer();

test("D1 仿群名暱稱＋假群組公告（無連結）→ 不算冒名（11/27 12:07／12:08：暱稱要有管理員或小編）", () => {
  const r = hr9Impersonation({ senderName: GROUP_NICK, text: FAKE_NOTICE, names: ADMINS, narrow: true });
  assert.equal(r.hit, false);
});
test("D1 對照：暱稱帶「管理員」＋同一則搬家公告 → 才算冒名", () => {
  const r = hr9Impersonation({ senderName: "測試礦工挖挖管理員", text: `${FAKE_NOTICE} https://line.me/ti/g2/FAKEFAKEFAKE`, names: ADMINS, narrow: true });
  assert.equal(r.hit, true);
});
test("D2 雙模型 SCAM 6 分『假群組公告』、無強特徵、暱稱非管理員 → 出站閘擋、不走冒名通知例外（strong-gate 不放寬）", () => {
  const entry = { verdict: "SCAM", review: "SCAM", score: 6, names: ["假群組公告"], link: false };
  const g = outboundGate(entry, { text: FAKE_NOTICE });
  assert.equal(g.send, false);
  assert.equal(g.reason, "no-strong-feature");
  assert.equal(dualScamNotifyReason(entry, { text: FAKE_NOTICE }), undefined);
});
test("D3 cf-challenge＋暗稱冒名訊號 → 新人審用語、不含連結／ID／分數；人審不算『已確認』", () => {
  const head = unrecognizedReviewHead("cf-challenge", ["無法辨識，請人工審核", "暗稱冒名＋短網址／記事本", "is.gd/FAKE01", "pdeadbeef01", "9 分"]);
  assert.ok(head.startsWith(CF_CHALLENGE_REVIEW_HEAD.slice(0, -1)));
  assert.match(head, /暱稱冒名＋短網址／記事本/);
  assert.doesNotMatch(head, /暗稱/);
  assert.doesNotMatch(head, /is\.gd|pdeadbeef|\d+\s*分/);
  assert.equal(noticeConfirmation({ verdict: "UNRECOGNIZED", names: ["無法辨識，請人工審核"] }, { kind: "unrecognized-review" }).confirmed, false);
});
test("D4 x.gd、is.gd 在短網址清單；pse.is 新子網域仍算短網址類", () => {
  assert.ok(SHORTENERS.includes("x.gd"));
  assert.ok(SHORTENERS.includes("is.gd"));
  const names = ruleScore({}, "快來 https://zzfake.pse.is/9abcde").names;
  assert.ok(names.some((n) => /短網址/.test(n)), JSON.stringify(names));
});
test("D5 x.com/search 是一般網站：不加『疑似短網址』（11/27 22:20 高知名度不擋）", () => {
  for (const t of ["https://x.com/search?q=claude", "x.com/search", "看這篇 https://x.com/someone/status/1234567890"]) {
    const names = ruleScore({}, t).names;
    assert.ok(!names.includes("疑似短網址"), `${t} ${JSON.stringify(names)}`);
  }
});
test("D6 二次確認：雙模型 SCAM 才算已確認；一邊 UNSURE 不寫『這是詐騙』", () => {
  assert.equal(noticeConfirmation({ verdict: "SCAM", review: "SCAM", names: ["短網址導向群組邀請"] }, { kind: "suspect" }).confirmed, true);
  assert.equal(noticeConfirmation({ verdict: "SCAM", review: "UNSURE", names: ["短網址導向群組邀請"] }, { kind: "suspect" }).confirmed, false);
});

// ── 12/2 誤判審查可修項 1（Grok Bot 裁定可寫）：is.gd／v.gd 被 CF 擋 → 官方查詢 API 取目的網址，查不到維持人工審核 ──
import { expandUrlSafe, shortenerLookupUrl, parseShortenerLookup } from "../guard/shop.mjs";
const fakeResolve = async (host) => (/^(?:10\.|127\.)/.test(host) || host === "intra.test" ? [{ address: "10.0.0.5" }] : [{ address: "93.184.216.34" }]);
const CF = () => new Response("<html><title>Just a moment...</title></html>", { status: 403, headers: { "content-type": "text/html", server: "cloudflare", "cf-ray": "x", "cf-mitigated": "challenge" } });
function fakeNet(routes) {
  const calls = [];
  const f = async (input) => {
    const u = new URL(typeof input === "string" ? input : input.href ?? input.url);
    calls.push(u.href);
    const r = routes(u);
    return r ?? new Response("<html><title>ok</title></html>", { status: 200, headers: { "content-type": "text/html" } });
  };
  return { f, calls };
}
const isLookup = (u) => u.pathname === "/forward.php";

test("L1 查詢網址只給 is.gd／v.gd，代碼要乾淨", () => {
  assert.equal(shortenerLookupUrl("https://is.gd/AbC_12"), "https://is.gd/forward.php?format=simple&shorturl=AbC_12");
  assert.equal(shortenerLookupUrl("https://v.gd/xyz"), "https://v.gd/forward.php?format=simple&shorturl=xyz");
  assert.equal(shortenerLookupUrl("https://bit.ly/xyz"), undefined);
  assert.equal(shortenerLookupUrl("https://is.gd/a/b"), undefined);
  assert.equal(shortenerLookupUrl("https://is.gd/"), undefined);
  assert.equal(parseShortenerLookup("https://line.me/ti/g2/FAKEFAKE\n"), "https://line.me/ti/g2/FAKEFAKE");
  assert.equal(parseShortenerLookup("Error, database insert failed"), undefined);
  assert.equal(parseShortenerLookup("javascript:alert(1)"), undefined);
  assert.equal(parseShortenerLookup("<html>Just a moment</html>"), undefined);
});
test("L2 17:42 型：is.gd 回 CF 挑戰頁 → 查詢 API 得 LINE 群邀 → 判成 invite（後續走既有五類讀邀請頁流程）", async () => {
  const { f, calls } = fakeNet((u) => {
    if (u.hostname === "is.gd" && isLookup(u)) return new Response("https://line.me/ti/g2/FAKEINVITE01", { status: 200, headers: { "content-type": "text/plain" } });
    if (u.hostname === "is.gd") return CF();
  });
  const r = await expandUrlSafe("https://is.gd/FakeCf1", { fetchImpl: f, resolve: fakeResolve });
  assert.equal(r.invite, true);
  assert.equal(r.lookup, "shortener-api");
  assert.match(r.url, /line\.me\/ti\/g2\//);
  assert.equal(calls.filter((c) => c.includes("forward.php")).length, 1);
});
test("L3 查詢 API 也被擋／回錯誤 → 維持 cf-challenge（照舊送人工審核，不標詐騙）", async () => {
  for (const api of [CF, () => new Response("Error: short URL not found", { status: 200 }), () => new Response("x", { status: 500 })]) {
    const { f } = fakeNet((u) => (u.hostname === "is.gd" ? (isLookup(u) ? api() : CF()) : undefined));
    const r = await expandUrlSafe("https://is.gd/FakeCf2", { fetchImpl: f, resolve: fakeResolve });
    assert.equal(r.kind, "cf-challenge");
    assert.equal(r.lookup, undefined);
  }
});
test("L4 其他網域的 CF 挑戰頁不呼叫查詢 API；is.gd 正常 302 也不呼叫", async () => {
  const a = fakeNet((u) => (u.hostname === "cf.example.test" ? CF() : undefined));
  const r1 = await expandUrlSafe("https://cf.example.test/x", { fetchImpl: a.f, resolve: fakeResolve });
  assert.equal(r1.kind, "cf-challenge");
  assert.equal(a.calls.some((c) => c.includes("forward.php")), false);
  const b = fakeNet((u) => (u.hostname === "is.gd" ? new Response("", { status: 302, headers: { location: "https://news.example.test/a" } }) : undefined));
  const r2 = await expandUrlSafe("https://is.gd/Ok302", { fetchImpl: b.f, resolve: fakeResolve });
  assert.equal(r2.kind, "ok");
  assert.equal(b.calls.some((c) => c.includes("forward.php")), false);
});
test("L5 查詢結果指向內網或又是被擋的 is.gd → 不跟、不無限查（只查一次）", async () => {
  const a = fakeNet((u) => (u.hostname === "is.gd" ? (isLookup(u) ? new Response("http://intra.test/admin", { status: 200 }) : CF()) : undefined));
  const r1 = await expandUrlSafe("https://is.gd/FakeCf3", { fetchImpl: a.f, resolve: fakeResolve });
  assert.equal(r1.kind, "cf-challenge");
  assert.equal(r1.lookup, undefined);
  assert.equal(a.calls.some((c) => c.startsWith("http://intra.test")), false);
  const b = fakeNet((u) => (u.hostname === "is.gd" ? (isLookup(u) ? new Response("https://is.gd/Loop1", { status: 200 }) : CF()) : undefined));
  const r2 = await expandUrlSafe("https://is.gd/FakeCf4", { fetchImpl: b.f, resolve: fakeResolve });
  assert.equal(r2.kind, "cf-challenge");
  assert.equal(b.calls.filter((c) => c.includes("forward.php")).length, 1);
});
