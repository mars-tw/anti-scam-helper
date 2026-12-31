// 維護者 12/14 第三則「如果沒有權限 那就一定要@管理員 +詐騙者」：notice.mjs 的 @ 名單與被退回時的重送順序。
// - pinnedIds（發文的詐騙帳號）不佔「最多 @ 3 位管理員」的名額，不再讓位。
// - tryUnverified：守衛不確定最近講過話的管理員也先帶 @ 試；LINE 服務退回（INVALID_REQUEST，本機擋下）時先縮小名單再試。
// - 引用的原訊息不在了（詐騙者收回）：拿掉 @、保留引用也被退回時，改送不引用的版本。
// 全部假 ID、假暱稱，純函式＋假 send，不連網。
import assert from "node:assert/strict";
import test from "node:test";
import { noticeFrames, sendNotice, MAX_NOTICE_MENTIONS } from "../guard/notice.mjs";

const ERR = (code) => ({ type: "error", code });
const SENT = { type: "sent", messageId: "m-sent" };
const ids = (frame) => (frame.mentions ?? []).map((m) => m.userId);
const labels = (frame) => (frame.mentions ?? []).map((m) => frame.text.slice(m.start, m.end));

// 管理員 @ 在前、最後一行 @ 發文帳號（和 guard.mjs notifyAdmins 組出來的一樣）。
function notice(admins, sender = { id: "p-scam", name: "路人甲" }) {
  let text = "⚠️ 反詐小幫手：「路人甲」的訊息疑似詐騙，請管理員確認。\n請大家不要點陌生連結、不要加對方 LINE、不要匯款。\n";
  const mentions = [];
  for (const a of admins) {
    const tag = `@${a.name}`;
    mentions.push({ userId: a.id, start: text.length, end: text.length + tag.length });
    text += `${tag} `;
  }
  text += "請管理員留意\n";
  const tag = `@${sender.name}`;
  mentions.push({ userId: sender.id, start: text.length, end: text.length + tag.length });
  text += `${tag} 請大家認明這個帳號，改名或收回重貼還是同一人。`;
  return { text, mentions };
}
const A = (n) => ({ id: `p-adm${n}`, name: `管理${n}號` });
// 假 LINE 服務：只准 @ speakers 裡的人（有一個不符合整則 INVALID_REQUEST）；replyGone 時引用一律 INVALID_REQUEST。
function fakeService({ speakers, replyGone = false }) {
  const frames = [];
  const send = async (frame) => {
    frames.push(frame);
    if (frame.replyTo && replyGone) return ERR("INVALID_REQUEST");
    if ((frame.mentions ?? []).some((m) => !speakers.has(m.userId))) return ERR("INVALID_REQUEST");
    return SENT;
  };
  return { frames, send };
}
const BASE = { chatId: "c-test", replyTo: "m-scam", sleep: async () => {}, retryDelayMs: 1, backoffMs: 1 };

test("管理員 4 位＋發文帳號（pinned）：@ 前 3 位管理員＋發文帳號，共 4 個 @，發文帳號不讓位", async () => {
  assert.equal(MAX_NOTICE_MENTIONS, 3, "管理員上限照舊 3 位");
  const n = notice([A(1), A(2), A(3), A(4)]);
  const s = fakeService({ speakers: new Set(["p-adm1", "p-adm2", "p-adm3", "p-adm4", "p-scam"]) });
  const r = await sendNotice(s.send, { ...BASE, ...n, canMention: () => true, pinnedIds: ["p-scam"] });
  assert.equal(s.frames.length, 1);
  assert.deepEqual(ids(s.frames[0]), ["p-adm1", "p-adm2", "p-adm3", "p-scam"]);
  assert.deepEqual(labels(s.frames[0]), ["@管理1號", "@管理2號", "@管理3號", "@路人甲"]);
  assert.ok(!s.frames[0].text.includes("@管理4號"));
  assert.match(s.frames[0].text, /@路人甲 請大家認明這個帳號/);
  assert.equal(r.mentioned, true);
  assert.deepEqual(r.mentionedIds, ["p-adm1", "p-adm2", "p-adm3", "p-scam"]);
});

