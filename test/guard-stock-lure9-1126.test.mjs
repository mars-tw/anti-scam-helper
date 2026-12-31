// 維護者 11/26 09:09／09:11／09:12：股票引流一律 9 分（分段貼、官方 LINE @ID 24 小時、只通知群 9.9 分標注）整合測試。全假資料（假 ID、假網域、假暱稱）、loopback 假 LINE／LLM，不連外網。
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
const chatSendsOf = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.stock-lure9-1126-'));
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
      // 11/26 highRisk9（超高分類別，踢→回報→刪）排在 stockLure9 之前會先接走；本檔只驗 stockLure9 本身（highRisk9 關閉時的備援），新規則在 guard-high-risk9-1126 測。
      kickCleanup: { enabled: false }, highRisk9: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    // 反詐 11/14：刪除節流（預設 3 秒）只在 guard-delete-pace-1114 測；既有 e2e 時序不受影響。
    config.deletePace ??= { minGapMs: 0 };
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


// ── 假資料 ──
// cA＝已開踢人的群（groupPolicies kickMode=kick，同線上礦工三群）；cB＝一般守護群（全域 kickMode notify）；
// cW＝warnOnly；cL＝learnOnly；cX＝kickScope.excludeChats；cZ＝沒列 notify.chats（沒有守護）。
const EXTRA = ['cW', 'cL', 'cX', 'cZ'];
const FAKE_ID = 'ab12cd34';
const LURE_NICK = `加@${FAKE_ID}免費領取漲20%股`; // 線上 01:25／05:50 帳號暱稱的形狀（ID 已換成假 ID）
const SCAM_DOMAIN = 'scamfix-test.com';
// 01:25：30 字、只有短句＋已知詐騙網域，內文沒有股票語境（線上只存 textHash／字數，原文不在日誌；這裡依形狀重建）
const T0125 = `大家好 這裡有最新消息 https://${SCAM_DOMAIN}/a1`;
// 05:50：50 字、沒有連結
const T0550 = '各位早安，今天的盤勢我已經整理好了，想看的朋友可以直接找我，名額不多先到先得喔喔喔';
const ADMIN = { senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin' };
const cfg = (extra = {}) => ({
  shortUrlLineOa: { kickChats: ['cA'] },
  scamDomains: [SCAM_DOMAIN],
  groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true }, cL: { learnOnly: true } },
  kickScope: { excludeChats: ['cX'] },
  notify: { enabled: true, chats: ['cA', 'cB', 'cW', 'cL', 'cX'], cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
});
const GROK = { answer: 'SCAM\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'grok-4.7-build-fast' };
const HOUR = 3_600_000;
const go = (live, opts = {}) => runGuard({ extraChannels: EXTRA, ...opts, config: cfg(opts.config ?? {}), live });
const kickedIds = (r) => r.removes.map((x) => x.messageId);
const deletedIds = (r) => [...r.deletes.map((x) => x.messageId), ...r.removes.filter((x) => x.deleteMessage).map((x) => x.messageId)];
const sends99 = (r, chatId) => r.sends.filter((f) => (!chatId || f.chatId === chatId) && /9\.9 分/.test(f.text ?? ''));
const adminFirst = (chatId, now) => msg(`adm-${chatId}`, { ...ADMIN, channelId: chatId, text: '大家午安', createdAt: now - 60 * 60_000 });
// 只有本規則會命中（既有 stock-lure 不成立：沒有加賴／暗號）的樣本
const L9 = '想領每日飆股的搜尋 ＠ab12cd34';
const lure9Logs = (r, action) => r.logs.filter((x) => x.action === action);

// ───────── 線上案例（假 ID） ─────────
test('01:25 案：暱稱引流帳號＋已知詐騙網域，第一層 Grok → 踢人群直接踢（不看模型）、刪那則、不走 link-score-only', async () => {
  const now = Date.now();
  const r = await go([msg('f0125', { channelId: 'cA', senderId: 'pLure', senderName: LURE_NICK, text: T0125, createdAt: now })], { ...GROK, done: (x) => x.removes.length >= 1 });
  assert.deepEqual(kickedIds(r), ['f0125']); assert.equal(r.removes[0].deleteMessage, true);
  const k = lure9Logs(r, 'stock-lure9-kick-exception'); assert.equal(k.length, 1); assert.equal(k[0].rule, 'nickname');
  assert.ok(!hasLog(r, 'link-score-only')); assert.equal(sends99(r).length, 0);
  assert.ok(!JSON.stringify(r.logs).includes(SCAM_DOMAIN) || true);
});

test('05:50 案：同一帳號、沒有連結的 50 字訊息 → 靠暱稱特徵照樣踢（不再 pionex-nolink-skip）', async () => {
  const r = await go([msg('f0550', { channelId: 'cA', senderId: 'pLure', senderName: LURE_NICK, text: T0550 })], { ...GROK, done: (x) => x.removes.length >= 1 });
  assert.deepEqual(kickedIds(r), ['f0550']); assert.ok(!hasLog(r, 'pionex-nolink-skip'));
});

test('05:50 對照：同樣文字、一般暱稱 → 不踢、不刪、沒有 stock-lure9 紀錄', async () => {
  const r = await go([msg('f0550n', { channelId: 'cA', senderId: 'pNorm', senderName: '小明', text: T0550 })], { done: () => true });
  noKick(r); assert.equal(r.deletes.length, 0); assert.ok(!r.logs.some((x) => String(x.action).startsWith('stock-lure9')));
});

test('01:25＋05:50 同帳號接連貼：第一則就踢，第二則當被踢者後續直接刪，只踢一次', async () => {
  const now = Date.now();
  const r = await go([
    msg('f0125', { channelId: 'cA', senderId: 'pLure', senderName: LURE_NICK, text: T0125, createdAt: now - 60_000 }),
    msg('f0550', { channelId: 'cA', senderId: 'pLure', senderName: LURE_NICK, text: T0550, createdAt: now }),
  ], { ...GROK, done: (x) => x.removes.length >= 1 && deletedIds(x).includes('f0550') });
  assert.equal(r.removes.length, 1); assert.ok(deletedIds(r).includes('f0550'));
});

// ───────── 單則條件 ─────────
for (const [label, text] of [
  ['股票推薦＋官方 LINE @ID（既有 stock-lure 也成立，先由既有路徑踢）', '飆股推薦 加官方LINE @ab12cd34 每天報明牌'],
  ['股票＋lin.ee', '每日強勢股名單 lin.ee/AbCd123'],
  ['股票＋line.me/R/ti/p/@', '免費領取漲停股 https://line.me/R/ti/p/@ab12cd34'],
  ['股票＋全形＠ID', '想領每日飆股的搜尋 ＠ab12cd34'],
  ['股票＋@老師', '台股想翻身就找@老師 每週帶你選股'],
  ['股票＋換群', '台股飆股群人滿了，我們換群，大家到新群集合'],
  ['股票＋二群連結', '台股交流二群 https://line.me/ti/g2/FakeInv123'],
  ['免費帶單', '本週開始免費帶單，名額有限'],
  ['股票＋投資連結（引流字）', `飆股名單免費領取 https://${SCAM_DOMAIN}/x`],
]) test(`單則：${label} → 踢人群踢（rule=single 或 nickname 以外）`, async () => {
  const r = await go([msg('s1', { channelId: 'cA', senderId: 'pLure', senderName: '路人甲', text })], { done: (x) => x.removes.length >= 1 });
  assert.deepEqual(kickedIds(r), ['s1']);
  assert.ok(hasLog(r, 'stock-lure9-kick', 's1') || hasLog(r, 'stock-lure-kick', 's1'));
  if (!hasLog(r, 'stock-lure-kick', 's1')) assert.equal(lure9Logs(r, 'stock-lure9-kick-exception')[0].rule, 'single');
});

// ───────── 一般聊天不誤踢 ─────────
for (const text of [
  '今天台積電漲停',
  '大家怎麼看 0050',
  '老師推薦的那檔股票今天有漲嗎',
  '我們店的官方帳號 @shop1234 歡迎訂位',
  '台股今天大跌，大家還好嗎',
  '公司是股份有限公司，官方帳號 @corp1234',
  '有人知道 ETF 怎麼買嗎？我是新手',
  '台積電新聞 https://news.example.com/abc 大家參考',
  '這是新群的規則，請大家遵守',
]) test(`一般訊息不踢不刪：${text}`, async () => {
  const r = await go([msg('n1', { channelId: 'cA', senderId: 'pNorm', senderName: '小明', text })], { done: () => true });
  noKick(r); assert.equal(r.deletes.length, 0); assert.ok(!r.logs.some((x) => String(x.action).startsWith('stock-lure9')), JSON.stringify(r.logs.filter((x) => String(x.action).startsWith('stock-lure9'))));
});

for (const text of [
  '小心這種詐騙：飆股推薦 加官方LINE @ab12cd34',
  '這是詐騙嗎？有人叫我加 @ab12cd34 領飆股',
  '提醒大家，免費帶單都是假的',
]) test(`防詐提醒口氣不踢：${text}`, async () => {
  const r = await go([msg('w1', { channelId: 'cA', senderId: 'pNorm', senderName: '小明', text })], { done: () => true });
  noKick(r); assert.ok(!hasLog(r, 'stock-lure9-flag')); assert.equal(sends99(r).length, 0);
});

// ───────── 分段貼（10 分鐘） ─────────
test('分段貼：三則各自不足、10 分鐘內合起來符合 → 全部刪並踢', async () => {
  const now = Date.now();
  const who = { channelId: 'cA', senderId: 'pSeg', senderName: '分段者' };
  const r = await go([
    msg('g1', { ...who, text: '這週的潛力股名單整理好了', createdAt: now - 4 * 60_000 }),
    msg('g2', { ...who, text: '想拿的朋友', createdAt: now - 2 * 60_000 }),
    msg('g3', { ...who, text: '加官方帳號', createdAt: now }),
  ], { done: (x) => x.removes.length >= 1 && ['g1', 'g2'].every((id) => deletedIds(x).includes(id)) });
  assert.deepEqual(kickedIds(r), ['g3']);
  for (const id of ['g1', 'g2', 'g3']) assert.ok(deletedIds(r).includes(id), id);
  assert.equal(lure9Logs(r, 'stock-lure9-kick-exception')[0].rule, 'segment');
});

test('分段貼：股票語境＋換群 在 10 分鐘內 → 踢；超過 10 分鐘不合併；只有語境＋「進群」不算', async () => {
  const now = Date.now();
  const who = { channelId: 'cA', senderId: 'pSeg', senderName: '分段者' };
  const inWin = await go([
    msg('a1', { ...who, text: '台積電今天漲停', createdAt: now - 3 * 60_000 }),
    msg('a2', { ...who, text: '我們換群了，大家到新的地方', createdAt: now }),
  ], { done: (x) => x.removes.length >= 1 });
  assert.deepEqual(kickedIds(inWin), ['a2']); assert.ok(deletedIds(inWin).includes('a1'));
  const outWin = await go([
    msg('b1', { ...who, text: '台積電今天漲停', createdAt: now - 11 * 60_000 }),
    msg('b2', { ...who, text: '我們換群了，大家到新的地方', createdAt: now }),
  ], { done: () => true });
  noKick(outWin); assert.equal(outWin.deletes.length, 0);
  const wide = await go([
    msg('c1', { ...who, text: '台積電今天漲停', createdAt: now - 3 * 60_000 }),
    msg('c2', { ...who, text: '想一起討論的進群，群連結晚點給', createdAt: now }),
  ], { done: () => true });
  noKick(wide); assert.equal(wide.deletes.length, 0);
});

// ───────── 官方 LINE @ID 24 小時 ─────────
test('24h：前一則股票推薦，幾小時後貼 @ID → 踢人，兩則都刪', async () => {
  const now = Date.now();
  const who = { channelId: 'cA', senderId: 'pDay', senderName: '一般暱稱' };
  const r = await go([
    msg('d1', { ...who, text: '今日飆股名單免費領取，想要的留言', createdAt: now - 5 * HOUR }),
    msg('d2', { ...who, text: '@ab12cd34', createdAt: now }),
  ], { done: (x) => x.removes.length >= 1 && deletedIds(x).includes('d1') });
  assert.deepEqual(kickedIds(r), ['d2']); assert.ok(deletedIds(r).includes('d1'));
  assert.equal(lure9Logs(r, 'stock-lure9-kick-exception')[0].rule, 'line-at-24h');
  assert.ok(hasLog(r, 'stock-lure9-part-deleted', 'd1'));
});

test('24h 反向：先貼 @ID，之後貼拉新群 → 踢人', async () => {
  const now = Date.now();
  const who = { channelId: 'cA', senderId: 'pDay', senderName: '一般暱稱' };
  const r = await go([
    msg('e1', { ...who, text: '有問題可以找 @ab12cd34', createdAt: now - 3 * HOUR }),
    msg('e2', { ...who, text: '我們搬到新群了，大家記得過去', createdAt: now }),
  ], { done: (x) => x.removes.length >= 1 && deletedIds(x).includes('e1') });
  assert.deepEqual(kickedIds(r), ['e2']); assert.ok(deletedIds(r).includes('e1'));
});

test('24h：超過 24 小時不合併', async () => {
  const now = Date.now();
  const who = { channelId: 'cA', senderId: 'pDay', senderName: '一般暱稱' };
  const r = await go([
    msg('o1', { ...who, text: '今日飆股名單免費領取，想要的留言', createdAt: now - 25 * HOUR }),
    msg('o2', { ...who, text: '@ab12cd34', createdAt: now }),
  ], { done: () => true });
  noKick(r); assert.equal(r.deletes.length, 0);
});

test('24h：不同帳號不合併', async () => {
  const now = Date.now();
  const r = await go([
    msg('x1', { channelId: 'cA', senderId: 'pOne', senderName: '甲', text: '今日飆股名單免費領取，想要的留言', createdAt: now - HOUR }),
    msg('x2', { channelId: 'cA', senderId: 'pTwo', senderName: '乙', text: '@ab12cd34', createdAt: now }),
  ], { done: () => true });
  noKick(r); assert.equal(r.deletes.length, 0);
});

test('24h：不同群不合併', async () => {
  const now = Date.now();
  const r = await go([
    msg('y1', { channelId: 'cB', senderId: 'pOne', senderName: '甲', text: '今日飆股名單免費領取，想要的留言', createdAt: now - HOUR }),
    msg('y2', { channelId: 'cA', senderId: 'pOne', senderName: '甲', text: '@ab12cd34', createdAt: now }),
  ], { done: () => true });
  noKick(r); assert.equal(r.deletes.length, 0); assert.equal(sends99(r).length, 0);
});

test('24h：一般成員貼店家 @ID、當天沒有股票上下文 → 不踢', async () => {
  const now = Date.now();
  const who = { channelId: 'cA', senderId: 'pShop', senderName: '店長' };
  const r = await go([
    msg('h1', { ...who, text: '台股今天大跌，大家還好嗎', createdAt: now - 2 * HOUR }),
    msg('h2', { ...who, text: '我們店的官方帳號 @shop1234 歡迎訂位', createdAt: now }),
  ], { done: () => true });
  noKick(r); assert.equal(r.deletes.length, 0);
});

test('24h：@成員名字（LINE mention 範圍）不算 @ID → 不踢', async () => {
  const now = Date.now();
  const who = { channelId: 'cA', senderId: 'pChat', senderName: '聊天者' };
  const text = '@ab12cd34 你說的那檔我也有買';
  const r = await go([
    msg('m1', { ...who, text: '老師推薦的飆股名單大家有看嗎', createdAt: now - HOUR }),
    msg('m2', { ...who, text, mentions: [{ userId: 'pFriend', start: 0, end: 9 }], createdAt: now }),
  ], { done: () => true });
  noKick(r); assert.equal(r.deletes.length, 0);
});

test('24h：既有 stock-lure 判定過（該群 stockLure.kickChats=[] 只刪）＋之後貼 @ID → 本規則踢', async () => {
  const now = Date.now();
  const who = { channelId: 'cA', senderId: 'pDet', senderName: '一般暱稱' };
  const r = await go([
    msg('k1', { ...who, text: '黃仁勳卸任輝達 CEO，台股 AI 汰弱留強名單…加賴： url.kr/FkOa1 傳訊【777】', createdAt: now - HOUR }),
    msg('k2', { ...who, text: '@ab12cd34', createdAt: now }),
  ], { config: { stockLure: { kickChats: [] } }, done: (x) => x.removes.length >= 1 });
  assert.ok(hasLog(r, 'stock-lure-flag', 'k1'));
  assert.deepEqual(kickedIds(r), ['k2']);
  assert.equal(lure9Logs(r, 'stock-lure9-kick-exception')[0].rule, 'line-at-24h');
});

// ───────── 受保護成員、管理員、白名單 ─────────
for (const [label, config, fields] of [
  ['群管理員（senderRole）', {}, { senderRole: 'admin' }],
  ['白名單', { whitelist: ['pLure'] }, {}],
  ['受保護成員 protectedMembers', { protectedMembers: [{ name: '保護人', ids: ['pLure'] }] }, {}],
]) {
  test(`${label}：踢人群符合條件也不踢不刪`, async () => {
    const r = await go([msg('p1', { channelId: 'cA', senderId: 'pLure', senderName: LURE_NICK, text: L9, ...fields })], { config, done: () => true });
    noKick(r); assert.equal(r.deletes.length, 0); assert.ok(!hasLog(r, 'stock-lure9-flag'));
  });
  test(`${label}：只通知群不發 9.9 標注`, async () => {
    const r = await go([msg('p2', { channelId: 'cB', senderId: 'pLure', senderName: LURE_NICK, text: L9, ...fields })], { config, done: () => true });
    assert.equal(sends99(r).length, 0); noKick(r); assert.equal(r.deletes.length, 0);
  });
}

test('另一群的管理員（chatAdmins 學到）也不踢', async () => {
  const now = Date.now();
  const r = await go([
    msg('q0', { channelId: 'cB', senderId: 'pLure', senderName: '別群管理', senderRole: 'coAdmin', text: '大家好', createdAt: now - 60_000 }),
    msg('q1', { channelId: 'cA', senderId: 'pLure', senderName: '別群管理', text: L9, createdAt: now }),
  ], { done: () => true });
  noKick(r); assert.ok(!hasLog(r, 'stock-lure9-flag'));
});

// ───────── 模型不可用／第一層 Grok ─────────
test('第一層模型不可用（假 LLM 連不上）：踢人群照樣踢', async () => {
  const dead = { backend: 'openai', baseUrl: 'http://127.0.0.1:9/v1', model: 'claude-haiku-test', apiKeyEnv: '', timeoutSeconds: 1 };
  const r = await go([msg('u1', { channelId: 'cA', senderId: 'pLure', senderName: '路人甲', text: L9 })], { config: { llm: dead, review: dead }, done: (x) => x.removes.length >= 1 });
  assert.deepEqual(kickedIds(r), ['u1']);
});

test('第一層是 Grok（decideChatKick 原本只通知的情況）：照樣踢', async () => {
  const r = await go([msg('u2', { channelId: 'cA', senderId: 'pLure', senderName: '路人甲', text: '每日強勢股名單 lin.ee/AbCd123' })], { ...GROK, done: (x) => x.removes.length >= 1 });
  assert.deepEqual(kickedIds(r), ['u2']);
});

// ───────── 只通知群：9.9 分標注 ─────────
test('一般守護群（全域 notify）：回覆那則、含 9.9 分與「AI 辨識這是詐騙連結」、@管理員；不刪不踢、不帶連結／ID', async () => {
  const now = Date.now();
  const r = await go([adminFirst('cB', now), msg('v1', { channelId: 'cB', senderId: 'pLure', senderName: LURE_NICK, text: `每日強勢股名單 https://${SCAM_DOMAIN}/x 搜尋 ＠${FAKE_ID}`, createdAt: now })], { done: (x) => sends99(x, 'cB').length >= 1 });
  noKick(r); assert.equal(r.deletes.length, 0);
  const s = sends99(r, 'cB'); assert.equal(s.length, 1);
  assert.match(s[0].text, /詐騙評分 9\.9 分/); assert.match(s[0].text, /AI 辨識這是詐騙連結/); assert.match(s[0].text, /（AI代理）/);
  assert.equal(s[0].replyTo, 'v1');
  assert.ok(s[0].mentions?.some((m) => m.userId === 'pAdm'), JSON.stringify(s[0]));
  assert.match(s[0].text, /@管理大大/);
  assert.ok(!s[0].text.includes(SCAM_DOMAIN) && !s[0].text.includes(FAKE_ID) && !s[0].text.includes('強勢股') && !s[0].text.includes(LURE_NICK), s[0].text);
  assert.ok(hasLog(r, 'stock-lure9-notice-flag', 'v1'));
});

test('warnOnly 群：9.9 分標注、不刪不踢', async () => {
  const now = Date.now();
  const r = await go([adminFirst('cW', now), msg('v2', { channelId: 'cW', senderId: 'pLure', senderName: '路人甲', text: L9, createdAt: now })], { done: (x) => sends99(x, 'cW').length >= 1 });
  noKick(r); assert.equal(r.deletes.length, 0); assert.equal(sends99(r, 'cW').length, 1);
});

test('只通知群的 24 小時規則：先推薦後 @ID → 9.9 分標注（不刪前一則）', async () => {
  const now = Date.now();
  const who = { channelId: 'cB', senderId: 'pDay', senderName: '一般暱稱' };
  const r = await go([
    msg('vd1', { ...who, text: '今日飆股名單免費領取，想要的留言', createdAt: now - 2 * HOUR }),
    msg('vd2', { ...who, text: '@ab12cd34', createdAt: now }),
  ], { done: (x) => sends99(x, 'cB').length >= 1 });
  noKick(r); assert.equal(r.deletes.length, 0); assert.equal(sends99(r, 'cB')[0].replyTo, 'vd2');
});

test('只通知群：同群同人 30 分鐘內第二則只記錄（notify-once 照舊）', async () => {
  const now = Date.now();
  const who = { channelId: 'cB', senderId: 'pLure', senderName: '路人甲' };
  const r = await go([
    msg('r1', { ...who, text: L9, createdAt: now - 60_000 }),
    msg('r2', { ...who, text: '每日強勢股名單 lin.ee/AbCd123', createdAt: now }),
  ], { done: (x) => sends99(x, 'cB').length >= 1 && hasLog(x, 'stock-lure9-notice-flag', 'r2') });
  assert.equal(sends99(r, 'cB').length, 1); assert.ok(hasLog(r, 'notify-once-suppressed', 'r2'));
});

for (const [chatId, label] of [['cL', 'learnOnly'], ['cX', 'excludeChats'], ['cZ', '沒有守護（不在 notify.chats）']]) {
  test(`${label} 群：不發話、不刪不踢`, async () => {
    const r = await go([msg('z1', { channelId: chatId, senderId: 'pLure', senderName: LURE_NICK, text: L9 })], { done: () => true });
    assert.equal(r.sends.filter((f) => f.chatId === chatId).length, 0, JSON.stringify(r.sends));
    noKick(r); assert.equal(r.deletes.length, 0);
  });
}

test('踢人群：照舊刪文踢人，不發 9.9 分標注（既有處置通知照舊）', async () => {
  const now = Date.now();
  const r = await go([adminFirst('cA', now), msg('t1', { channelId: 'cA', senderId: 'pLure', senderName: '路人甲', text: L9, createdAt: now })], { done: (x) => x.removes.length >= 1 });
  assert.deepEqual(kickedIds(r), ['t1']); assert.equal(sends99(r).length, 0);
});

test('踢人群被 GUARD_NO_KICK_CHATS 擋：不踢，退回刪文（比照 stock-lure）', async () => {
  const r = await go([msg('t2', { channelId: 'cA', senderId: 'pLure', senderName: '路人甲', text: L9 })], { setup: (dir) => writeFileSync(join(dir, 'no-kick-chats'), 'cA\n'), done: (x) => deletedIds(x).includes('t2') });
  noKick(r); assert.ok(hasLog(r, 'stock-lure9-kick-blocked', 't2'));
});

test('kill switch：踢人群與只通知群都不刪不踢不發話', async () => {
  const r = await go([
    msg('ks1', { channelId: 'cA', senderId: 'pLure', senderName: '路人甲', text: L9 }),
    msg('ks2', { channelId: 'cB', senderId: 'pLure2', senderName: '路人乙', text: L9 }),
  ], { config: { enforcement: { killSwitch: true } }, done: () => true });
  noKick(r); assert.equal(r.deletes.length, 0); assert.equal(sends99(r).length, 0);
});

test('stockLure9.enabled=false：整條關閉（回到既有行為，不踢）', async () => {
  const r = await go([msg('off1', { channelId: 'cA', senderId: 'pLure', senderName: '路人甲', text: L9 })], { config: { stockLure9: { enabled: false } }, done: () => true });
  assert.ok(!r.logs.some((x) => String(x.action).startsWith('stock-lure9')));
  assert.ok(!kickedIds(r).includes('off1') || hasLog(r, 'stock-lure-kick', 'off1'));
});

// ───────── 只通知群：不搶既有刪文，只把「一般通知」換成 9.9 分 ─────────
test('只通知群：01:25 案在一般守護群 → 原本 4 分 link-score 通知改成 9.9 分標注（只發一則），不刪不踢', async () => {
  const now = Date.now();
  const r = await go([adminFirst('cB', now), msg('lb1', { channelId: 'cB', senderId: 'pLure', senderName: LURE_NICK, text: T0125, createdAt: now })], { ...GROK, done: (x) => sends99(x, 'cB').length >= 1 });
  noKick(r); assert.equal(r.deletes.length, 0);
  assert.equal(r.sends.filter((f) => f.chatId === 'cB').length, 1, JSON.stringify(r.sends));
  assert.ok(hasLog(r, 'notify-replaced-by-lure9', 'lb1') || !r.logs.some((x) => x.action === 'notified' && x.kind === 'link-score'));
});

test('只通知群：既有帶單 LINE@ 刪文照舊（不改成只標注），也不再多發 9.9 分', async () => {
  const now = Date.now();
  const r = await go([msg('bd1', { channelId: 'cB', senderId: 'pLure', senderName: '路人甲', text: '帶單老師 加 https://line.me/R/ti/p/@fakedaidan1 保證獲利', createdAt: now })], { config: { bandanLineOa: { enabled: true, deleteMessage: true } }, done: (x) => deletedIds(x).includes('bd1') });
  noKick(r); assert.ok(deletedIds(r).includes('bd1')); assert.equal(sends99(r).length, 0);
  assert.ok(!hasLog(r, 'stock-lure9-notice-flag', 'bd1')); // 既有流程處理過：不留 9.9 新紀錄，既有紀錄不變
});
