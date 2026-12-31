import { test } from "node:test";
import assert from "node:assert/strict";
import { botCampChats, allowSummaryChats, summarySendAllowed, maySendToChat, commandFeatures, blockedForLearnOnly } from "../guard/policy.mjs";
import { imageGenConfig } from "../guard/image-gen.mjs";

const RULING = "士軒 2026-11-28 15:36 原話「全開整理與生圖」";

/** 線上守衛所管 16 群（假 ID；真實群 ID 不放 git——Grok Bot 11/29 10:43）（與 2026-11-28 的 imageGen.chats／chat.chats／groupPolicies／notify.chats 聯集一致）。 */
const MANAGED = {
  "mtestgroup01000000000000000000000": { name: "範例礦工群（主群）", inChat: true },
  "mtestgroup02000000000000000000000": { name: "範例礦工群 新手區", inChat: true },
  "mtestgroup03000000000000000000000": { name: "範例礦工群3群", inChat: true },
  "mtestgroup04000000000000000000000": { name: "Codex 交流討論區", inChat: true },
  "mtestgroup05000000000000000000000": { name: "Grok 交流討論區", inChat: true },
  "mtestgroup06000000000000000000000": { name: "AI Agent 交流群", inChat: true },
  "mtestgroup07000000000000000000000": { name: "範例交易群", inChat: true },
  "mtestgroup08000000000000000000000": { name: "範例交易群／第二群", inChat: true },
  "mtestgroup09000000000000000000000": { name: "Robin AI 週報", inChat: true },
  "mtestgroup10000000000000000000000": { name: "SAMPLE_COMMUNITY", inChat: true },
  "mtestgroup11000000000000000000000": { name: "Gemini 交流討論區", inChat: true },
  "mtestgroup12000000000000000000000": { name: "上井生魚片", inChat: false, warnOnly: true, allowSummary: true },
  "mtestgroup13000000000000000000000": { name: "福利社交流群", inChat: false, learnOnly: true, allowSummary: true },
  "mtestgroup14000000000000000000000": { name: "AI 程式交流討論區", inChat: false, learnOnly: true, allowSummary: true },
  "mtestgroup15000000000000000000000": { name: "範例課程社群", inChat: false, learnOnly: true, allowSummary: true },
  "mtestgroup16000000000000000000000": { name: "機器人訓練群", inChat: false, learnOnly: true, allowSummary: true, allowReply: true },
};

function policiesFromManaged() {
  const gp = {};
  for (const [id, p] of Object.entries(MANAGED)) {
    const row = { note: RULING };
    if (p.learnOnly) row.learnOnly = true;
    if (p.allowSummary) row.allowSummary = true;
    if (p.allowReply) row.allowReply = true;
    if (p.warnOnly) row.warnOnly = true;
    gp[id] = row;
  }
  return gp;
}

function imageGenFromManaged() {
  return { enabled: true, chats: Object.keys(MANAGED), dailyLimitPerChat: 0 };
}

test("allowSummaryChats：只看 allowSummary，不因沒有 learnOnly 而忽略（上井）", () => {
  const set = allowSummaryChats({
    learn: { learnOnly: true, allowSummary: true },
    warn: { warnOnly: true, allowSummary: true },
    plain: { note: "x" },
    replyOnly: { allowReply: true },
  });
  assert.deepEqual([...set].sort(), ["learn", "warn"]);
});

test("botCampChats 行為不變：沒有 learnOnly 的 allowSummary 不進 botCamp；沒開整理的只學習群仍不進", () => {
  const camp = botCampChats({
    g1: { learnOnly: true, allowReply: true, allowSummary: true },
    g2: { learnOnly: true },
    g3: { allowReply: true },
    上井: { warnOnly: true, allowSummary: true },
    福利社: { learnOnly: true, allowSummary: true },
  });
  assert.deepEqual([...camp.keys()].sort(), ["g1", "福利社"]);
  assert.equal(camp.get("g1").reply, true);
  assert.equal(camp.get("g1").summary, true);
  assert.equal(camp.get("福利社").reply, false);
  assert.equal(camp.get("福利社").summary, true);
  assert.equal(camp.has("上井"), false);
});

test("summarySendAllowed／maySendToChat：只學習須 allowSummary；上井靠 allowSummary 可送整理，不必進 chat.chats 或 botCamp", () => {
  const gp = {
    camp: { learnOnly: true, allowSummary: true },
    silent: { learnOnly: true },
    上井: { warnOnly: true, allowSummary: true },
  };
  const botCamp = botCampChats(gp);
  const learnOnly = new Set(["camp", "silent"]);
  const allowSummary = allowSummaryChats(gp);
  const chatChats = ["normal"];
  const opts = { botCamp, learnOnly, chatChats, allowSummary };
  assert.equal(summarySendAllowed("camp", opts), true);
  assert.equal(summarySendAllowed("silent", opts), false);
  assert.equal(summarySendAllowed("上井", opts), true);
  assert.equal(summarySendAllowed("normal", opts), true);
  assert.equal(summarySendAllowed("unknown", opts), false);
  assert.equal(maySendToChat("camp", opts), true);
  assert.equal(maySendToChat("silent", opts), false);
  assert.equal(maySendToChat("上井", opts), true);
  assert.equal(maySendToChat("normal", opts), true);
  assert.equal(maySendToChat("unknown", opts), false);
});