test("對照：沒有 pinned 時照舊最多 3 個 @，第 4 個（發文帳號）讓位", async () => {
  const n = notice([A(1), A(2), A(3)]);
  const s = fakeService({ speakers: new Set(["p-adm1", "p-adm2", "p-adm3", "p-scam"]) });
  await sendNotice(s.send, { ...BASE, ...n, canMention: () => true });
  assert.deepEqual(ids(s.frames[0]), ["p-adm1", "p-adm2", "p-adm3"]);
});

test("tryUnverified：守衛沒看到講話的管理員也先帶 @；LINE 服務退回 → 只留守衛確認講過話的人＋發文帳號再送（保留引用）", async () => {
  const n = notice([A(1), A(2)]);
  const verified = new Set(["p-adm1", "p-scam"]);
  const s = fakeService({ speakers: new Set(["p-adm1", "p-scam"]) }); // 管理2號 不在 LINE 服務最近 500 則裡
  const r = await sendNotice(s.send, { ...BASE, ...n, canMention: (id) => verified.has(id), tryUnverified: true, pinnedIds: ["p-scam"] });
  assert.deepEqual(s.frames.map(ids), [["p-adm1", "p-adm2", "p-scam"], ["p-adm1", "p-scam"]]);
  assert.ok(s.frames.every((f) => f.replyTo === "m-scam"), "兩次都引用原訊息");
  assert.ok(!s.frames[1].text.includes("@管理2號"), "退回後拿掉的 @ 不留純文字");
  assert.deepEqual(labels(s.frames[1]), ["@管理1號", "@路人甲"]);
  assert.equal(r.answer.type, "sent");
  assert.deepEqual(r.mentionedIds, ["p-adm1", "p-scam"]);
});

test("tryUnverified：LINE 服務其實准（管理員在 500 則內講過，只是守衛重啟後沒看到）→ 第一次就 @ 到", async () => {
  const n = notice([A(1)]);
  const s = fakeService({ speakers: new Set(["p-adm1", "p-scam"]) });
  const r = await sendNotice(s.send, { ...BASE, ...n, canMention: (id) => id === "p-scam", tryUnverified: true, pinnedIds: ["p-scam"] });
  assert.equal(s.frames.length, 1);
  assert.deepEqual(r.mentionedIds, ["p-adm1", "p-scam"]);
});

test("守衛以為講過話、LINE 服務已經不認得（超過 500 則）→ 縮到只 @ 發文帳號再送", async () => {
  const n = notice([A(1)]);
  const s = fakeService({ speakers: new Set(["p-scam"]) });
  const r = await sendNotice(s.send, { ...BASE, ...n, canMention: () => true, pinnedIds: ["p-scam"] });
  assert.deepEqual(s.frames.map(ids), [["p-adm1", "p-scam"], ["p-scam"]]);
  assert.deepEqual(r.mentionedIds, ["p-scam"]);
});

test("所有 @ 都被退回 → 縮小名單都試過後才拿掉全部 @（保留引用），還是送得出去", async () => {
  const n = notice([A(1), A(2)]);
  const s = fakeService({ speakers: new Set() });
  const r = await sendNotice(s.send, { ...BASE, ...n, canMention: (id) => id === "p-adm1" || id === "p-scam", tryUnverified: true, pinnedIds: ["p-scam"] });
  assert.deepEqual(s.frames.map(ids), [["p-adm1", "p-adm2", "p-scam"], ["p-adm1", "p-scam"], ["p-scam"], []]);
  assert.equal(s.frames.at(-1).replyTo, "m-scam");
  assert.doesNotMatch(s.frames.at(-1).text, /@/);
  assert.match(s.frames.at(-1).text, /請大家認明這個帳號/);
  assert.equal(r.answer.type, "sent");
  assert.equal(r.mentioned, false);
  assert.equal("mentionedIds" in r, false);
});

test("詐騙者把原訊息收回（引用失效）→ 拿掉 @、保留引用也被退回後，改送不引用的版本", async () => {
  const n = notice([A(1)]);
  const s = fakeService({ speakers: new Set(["p-adm1", "p-scam"]), replyGone: true });
  const r = await sendNotice(s.send, { ...BASE, ...n, aboutName: "路人甲", canMention: () => true, pinnedIds: ["p-scam"] });
  const last = s.frames.at(-1);
  assert.equal(r.answer.type, "sent");
  assert.equal(last.replyTo, undefined);
  assert.equal(last.mentions, undefined);
  assert.ok(s.frames.slice(0, -1).every((f) => f.replyTo === "m-scam"));
});

