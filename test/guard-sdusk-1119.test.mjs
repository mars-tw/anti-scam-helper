// 11/19 以 f8808d6 重做 11/10 C3：sdu.sk 只補進已知短網址（唯讀展開＋評分）；不進 scamDomains、不改刪踢條件與門檻。
// 全部假資料；展開用測試專用 fetch／DNS 模擬，不連外網。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RULES, SHORTENERS, PLATFORM_SHORTENERS, DEFAULT_BENIGN_DOMAINS, makeRuleScorer, forcedScamNames } from "../guard/rules.mjs";
import { expandUrlSafe } from "../guard/shop.mjs";
import { shortUrlExpandOutcome, shortUrlNormalLanding } from "../guard/short-url-outcome.mjs";
import { probeInviteShortUrl } from "../guard/invite-expand.mjs";
import { kickScopeDecision } from "../guard/kick-scope.mjs";
import { decideChatKick } from "../guard/policy.mjs";
import { textNotifyReasons, makeNotifyTracker, urlKind } from "../guard/notify-rules.mjs";

const esc = (d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// 與 guard.mjs 的 SHORT_URL／SHORT_LINK 同一寫法
const SHORT_URL = new RegExp(`(?:https?:\\/\\/)?(?<![\\w.-])(?:[a-z0-9-]+\\.)*(?:${SHORTENERS.map(esc).join("|")})\\/[\\w\\/?=&%.~-]+`, "i");
const SHORT_LINK = new RegExp(`(?<![\\w.-])(?:[a-z0-9-]+\\.)*(${SHORTENERS.map(esc).join("|")})\\/[\\w-]`, "i");
const rule = (name) => RULES.find((r) => r.name === name);
const ruleScore = makeRuleScorer();

// 測試用的本地正規化（NFKC＋去空白／零寬），只用來驗證「可展開」判斷，不動 rules 的正規化
const compactText = (t) => t.normalize("NFKC").replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, "");
const expandable = (t) => compactText(t).match(SHORT_URL)?.[0] ?? "";
const isSduExpandable = (t) => /(^|\/\/|\.)sdu\.sk\//i.test(expandable(t)) || /(^|\/\/|\.)sdu\.sk\//i.test(t.match(SHORT_URL)?.[0] ?? "");

// 測試專用網路：主機 → 回應；DNS 一律回公網測試位址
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

test("sdu.sk 在已知短網址清單（只一次），不在平台短網址／放行清單", () => {
  assert.ok(SHORTENERS.includes("sdu.sk"));
  assert.equal(SHORTENERS.filter((d) => d === "sdu.sk").length, 1);
  assert.equal(PLATFORM_SHORTENERS.includes("sdu.sk"), false);
  assert.equal(DEFAULT_BENIGN_DOMAINS.includes("sdu.sk"), false);
});

test("sdu.sk 命中「短網址」規則（+3）與 guard 的 SHORT_URL，不落到「疑似短網址」", () => {
  for (const t of ["看這個 https://sdu.sk/AbC9x", "sdu.sk/Zz12 快點", "https://sdu.sk/AbC9x", "sdu.sk/Zz12", "http://sdu.sk/q1"]) {
    assert.match(t, rule("短網址").pattern, t);
    assert.ok(t.match(SHORT_URL), t);
    assert.equal(rule("疑似短網址").pattern.test(t), false, t);
    const r = ruleScore({}, t);
    assert.ok(r.names.includes("短網址"), t);
    assert.equal(r.names.includes("疑似短網址"), false, t);
  }
  assert.equal(rule("短網址").score, 3, "短網址分數不變");
});

test("對抗：去武器化寫法不放寬（sdu[.]sk、hxxps://sdu[.]sk）", () => {
  for (const t of ["sdu[.]sk", "sdu[.]sk/abc", "hxxps://sdu[.]sk/abc", "看 hxxps://sdu[.]sk/abc 這個"]) {
    assert.equal(ruleScore({}, t).names.includes("短網址"), false, t);
    assert.equal(rule("短網址").pattern.test(t), false, t);
    assert.equal(isSduExpandable(t), false, `${t} 不得被當成可展開的 sdu.sk`);
  }
});

