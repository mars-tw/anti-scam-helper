import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { EvexLineProvider } from "../dist/line/provider.js";
import { createWebServer } from "../dist/http/server.js";
import { createMemberPictureLookup } from "../dist/http/memberPicture.js";
import { ApiTokenStore } from "../dist/http/apiToken.js";
import { MediaService } from "../dist/media/service.js";

// 維護者 12/2 20:08「要，改成 @ 誰都能馬上抓到頭貼，改好可以重啟 LINE」。只用假資料：這個檔案完全不會連到 LINE。
const ME = `u${"0".repeat(32)}`;
const SQUARE = `s${"1".repeat(32)}`;
const OTHER_SQUARE = `s${"9".repeat(32)}`;
const SQ_CHAT = `m${"2".repeat(32)}`;
const GROUP = `c${"3".repeat(32)}`;
const PMEM = `p${"4".repeat(32)}`;
const PMEM2 = `p${"5".repeat(32)}`;
const UMEM = `u${"6".repeat(32)}`;
const HASH = "0h" + "a".repeat(30);

function fakeBase(state = {}) {
  const log = [];
  const base = {
    profile: { mid: ME, displayName: "我" },
    poll: { islisten: true },
    on() {},
    talk: {
      async getContactsV2({ mids }) {
        log.push(["getContactsV2", mids.length]);
        if (state.contactError) throw new Error("boom");
        const contacts = {};
        for (const mid of mids) if (state.contacts?.[mid]) contacts[mid] = { contact: { mid, displayName: "某人", ...state.contacts[mid] } };
        return { contacts };
      },
      async getMessageBoxes() { return { messageBoxes: [], hasNext: false }; },
    },
    square: {
      async getSquareChat({ squareChatMid }) { log.push(["getSquareChat"]); return { squareChat: { squareChatMid, squareMid: SQUARE } }; },
      async getSquareMember({ squareMemberMid }) {
        log.push(["getSquareMember"]);
        if (state.memberDelay) await new Promise((r) => setTimeout(r, state.memberDelay));
        if (state.memberError) throw new Error("boom");
        const member = state.members?.[squareMemberMid];
        if (!member) throw new Error("not a member");
        return { squareMember: { squareMemberMid, displayName: "暱稱", role: "MEMBER", ...member } };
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

// ───────────── provider.lookupMemberPicture ─────────────

test("OpenChat 成員：getSquareMember 拿到 profileImageObsHash → avatar-o-…；第二次直接用記住的，不再問 LINE", async () => {
  const { provider, log } = await activeProvider({ members: { [PMEM]: { squareMid: SQUARE, profileImageObsHash: HASH } } });
  assert.deepEqual(await provider.lookupMemberPicture({ channelId: SQ_CHAT, kind: "square" }, PMEM), { pictureId: `avatar-o-${HASH}` });
  assert.equal(log.filter(([n]) => n === "getSquareMember").length, 1);
  assert.deepEqual(await provider.lookupMemberPicture({ channelId: SQ_CHAT, kind: "square" }, PMEM), { pictureId: `avatar-o-${HASH}` });
  assert.equal(log.filter(([n]) => n === "getSquareMember").length, 1, "記住的頭貼不再打 LINE");
});

test("OpenChat：成員屬於別的社群 → undefined（不回別社群的頭貼）；沒頭貼 → {}；LINE 丟錯 → 往外丟", async () => {
  const { provider } = await activeProvider({ members: { [PMEM]: { squareMid: OTHER_SQUARE, profileImageObsHash: HASH }, [PMEM2]: { squareMid: SQUARE, profileImageObsHash: "" } } });
  assert.equal(await provider.lookupMemberPicture({ channelId: SQ_CHAT, kind: "square" }, PMEM), undefined);
  assert.deepEqual(await provider.lookupMemberPicture({ channelId: SQ_CHAT, kind: "square" }, PMEM2), {});
  const failing = await activeProvider({ memberError: true });
  await assert.rejects(failing.provider.lookupMemberPicture({ channelId: SQ_CHAT, kind: "square" }, PMEM));
});

test("格式不對的 id 不會打 LINE：square 收 u…、群組收 p…、亂碼都回 undefined", async () => {
  const { provider, log } = await activeProvider({});
  assert.equal(await provider.lookupMemberPicture({ channelId: SQ_CHAT, kind: "square" }, UMEM), undefined);
  assert.equal(await provider.lookupMemberPicture({ channelId: GROUP, kind: "group" }, PMEM), undefined);
  assert.equal(await provider.lookupMemberPicture({ channelId: GROUP, kind: "group" }, "u../../etc"), undefined);
  assert.deepEqual(log, []);
});

test("群組成員：getContactsV2 一次只問一個 mid，pictureStatus → avatar-p-…；查無 → undefined", async () => {
  const { provider, log } = await activeProvider({ contacts: { [UMEM]: { pictureStatus: HASH } } });
  assert.deepEqual(await provider.lookupMemberPicture({ channelId: GROUP, kind: "group" }, UMEM), { pictureId: `avatar-p-${HASH}` });
  assert.deepEqual(log, [["getContactsV2", 1]]);
  assert.equal(await provider.lookupMemberPicture({ channelId: GROUP, kind: "group" }, `u${"7".repeat(32)}`), undefined);
});

test("未登入 → NOT_AUTHENTICATED", async () => {
  const provider = new EvexLineProvider({ async flush() {}, async get() {}, async set() {} }, "DESKTOPWIN", { onMessage() {}, onRead() {}, onStatus() {}, onError() {}, onReactions() {} });
  await assert.rejects(provider.lookupMemberPicture({ channelId: GROUP, kind: "group" }, UMEM), /NOT_AUTHENTICATED/);
});

// ───────────── createMemberPictureLookup（範圍、登入、逾時） ─────────────

function lookupWith({ chats = [SQ_CHAT, GROUP], state = "ready", answer, delay = 0, timeoutMs } = {}) {
  const calls = [];
  const channels = { [SQ_CHAT]: { channelId: SQ_CHAT, kind: "square" }, [GROUP]: { channelId: GROUP, kind: "group" }, [ME]: { channelId: ME, kind: "user" } };
  const lookup = createMemberPictureLookup({
    config: { api: { chats } },
    login: { state },
    store: { channelOf: (id) => channels[id] },
    provider: {
      async lookupMemberPicture(channel, memberId) {
        calls.push([channel.kind, memberId.slice(0, 1)]);
        if (delay) await new Promise((r) => setTimeout(r, delay));
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  return { lookup, calls };
}

test("lookup：範圍外聊天室、1對1、未登入、格式錯、種類不合 → 不打 provider", async () => {
  const { lookup, calls } = lookupWith({ chats: [SQ_CHAT], answer: { pictureId: "avatar-o-x" } });
  assert.deepEqual(await lookup(GROUP, UMEM), { status: "unknown-chat" });
  assert.deepEqual(await lookup("bad", UMEM), { status: "invalid" });
  assert.deepEqual(await lookup(SQ_CHAT, "p123"), { status: "invalid" });
  assert.deepEqual(await lookup(SQ_CHAT, UMEM), { status: "not-found" });
  assert.deepEqual(calls, []);
  const user = lookupWith({ chats: [ME], answer: {} });
  assert.deepEqual(await user.lookup(ME, UMEM), { status: "unknown-chat" });
  const off = lookupWith({ state: "idle", answer: {} });
  assert.deepEqual(await off.lookup(GROUP, UMEM), { status: "not-ready" });
  assert.deepEqual([...user.calls, ...off.calls], []);
});

test("lookup：找到／沒頭貼／查無／LINE 丟錯／逾時", async () => {
  assert.deepEqual(await lookupWith({ answer: { pictureId: "avatar-o-x" } }).lookup(SQ_CHAT, PMEM), { status: "ok", pictureId: "avatar-o-x" });
  assert.deepEqual(await lookupWith({ answer: {} }).lookup(GROUP, UMEM), { status: "ok" });
  assert.deepEqual(await lookupWith({ answer: undefined }).lookup(GROUP, UMEM), { status: "not-found" });
  assert.deepEqual(await lookupWith({ answer: new Error("x") }).lookup(GROUP, UMEM), { status: "failed" });
  const started = Date.now();
  assert.deepEqual(await lookupWith({ answer: {}, delay: 2000, timeoutMs: 100 }).lookup(GROUP, UMEM), { status: "failed" });
  assert.ok(Date.now() - started < 1500, "逾時要準時回");
});

// ───────────── HTTP POST /api/member/picture ─────────────

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function webEnv(t, { enabled = true, lookup, host = "127.0.0.1" } = {}) {
  const port = await freePort();
  const root = await mkdtemp(join(tmpdir(), "linejs-mp-"));
  await writeFile(join(root, "index.html"), "<!doctype html><title>t</title>");
  const config = {
    server: { host, port },
    api: { enabled, chats: [SQ_CHAT, GROUP], sendsPerMinute: 20 },
    limits: { frameMaxBytes: 1024, textMaxLength: 20, sendsPerSecond: 5, uploadMaxBytes: 2048, uploadVideoMaxBytes: 8192, uploadsPerMinute: 3 },
  };
  const apiTokens = new ApiTokenStore(join(root, "api-token.json"));
  const token = await apiTokens.create();
  const calls = [];
  const fake = lookup ?? (async (chatId, memberId) => { calls.push([chatId.slice(0, 1), memberId.slice(0, 1)]); return { status: "ok", pictureId: "avatar-o-abc" }; });
  const web = createWebServer(config, root, new MediaService(1024, {}), apiTokens, fake);
  await new Promise((resolve) => web.server.listen(port, host, resolve));
  t.after(async () => {
    web.server.closeAllConnections();
    await new Promise((resolve) => web.server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  return { port, token, calls };
}

const ask = (env, body, headers = {}, host = "127.0.0.1") => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return fetch(`http://${host}:${env.port}/api/member/picture`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.token}`, "Content-Type": "application/json", ...headers },
    body: text,
  });
};

test("HTTP：bearer＋無 Origin＋本機 → 200 只回 pictureId", async (t) => {
  const env = await webEnv(t);
  const res = await ask(env, { chatId: SQ_CHAT, memberId: PMEM });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { pictureId: "avatar-o-abc" });
  assert.deepEqual(env.calls, [["m", "p"]]);
});

test("HTTP：沒 token、假 token、帶 Origin、API 關閉 → 403，都不查", async (t) => {
  const env = await webEnv(t);
  for (const headers of [{ Authorization: "" }, { Authorization: `Bearer linejs_${"A".repeat(43)}` }, { Origin: `http://127.0.0.1:${env.port}` }, { Origin: "http://evil.example" }]) {
    assert.equal((await ask(env, { chatId: SQ_CHAT, memberId: PMEM }, headers)).status, 403, JSON.stringify(Object.keys(headers)));
  }
  const off = await webEnv(t, { enabled: false });
  assert.equal((await ask(off, { chatId: SQ_CHAT, memberId: PMEM })).status, 403);
  assert.deepEqual([...env.calls, ...off.calls], []);
});

test("HTTP：非本機連線 → 403（伺服器綁 0.0.0.0、用本機對外網卡位址連）", async (t) => {
  const ip = Object.values(networkInterfaces()).flat().find((nic) => nic && nic.family === "IPv4" && !nic.internal)?.address;
  if (!ip) return t.skip("沒有非迴路 IPv4 網卡");
  const env = await webEnv(t, { host: "0.0.0.0" });
  const res = await ask(env, { chatId: SQ_CHAT, memberId: PMEM }, {}, ip);
  assert.equal(res.status, 403);
  assert.deepEqual(env.calls, []);
});

test("HTTP：壞 JSON、缺欄位、非 JSON、過大 → 400／415／413；GET → 405", async (t) => {
  const env = await webEnv(t);
  assert.equal((await ask(env, "{nope")).status, 400);
  assert.equal((await ask(env, { chatId: SQ_CHAT })).status, 400);
  assert.equal((await ask(env, { chatId: SQ_CHAT, memberId: 5 })).status, 400);
  assert.equal((await ask(env, { chatId: SQ_CHAT, memberId: PMEM }, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await ask(env, { chatId: SQ_CHAT, memberId: PMEM, pad: "x".repeat(2000) })).status, 413);
  assert.equal((await fetch(`http://127.0.0.1:${env.port}/api/member/picture?chatId=${SQ_CHAT}`, { headers: { Authorization: `Bearer ${env.token}` } })).status !== 200, true);
  assert.deepEqual(env.calls, []);
});

test("HTTP：限流每分鐘 20 次，第 21 次 429", async (t) => {
  const env = await webEnv(t);
  for (let i = 0; i < 20; i += 1) assert.equal((await ask(env, { chatId: SQ_CHAT, memberId: PMEM })).status, 200);
  const res = await ask(env, { chatId: SQ_CHAT, memberId: PMEM });
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { code: "RATE_LIMITED" });
  assert.equal(env.calls.length, 20);
});

test("HTTP：各種結果的狀態碼與 code（guard 依此分辨「端點不在」與「查無此人」）", async (t) => {
  const cases = [
    [{ status: "ok" }, 200, {}],
    [{ status: "not-found" }, 404, { code: "MEMBER_NOT_FOUND" }],
    [{ status: "unknown-chat" }, 403, { code: "UNKNOWN_CHAT" }],
    [{ status: "invalid" }, 400, { code: "INVALID_REQUEST" }],
    [{ status: "not-ready" }, 503, { code: "NOT_READY" }],
    [{ status: "failed" }, 502, { code: "LOOKUP_FAILED" }],
  ];
  for (const [result, status, body] of cases) {
    const env = await webEnv(t, { lookup: async () => result });
    const res = await ask(env, { chatId: GROUP, memberId: UMEM });
    assert.equal(res.status, status, result.status);
    assert.deepEqual(await res.json(), body);
  }
});

test("HTTP：沒接 lookup（舊呼叫方式）→ 503 NOT_READY，不丟例外", async (t) => {
  const port = await freePort();
  const root = await mkdtemp(join(tmpdir(), "linejs-mp-"));
  const apiTokens = new ApiTokenStore(join(root, "api-token.json"));
  const token = await apiTokens.create();
  const web = createWebServer({ server: { host: "127.0.0.1", port }, api: { enabled: true, chats: [GROUP] }, limits: { uploadMaxBytes: 1, uploadVideoMaxBytes: 1, uploadsPerMinute: 1 } }, root, new MediaService(1024, {}), apiTokens);
  await new Promise((resolve) => web.server.listen(port, "127.0.0.1", resolve));
  t.after(async () => { web.server.closeAllConnections(); await new Promise((r) => web.server.close(r)); await rm(root, { recursive: true, force: true }); });
  const res = await ask({ port, token }, { chatId: GROUP, memberId: UMEM });
  assert.equal(res.status, 503);
});
