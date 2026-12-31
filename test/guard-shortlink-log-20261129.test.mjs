// 11/29 Grok Bot 准（P2 同分支）：短網址展開日誌留「可重開短網址＋落地頁標題」（遮罩），只加日誌欄位。
// 全部假網址／假 ID。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { logLink, logTitle, htmlTitle, shortLinkLog } from "../guard/link-log.mjs";

const src = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
const FAKE_MID = "u0123456789abcdef0123456789abcdef";
const FAKE_INVITE = "FakeInviteToken0001XYZ";

test("一般短網址保留主機＋路徑（可重開），丟 query／#／帳密", () => {
  assert.equal(logLink("https://reurl.cc/AbC12x"), "reurl.cc/AbC12x");
  assert.equal(logLink("bit.ly/abc12?utm_source=line#x"), "bit.ly/abc12");
  assert.equal(logLink("https://user:pw@pse.is/7xyz"), "pse.is/7xyz");
  assert.equal(logLink("HTTPS://Bit.LY/Q9"), "bit.ly/Q9");
});

test("LINE 邀請／官方帳號網址：邀請碼只留前 4 碼，完整 token 不入日誌", () => {
  for (const [u, want] of [
    [`https://line.me/ti/g2/${FAKE_INVITE}?utm=1`, "line.me/ti/g2/Fake…"],
    ["https://line.me/R/ti/g/abcdefg", "line.me/R/ti/g/abcd…"],
    ["lin.ee/AbCdEf", "lin.ee/AbCd…"],
    ["https://line.me/ti/p/~abcdefgh", "line.me/ti/p/~abc…"],
  ]) {
    const got = logLink(u);
    assert.equal(got, want, u);
    assert.ok(!got.includes(FAKE_INVITE));
  }
  // 非 LINE 主機但路徑是邀請格式也遮
  assert.equal(logLink("https://evil.example.test/ti/g2/ZZZZYYYY"), "evil.example.test/ti/g2/ZZZZ…");
});

test("成員／群 ID 樣式與長 token 一律遮罩（任何主機）", () => {
  const got = logLink(`https://x.example.test/u/${FAKE_MID}/c${"a".repeat(32)}/${"T".repeat(25)}`);
  assert.equal(got, "x.example.test/u/u012…/caaa…/TTTT…");
  assert.ok(!got.includes(FAKE_MID));
});

test("長度上限 120；不是網址回 undefined", () => {
  const got = logLink(`https://a.example.test/${"ab/".repeat(80)}`);
  assert.ok(got.length <= 121);
  assert.ok(got.endsWith("…"));
  for (const bad of [undefined, "", "notaurl", "javascript:alert(1)", 42]) assert.equal(logLink(bad), undefined);
});

test("標題：壓空白、去網址與 ID、最多 60 字、解 HTML 實體", () => {
  assert.equal(htmlTitle(`<html><title>  加入 &amp; 投資   https://a.example.test/x ${FAKE_MID} 群 </title></html>`), "加入 & 投資 群");
  assert.equal(logTitle("A &amp; B"), "A & B");
  assert.equal(logTitle("字".repeat(80)), `${"字".repeat(60)}…`);
  assert.equal(htmlTitle("<html>no title</html>"), undefined);
  assert.equal(logTitle("   "), undefined);
});

test("shortLinkLog：短網址＋落地＋標題；落地邀請碼遮罩；沒有就不放欄位", () => {
  assert.deepEqual(shortLinkLog("https://bit.ly/abc12", { url: "https://example.test/guide?a=1", html: "<title>文件指南</title>" }),
    { link: "bit.ly/abc12", final: "example.test/guide", title: "文件指南" });
  const inv = shortLinkLog("https://reurl.cc/Q1", { url: `https://line.me/ti/g2/${FAKE_INVITE}`, invite: true, html: "<title>LINE</title>" });
  assert.deepEqual(inv, { link: "reurl.cc/Q1", final: "line.me/ti/g2/Fake…", title: "LINE" });
  assert.ok(!JSON.stringify(inv).includes(FAKE_INVITE));
  assert.deepEqual(shortLinkLog("https://bit.ly/x9", undefined), { link: "bit.ly/x9" });
  assert.equal(shortLinkLog(undefined, undefined), undefined);
});

test("guard.mjs：shortLinkLog／logLink／logTitle 只出現在 record(...) 與 out.shortLinks（純日誌，不進判斷）", () => {
  const lines = src.split("\n").filter((l) => /shortLinkLog\(|logLink\(|logTitle\(/.test(l) && !/^import /.test(l));
  assert.ok(lines.length >= 5, `呼叫點太少：${lines.length}`);
  for (const l of lines) {
    const t = l.trim();
    assert.ok(/^(?:if \(probe\.shortUrl\) )?record\(\{ action: "short-url-expanded"/.test(t) || /^if \(shortUrl && !extractOnly\) \{ const l = \{ link: logLink\(url\)/.test(t), `非日誌用途：${t.slice(0, 120)}`);
  }
  // shortLinks 只被寫入 out 與 high-risk9-expanded 日誌，沒有其他讀取
  const uses = src.split("\n").filter((l) => /shortLinks/.test(l)).map((l) => l.trim());
  assert.equal(uses.length, 3, uses.join("\n"));
  assert.ok(uses.some((l) => l.startsWith("const out = {") && l.includes("shortLinks: []")));
  assert.ok(uses.some((l) => l.startsWith("if (shortUrl && !extractOnly)")));
  assert.ok(uses.some((l) => l.startsWith('if (ex.expanded || ex.reads?.length) record({ action: "high-risk9-expanded"') && l.includes("...(ex.shortLinks?.length ? { shortLinks: ex.shortLinks } : {})")));
});

test("guard.mjs：短網址展開的判斷欄位（result／decideText／extraNames）與舊版一致", () => {
  // 舊版 result 運算式原樣保留，只在後面多接 ...shortLinkLog(...)
  assert.match(src, /result: expanded\?\.lineOa \? "line-oa" : outcome\.result, shortLink: shortLinkLog\(shortUrl, expanded\) \}\);/);
  assert.match(src, /\.\.\.\(normalLanding \? \{ dropShortScore: true \} : \{\}\), shortLink: shortLinkLog\(susUrl\.trim\(\), expanded\) \}\);/);
  // 不用 spread（guard-action-relabel 守門：record 物件層 spread 來源要在追蹤清單內）；新欄位固定放在 shortLink 底下
  assert.doesNotMatch(src, /\.\.\.shortLinkLog\(/);
  assert.match(src, /if \(outcome\.rewrite && expanded\?\.url\) decideText = text\.replace\(shortUrl, expanded\.url\);/);
  // 短網址展開的邀請網址仍不寫進日誌原文
  assert.doesNotMatch(src, /record\([^\n]*shortInvites/);
});
