// 踢人紀錄：kick-no-reply（逾時只記一次、不刪 pending）、kick-late-reply（晚到回覆照原流程處理）。
// shop 與 impersonation 兩條直接送踢人的路徑。全假資料、loopback 假 LINE／LLM，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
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
  const dir = mkdtempSync(join(ROOT, '.kick-timer-1113-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [];
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch();
    req.on('data', () => {});
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: review ? opts.reviewAnswer : opts.answer } }] }));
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
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: [], hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') {
        const reply = { type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: true };
        if (opts.removeReply === 'late') setTimeout(() => sendReply(reply), opts.lateMs ?? 800);
        else if (opts.removeReply !== 'none') sendReply(reply);
      }
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
  });
  const snapshot = () => ({ frames, logs: logsAt(logDir), removes: frames.filter((f) => f.type === 'member:remove') });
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
    config.highRisk9 = { silentKick: false, purgeSender: false, ...(config.highRisk9 ?? {}) }; // 12/10 起 9 分詐騙（含冒名＋邀請）踢後不公告；本檔驗踢人計時與「已移出」照發，關掉。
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
    rmSync(dir, { recursive: true, force: true });
  }
}
const DUAL = { answer: 'SCAM\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'claude-haiku-test' };
const KICK = { kickMode: 'kick', kickReplyTimeoutMs: 300, groupPolicies: { cA: { kickMode: 'kick' } } };
const NOTIFY = { enabled: true, chats: ['cA'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, admins: { cA: [{ name: '王小明', id: 'pAdmin' }] } };
const CASES = [
  ['shop', { ...KICK, scamShop: { enabled: true }, notify: NOTIFY }, msg('s1', { senderId: 'pShop', senderName: '賣家', text: '全新 LV 精品包 1:1 高仿 超低價 只要 599 貨到付款 https://lv-outlet-tw.top/item/1' })],
  ['impersonation', { ...KICK, notify: NOTIFY }, msg('i1', { senderId: 'pImp', senderName: '王小明\u200b', text: '我是群主王小明，請大家加入新群 https://line.me/ti/g2/AbCdEfGhIjKlMnOp?utm_source=invitation' })],
];
for (const [label, config, message] of CASES) {
  test(`${label}：伺服器不回 member:remove → kick-no-reply 一次，之後 frames 不再變`, async () => {
    let at;
    const r = await runGuard({ ...DUAL, removeReply: 'none', config, live: [message], done: (x) => { if (!hasLog(x, 'kick-no-reply')) return false; at ??= x.frames.length; return true; }, settle: 500 });
    const none = r.logs.filter((x) => x.action === 'kick-no-reply');
    assert.equal(none.length, 1);
    assert.equal(r.removes.length, 1);
    assert.equal(none[0].messageId, r.removes[0].messageId);
    assert.equal(none[0].senderId, message.senderId);
    assert.ok(!hasLog(r, 'removed') && !hasLog(r, 'kick-not-sent') && !hasLog(r, 'kick-late-reply'));
    assert.equal(r.frames.length, at);
  });
  test(`${label}：伺服器及時回 member:removed → 有 removed、沒有 kick-no-reply／kick-late-reply`, async () => {
    const r = await runGuard({ ...DUAL, config, live: [message], done: (x) => hasLog(x, 'removed'), settle: 600 });
    assert.equal(r.removes.length, 1);
    assert.ok(hasLog(r, 'removed'));
    assert.ok(!hasLog(r, 'kick-no-reply') && !hasLog(r, 'kick-late-reply'));
  });
  test(`${label}：回覆晚到（逾時後才回）→ kick-no-reply、kick-late-reply、removed 依序都有，done-removed 照發`, async () => {
    const r = await runGuard({ ...DUAL, removeReply: 'late', lateMs: 800, config, live: [message], done: (x) => hasLog(x, 'removed') && x.frames.slice(x.frames.indexOf(x.removes[0]) + 1).some((f) => f.type === 'message:send'), settle: 200 });
    const at = (action) => r.logs.findIndex((x) => x.action === action);
    const late = r.logs.filter((x) => x.action === 'kick-late-reply');
    assert.equal(r.logs.filter((x) => x.action === 'kick-no-reply').length, 1);
    assert.equal(late.length, 1);
    assert.deepEqual([late[0].chatId, late[0].messageId, late[0].senderId, late[0].type], ['cA', r.removes[0].messageId, message.senderId, 'member:removed']);
    assert.ok(at('kick-no-reply') < at('kick-late-reply') && at('kick-late-reply') < at('removed'));
    assert.ok(r.frames.slice(r.frames.indexOf(r.removes[0]) + 1).some((f) => f.type === 'message:send'), 'done-removed 照發');
  });
}
test('原始碼形狀：四條 sendKick 路徑（11/26 加 highRisk9 踢→回報→刪）都用回傳值，沒送出記 kick-not-sent 並刪 pending，送出才 armKickTimer；逾時不刪 pending', () => {
  const src = readFileSync(join(ROOT, 'guard/guard.mjs'), 'utf8');
  const count = (re) => [...src.matchAll(re)].length;
  assert.equal(count(/const result = sendKick\(ws, \{ type: "member:remove"/g), 4);
  assert.equal(count(/sendKick\(ws, \{ type: "member:remove"/g), 4);
  assert.equal(count(/action: "kick-not-sent", reason: result\?\.reason \?\? "enforcement"/g), 4);
  assert.equal(count(/^\s+armKickTimer\(requestId, message/gm), 4);
  assert.ok(src.includes('armKickTimer(requestId, message, replyTo);'));
  assert.ok(!src.includes('if (!pending.delete(requestId)) return;'), '逾時不可刪 pending');
  assert.equal(count(/noteLateKickReply\(frame\.requestId, frame\.type\);/g), 2);
});
