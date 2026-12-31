// 11/13 踢人結果確實記錄（action 不被上游 entry 蓋掉）＋踢人成功後同人同群同一分鐘訊息一併刪除。全假資料、loopback 假 LINE／LLM，不連外網。
// 任務 A（需求 4）起，short-lineoa 判定成立後會先 deleteWarmupBefore 刪同人前 10 分鐘訊息。
// 同分鐘刪除本身的測試（1、2、4、5）以 stockLure.enabled=false 關掉暖場刪除來單獨驗證；暖場開啟下的行為另有 1w、2w、4w、5w。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { sameMinuteNeighbors } from '../guard/kick-cleanup.mjs';
import { hasBandanLure } from '../guard/line-oa-bandan.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-shorturl-lineoa-1112.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.sameminute-kicklog-1113-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [];
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch();
    req.on('data', () => {});
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: review ? (opts.reviewAnswer ?? 'SCAM\n測試覆核') : (opts.answer ?? 'OK\n測試正常') } }] }));
      active--; touch();
    });
  });
  const llm = llmServer(false), review = llmServer(true);
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const sendReply = (frame) => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
  wss.on('connection', (ws) => {
    socket = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()); frames.push(f); touch();
      const id = { requestId: f.requestId };
      const mode = opts.removeReply ?? 'removed';
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: [], hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') {
        if (mode === 'removed') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: true });
        else if (mode === 'error') sendReply({ type: 'error', ...id, code: 'REMOVE_FAILED', message: '測試移除失敗' });
      }
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
  });
  const snapshot = () => ({ frames, logs: logsAt(logDir), deletes: frames.filter((f) => f.type === 'message:delete'), removes: frames.filter((f) => f.type === 'member:remove'), sends: frames.filter((f) => f.type === 'message:send') });
  const until = async (predicate, label = 'guard 完成') => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error(`guard 提早結束 ${child.exitCode}: ${output}`);
      const state = snapshot(); if (predicate(state)) return state;
      await sleep(25);
    }
    throw new Error(`${label}逾時\n${JSON.stringify(snapshot())}\n${output}`);
  };
  const send = (message) => socket.send(JSON.stringify({ type: 'message', message: msg(message.messageId, message) }));
  const flush = async () => {
    const id = `barrier${++barrier}`;
    send(msg(id, { channelId: 'cBarrier', senderId: `pBarrier${barrier}`, text: '分享今天午餐心得' }));
    await until((r) => hasLog(r, 'plain-share-skip', id), '處理佇列');
  };
  try {
    await Promise.all([new Promise((done) => llm.listen(0, '127.0.0.1', done)), new Promise((done) => review.listen(0, '127.0.0.1', done)), wss.address() ? Promise.resolve() : new Promise((done) => wss.once('listening', done))]);
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: opts.modelName ?? 'fake', apiKeyEnv: '', timeoutSeconds: 2 };
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    await flush();
    if (opts.done) await until(opts.done, '非同步處理');
    if (opts.settle) await sleep(opts.settle);
    await until(() => !active && Date.now() - lastActivity >= 120, '通知回讀');
    return { ...snapshot(), output };
  } finally {
    if (child && child.exitCode === null) { const exited = new Promise((done) => child.once('exit', done)); child.kill(); await exited; }
    for (const client of wss.clients) client.terminate();
    await new Promise((done) => wss.close(done));
    llm.closeAllConnections(); review.closeAllConnections();
    await Promise.all([new Promise((done) => llm.close(done)), new Promise((done) => review.close(done))]);
    assert.ok(resolve(dir).startsWith(resolve(ROOT) + (process.platform === 'win32' ? '\\' : '/')));
    rmSync(dir, { recursive: true, force: true });
  }
}
const LOT = (code) => `💥 洗盤結束！主力馬腳露出來了！大世科（8099）、易發（6425）完整分析免費分享在群組記事本中！👉 點擊免費領取名單：url.kr/${code} 我們群裡見`;
const DUAL = { answer: 'SCAM\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'claude-haiku-test' };
// 仿真實事件的 m1（全假）：無連結、無群組邀請、無帶單字眼（不得命中 hasBandanLure），只有「加 LINE 好友」讓規則有分數。
const LEAD = '【海量大數據】小資族群組不收費、不代操，不廢話、不吹票，純免費技術分析，每天均有佈局分享，還有優惠，想了解的朋友歡迎加 LINE 好友';
const SCAM = { senderId: 'pScam', senderName: '詐騙者' };
const base = (extra = {}) => ({ shortUrlLineOa: { kickChats: ['cA'] }, groupPolicies: { cA: { kickMode: 'notify' } }, ...extra });
// 關掉任務 A 的暖場刪除，單獨驗證既有「同一分鐘」刪除。
const noWarm = (extra = {}) => base({ stockLure: { enabled: false }, ...extra });
const flagOn = (dir) => writeFileSync(join(dir, 'no-kick'), '1');
const kickRun = (live, extra = {}) => runGuard({ ...DUAL, config: noWarm(), setup: flagOn, live, ...extra });
// 暖場刪除開啟（預設設定）
const warmRun = (live, extra = {}) => runGuard({ ...DUAL, config: base(), setup: flagOn, live, ...extra });
const pair = (t) => [msg('m1', { ...SCAM, text: LEAD, createdAt: t }), msg('m2', { ...SCAM, text: LOT('FkOa1'), createdAt: t + 6000 })];
const cleaned = (x) => hasLog(x, 'removed', 'm2') && hasLog(x, 'kick-same-minute-deleted', 'm1');
const delIds = (r, id) => r.deletes.filter((f) => f.messageId === id).length;
const warmDeleted = (r, id) => r.logs.filter((x) => x.action === 'warmup-deleted' && x.messageId === id);
test('1 本案樣本：踢 m2、刪 m1 一次；removed／flagged 正確、沒有 notice 帶 messageDeleted', async () => {
  const t = Date.now();
  const r = await kickRun(pair(t), { done: cleaned });
  assert.equal(r.removes.length, 1); assert.equal(r.removes[0].messageId, 'm2');
  assert.equal(delIds(r, 'm1'), 1); assert.equal(delIds(r, 'm2'), 0);
  assert.ok(hasLog(r, 'flagged', 'm2'));
  const removed = r.logs.find((x) => x.action === 'removed' && x.messageId === 'm2'); assert.equal(removed.messageDeleted, true);
  assert.ok(!r.logs.some((x) => x.action === 'notice' && x.messageDeleted !== undefined));
  const same = r.logs.filter((x) => x.action === 'kick-same-minute-deleted');
  assert.equal(same.length, 1); assert.equal(same[0].messageId, 'm1'); assert.equal(same[0].pairedWith, 'm2');
  assert.ok(!hasLog(r, 'warmup-deleted'));
});
test('1w 暖場刪除開啟：m1 由 warmup 刪一次（不重複走同分鐘刪除），m2 仍被踢、removed 正確', async () => {
  const t = Date.now();
  const r = await warmRun(pair(t), { done: (x) => hasLog(x, 'removed', 'm2') && hasLog(x, 'warmup-deleted', 'm1'), settle: 300 });
  assert.equal(r.removes.length, 1); assert.equal(r.removes[0].messageId, 'm2');
  assert.equal(delIds(r, 'm1'), 1); assert.equal(delIds(r, 'm2'), 0);
  const w = warmDeleted(r, 'm1'); assert.equal(w.length, 1);
  assert.equal(w[0].lureMessageId, 'm2'); assert.equal(w[0].tag, 'short-lineoa'); assert.equal(w[0].senderId, 'pScam');
  const sum = r.logs.filter((x) => x.action === 'warmup-summary'); assert.equal(sum.length, 1); assert.equal(sum[0].deleted, 1);
  assert.ok(!hasLog(r, 'kick-same-minute-deleted'));
  assert.equal(r.logs.find((x) => x.action === 'removed' && x.messageId === 'm2').messageDeleted, true);
});
test('2 窗口外（61 秒前）的同人訊息不刪', async () => {
  const t = Date.now();
  const live = [msg('m0', { ...SCAM, text: LEAD, createdAt: t + 6000 - 61000 }), msg('m2', { ...SCAM, text: LOT('FkOa1'), createdAt: t + 6000 })];
  const r = await kickRun(live, { done: (x) => hasLog(x, 'removed', 'm2'), settle: 400 });
  assert.equal(r.removes.length, 1); assert.equal(r.deletes.length, 0); assert.ok(!hasLog(r, 'kick-same-minute-deleted'));
});
test('2w 暖場開啟：61 秒前仍在 10 分鐘暖場窗口內 → 由 warmup 刪（同分鐘刪除不動作）；超過 10 分鐘的不刪', async () => {
  const t = Date.now();
  const live = [
    msg('mOld', { ...SCAM, text: LEAD, createdAt: t + 6000 - 11 * 60_000 }),
    msg('m0', { ...SCAM, text: LEAD, createdAt: t + 6000 - 61000 }),
    msg('m2', { ...SCAM, text: LOT('FkOa1'), createdAt: t + 6000 }),
  ];
  const r = await warmRun(live, { done: (x) => hasLog(x, 'removed', 'm2') && hasLog(x, 'warmup-deleted', 'm0'), settle: 400 });
  assert.equal(r.removes.length, 1);
  assert.equal(delIds(r, 'm0'), 1); assert.equal(delIds(r, 'mOld'), 0); assert.equal(delIds(r, 'm2'), 0);
  assert.equal(warmDeleted(r, 'm0').length, 1); assert.equal(warmDeleted(r, 'mOld').length, 0);
  assert.ok(!hasLog(r, 'kick-same-minute-deleted'));
});
test('2b m1 單獨（m2 出現前）：不含帶單字眼，不刪不踢', async () => {
  assert.equal(hasBandanLure(LEAD), false);
  const r = await kickRun([msg('m1', { ...SCAM, text: LEAD, createdAt: Date.now() })], { done: (x) => x.logs.some((l) => l.messageId === 'm1'), settle: 400 });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
});
test('3 別人同分鐘、同人別群同分鐘的訊息不刪', async () => {
  const t = Date.now();
  const live = [msg('o1', { senderId: 'pOther', senderName: '另一位', text: '分享今天午餐心得', createdAt: t + 1000 }), msg('b1', { ...SCAM, channelId: 'cB', text: '分享今天午餐心得', createdAt: t + 2000 }), msg('m2', { ...SCAM, text: LOT('FkOa1'), createdAt: t + 6000 })];
  const r = await kickRun(live, { done: (x) => hasLog(x, 'removed', 'm2'), settle: 400 });
  assert.equal(r.removes.length, 1); assert.equal(r.deletes.length, 0);
});
test('4 踢人失敗（REMOVE_FAILED）：kickFailed＋failed 標籤正確，不做同分鐘刪除', async () => {
  const t = Date.now();
  const r = await kickRun(pair(t), { removeReply: 'error', done: (x) => hasLog(x, 'kickFailed', 'm2') && hasLog(x, 'failed', 'm2'), settle: 300 });
  assert.equal(r.removes.length, 1); assert.ok(!hasLog(r, 'removed'));
  assert.equal(r.logs.find((x) => x.action === 'kickFailed' && x.messageId === 'm2').code, 'REMOVE_FAILED');
  assert.equal(r.logs.find((x) => x.action === 'failed' && x.messageId === 'm2').code, 'REMOVE_FAILED');
  assert.equal(r.deletes.length, 0); assert.ok(!hasLog(r, 'kick-same-minute-deleted'));
  assert.ok(!r.logs.some((x) => x.action === 'notice' && x.messageDeleted !== undefined));
});
test('4w 暖場開啟、踢人失敗：kickFailed／failed 正確；同分鐘刪除不做，但 m1 已在判定成立時由 warmup 刪一次', async () => {
  const t = Date.now();
  const r = await warmRun(pair(t), { removeReply: 'error', done: (x) => hasLog(x, 'kickFailed', 'm2') && hasLog(x, 'failed', 'm2'), settle: 300 });
  assert.equal(r.removes.length, 1); assert.ok(!hasLog(r, 'removed'));
  assert.equal(r.logs.find((x) => x.action === 'kickFailed' && x.messageId === 'm2').code, 'REMOVE_FAILED');
  assert.equal(r.logs.find((x) => x.action === 'failed' && x.messageId === 'm2').code, 'REMOVE_FAILED');
  assert.equal(r.deletes.filter((f) => f.messageId !== 'm1').length, 0);
  assert.equal(delIds(r, 'm1'), 1); assert.equal(warmDeleted(r, 'm1').length, 1);
  assert.ok(!hasLog(r, 'kick-same-minute-deleted'));
  assert.ok(!r.logs.some((x) => x.action === 'notice' && x.messageDeleted !== undefined));
});
test('5 伺服器不回 member:remove：逾時記 kick-no-reply 一次，不重送、不刪', async () => {
  const t = Date.now();
  const r = await kickRun(pair(t), { removeReply: 'none', config: noWarm({ kickReplyTimeoutMs: 300 }), done: (x) => hasLog(x, 'kick-no-reply', 'm2'), settle: 300 });
  const none = r.logs.filter((x) => x.action === 'kick-no-reply');
  assert.equal(none.length, 1); assert.equal(none[0].chatId, 'cA'); assert.equal(none[0].senderId, 'pScam');
  assert.equal(r.removes.length, 1); assert.ok(!hasLog(r, 'removed')); assert.equal(r.deletes.length, 0);
});
test('5w 暖場開啟、伺服器不回 member:remove：kick-no-reply 一次、不重送；除 warmup 刪的 m1 外不再刪', async () => {
  const t = Date.now();
  const r = await warmRun(pair(t), { removeReply: 'none', config: base({ kickReplyTimeoutMs: 300 }), done: (x) => hasLog(x, 'kick-no-reply', 'm2'), settle: 300 });
  const none = r.logs.filter((x) => x.action === 'kick-no-reply');
  assert.equal(none.length, 1); assert.equal(none[0].chatId, 'cA'); assert.equal(none[0].senderId, 'pScam');
  assert.equal(r.removes.length, 1); assert.ok(!hasLog(r, 'removed'));
  assert.equal(r.deletes.filter((f) => f.messageId !== 'm1').length, 0);
  assert.equal(delIds(r, 'm1'), 1); assert.equal(warmDeleted(r, 'm1').length, 1);
  assert.ok(!hasLog(r, 'kick-same-minute-deleted'));
});
for (const [label, config] of [
  ['warnOnly', { groupPolicies: { cA: { kickMode: 'notify', warnOnly: true } } }],
  ['noDeleteChats', { questionRedact: { noDeleteChats: ['cA'] } }],
  ['excludeChats', { kickScope: { excludeChats: ['cA'] } }],
  ['learnOnly', { groupPolicies: { cA: { kickMode: 'notify', learnOnly: true } } }],
]) test(`6 ${label}：不踢也不做同分鐘刪除`, async () => {
  const r = await runGuard({ ...DUAL, config: base(config), setup: flagOn, live: pair(Date.now()), settle: 500 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0); assert.ok(!hasLog(r, 'kick-same-minute-deleted'));
  assert.ok(!hasLog(r, 'warmup-deleted'));
});
test('7 sameMinuteNeighbors：60000 含、60001 不含；排除錨點、NOTE、unsent、別人、別群', () => {
  const A = { chatId: 'cA', senderId: 'p', messageId: 'a', createdAt: 1_000_000 };
  const m = (messageId, extra = {}) => ({ messageId, channelId: 'cA', senderId: 'p', createdAt: 1_000_000, ...extra });
  const list = [
    m('edgeOld', { createdAt: 940_000 }), m('tooOld', { createdAt: 939_999 }),
    m('edgeNew', { createdAt: 1_060_000 }), m('tooNew', { createdAt: 1_060_001 }),
    m('a'), m('note1', { contentType: 'NOTE' }), m('note:x'), m('unsent', { unsent: true }),
    m('other', { senderId: 'q' }), m('otherChat', { channelId: 'cB' }), m('noTime', { createdAt: undefined }), m('mid', { createdAt: 1_020_000 }),
  ];
  assert.deepEqual(sameMinuteNeighbors(list, A), ['edgeOld', 'mid', 'edgeNew']);
  assert.deepEqual(sameMinuteNeighbors(list, A, { skip: (x) => x.messageId === 'mid' }), ['edgeOld', 'edgeNew']);
  assert.deepEqual(sameMinuteNeighbors(list, A, { windowMs: 10 }), []);
  assert.deepEqual(sameMinuteNeighbors(list, { chatId: 'cA' }), []);
  assert.deepEqual(sameMinuteNeighbors(null, A), []);
});
test('8 對抗：白名單（受保護）發言者的同分鐘訊息不刪也不踢', async () => {
  const r = await runGuard({ ...DUAL, config: base({ whitelist: ['pScam'] }), setup: flagOn, live: pair(Date.now()), settle: 500 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
});