test("沒有新選項時：INVALID_REQUEST 後拿掉 @、保留引用；那次又是 INVALID_REQUEST → 再送一次不引用（原本這裡會整則沒發出去）", async () => {
  const n = notice([A(1)]);
  const answers = [ERR("INVALID_REQUEST"), ERR("INVALID_REQUEST"), SENT];
  const frames = [];
  const r = await sendNotice(async (f) => { frames.push(f); return answers[frames.length - 1]; }, { ...BASE, ...n });
  assert.deepEqual(frames.map((f) => [Boolean(f.replyTo), Boolean(f.mentions)]), [[true, true], [true, false], [false, false]]);
  assert.equal(r.answer.type, "sent");
});

test("對照：拿掉 @ 那次是 SEND_FAILED（不是引用問題）→ 照舊不再多送", async () => {
  const n = notice([A(1)]);
  const answers = [ERR("INVALID_REQUEST"), ERR("SEND_FAILED"), SENT];
  const frames = [];
  await sendNotice(async (f) => { frames.push(f); return answers[frames.length - 1]; }, { ...BASE, ...n });
  assert.equal(frames.length, 2);
});

test("SEND_FAILED（不是 @ 被拒）不走縮小名單：照舊先只拿掉引用、保留全部 @", async () => {
  const n = notice([A(1), A(2)]);
  const answers = [ERR("SEND_FAILED"), SENT];
  const frames = [];
  const r = await sendNotice(async (f) => { frames.push(f); return answers[frames.length - 1]; }, { ...BASE, ...n, canMention: (id) => id !== "p-adm2", tryUnverified: true, pinnedIds: ["p-scam"] });
  assert.deepEqual(frames.map(ids), [["p-adm1", "p-adm2", "p-scam"], ["p-adm1", "p-adm2", "p-scam"]]);
  assert.equal(frames[1].replyTo, undefined);
  assert.equal(r.mentioned, true);
});

test("pinnedIds 不在 mentions 裡 → 忽略；noticeFrames 只有用到新選項時才多 narrowed", () => {
  const n = notice([A(1), A(2), A(3), A(4)]);
  const plain = noticeFrames({ chatId: "c-test", ...n, replyTo: "m-scam", canMention: () => true });
  assert.equal("narrowed" in plain, false);
  assert.deepEqual(ids(plain.first), ["p-adm1", "p-adm2", "p-adm3"]);
  const ghost = noticeFrames({ chatId: "c-test", ...n, replyTo: "m-scam", canMention: () => true, pinnedIds: ["p-nobody"] });
  assert.deepEqual(ids(ghost.first), ["p-adm1", "p-adm2", "p-adm3"]);
  const pinned = noticeFrames({ chatId: "c-test", ...n, replyTo: "m-scam", canMention: () => true, pinnedIds: ["p-scam"] });
  assert.deepEqual(ids(pinned.first), ["p-adm1", "p-adm2", "p-adm3", "p-scam"]);
  assert.deepEqual(pinned.narrowed.map(ids), [["p-scam"]]);
});

test("guard.mjs：還沒判定是詐騙的通知（人工審核）、詢問型連結、已移出、測試模式不 @ 發文帳號；冒名類用「@發文帳號」", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
  const skip = /const SENDER_MENTION_SKIP_KINDS = new Set\(\[([^\]]*)\]\)/.exec(source)?.[1] ?? "";
  for (const kind of ["done-removed", "high-risk-99-removed", "dry-run-removed", "dry-run-deleted", "foreign-invite-link", "unrecognized-review"]) assert.ok(skip.includes(`"${kind}"`), kind);
  for (const kind of ["suspect", "qr", "high-risk-99", "failed", "link-delete-failed"]) assert.ok(!skip.includes(`"${kind}"`), kind);
  assert.match(source, /const SENDER_MENTION_NEUTRAL = "@發文帳號";/);
});