test("只學習＋只開整理：攔截器放行送訊，仍擋踢人與刪文", () => {
  const camp = botCampChats({ lo: { learnOnly: true, allowSummary: true } });
  const chats = new Set(["lo"]);
  assert.equal(blockedForLearnOnly({ type: "message:send", chatId: "lo" }, chats, { sendChats: camp }), false);
  assert.equal(blockedForLearnOnly({ type: "member:remove", chatId: "lo" }, chats, { sendChats: camp }), true);
  assert.equal(blockedForLearnOnly({ type: "message:delete", chatId: "lo" }, chats, { sendChats: camp }), true);
});

test("士軒 2026-11-28 15:36 全開整理與生圖：所管 16 群 commandFeatures 的 summary 與 imageGen 皆為 true", () => {
  const groupPolicies = policiesFromManaged();
  const chatChats = Object.entries(MANAGED).filter(([, p]) => p.inChat).map(([id]) => id);
  const imageGen = imageGenFromManaged();
  const camp = botCampChats(groupPolicies);
  assert.equal(Object.keys(MANAGED).length, 16);
  for (const [id, p] of Object.entries(MANAGED)) {
    const feat = commandFeatures(id, { groupPolicies, chatChats, imageGen });
    assert.equal(feat.summary, true, `${p.name} (${id}) summary`);
    assert.equal(feat.imageGen, true, `${p.name} (${id}) imageGen`);
    if (p.learnOnly) {
      assert.equal(camp.get(id)?.summary, true, `${p.name} 應在 botCamp 且 summary`);
      assert.equal(camp.get(id)?.reply, p.allowReply === true);
    } else {
      assert.equal(camp.has(id), false, `${p.name} 不應進 botCamp（避免改冷卻／只送主整理）`);
    }
  }
  const cfg = imageGenConfig(imageGen);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.dailyLimitPerChat, 0);
  assert.equal(cfg.cooldownSeconds, 60);
  assert.deepEqual(cfg.prefixes, ["/畫", "/生圖", "生圖", "/製圖", "製圖", "/產圖", "產圖"]);
});

test("未開 allowSummary 的只學習群：整理與生圖仍關（預設行為不變）", () => {
  const feat = commandFeatures("x", {
    groupPolicies: { x: { learnOnly: true, note: "不跑 /ai整理" } },
    chatChats: ["other"],
    imageGen: { enabled: true, chats: ["other"] },
  });
  assert.deepEqual(feat, { summary: false, imageGen: false });
});

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

test("若本機有 guard.config.json：所管 16 群整理與生圖皆開，且含 15:36 裁示原文", () => {
  const path = join(dirname(fileURLToPath(import.meta.url)), "..", "guard", "guard.config.json");
  let raw;
  try { raw = readFileSync(path, "utf8"); } catch { return; }
  const cfg = JSON.parse(raw);
  const ids = [...new Set([
    ...(cfg.imageGen?.chats ?? []),
    ...(cfg.chat?.chats ?? []),
    ...Object.keys(cfg.groupPolicies ?? {}),
    ...(cfg.notify?.chats ?? []),
  ])];
  assert.equal(ids.length, 16);
  for (const id of ids) {
    const feat = commandFeatures(id, { groupPolicies: cfg.groupPolicies, chatChats: cfg.chat?.chats, imageGen: cfg.imageGen });
    assert.equal(feat.summary, true, id);
    assert.equal(feat.imageGen, true, id);
  }
  const blob = JSON.stringify(cfg);
  assert.equal(blob.includes(RULING), true);
  // 冷卻與次數限制保持原值
  assert.equal(cfg.aiSummary?.enabled, true);
  assert.equal(cfg.aiSummary?.cooldownMinutes, 10);
  assert.equal(cfg.imageGen?.enabled, true);
  assert.equal(cfg.imageGen?.dailyLimitPerChat, 0);
  // 只學習群仍 learnOnly；上井仍 warnOnly；不開 allowReply（訓練群除外）——群 ID 從本機 config 讀，不寫死在 git。
  const gp = cfg.groupPolicies ?? {};
  const lo = Object.keys(gp).filter((id) => gp[id].learnOnly === true);
  assert.equal(lo.length, 4);
  const replyLo = lo.filter((id) => gp[id].allowReply === true);
  assert.equal(replyLo.length, 1);
  assert.match(String(gp[replyLo[0]].learnExtLabel ?? gp[replyLo[0]].note ?? ""), /機器人/);
  for (const id of lo.filter((id) => !replyLo.includes(id))) assert.notEqual(gp[id].allowReply, true);
  const warn = Object.keys(gp).filter((id) => gp[id].warnOnly === true);
  assert.equal(warn.length, 1);
  assert.match(String(gp[warn[0]].warnOnlyNote ?? ""), /上井/);
});
