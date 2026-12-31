// 11/23 自動反思提案 1（Grok Bot 准離線寫，未部署）：psee.io（PicSee 另一網域）加入已知短網址清單。
// 走既有唯讀展開＋評分；不進 scamDomains、不改刪踢條件與門檻。
// 對抗：psee.io 本身、子網域、相似網域（psee.io.evil…、xpsee.io、psee-io.com…）、全形點／全形字走既有正規化（和 pse.is 完全同一套結果）。
// 全部假資料；展開用測試專用 fetch／DNS 模擬，不連外網。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RULES, SHORTENERS, PLATFORM_SHORTENERS, DEFAULT_BENIGN_DOMAINS, makeRuleScorer, forcedScamNames } from "../guard/rules.mjs";
import { expandUrlSafe } from "../guard/shop.mjs";
import { shortUrlExpandOutcome } from "../guard/short-url-outcome.mjs";
import { probeInviteShortUrl } from "../guard/invite-expand.mjs";
import { kickCategory, kickScopeDecision, KICK_FAKE_GROUP } from "../guard/kick-scope.mjs";
import { forgedNameBait, forgedNameFollowupDecision, makeForgedFollowupLedger } from "../guard/forged-name-delete.mjs";
import { sanitizeLinks } from "../guard/policy.mjs";

