// 11/22 自動反思：
//  (1) url.asia（免註冊短網址服務）補進已知短網址清單：走既有唯讀展開＋評分；不進 scamDomains、不改刪踢條件與門檻。
//  (2) vocus.cc（方格子內容平台）加入 LEGIT_SHOPS：一頁式購物判斷不再因 .cc 與文章字樣誤標。
// 全部假資料；展開用測試專用 fetch／DNS 模擬，不連外網。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RULES, SHORTENERS, PLATFORM_SHORTENERS, DEFAULT_BENIGN_DOMAINS, makeRuleScorer, forcedScamNames } from "../guard/rules.mjs";
import { expandUrlSafe, isLegitShop, shopLinks, scoreScamShop, LEGIT_SHOPS } from "../guard/shop.mjs";
import { shortUrlExpandOutcome } from "../guard/short-url-outcome.mjs";
import { probeInviteShortUrl } from "../guard/invite-expand.mjs";
import { kickScopeDecision } from "../guard/kick-scope.mjs";
import { forgedNameBait } from "../guard/forged-name-delete.mjs";

const esc = (d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// 與 guard.mjs 的 SHORT_URL／SHORT_LINK 同一寫法
const SHORT_URL = new RegExp(`(?:https?:\\/\\/)?(?<![\\w.-])(?:[a-z0-9-]+\\.)*(?:${SHORTENERS.map(esc).join("|")})\\/[\\w\\/?=&%.~-]+`, "i");
const SHORT_LINK = new RegExp(`(?<![\\w.-])(?:[a-z0-9-]+\\.)*(${SHORTENERS.map(esc).join("|")})\\/[\\w-]`, "i");
const rule = (name) => RULES.find((r) => r.name === name);
const ruleScore = makeRuleScorer();
const isUrlAsia = (m) => /(^|\/\/|\.)url\.asia\//i.test(m ?? "");

const FAKE_IP = async () => [{ address: "198.51.100.7" }];
function fakeNet(routes) {
  const seen = [];
  const fetchImpl = async (u) => {
    const url = new URL(String(u));
    seen.push(url.toString());
    const r = routes[url.hostname + url.pathname];
    if (!r) throw new Error("offline-test: no route");
    if (r.location) return new Response(null, { status: 302, headers: { location: r.location } });
    return new Response(r.html ?? "<html><title>t</title></html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  };
  return { fetchImpl, seen };
}

// 去識別化的股票當沖引流範例（改寫過，不是原文）
const LURE = "每天早盤都會分享當沖標的，昨天當沖收益二十萬，不收費、沒有限制，群裡一起交流 https://url.asia/fakeAb12";

test("url.asia 在已知短網址清單（只一次），不在平台短網址／放行清單；shorturl.asia 仍在", () => {
  assert.ok(SHORTENERS.includes("url.asia"));
  assert.equal(SHORTENERS.filter((d) => d === "url.asia").length, 1);
  assert.ok(SHORTENERS.includes("shorturl.asia"));
  assert.equal(PLATFORM_SHORTENERS.includes("url.asia"), false);
  assert.equal(DEFAULT_BENIGN_DOMAINS.includes("url.asia"), false);
});

test("url.asia 命中「短網址」（+3），原本只有「網址」1 分的當沖引流現在會被當短網址展開", () => {
  for (const t of [LURE, "https://url.asia/fakeAb12", "url.asia/Zz_12 看看", "http://url.asia/q-1"]) {
    assert.match(t, rule("短網址").pattern, t);
    assert.ok(isUrlAsia(t.match(SHORT_URL)?.[0]), t);
    const r = ruleScore({}, t);
    assert.ok(r.names.includes("短網址"), t);
  }
  assert.equal(rule("短網址").score, 3, "短網址分數不變");
});

test("沒展開成邀請時：只有 url.asia 不會被強制判詐騙、不到 6 分", () => {
  const r = ruleScore({}, LURE);
  assert.equal(forcedScamNames(r.names).length, 0);
  assert.ok(r.score < 6, `score=${r.score}`);
});

test("對抗：相似網域、shorturl.asia、去武器化寫法不被當成 url.asia", () => {
  for (const t of ["https://url.asia.evil.tld/abc", "noturl.asia/abc", "https://xurl.asia/abc", "url.asiax/abc", "mail a@url.asia", "url.asia 是哪個網站？", "url[.]asia/abc", "hxxps://url[.]asia/abc"]) {
    assert.equal(rule("短網址").pattern.test(t), false, t);
    assert.equal(isUrlAsia(t.match(SHORT_URL)?.[0]), false, t);
  }
  // shorturl.asia 仍以 shorturl.asia 命中，不被拆成 url.asia
  const m = "https://shorturl.asia/abc".match(SHORT_LINK);
  assert.equal(m?.[1], "shorturl.asia");
  // 子網域寫法只算 0 分「子網域短網址」
  assert.equal(ruleScore({}, "看 https://a.url.asia/abc").names.includes("短網址"), false);
});

test("一般聊天：沒有 url.asia 連結不標", () => {
  for (const t of ["亞洲 url 規範", "這個 asia 網域很貴", "url.asia 是短網址服務嗎"]) {
    const r = ruleScore({}, t);
    assert.equal(r.names.includes("短網址"), false, t);
    assert.equal(forcedScamNames(r.names).length, 0, t);
  }
});

test("url.asia 不寫進 scamDomains", () => {
  const src = readFileSync(new URL("../guard/rules.mjs", import.meta.url), "utf8");
  assert.ok(src.includes('SHORTENERS.push("url.asia");'));
  assert.equal(/scamDomains[^\n]*url\.asia/.test(src), false);
  assert.equal(ruleScore({}, "https://url.asia/fakeAb12").names.some((n) => /已知詐騙網域/.test(n)), false);
});

test("展開：url.asia → 一般網站 → normal、改寫後不留短網址分", async () => {
  const net = fakeNet({ "url.asia/fakeAb12": { location: "https://docs.example.com/guide" }, "docs.example.com/guide": { html: "<html><title>Guide</title></html>" } });
  const short = LURE.match(SHORT_URL)[0];
  const expanded = await expandUrlSafe(short, { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded.url, "https://docs.example.com/guide");
  assert.ok(net.seen[0].startsWith("https://url.asia/"));
  const out = shortUrlExpandOutcome({ expanded, stillShortener: SHORT_LINK.test(expanded.url), shopping: false });
  assert.equal(out.result, "normal");
  const r = ruleScore({}, LURE.replace(short, expanded.url));
  assert.equal(r.names.includes("短網址"), false);
  assert.equal(forcedScamNames(r.names).length, 0);
});

test("展開：url.asia → LINE 群組邀請 → 走現行「短網址導向群組邀請」路徑；冒名 probe 也會展開", async () => {
  const net = fakeNet({ "url.asia/fakeInv7": { location: "https://line.me/ti/g2/FAKEtestCode000" } });
  const text = "當沖群在這 https://url.asia/fakeInv7";
  const expanded = await expandUrlSafe(text.match(SHORT_URL)[0], { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded.invite, true);
  const out = shortUrlExpandOutcome({ expanded, stillShortener: false });
  assert.equal(out.result, "invite");
  assert.deepEqual(out.extraNames, ["短網址導向群組邀請"]);
  const probe = await probeInviteShortUrl(text, { shortUrlRe: SHORT_URL, expand: (u) => expandUrlSafe(u, { fetchImpl: net.fetchImpl, resolve: FAKE_IP }) });
  assert.equal(probe.inviteExpanded, true);
});

test("展開失敗 → unreachable，不改寫、不加邀請", async () => {
  const expanded = await expandUrlSafe("https://url.asia/fakeGone", { fetchImpl: fakeNet({}).fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded, undefined);
  const out = shortUrlExpandOutcome({ expanded });
  assert.equal(out.result, "unreachable");
  assert.deepEqual(out.extraNames, []);
});

test("偽造受保護名的餌判斷也認得 url.asia（主機比對完整網域，不做子字串）", () => {
  assert.deepEqual(forgedNameBait({ text: "新群 https://url.asia/fakeAb12" }).hosts, ["url.asia"]);
  assert.equal(forgedNameBait({ text: "https://noturl.asia/abc" }).shortUrl, false);
  assert.deepEqual(forgedNameBait({ text: "https://shorturl.asia/abc" }).hosts, ["shorturl.asia"]);
});

test("上井 warnOnly 仍只通知：url.asia 展開成邀請也不在踢人範圍", () => {
  const scope = { excludeChats: [], learnOnly: new Set(), warnOnly: new Set(["fakeWarnChat"]) };
  const r = kickScopeDecision({ chatId: "fakeWarnChat", scope, text: "當沖群 https://url.asia/fakeInv7", inviteExpanded: true, impersonating: "假群主" });
  assert.equal(r.kick, false);
  assert.equal(r.reason, "warn-only");
});

test("vocus.cc 列為正規網站：一頁式判斷不再因 .cc 誤標", () => {
  assert.ok(LEGIT_SHOPS.includes("vocus.cc"));
  for (const h of ["vocus.cc", "www.vocus.cc", "sub.vocus.cc"]) assert.ok(isLegitShop(h), h);
  const text = "分享一篇精品包保養心得 https://vocus.cc/article/fake0001 名牌包限時特賣也別亂買";
  assert.deepEqual(shopLinks(text), []);
  assert.equal(scoreScamShop({ text, links: shopLinks(text) }).level, "none");
});

test("對抗：仿冒 vocus.cc 的網域照舊判", () => {
  for (const h of ["vocus.cc.evil.shop", "notvocus.cc", "vocus-cc.shop", "xvocus.cc"]) assert.equal(isLegitShop(h), false, h);
  const text = "LV 名牌包 1 折快閃 貨到付款 https://vocus.cc.evil.shop/buy";
  const links = shopLinks(text);
  assert.equal(links.length, 1);
  const r = scoreScamShop({ text, links });
  assert.ok(r.signals.includes("可疑網域"));
  assert.notEqual(r.level, "none");
});
