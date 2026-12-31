// 11/12 短網址落地 LINE 官方帳號＋雙模型 SCAM → 刪文標注（指定群再加踢人）。全假資料、loopback 假 LINE／LLM，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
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
  const dir = mkdtempSync(join(ROOT, '.shorturl-lineoa-1112-'));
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
    await until(() => !active && !timers.size && Date.now() - lastActivity >= 120, '通知回讀');
    return snapshot();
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
const kickCfg = (extra = {}) => ({ shortUrlLineOa: { kickChats: ['cA'] }, groupPolicies: { cA: { kickMode: 'kick' } }, ...extra });
const delDone = (r) => r.deletes.length >= 1 && hasLog(r, 'short-lineoa-deleted', 'lot');
const deleteAndMark = (r) => { assert.equal(r.deletes.length, 1); noKick(r); assert.ok(chatSends(r).length >= 1); };
for (const code of ['FkOa1', 'FkLe1']) test(`1 本案 url.kr/${code} 雙 SCAM、一般群 notify：刪文標注不踢`, async () => {
  const r = await run({ done: delDone }, LOT(code));
  deleteAndMark(r);
});
test('2 kickChats＋per-chat kick＋無停踢旗標：走 remove() 送 member:remove', async () => {
  const r = await run({ config: kickCfg(), done: (x) => x.removes.length >= 1 });
  assert.equal(r.removes.length, 1); assert.equal(r.removes[0].messageId, 'lot'); assert.equal(r.removes[0].deleteMessage, true);
  assert.ok(hasLog(r, 'kick-in-scope', 'lot')); assert.ok(hasLog(r, 'short-lineoa-kick', 'lot'));
});
test('3 kickChats＋per-chat kickMode notify（11/13 新規格窄例外）：踢，有 short-lineoa-kick-exception 紀錄', async () => {
  const r = await run({ config: kickCfg({ groupPolicies: { cA: { kickMode: 'notify' } } }), done: (x) => x.removes.length >= 1 });
  assert.equal(r.removes.length, 1); assert.ok(hasLog(r, 'short-lineoa-kick-exception', 'lot'));
});
test('4 kickChats＋GUARD_NO_KICK 全域旗標（11/13 新規格窄例外）：踢，有 short-lineoa-kick-exception 紀錄', async () => {
  const r = await run({ config: kickCfg(), setup: (dir) => writeFileSync(join(dir, 'no-kick'), '1'), done: (x) => x.removes.length >= 1 });
  assert.equal(r.removes.length, 1); assert.ok(hasLog(r, 'short-lineoa-kick-exception', 'lot'));
});
test('5 kickChats＋GUARD_NO_KICK_CHATS 含 cA：刪文標注不踢', async () => {
  const r = await run({ config: kickCfg(), setup: (dir) => writeFileSync(join(dir, 'no-kick-chats'), 'cA\n'), done: delDone });
  deleteAndMark(r);
});
for (const gateOn of [true, false]) test(`6 kill switch（outboundGate ${gateOn ? '開' : '關'}）：不刪不踢不標`, async () => {
  const gate = gateOn ? {} : { outboundGate: { enabled: false }, strongGate: { enabled: false } };
  const r = await run({ config: kickCfg({ enforcement: { killSwitch: true }, ...gate }) });
  noActions(r);
});
test('7 非 kickChats 群、kickMode kick：刪文標注不踢', async () => {
  const r = await run({ config: { groupPolicies: { cA: { kickMode: 'kick' } } }, done: delDone });
  deleteAndMark(r);
});
test('8 單模型 SCAM（覆核 OK）：不刪不踢不標', async () => {
  noActions(await run({ reviewAnswer: 'OK\n測試正常' }));
});
test('9 展開 FkNm1（normal）：不處理', async () => {
  noActions(await run({}, LOT('FkNm1')));
});
// 11/26 13:49「無法辨識的一律@管理員人工審核」：短網址展開失敗（highRisk9.unrecognizedReview.onExpandFail 預設 all，short-only 也算）算無法辨識 → 不刪不踢、回一則短的人工審核。
test('9 展開 FkFl1（失敗）：不刪不踢，只回一則人工審核（不點名、不帶連結）', async () => {
  const r = await run({ done: (x) => x.frames.some((f) => f.type === 'message:send') }, LOT('FkFl1'));
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  const sends = r.frames.filter((f) => f.type === 'message:send');
  assert.equal(sends.length, 1, JSON.stringify(sends));
  assert.match(sends[0].text, /人工審核/);
  assert.ok(!/url\.kr|https?:/.test(sends[0].text));
});
test('9 展開 FkFl1（失敗）＋onExpandFail=none：照舊不處理', async () => {
  noActions(await run({ config: { highRisk9: { unrecognizedReview: { onExpandFail: 'none' } } } }, LOT('FkFl1')));
});
test('10a excludeChats：不刪不踢不標', async () => {
  noActions(await run({ config: kickCfg({ kickScope: { excludeChats: ['cA'] } }) }));
});
test('10b learnOnly：不刪不踢不標', async () => {
  noActions(await run({ config: { groupPolicies: { cA: { learnOnly: true } } }, done: () => true }));
});
test('11a warnOnly：只標一次，不刪不踢', async () => {
  const r = await run({ config: { groupPolicies: { cA: { warnOnly: true } } }, done: (x) => chatSends(x).length >= 1 });
  assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 1);
});
test('11b deleteMessage=false：只標，不刪不踢', async () => {
  const r = await run({ config: kickCfg({ deleteMessage: false }), done: (x) => chatSends(x).length >= 1 });
  assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 1);
});
test('12 詢問型：不刪不踢，標注為中性文案', async () => {
  const r = await run({ done: (x) => chatSends(x).length >= 1 }, '這是詐騙嗎 url.kr/FkOa1');
  assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 1);
  assert.ok(!/一般成員|詐騙者|移出|對象：/.test(r.sends[0].text), r.sends[0].text);
});
test('13a 白名單成員：不動', async () => {
  noActions(await run({ config: { whitelist: ['pRegular'] }, done: () => true }));
});
test('13b 有 senderRole 的管理員：不動', async () => {
  noActions(await run({ done: () => true }, LOT('FkOa1'), { senderRole: 'admin' }));
});
test('14 帶單 LINE@ 命中：走既有 bandan-line-oa-*，沒有 short-lineoa-*', async () => {
  const r = await run({ config: { bandanLineOa: { deleteMessage: true } }, done: (x) => x.logs.some((l) => l.messageId === 'lot' && l.action === 'bandan-line-oa-deleted') }, '投資帶單老師保證獲利 加入 url.kr/FkOa1');
  assert.ok(r.logs.some((x) => String(x.action).startsWith('bandan-line-oa-')));
  assert.ok(!r.logs.some((x) => String(x.action).startsWith('short-lineoa')));
});
test('15 同一 messageId 重送：不重刪不重標', async () => {
  const m = msg('lot', { text: LOT('FkOa1') });
  const r = await runGuard({ ...DUAL, done: delDone, live: [m, m] });
  assert.equal(r.deletes.length, 1); assert.equal(r.logs.filter((x) => x.action === 'short-lineoa-flag').length, 1);
});
test('16 既有踢人不受影響：kick＋雙 SCAM＋直貼換群邀請照舊 member:remove', async () => {
  const r = await run({ config: { kickMode: 'kick' }, done: (x) => x.removes.length >= 1 }, '本群要解散了，請加入新群 https://line.me/ti/g2/FAKEINVITECODE');
  assert.equal(r.removes[0].messageId, 'lot');
  assert.ok(!r.logs.some((x) => String(x.action).startsWith('short-lineoa')));
});
test('17 本文直接貼 lin.ee 官方帳號、雙 SCAM：不刪不踢，沒有 short-lineoa 記錄', async () => {
  const r = await run({ done: (x) => x.logs.some((l) => l.messageId === 'lot') }, '免費領取名單 https://lin.ee/FakeLinee1112 我們群裡見');
  assert.equal(r.deletes.length, 0); noKick(r);
  assert.ok(!r.logs.some((x) => String(x.action).startsWith('short-lineoa')));
});
test('18 url.kr 落地 OA 但本文是交易所官方跟單教學：沒有 short-lineoa 記錄', async () => {
  const r = await run({}, '幣安官方帳號 跟單交易教學 url.kr/FkOa1');
  assert.equal(r.deletes.length, 0); noKick(r);
  assert.ok(!r.logs.some((x) => String(x.action).startsWith('short-lineoa')));
});
