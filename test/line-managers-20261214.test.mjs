import test from "node:test";
import assert from "node:assert/strict";
import { EvexLineProvider } from "../dist/line/provider.js";
import { orderManagers, readManagers } from "../dist/line/members.js";

// 維護者 12/14「@的前幾位都會是管理員 有皇冠標誌的」：LINE 社群的群主（ADMIN）與共同管理員（CO_ADMIN）名單。
// 只用假資料：這個檔案完全不會連到 LINE。
const ME = `u${"0".repeat(32)}`;
const SQUARE = `s${"1".repeat(32)}`;
const SQ_CHAT = `m${"2".repeat(32)}`;
const SQ_CHAT2 = `m${"3".repeat(32)}`;
const OWNER = `p${"a".repeat(32)}`;
const CO1 = `p${"b".repeat(32)}`;
const CO2 = `p${"c".repeat(32)}`;
const MEMBER = `p${"d".repeat(32)}`;

function fakeBase(state = {}) {
  const log = [];
  const base = {
    profile: { mid: ME, displayName: "我" },
    poll: { islisten: true },
    on() {},
    talk: { async getMessageBoxes() { return { messageBoxes: [], hasNext: false }; } },
    square: {
      async getSquareChat({ squareChatMid }) { log.push(["getSquareChat", squareChatMid]); return { squareChat: { squareChatMid, squareMid: SQUARE } }; },
      async searchSquareMembers(arg) {
        log.push(["search", arg.request]);
        if (state.delay) await new Promise((done) => setTimeout(done, state.delay));
        if (state.error) { const error = state.error; if (state.errorOnce) state.error = undefined; throw error; }
        return state.pages?.[arg.request.continuationToken ?? ""] ?? { members: [] };
      },
    },
    timeline: {},
    relation: {},
    e2ee: { async decryptE2EEMessage(raw) { return raw; } },
  };
  return { base, log };
}

async function activeProvider(state) {
  const { base, log } = fakeBase(state);
  const storage = { async flush() {}, async get() {}, async set() {} };
  const provider = new EvexLineProvider(storage, "DESKTOPWIN", { onMessage() {}, onRead() {}, onStatus() {}, onError() {}, onReactions() {} });
  provider.listen = () => {};
  provider.base = base;
  await provider.activate(base);
  log.length = 0;
  return { provider, log };
}

const searches = (log) => log.filter(([name]) => name === "search");

test("readManagers：只留群主／共同管理員、還在社群裡、p 開頭的 id，各一次；名字截 100 字", () => {
  const long = "長".repeat(150);
  const out = readManagers([
    { squareMemberMid: CO1, displayName: "副管一", role: "CO_ADMIN", membershipState: "JOINED" },
    { squareMemberMid: OWNER, displayName: "群主", role: 1, membershipState: 2 },
    { squareMemberMid: MEMBER, displayName: "一般成員", role: "MEMBER", membershipState: "JOINED" },
    { squareMemberMid: CO2, displayName: "已離開", role: "CO_ADMIN", membershipState: "LEFT" },
    { squareMemberMid: `u${"e".repeat(32)}`, displayName: "怪 id", role: "ADMIN" },
    { squareMemberMid: "p../../x", displayName: "怪 id", role: "ADMIN" },
    { squareMemberMid: CO1, displayName: "重複", role: 2 },
    { squareMemberMid: CO2, displayName: long, role: 2 },
    null,
  ]);
  assert.deepEqual(out, [
    { userId: CO1, name: "副管一", role: "coAdmin" },
    { userId: OWNER, name: "群主", role: "admin" },
    { userId: CO2, name: "長".repeat(100), role: "coAdmin" },
  ]);
  assert.deepEqual(readManagers(undefined), []);
  assert.deepEqual(readManagers("x"), []);
});

test("orderManagers：群主排第一，共同管理員照 LINE 的順序，最多 max 位", () => {
  const list = [{ userId: CO1, name: "1", role: "coAdmin" }, { userId: OWNER, name: "主", role: "admin" }, { userId: CO2, name: "2", role: "coAdmin" }];
  assert.deepEqual(orderManagers(list, 10).map((m) => m.userId), [OWNER, CO1, CO2]);
  assert.deepEqual(orderManagers(list, 2).map((m) => m.userId), [OWNER, CO1]);
  assert.deepEqual(orderManagers(list, 0), []);
});

test("chatManagers：用社群 id 依角色查（JOINED＋ADMIN／CO_ADMIN），翻第二頁，群主排第一", async () => {
  const { provider, log } = await activeProvider({ pages: {
    "": { members: [{ squareMemberMid: CO1, displayName: "副管一", role: "CO_ADMIN" }], continuationToken: "next" },
    next: { members: [{ squareMemberMid: OWNER, displayName: "群主", role: "ADMIN" }, { squareMemberMid: CO1, displayName: "副管一", role: "CO_ADMIN" }] },
  } });
  const managers = await provider.chatManagers(SQ_CHAT);
  assert.deepEqual(managers, [{ userId: OWNER, name: "群主", role: "admin" }, { userId: CO1, name: "副管一", role: "coAdmin" }]);
  const asked = searches(log).map(([, request]) => request);
  assert.equal(asked.length, 2);
  assert.deepEqual(asked[0], { squareMid: SQUARE, searchOption: { membershipState: "JOINED", memberRoles: ["ADMIN", "CO_ADMIN"] }, limit: 100 });
  assert.equal(asked[1].continuationToken, "next");
});

test("chatManagers：同一個社群 30 分鐘內只問 LINE 一次（同社群另一個子群也一樣），同時問也只打一次", async () => {
  const { provider, log } = await activeProvider({ delay: 20, pages: { "": { members: [{ squareMemberMid: OWNER, displayName: "群主", role: "ADMIN" }] } } });
  const [a, b] = await Promise.all([provider.chatManagers(SQ_CHAT), provider.chatManagers(SQ_CHAT)]);
  assert.deepEqual(a, b);
  assert.equal(searches(log).length, 1, "同時問只打一次");
  await provider.chatManagers(SQ_CHAT);
  await provider.chatManagers(SQ_CHAT2);
  assert.equal(searches(log).length, 1, "快取期間不再問；同社群的子群共用名單");
});

test("chatManagers：LINE 出錯往外丟、不記住；下次再問一次。沒登入 → NOT_READY", async () => {
  const { provider, log } = await activeProvider({ error: new Error("DOWN"), errorOnce: true, pages: { "": { members: [{ squareMemberMid: OWNER, displayName: "群主", role: "ADMIN" }] } } });
  await assert.rejects(provider.chatManagers(SQ_CHAT), /DOWN/);
  assert.deepEqual((await provider.chatManagers(SQ_CHAT)).map((m) => m.userId), [OWNER]);
  assert.equal(searches(log).length, 2);
  const idle = new EvexLineProvider({ async flush() {}, async get() {}, async set() {} }, "DESKTOPWIN", { onMessage() {}, onRead() {}, onStatus() {}, onError() {}, onReactions() {} });
  await assert.rejects(idle.chatManagers(SQ_CHAT), /NOT_READY/);
});