test("全形句點 U+FF0E 經 NFKC 後命中；ideographic U+3002 不放寬", () => {
  const full = "sdu\uFF0Esk/AbC9x";
  assert.equal(full.normalize("NFKC"), "sdu.sk/AbC9x");
  assert.ok(ruleScore({}, full).names.includes("短網址"), "全形句點應命中");
  assert.ok(ruleScore({}, "看 https://sdu\uFF0Esk/AbC9x").names.includes("短網址"));
  const ideo = "sdu\u3002sk/AbC9x";
  assert.equal(ruleScore({}, ideo).names.includes("短網址"), false, "U+3002 不當成點");
  assert.equal(isSduExpandable(ideo), false);
});

test("零寬字元夾在中間，compact 正規化後命中「短網址」", () => {
  for (const t of ["sdu\u200B.sk/AbC9x", "https://sdu.\u200Bsk/AbC9x", "sd\u200Bu.sk/Zz12", "https://sdu.sk\u200B/AbC9x"]) {
    assert.ok(ruleScore({}, t).names.includes("短網址"), JSON.stringify(t));
    assert.ok(expandable(t), `${JSON.stringify(t)} 去零寬後可抓到短網址`);
  }
});

test("對抗：相似網域不被當成 sdu.sk", () => {
  for (const t of ["https://sdu.sk.evil.tld/abc", "notsdu.sk/abc", "https://xsdu.sk/abc", "sdu.skx/abc", "mail me at a@sdu.sk", "sdu.sk 是哪個網站？"]) {
    assert.equal(rule("短網址").pattern.test(t), false, t);
    const m = t.match(SHORT_URL)?.[0] ?? "";
    assert.equal(/(^|\/\/|\.)sdu\.sk\//i.test(m), false, `${t} → ${m}`);
  }
  // 子網域寫法只算 0 分的「子網域短網址」，不是 3 分「短網址」
  const sub = ruleScore({}, "看 https://a.sdu.sk/abc");
  assert.equal(sub.names.includes("短網址"), false);
});

test("一般聊天不標：沒有 sdu.sk 連結的閒聊 0 分", () => {
  for (const t of ["今天 SDU 課好難", "斯洛伐克網域是 .sk", "我在 sdu 宿舍"]) {
    const r = ruleScore({}, t);
    assert.equal(r.names.includes("短網址"), false, t);
    assert.equal(forcedScamNames(r.names).length, 0, t);
  }
});

test("sdu.sk 不是已知詐騙網域：沒設 scamDomains 時不出現已知詐騙網域，原始碼也沒寫進 scamDomains", () => {
  const r = ruleScore({}, "https://sdu.sk/AbC9x");
  assert.equal(r.names.some((n) => /已知詐騙網域/.test(n)), false);
  const src = readFileSync(new URL("../guard/rules.mjs", import.meta.url), "utf8");
  assert.equal(/scamDomains[^\n]*sdu\.sk/.test(src), false);
  assert.equal(/sdu\.sk[^\n]*scamDomains/.test(src), false);
  assert.ok(src.includes('SHORTENERS.push("sdu.sk");'));
});

test("展開：sdu.sk 302 → 一般網站 → normal、改寫後依落地網址評分", async () => {
  const net = fakeNet({ "sdu.sk/AbC9x": { location: "https://docs.example.com/guide" }, "docs.example.com/guide": { html: "<html><title>Guide</title><p>教學</p></html>" } });
  const text = "看這個 https://sdu.sk/AbC9x";
  const short = text.match(SHORT_URL)[0];
  const expanded = await expandUrlSafe(short, { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded.url, "https://docs.example.com/guide");
  assert.equal(expanded.invite, false);
  assert.ok(net.seen[0].startsWith("https://sdu.sk/"), "確實先展開 sdu.sk");
  const stillShortener = SHORT_LINK.test(expanded.url);
  const out = shortUrlExpandOutcome({ expanded, stillShortener, shopping: false });
  assert.equal(out.result, "normal");
  assert.equal(out.rewrite, true);
  assert.deepEqual(out.extraNames, []);
  assert.equal(shortUrlNormalLanding({ expandedUrl: expanded.url, landingScore: 0 }), true);
  const decideText = text.replace(short, expanded.url);
  const r = ruleScore({}, decideText);
  assert.equal(r.names.includes("短網址"), false);
  assert.equal(forcedScamNames(r.names).length, 0);
});

test("展開：sdu.sk 停在另一個短網址 → unresolved（不當 normal）", async () => {
  const net = fakeNet({ "sdu.sk/Hop1": { location: "https://bit.ly/fakeNext" }, "bit.ly/fakeNext": { html: "<html>wait</html>" } });
  const expanded = await expandUrlSafe("https://sdu.sk/Hop1", { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  const out = shortUrlExpandOutcome({ expanded, stillShortener: SHORT_LINK.test(expanded.url) });
  assert.equal(out.result, "unresolved");
  assert.equal(out.rewrite, false);
});

test("展開失敗（fetch 丟錯／沒有路由）→ unreachable，不改寫、不加邀請", async () => {
  const net = fakeNet({});
  const expanded = await expandUrlSafe("https://sdu.sk/Gone1", { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded, undefined);
  const out = shortUrlExpandOutcome({ expanded });
  assert.equal(out.result, "unreachable");
  assert.equal(out.rewrite, false);
  assert.deepEqual(out.extraNames, []);
  // fetch 直接丟錯
  const boom = async () => { throw new Error("offline-test: boom"); };
  const expanded2 = await expandUrlSafe("https://sdu.sk/Gone2", { fetchImpl: boom, resolve: FAKE_IP });
  assert.equal(expanded2, undefined);
  assert.equal(shortUrlExpandOutcome({ expanded: expanded2 }).result, "unreachable");
});

test("展開：sdu.sk → LINE 群組邀請 → 走現行邀請路徑（短網址導向群組邀請）", async () => {
  const net = fakeNet({ "sdu.sk/Inv7k": { location: "https://line.me/ti/g2/FAKEtestCode000" } });
  const text = "福利群在這 https://sdu.sk/Inv7k";
  const expanded = await expandUrlSafe(text.match(SHORT_URL)[0], { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  assert.equal(expanded.invite, true);
  const out = shortUrlExpandOutcome({ expanded, stillShortener: false });
  assert.equal(out.result, "invite");
  assert.deepEqual(out.extraNames, ["短網址導向群組邀請"]);
  assert.deepEqual(forcedScamNames(out.extraNames), ["短網址導向群組邀請"]);
  // 冒名路徑的 probe 也會展開 sdu.sk
  const probe = await probeInviteShortUrl(text, { shortUrlRe: SHORT_URL, expand: (u) => expandUrlSafe(u, { fetchImpl: net.fetchImpl, resolve: FAKE_IP }) });
  assert.equal(probe.inviteExpanded, true);
  // 通知層：展開成邀請、覆核 SCAM → 有通知理由（只標）
  const reasons = textNotifyReasons({ text, chatId: "fakeChatA", senderId: "fakeUserA", result: { verdict: "SCAM", review: "SCAM", names: ["短網址", ...out.extraNames], score: 3 }, tracker: makeNotifyTracker(), shorteners: SHORTENERS, inviteExpanded: true });
  assert.ok(Array.isArray(reasons));
  assert.equal(reasons.some((n) => /踢/.test(n)), false, "通知理由不含踢人");
  assert.equal(urlKind("https://line.me/ti/g2/FAKEtestCode000"), "群組邀請");
});

test("kickMode notify：guard 只在 perChatKick 時才呼叫 decideChatKick，否則 notice（加 sdu.sk 不改這條）", () => {
  const src = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
  assert.ok(src.includes('const perChatKick = chatKick && policyOf(message.channelId).kickMode === "kick";'));
  assert.ok(src.includes(': chatKick && judged.verdict === "SCAM" && review.verdict === "SCAM" ? "kick" : "notice";'));
  // 以同一判斷式模擬 notify 群：chatKick=false → 一律 notice
  const chatKick = false, perChatKick = false;
  const action = perChatKick ? "unreached" : chatKick ? "kick" : "notice";
  assert.equal(action, "notice");
});

test("踢人門檻不變：decideChatKick 對展開邀請的條件照舊", () => {
  assert.equal(decideChatKick({ score: 6, strongScore: 6, verdict: "UNSURE", review: "SCAM", expandedInvite: true, ordinaryMember: true }), "kick");
  assert.equal(decideChatKick({ score: 3, strongScore: 6, verdict: "SCAM", review: "OK", expandedInvite: false, ordinaryMember: true }), undefined, "只有 sdu.sk 3 分、沒展開成邀請 → 不到門檻");
  assert.equal(decideChatKick({ score: 3, strongScore: 6, verdict: "SCAM", model: "claude-x", review: "SCAM", expandedInvite: false, ordinaryMember: true }), undefined, "3 分不到 strongScore 6");
  assert.equal(decideChatKick({ score: 6, strongScore: 6, verdict: "UNSURE", review: "SCAM", expandedInvite: true, ordinaryMember: false }), undefined, "管理員不走展開邀請踢人");
});

test("上井 warnOnly 仍只通知：sdu.sk 展開成邀請也不在踢人範圍", () => {
  const scope = { excludeChats: [], learnOnly: new Set(), warnOnly: new Set(["fakeWarnChat"]) };
  const r = kickScopeDecision({ chatId: "fakeWarnChat", scope, text: "福利群 https://sdu.sk/Inv7k", inviteExpanded: true, impersonating: "假群主" });
  assert.equal(r.kick, false);
  assert.equal(r.reason, "warn-only");
  const excl = kickScopeDecision({ chatId: "fakeKickChat", scope, excluded: true, text: "https://sdu.sk/Inv7k", inviteExpanded: true, impersonating: "假群主" });
  assert.equal(excl.kick, false, "白名單／真管理員 excluded 不踢");
});

test("大小寫照樣命中：SDU.SK／Sdu.Sk", () => {
  for (const t of ["HTTPS://SDU.SK/AbC9x", "Sdu.Sk/Zz12"]) assert.ok(ruleScore({}, t).names.includes("短網址"), t);
});

test("對抗：sdu.sk 302 到內網／雲端中繼資料位址 → 不展開（undefined）", async () => {
  for (const loc of ["http://127.0.0.1/x", "http://169.254.169.254/latest", "http://10.0.0.5/a"]) {
    const net = fakeNet({ "sdu.sk/Prv1": { location: loc } });
    const expanded = await expandUrlSafe("https://sdu.sk/Prv1", { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
    assert.equal(expanded, undefined, loc);
    assert.equal(net.seen.length, 1, `${loc} 不得真的去抓內網`);
  }
});

test("對抗：sdu.sk 自我轉址迴圈 → 最多 5 跳後放棄，不當 normal", async () => {
  const net = fakeNet({ "sdu.sk/Loop1": { location: "https://sdu.sk/Loop1" } });
  const expanded = await expandUrlSafe("https://sdu.sk/Loop1", { fetchImpl: net.fetchImpl, resolve: FAKE_IP });
  assert.ok(net.seen.length <= 5);
  const out = shortUrlExpandOutcome({ expanded, stillShortener: Boolean(expanded?.url && SHORT_LINK.test(expanded.url)) });
  assert.notEqual(out.result, "normal");
  assert.notEqual(out.result, "invite");
});

test("展開成一般網站：不在踢人類別（即使踢人群）", () => {
  const scope = { excludeChats: [], learnOnly: new Set(), warnOnly: new Set() };
  const r = kickScopeDecision({ chatId: "fakeKickChat", scope, text: "看 https://docs.example.com/guide", inviteExpanded: false, impersonating: "假群主" });
  assert.equal(r.kick, false);
});
