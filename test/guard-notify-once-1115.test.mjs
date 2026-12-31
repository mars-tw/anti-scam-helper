// Grok Bot 11/15 08:30 裁決：同群同人文字類疑似詐騙通知只發第一則。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NOTIFY_ONCE_EXEMPT_KINDS, NotifyOnceState, notifyOnceApplies, notifyOnceWindowMs } from "../guard/notify-once.mjs";

const WIN = 30 * 60_000;
const entry = (o = {}) => ({ chatId: "cDEL1", messageId: "m1", senderId: "pA", senderName: "A", names: [], verdict: "LINK", ...o });

test("NotifyOnceState：第一則放行並登記，同一則再來也放行", () => {
  const s = new NotifyOnceState();
  assert.deepEqual(s.check("cDEL1", "pA", "m1", WIN), { allow: true });
  s.markSent("cDEL1", "pA", "m1");
  assert.equal(s.size(), 1);
  assert.deepEqual(s.check("cDEL1", "pA", "m1", WIN), { allow: true });
});

test("NotifyOnceState：同群同人第二則不放行，並帶第一則 messageId", () => {
  let t = 1000;
  const s = new NotifyOnceState({ now: () => t });
  s.markSent("cDEL1", "pA", "m1");
  const r = s.check("cDEL1", "pA", "m2", WIN);
  assert.equal(r.allow, false);
  assert.equal(r.firstMessageId, "m1");
  assert.equal(r.firstAt, 1000);
});

test("NotifyOnceState：不同人、不同群都放行", () => {
  const s = new NotifyOnceState();
  s.markSent("cDEL1", "pA", "m1");
  assert.equal(s.check("cDEL1", "pB", "m2", WIN).allow, true);
  assert.equal(s.check("cFLAG1", "pA", "m3", WIN).allow, true);
});

test("NotifyOnceState：視窗過期後再放行", () => {
  let t = 0;
  const s = new NotifyOnceState({ now: () => t });
  s.markSent("cDEL1", "pA", "m1");
  t = WIN - 1;
  assert.equal(s.check("cDEL1", "pA", "m2", WIN).allow, false);
  t = WIN;
  assert.equal(s.check("cDEL1", "pA", "m2", WIN).allow, true);
  assert.equal(s.size(), 0);
});

test("NotifyOnceState：markSent 保留第一則；超過上限淘汰最舊", () => {
  let t = 0;
  const s = new NotifyOnceState({ now: () => t, max: 2 });
  s.markSent("cDEL1", "pA", "m1");
  t = 5;
  s.markSent("cDEL1", "pA", "m2");
  assert.equal(s.check("cDEL1", "pA", "m3", WIN).firstMessageId, "m1");
  s.markSent("cDEL1", "pB", "m4");
  s.markSent("cDEL1", "pC", "m5");
  assert.equal(s.size(), 2);
  assert.equal(s.check("cDEL1", "pA", "m9", WIN).allow, true);
  assert.equal(s.check("cDEL1", "pC", "m9", WIN).allow, false);
});

test("notifyOnceApplies：文字類通知都適用", () => {
  for (const kind of ["suspect", "link-score", "link-delete", "done-deleted", "failed", "foreign-invite-link"]) {
    assert.equal(notifyOnceApplies(entry(), kind), true, kind);
  }
  assert.equal(notifyOnceApplies(entry({ names: ["假冒管理員"] }), "suspect"), true);
  assert.equal(notifyOnceApplies(entry({ contentType: "TEXT" }), "suspect"), true);
});

test("notifyOnceApplies：豁免類型、看圖、非文字、缺 senderId 不適用", () => {
  for (const kind of ["qr", "lure-warn", "done-deleted-batch", "dry-run-deleted", "dry-run-removed", "dry-run-x"]) {
    assert.equal(notifyOnceApplies(entry(), kind), false, kind);
  }
  assert.equal(NOTIFY_ONCE_EXEMPT_KINDS.has("qr"), true);
  assert.equal(notifyOnceApplies(entry({ lureKickRule: true }), "suspect"), false);
  assert.equal(notifyOnceApplies(entry({ lureSingleNotice: true }), "suspect"), false);
  assert.equal(notifyOnceApplies(entry({ verdict: "VISION_SCAM" }), "suspect"), false);
  assert.equal(notifyOnceApplies(entry({ names: ["看圖：引流（雙模型）"] }), "suspect"), false);
  for (const ct of ["IMAGE", "VIDEO", "FILE", "AUDIO"]) {
    assert.equal(notifyOnceApplies(entry({ contentType: ct }), "suspect"), false, ct);
    assert.equal(notifyOnceApplies(entry(), "suspect", { contentType: ct }), false, ct);
  }
  assert.equal(notifyOnceApplies(entry({ senderId: undefined }), "suspect"), false);
  assert.equal(notifyOnceApplies(entry({ chatId: undefined }), "suspect"), false);
});

