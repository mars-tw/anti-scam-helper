// Grok Bot 2026-11-29 10:43 批次（全假資料）：冒名暱稱字樣只認管理員／小編（士軒 11/27 12:07）；真實群 ID 移出 git 改由 config 給。
import assert from "node:assert/strict";
import test from "node:test";
import { hasImpersonationStaffNick, IMPERSONATION_TITLE_RE, analyzeName } from "../guard/fakeadmin.mjs";
import { hr9Impersonation } from "../guard/high-risk9.mjs";
import { gateForConfig, noAutoKickEntries, kickNoteFor, HAO_NO_AUTO_KICK } from "../guard/enforcement-gate.mjs";
import { visionEventAllow, EVENT_ALLOW_CHATS } from "../guard/lure-kick.mjs";
import { makeRuleScorer } from "../guard/rules.mjs";
import { HAO_FIXTURE, haoPolicies, ROBIN_FIXTURE } from "./hao-fixture.mjs";

const MOVE = "本群要搬家了，大家統一移到新群 https://line.me/ti/g2/FAKEFAKEFAKE"; // 不放「詐騙太多」：收窄關閉時舊規則會當提醒口氣略過
const ADMINS = ["測試群主甲"];

for (const narrow of [true, false]) {
  test(`冒名暱稱（narrow=${narrow}）：管理員／小編＋搬家文 → 冒名`, () => {
    for (const name of ["群管理員小美", "小編阿花", "管 理 員", "小\u200b編", "管理员-阿明"]) {
      const r = hr9Impersonation({ senderName: name, text: MOVE, names: ADMINS, risk: true, narrow });
      assert.equal(r.hit, true, name);
      assert.equal(r.kind, "staff-nick", name);
    }
  });
  test(`冒名暱稱對抗（narrow=${narrow}）：小幫手／客服／官方／群主／版主／站長／admin＋搬家文 → 不算冒名`, () => {
    for (const name of ["小幫手娜娜", "官方客服", "客服 小美", "官方 娜娜", "群主-阿明", "版主", "站長", "admin Amy", "Support 小美", "小帮手"]) {
      const r = hr9Impersonation({ senderName: name, text: MOVE, names: ADMINS, risk: true, narrow });
      assert.equal(r.hit, false, `${name} ${JSON.stringify(r)}`);
      assert.notEqual(r.kind, "staff-nick", name);
    }
  });
}
test("冒名字樣只有管理員／小編；一般計分用的 staff 訊號（analyzeName）沒動", () => {
  assert.deepEqual(String(IMPERSONATION_TITLE_RE.source).split("|").sort(), ["小編", "小编", "管理员", "管理員"].sort());
  for (const n of ["小幫手", "客服", "官方", "群主"]) {
    assert.equal(hasImpersonationStaffNick(n), false, n);
    assert.ok(analyzeName(n).signals.some((s) => s.type === "staff"), `analyzeName 仍標 staff：${n}`);
  }
  // 一般計分：暱稱加權照舊（rules.mjs STAFF_NICKNAME 未改）
  const score = makeRuleScorer();
  for (const n of ["官方客服", "小幫手娜娜", "群主阿明"]) assert.ok(score({ senderName: n }, "大家好").names.includes("暱稱自稱管理員"), n);
  assert.ok(!score({ senderName: "阿明" }, "大家好").names.includes("暱稱自稱管理員"));
});
test.todo("情資分析 11/28 提案（Grok Bot 未准，未寫進程式）：暱稱寫「新二 群」（中間有空白）時，比對「二群／新群」前先 NFKC＋去空白與零寬字元——可能擴大冒名刪文，待 Grok Bot 決定");

test("群 ID 移出 git：程式內建名單為空，由 config 給；給了之後行為和舊內建名單一樣", () => {
  assert.deepEqual([...HAO_NO_AUTO_KICK], []);
  assert.deepEqual([...EVENT_ALLOW_CHATS], []);
  const quiet = { GUARD_NO_KICK_FILE: "/tmp/absent-no-kick-1129", GUARD_NO_KICK_CHATS_FILE: "/tmp/absent-no-kick-chats-1129" };
  const armed = gateForConfig({ kickMode: "kick", groupPolicies: haoPolicies({ cKick: { kickMode: "kick" } }) }, { env: quiet });
  armed.gate.note({ messageId: "m1", senderId: "pS", senderName: "投資老師" });
  for (const e of HAO_FIXTURE) {
    assert.equal(armed.chatKickMode(e.chatId), "notify");
    assert.equal(armed.gate.check({ type: "member:remove", chatId: e.chatId, messageId: "m1" }).reason, "recorded-kick-note");
    assert.equal(kickNoteFor(e.chatId, haoPolicies()), e.kickNote);
  }
  assert.equal(armed.chatKickMode("cKick"), "kick");
  assert.equal(armed.gate.check({ type: "member:remove", chatId: "cKick", messageId: "m1" }).allow, true);
  // config 原本就寫的 kickNote 優先（線上三群都有長版 kickNote）
  assert.equal(kickNoteFor(HAO_FIXTURE[0].chatId, haoPolicies({ [HAO_FIXTURE[0].chatId]: { kickNote: "線上長版註記" } })), "線上長版註記");
  assert.equal(noAutoKickEntries({}).length, 0);
  // Robin：config 有列才放行
  const reason = "報名完成後按鈕要加入LINE群組";
  assert.equal(visionEventAllow({ chatId: ROBIN_FIXTURE, reason }), false);
  assert.equal(visionEventAllow({ chatId: ROBIN_FIXTURE, reason, extraChats: [ROBIN_FIXTURE] }), true);
});

import { benignUrlPattern, DEFAULT_BENIGN_DOMAINS } from "../guard/rules.mjs";
test("config 預備：benignDomains 加 fordige.com 後才算一般網站（含 www.），仿冒網域仍不算；程式預設清單沒動", () => {
  const re = (list) => new RegExp(benignUrlPattern(list).source, "i");
  assert.equal(DEFAULT_BENIGN_DOMAINS.includes("fordige.com"), false);
  assert.equal(re(DEFAULT_BENIGN_DOMAINS).test("https://www.fordige.com/"), false);
  const withIt = re([...DEFAULT_BENIGN_DOMAINS, "fordige.com"]);
  assert.equal(withIt.test("https://www.fordige.com/"), true);
  assert.equal(withIt.test("https://fordige.com/about"), true);
  assert.equal(withIt.test("https://fordige.com.evil.test/"), false);
  assert.equal(withIt.test("https://fakefordige.com/"), false);
});