const esc = (d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// 與 guard.mjs 的 SHORT_URL／SHORT_LINK 同一寫法
const SHORT_URL = new RegExp(`(?:https?:\\/\\/)?(?<![\\w.-])(?:[a-z0-9-]+\\.)*(?:${SHORTENERS.map(esc).join("|")})\\/[\\w\\/?=&%.~-]+`, "i");
const SHORT_LINK = new RegExp(`(?<![\\w.-])(?:[a-z0-9-]+\\.)*(${SHORTENERS.map(esc).join("|")})\\/[\\w-]`, "i");
const rule = (name) => RULES.find((r) => r.name === name);
const ruleScore = makeRuleScorer();
const isPsee = (m) => /(^|\/\/|\.)psee\.io\//i.test(m ?? "");
const shortMatch = (t) => sanitizeLinks(t).text.match(SHORT_URL)?.[0];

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

// 去識別化的冒名管理員群邀範例（改寫過，不是原文）
const INVITE_TEXT = "群組升級，請大家點這裡加入新群 https://fk9z.psee.io/FAKEab12";

test("psee.io 在已知短網址清單（只一次），不在平台短網址／放行清單；pse.is 仍在", () => {
  assert.ok(SHORTENERS.includes("psee.io"));
  assert.equal(SHORTENERS.filter((d) => d === "psee.io").length, 1);
  assert.ok(SHORTENERS.includes("pse.is"));
  assert.equal(PLATFORM_SHORTENERS.includes("psee.io"), false);
  assert.equal(DEFAULT_BENIGN_DOMAINS.includes("psee.io"), false);
});

test("psee.io 本身：命中「短網址」（+3），會被當短網址展開，冒名餌也認得", () => {
  for (const t of ["https://psee.io/FAKEab12", "psee.io/Zz_12 看看", "http://psee.io/q-1"]) {
    assert.match(t, rule("短網址").pattern, t);
    assert.ok(isPsee(shortMatch(t)), t);
    assert.ok(ruleScore({}, t).names.includes("短網址"), t);
    assert.deepEqual(forgedNameBait({ text: t }).hosts, ["psee.io"], t);
  }
  assert.equal(rule("短網址").score, 3, "短網址分數不變");
});

test("psee.io 子網域：只算 0 分「子網域短網址」，但會展開，也算冒名餌", () => {
  for (const t of [INVITE_TEXT, "https://ab1c.psee.io/FAKEab12", "x-y.psee.io/abc"]) {
    const r = ruleScore({}, t);
    assert.equal(r.names.includes("短網址"), false, t);
    assert.ok(r.names.includes("子網域短網址"), t);
    assert.ok(isPsee(shortMatch(t)), t);
    assert.equal(forgedNameBait({ text: t }).shortUrl, true, t);
  }
});

test("對抗：相似網域、去武器化寫法不被當成 psee.io", () => {
  for (const t of ["https://psee.io.evil.tld/abc", "https://xpsee.io/abc", "https://psee.iox/abc", "https://psee-io.com/abc", "https://ps.ee.io/abc", "https://pseeio.com/abc", "psee[.]io/abc", "hxxps://psee[.]io/abc", "mail a@psee.io"]) {
    assert.equal(rule("短網址").pattern.test(t), false, t);
    assert.equal(isPsee(shortMatch(t)), false, t);
    assert.equal(forgedNameBait({ text: t }).shortUrl, false, t);
  }
  // pse.is 仍以 pse.is 命中，不和 psee.io 混淆
  assert.equal("https://pse.is/abc".match(SHORT_LINK)?.[1], "pse.is");
  assert.equal("https://psee.io/abc".match(SHORT_LINK)?.[1], "psee.io");
});

test("全形點、全形字走既有正規化：和 pse.is 的結果逐項相同", () => {
  const variants = [
    ["https://psee.io/fAk3x", "https://pse.is/fAk3x"],
    ["https://ab1c.psee.io/fAk3x", "https://ab1c.pse.is/fAk3x"],
    ["https://psee．io/fAk3x", "https://pse．is/fAk3x"],
    ["https://ab1c.psee．io/fAk3x", "https://ab1c.pse．is/fAk3x"],
    ["ｐｓｅｅ.ｉｏ/fAk3x", "ｐｓｅ.ｉｓ/fAk3x"],
    ["https://psee.io.evil.tld/fAk3x", "https://pse.is.evil.tld/fAk3x"],
    ["psee[.]io/fAk3x", "pse[.]is/fAk3x"],
    ["a@psee.io", "a@pse.is"],
    ["https://psee.io", "https://pse.is"],
  ];
  const sig = (t) => {
    const r = ruleScore({}, t);
    const b = forgedNameBait({ text: t });
    return { names: r.names.filter((n) => /短網址/.test(n)).sort(), score: r.score, expands: Boolean(shortMatch(t)), bait: b.shortUrl };
  };
  for (const [a, b] of variants) assert.deepEqual(sig(a), sig(b), `${a} vs ${b}`);
  // 全形點、全形字：規則評分與冒名餌都會正規化後命中
  for (const t of ["https://psee．io/fAk3x", "ｐｓｅｅ.ｉｏ/fAk3x"]) {
    assert.ok(ruleScore({}, t).names.includes("短網址"), t);
    assert.deepEqual(forgedNameBait({ text: t }).hosts, ["psee.io"], t);
  }
});

test("沒展開成邀請時：只有 psee.io 不會被強制判詐騙、不到 6 分；不寫進 scamDomains", () => {
  for (const t of ["https://psee.io/FAKEab12", "看看 https://fk9z.psee.io/FAKEab12"]) {
    const r = ruleScore({}, t);
    assert.equal(forcedScamNames(r.names).length, 0, t);
    assert.ok(r.score < 6, `score=${r.score}`);
    assert.equal(r.names.some((n) => /已知詐騙網域/.test(n)), false, t);
  }
  // 換群文本身的強制詐騙（假群組連結）是既有規則，跟網域無關：換成一般網址結果一樣
  const forced = (t) => forcedScamNames(ruleScore({}, t).names).sort();
  assert.deepEqual(forced(INVITE_TEXT), forced(INVITE_TEXT.replace("fk9z.psee.io", "www.example.com")));
  const src = readFileSync(new URL("../guard/rules.mjs", import.meta.url), "utf8");
  assert.ok(src.includes('SHORTENERS.push("psee.io");'));
  assert.equal(/scamDomains[^\n]*psee\.io/.test(src), false);
});

test("一般聊天：沒有 psee.io 連結不加短網址分", () => {
  for (const t of ["PicSee 是什麼服務", "psee 這個字怎麼念", "io 遊戲很好玩"]) {
    const r = ruleScore({}, t);
    assert.equal(r.names.includes("短網址"), false, t);
    assert.equal(forcedScamNames(r.names).length, 0, t);
  }
});

test("展開：psee.io → 一般網站 → normal、改寫後不留短網址分", async () => {
  const net = fakeNet({ "psee.io/FAKEab12": { location: "https://docs.example.com/guide" }, "docs.example.com/guide": { html: "<html><title>Guide</title></html>" } });
  const text = "教學在這 https://psee.io/FAKEab12";
  const short = shortMatch(text);
  const expanded = await expandUrlSafe(short, { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded.url, "https://docs.example.com/guide");
  assert.ok(net.seen[0].startsWith("https://psee.io/"));
  const out = shortUrlExpandOutcome({ expanded, stillShortener: SHORT_LINK.test(expanded.url), shopping: false });
  assert.equal(out.result, "normal");
  const r = ruleScore({}, text.replace(short, expanded.url));
  assert.equal(r.names.includes("短網址"), false);
  assert.equal(forcedScamNames(r.names).length, 0);
});

test("展開：psee.io 子網域 → LINE 群組邀請 → 走現行「短網址導向群組邀請」；冒名 probe 也會展開", async () => {
  const net = fakeNet({ "fk9z.psee.io/FAKEab12": { location: "https://line.me/ti/g2/FAKEtestCode000" } });
  const expanded = await expandUrlSafe(shortMatch(INVITE_TEXT), { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded.invite, true);
  const out = shortUrlExpandOutcome({ expanded, stillShortener: false });
  assert.equal(out.result, "invite");
  assert.deepEqual(out.extraNames, ["短網址導向群組邀請"]);
  const probe = await probeInviteShortUrl(INVITE_TEXT, { shortUrlRe: SHORT_URL, expand: (u) => expandUrlSafe(u, { fetchImpl: net.fetchImpl, resolve: FAKE_IP }) });
  assert.equal(probe.inviteExpanded, true);
});

test("展開失敗 → unreachable，不改寫、不加邀請", async () => {
  const expanded = await expandUrlSafe("https://psee.io/fakeGone", { fetchImpl: fakeNet({}).fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded, undefined);
  const out = shortUrlExpandOutcome({ expanded });
  assert.equal(out.result, "unreachable");
  assert.deepEqual(out.extraNames, []);
});

test("踢人類別：展開成群邀＋換群字眼或冒名 → 既有「換群」類；提醒文不踢；上井 warnOnly 只通知", () => {
  assert.equal(kickCategory({ text: INVITE_TEXT, inviteExpanded: true }), KICK_FAKE_GROUP);
  assert.equal(kickCategory({ text: "https://fk9z.psee.io/FAKEab12", inviteExpanded: true, impersonating: "假管理員" }), KICK_FAKE_GROUP);
  assert.equal(kickCategory({ text: "https://fk9z.psee.io/FAKEab12", inviteExpanded: false }), undefined, "沒展開成邀請不屬於可踢類別");
  assert.equal(kickCategory({ text: "小心！不要點 https://fk9z.psee.io/FAKEab12 是詐騙", inviteExpanded: true }), undefined);
  const scope = { excludeChats: [], learnOnly: new Set(), warnOnly: new Set(["fakeWarnChat"]) };
  const r = kickScopeDecision({ chatId: "fakeWarnChat", scope, text: INVITE_TEXT, inviteExpanded: true, impersonating: "假管理員" });
  assert.equal(r.kick, false);
  assert.equal(r.reason, "warn-only");
});

test("冒名後續：同群同人冒名刪成功後再貼 psee.io 子網域 → 算餌（act）；相似網域不算；沒先刪過不算", () => {
  const t0 = 1_800_000_000_000;
  const ledger = makeForgedFollowupLedger({ now: () => t0 });
  ledger.record({ chatId: "fakeChat", senderId: "pFakeSender", at: t0 });
  const at = t0 + 60_000;
  assert.equal(forgedNameFollowupDecision({ chatId: "fakeChat", senderId: "pFakeSender", text: "https://zz9.psee.io/FAKEab12", ledger, at }).act, true);
  assert.equal(forgedNameFollowupDecision({ chatId: "fakeChat", senderId: "pFakeSender", text: "https://psee.io.evil.tld/abc", ledger, at }).reason, "no-bait");
  assert.equal(forgedNameFollowupDecision({ chatId: "fakeChat", senderId: "pOther", text: "https://zz9.psee.io/FAKEab12", ledger, at }).reason, "no-prior-delete");
  assert.equal(forgedNameFollowupDecision({ chatId: "otherChat", senderId: "pFakeSender", text: "https://zz9.psee.io/FAKEab12", ledger, at }).reason, "no-prior-delete");
});
