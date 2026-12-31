// 11/13 short-lineoa 踢人窄例外（kickChats 內不受 GUARD_NO_KICK 全域檔與 kickMode notify 阻擋）。全假資料、loopback 假 LINE／LLM，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { tmpdir } from 'node:os';
import { gateForConfig, makeEnforcementGate } from '../guard/enforcement-gate.mjs';
import { TAO_FIXTURE as TAO_NO_AUTO_KICK, taoPolicies } from './tao-fixture.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-shorturl-lineoa-1112.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const noKick = (r) => assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
const noActions = (r) => { assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 0, JSON.stringify(r.sends)); };
const chatSends = (r) => r.sends.filter((f) => f.chatId === 'cA');
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.shorturl-lineoa-kick-1113-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [], timers = new Set();
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: review ? (opts.reviewAnswer ?? 'SCAM\n測試覆核') : (opts.answer ?? 'OK\n測試正常') } }] }));
      active--; touch();
    });
  });
  const llm = llmServer(false), review = llmServer(true);
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const sendReply = (frame, delay = 0) => {
    const send = () => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
    if (!delay) send();
    else { const timer = setTimeout(() => { timers.delete(timer); send(); }, delay); timers.add(timer); }
  };
  wss.on('connection', (ws) => {
    socket = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()); frames.push(f); touch();
      const id = { requestId: f.requestId };
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: [], hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cBarrier', ...(opts.extraChannels ?? [])].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
    const cfgText = JSON.stringify(config); const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, cfgText);
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    await flush();
    if (opts.done) await until(opts.done, '非同步處理');
    await until(() => !active && !timers.size && Date.now() - lastActivity >= 120, '通知回讀');
    return { ...snapshot(), output, configBefore: cfgText, configAfter: readFileSync(cfgPath, 'utf8') };
  } finally {
    for (const timer of timers) clearTimeout(timer);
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
const expanded = (r) => hasLog(r, 'short-url-expanded', 'lot');
const run = (opts = {}, text = LOT('FkOa1'), fields = {}) => runGuard({ ...DUAL, done: expanded, ...opts, live: [msg('lot', { text, ...fields })] });
const notifyCfg = (extra = {}) => ({ enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, ...extra });
const base = (extra = {}) => ({ shortUrlLineOa: { kickChats: ['cA'] }, groupPolicies: { cA: { kickMode: 'notify' } }, ...extra });
const flagOn = (dir) => writeFileSync(join(dir, 'no-kick'), '1');
const delDone = (r) => r.deletes.length >= 1 && hasLog(r, 'short-lineoa-deleted', 'lot');
const deleteAndMark = (r) => { assert.equal(r.deletes.length, 1); noKick(r); assert.ok(chatSends(r).length >= 1); };
const kickedOnce = (r) => { assert.equal(r.removes.length, 1); assert.equal(r.removes[0].messageId, 'lot'); assert.equal(r.removes[0].deleteMessage, true); };
const INVITE = '本群要解散了，請加入新群 https://line.me/ti/g2/FAKEINVITECODE';
const TAO = TAO_NO_AUTO_KICK[0].chatId;
const both = () => ({ ...DUAL, config: base(), setup: flagOn, done: (x) => x.removes.length >= 1 && x.logs.some((l) => l.messageId === 'inv'), live: [msg('lot', { text: LOT('FkOa1') }), msg('inv', { text: INVITE, senderId: 'pOther', senderName: '另一位成員' })] });
test('A1 kickChats 含 cA、GUARD_NO_KICK 全域檔＋全域與 cA kickMode notify：踢一次，有例外紀錄', async () => {
  const r = await run({ config: base(), setup: flagOn, done: (x) => x.removes.length >= 1 });
  kickedOnce(r);
  const ex = r.logs.filter((x) => x.action === 'short-lineoa-kick-exception');
  assert.equal(ex.length, 1); assert.deepEqual(ex[0].bypassed, ['no-kick-global', 'kickMode-notify']);
  assert.equal(ex[0].chatId, 'cA'); assert.equal(ex[0].messageId, 'lot'); assert.equal(ex[0].senderId, 'pRegular');
  assert.ok(!JSON.stringify(ex[0]).includes('洗盤'));
});
test('A2 cA 另有 kickNote 標籤（不在 Tao 名單）：仍踢', async () => {
  const r = await run({ config: base({ groupPolicies: { cA: { kickMode: 'notify', kickNote: '測試用備註標籤' } } }), setup: flagOn, done: (x) => x.removes.length >= 1 });
  kickedOnce(r); assert.ok(hasLog(r, 'short-lineoa-kick-exception', 'lot'));
});
test('B 不在 kickChats 的 cB：刪文＋標注，不踢', async () => {
  const r = await run({ config: base({ groupPolicies: { cA: { kickMode: 'notify' }, cB: { kickMode: 'notify' } } }), setup: flagOn, done: delDone }, LOT('FkOa1'), { channelId: 'cB' });
  assert.equal(r.deletes.length, 1); noKick(r); assert.ok(r.sends.length >= 1); assert.ok(!hasLog(r, 'short-lineoa-kick-exception'));
});
test('C 其他規則在 GUARD_NO_KICK 下仍不踢；例外踢完後授權不外溢', async () => {
  const r = await runGuard(both());
  kickedOnce(r); assert.ok(!r.removes.some((f) => f.messageId === 'inv'));
});
test('C2 同群只有換群邀請直貼：GUARD_NO_KICK 下不踢', async () => {
  const r = await runGuard({ ...DUAL, config: base(), setup: flagOn, done: (x) => x.logs.some((l) => l.messageId === 'inv'), live: [msg('inv', { text: INVITE })] });
  noKick(r);
});
test('D kill switch：不踢不刪不標', async () => {
  noActions(await run({ config: base({ enforcement: { killSwitch: true } }), setup: flagOn }));
});
test('E learnOnly cA：不踢不刪不標', async () => {
  noActions(await run({ config: base({ groupPolicies: { cA: { kickMode: 'notify', learnOnly: true } } }), setup: flagOn, done: () => true }));
});
test('F excludeChats 含 cA：不踢不刪不標', async () => {
  noActions(await run({ config: base({ kickScope: { excludeChats: ['cA'] } }), setup: flagOn }));
});
for (const [label, config, fields] of [
  ['白名單', { whitelist: ['pRegular'] }, {}],
  ['protectedIds', { protectedIds: [{ note: '測試保護成員', ids: ['pRegular'] }] }, {}],
  ['senderRole 管理員', {}, { senderRole: 'admin' }],
  ['notify.admins 管理員', { notify: notifyCfg({ admins: { cA: [{ id: 'pRegular', name: '管理員' }] } }) }, {}],
]) test(`G ${label}：不刪不踢不標`, async () => {
  noActions(await run({ config: base(config), setup: flagOn, done: () => true }, LOT('FkOa1'), fields));
});
test('H warnOnly cA：不踢不刪，只標一次', async () => {
  const r = await run({ config: base({ groupPolicies: { cA: { kickMode: 'notify', warnOnly: true } } }), setup: flagOn, done: (x) => chatSends(x).length >= 1 });
  assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 1);
});
test('I GUARD_NO_KICK_CHATS 含 cA：不踢，退回刪文＋標注', async () => {
  const r = await run({ config: base(), setup: (dir) => { flagOn(dir); writeFileSync(join(dir, 'no-kick-chats'), 'cA\n'); }, done: delDone });
  deleteAndMark(r); assert.ok(r.logs.some((x) => x.action === 'short-lineoa-kick-blocked' && x.reason === 'no-kick-chats'));
});
test('J Tao 群放進 kickChats：照擋，退回刪文＋標注', async () => {
  const r = await run({ extraChannels: [TAO], config: { shortUrlLineOa: { kickChats: [TAO] }, groupPolicies: taoPolicies({ [TAO]: { kickMode: 'notify' } }), notify: notifyCfg({ chats: ['cA', 'cB', TAO] }) }, setup: flagOn, done: delDone }, LOT('FkOa1'), { channelId: TAO });
  assert.equal(r.deletes.length, 1); noKick(r);
  assert.ok(r.logs.some((x) => x.action === 'short-lineoa-kick-blocked' && x.reason === 'recorded-kick-note'));
});
test('K 詢問型雙 SCAM：不刪不踢，中性標注', async () => {
  const r = await run({ config: base(), setup: flagOn, done: (x) => chatSends(x).length >= 1 }, '這是詐騙嗎 url.kr/FkOa1');
  assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 1); assert.ok(!/一般成員|詐騙者|移出|對象：/.test(r.sends[0].text), r.sends[0].text);
});
test('L kickMode notify 不被改寫：config 檔不變、啟動不列例外踢人群、同群其他訊息仍不踢', async () => {
  const r = await runGuard(both());
  kickedOnce(r);
  assert.equal(r.configAfter, r.configBefore); assert.equal(JSON.parse(r.configAfter).kickMode, 'notify');
  assert.ok(!r.output.includes('例外開刪除＋踢人的聊天室'), r.output);
  assert.ok(!r.removes.some((f) => f.messageId === 'inv'));
});
const mk = (options = {}) => { const g = makeEnforcementGate({ kickModeOf: () => 'notify', noKickState: () => ({ global: true, chats: new Set() }), protectedIds: new Set(['pProt']), protectedNames: ['保護名稱'], ...options }); g.note({ messageId: 'm1', senderId: 'pScam', senderName: '詐騙者' }); g.note({ messageId: 'mp', senderId: 'pProt', senderName: '甲' }); g.note({ messageId: 'mn', senderId: 'pNew', senderName: '保護名稱' }); return g; };
const rm = (messageId = 'm1', chatId = 'cA') => ({ type: 'member:remove', chatId, messageId });
test('M1 不傳 kickExceptionOf：行為和 e899300 一樣', () => {
  assert.equal(mk().check(rm()).reason, 'no-kick-switch');
  assert.equal(mk({ noKickState: () => ({ global: false, chats: new Set() }) }).check(rm()).reason, 'kickMode-notify');
  assert.equal(mk({ kickModeOf: () => 'kick', noKickState: () => ({ global: false, chats: new Set() }) }).check(rm()).allow, true);
});
test('M2 kickExceptionOf 回 true：只略過 global flag 與 kickMode-notify，其餘照擋', () => {
  const calls = []; const ex = (frame) => { calls.push(frame.type); return true; };
  assert.equal(mk({ kickExceptionOf: ex }).check(rm()).allow, true);
  assert.equal(mk({ kickExceptionOf: ex, noKickState: () => ({ global: true, chats: new Set(['cA']) }) }).check(rm()).reason, 'no-kick-switch');
  assert.equal(mk({ kickExceptionOf: ex, noAutoKickChats: new Set(['cA']) }).check(rm()).reason, 'recorded-kick-note');
  assert.equal(mk({ kickExceptionOf: ex, killSwitch: () => true }).check(rm()).reason, 'kill-switch');
  assert.equal(mk({ kickExceptionOf: ex }).check(rm('mp')).reason, 'protected-id');
  assert.equal(mk({ kickExceptionOf: ex }).check(rm('mn')).reason, 'protected-name-hold');
  assert.equal(mk({ kickExceptionOf: ex }).check(rm('unknown')).reason, 'unknown-sender-hold');
  const del = mk({ kickExceptionOf: ex, killSwitch: () => true }).check({ type: 'message:delete', chatId: 'cA', messageId: 'm1' });
  assert.equal(del.reason, 'kill-switch');
  assert.ok(calls.every((t) => t === 'member:remove'));
  assert.equal(mk({ kickExceptionOf: () => false }).check(rm()).reason, 'no-kick-switch');
  assert.equal(mk({ kickExceptionOf: ex }).check({ type: 'message:delete', chatId: 'cA', messageId: 'm1' }).allow, true);
});
test('M3 gateForConfig：例外只放行指定那一筆，不改 chatKickMode 與 config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kick-exc-'));
  writeFileSync(join(dir, 'flag'), '1');
  const config = { kickMode: 'notify', groupPolicies: { cA: { kickMode: 'notify' } }, enforcement: { noKickFlagFile: join(dir, 'flag'), noKickChatsFile: join(dir, 'absent') } };
  const before = JSON.stringify(config);
  const armed = gateForConfig(config, { kickExceptionOf: (frame) => frame.messageId === 'm1' });
  armed.gate.note({ messageId: 'm1', senderId: 'pScam', senderName: '詐騙者' }); armed.gate.note({ messageId: 'm2', senderId: 'pScam', senderName: '詐騙者' });
  assert.equal(armed.gate.check(rm('m1')).allow, true);
  assert.equal(armed.gate.check(rm('m2')).reason, 'no-kick-switch');
  assert.equal(armed.chatKickMode('cA'), 'notify');
  assert.equal(JSON.stringify(config), before);
  rmSync(dir, { recursive: true, force: true });
});
test('N 重送同 messageId：不重踢', async () => {
  const m = msg('lot', { text: LOT('FkOa1') });
  const r = await runGuard({ ...DUAL, config: base(), setup: flagOn, done: (x) => x.removes.length >= 1, live: [m, m] });
  kickedOnce(r); assert.equal(r.logs.filter((x) => x.action === 'short-lineoa-kick-exception').length, 1);
});