test("notifyOnceWindowMs：設定優先、否則沿用 lureKick、上限 180 分鐘", () => {
  assert.equal(notifyOnceWindowMs({ windowMinutes: 10 }), 600000);
  assert.equal(notifyOnceWindowMs({}, { followupMinutes: 45 }), 2700000);
  assert.equal(notifyOnceWindowMs({}, undefined), 1800000);
  assert.equal(notifyOnceWindowMs(undefined, undefined), 1800000);
  assert.equal(notifyOnceWindowMs({ windowMinutes: 999 }), 10800000);
});

// 模擬 notifyAdmins 的順序：同訊息去重 → 只通知一次判斷 → 送出後登記。刪除另算，不受通知影響。
function makeSim({ deleteCapable }) {
  const state = new NotifyOnceState();
  const log = [];
  let deletes = 0;
  const notify = (e, kind) => {
    const applies = notifyOnceApplies(e, kind);
    if (applies) {
      const once = state.check(e.chatId, e.senderId, e.messageId, WIN);
      if (!once.allow) { log.push({ action: "notify-once-suppressed", kind, messageId: e.messageId, firstMessageId: once.firstMessageId }); return false; }
    }
    if (applies) state.markSent(e.chatId, e.senderId, e.messageId);
    log.push({ action: "notified", kind, messageId: e.messageId });
    return true;
  };
  const handle = (e) => {
    const r = {};
    if (deleteCapable) {
      r.pre = notify(e, "link-delete");
      deletes += 1;
      r.done = notify(e, "done-deleted");
    } else {
      r.pre = notify(e, "suspect");
    }
    return r;
  };
  return { handle, log, deletes: () => deletes };
}

test("模擬：可刪群第一則預告＋完成都發，第二則靜默刪（刪除照常計數）", () => {
  const sim = makeSim({ deleteCapable: true });
  const r1 = sim.handle(entry({ messageId: "m1" }));
  assert.deepEqual(r1, { pre: true, done: true });
  const r2 = sim.handle(entry({ messageId: "m2" }));
  assert.deepEqual(r2, { pre: false, done: false });
  assert.equal(sim.deletes(), 2);
  assert.equal(sim.log.filter((l) => l.action === "notify-once-suppressed").length, 2);
});

test("模擬：只標記群第二則只記錄；別人、別群照發", () => {
  const sim = makeSim({ deleteCapable: false });
  assert.equal(sim.handle(entry({ chatId: "cFLAG1", messageId: "m1" })).pre, true);
  assert.equal(sim.handle(entry({ chatId: "cFLAG1", messageId: "m2" })).pre, false);
  assert.equal(sim.handle(entry({ chatId: "cFLAG1", messageId: "m3", senderId: "pB" })).pre, true);
  assert.equal(sim.handle(entry({ chatId: "cDEL1", messageId: "m4" })).pre, true);
  assert.equal(sim.deletes(), 0);
});

test("模擬：看圖引流（lureSingleNotice）同人兩次都不套用本規則", () => {
  const sim = makeSim({ deleteCapable: false });
  const lure = (id) => entry({ messageId: id, lureSingleNotice: true, verdict: "VISION_SCAM", names: ["看圖：引流（雙模型）"] });
  assert.equal(sim.handle(lure("m1")).pre, true);
  assert.equal(sim.handle(lure("m2")).pre, true);
  assert.equal(sim.log.some((l) => l.action === "notify-once-suppressed"), false);
});

const src = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
function bodyOf(marker) {
  const i = src.indexOf(marker);
  assert.ok(i >= 0, marker);
  const j = src.indexOf("\n}\n", i);
  return src.slice(i, j < 0 ? undefined : j);
}

test("guard.mjs 原始碼：notifyAdmins 串接 notify-once", () => {
  const body = bodyOf("async function notifyAdmins(");
  assert.ok(body.includes("notify-once-suppressed"));
  const iCheck = body.indexOf("notifyOnce.check(");
  const iSet = body.indexOf("lastNotified.set(entry.chatId, now)");
  assert.ok(iCheck > 0 && iSet > 0 && iCheck < iSet);
  const iMark = body.indexOf('if (reply.type === "sent" && applies) notifyOnce.markSent');
  assert.ok(iMark > iCheck);
  assert.ok(body.includes("queueNoticeAfterCooldown") && body.includes("notifyOnce.markSent"));
});

test("guard.mjs 原始碼：lure-kick 流程與記事本不受影響", () => {
  const lure = bodyOf("function handleLureKick");
  assert.ok(lure.includes("lureState.active(chatId, message.senderId)"));
  assert.ok(lure.includes("lureState.markNoticeSent"));
  const note = bodyOf("function notifyNote");
  assert.ok(!note.includes("notifyOnce"));
});
