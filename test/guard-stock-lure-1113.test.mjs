// 維護者 11/13 16:58／17:16：股票／名人新聞引流＋加賴暗號 整合測試。全假資料、loopback 假 LINE／LLM，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { STOCK_LURE_NAME } from '../guard/stock-lure.mjs';
import { TAO_FIXTURE as TAO_NO_AUTO_KICK, taoPolicies } from './tao-fixture.mjs';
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
  const dir = mkdtempSync(join(ROOT, '.stock-lure-1113-'));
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

// ── 假資料樣本（短碼 FkOa1 會被網路模擬展開到假 LINE 官方帳號）──
const STOCK = (code = 'FkOa1') => `黃仁勳卸任輝達 CEO，你手上的 AI 股還安全嗎？⚠️ 剛看到這顆震撼彈…《後黃仁勳時代：台股 AI 汰弱留強名單》…加賴： url.kr/${code} 傳訊【777】`;
const NORMAL = '輝達財報亮眼，台股 AI 概念股今天大漲，大家怎麼看大盤走勢？';
const REMIND = '大家小心這種詐騙：黃仁勳卸任輝達 CEO，加賴 url.kr/FkOa1 傳訊【777】，千萬不要加';
const SOFT = '輝達財報後的台股 AI 概念股整理，想看完整名單加賴 url.kr/FkOa1'; // 只差暗號
const FRIEND = '想交朋友可以加賴 abc123';
const DUAL = { answer: 'SCAM\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'claude-haiku-test' };
const BOTH_OK = { answer: 'OK\n測試正常', reviewAnswer: 'OK\n測試正常', modelName: 'claude-haiku-test' };
const run = (opts = {}, text = STOCK(), fields = {}) => runGuard({ ...opts, live: [msg('lot', { text, ...fields })] });
const base = (extra = {}) => ({ shortUrlLineOa: { kickChats: ['cA'] }, groupPolicies: { cA: { kickMode: 'notify' } }, ...extra });
const bothGroups = { cA: { kickMode: 'notify' }, cB: { kickMode: 'notify' } };
const flagOn = (dir) => writeFileSync(join(dir, 'no-kick'), '1');
const deleted = (r) => hasLog(r, 'stock-lure-deleted', 'lot');

test('a cA 在 kickChats、全域與 cA kickMode notify、GUARD_NO_KICK 全域檔存在：踢一次，有例外紀錄，無 friend-add-note，群內有標注', async () => {
  const r = await run({ config: base(), setup: flagOn, done: (x) => x.removes.length >= 1 && chatSends(x).length >= 1 });
  assert.equal(r.removes.length, 1); assert.equal(r.removes[0].messageId, 'lot'); assert.equal(r.removes[0].deleteMessage, true);
  const flag = r.logs.filter((x) => x.action === 'stock-lure-flag');
  assert.equal(flag.length, 1); assert.equal(flag[0].verdict, 'STOCK_LURE'); assert.deepEqual(flag[0].names, [STOCK_LURE_NAME]);
  const ex = r.logs.filter((x) => x.action === 'stock-lure-kick-exception');
  assert.equal(ex.length, 1); assert.deepEqual(ex[0].bypassed, ['no-kick-global', 'kickMode-notify']);
  assert.equal(ex[0].chatId, 'cA'); assert.equal(ex[0].senderId, 'pRegular');
  assert.ok(!JSON.stringify(ex[0]).includes('輝達'));
  assert.ok(hasLog(r, 'stock-lure-kick', 'lot'));
  assert.ok(!hasLog(r, 'friend-add-note'));
  assert.ok(!hasLog(r, 'stock-lure-kick-blocked'));
  assert.ok(chatSends(r).length >= 1, '群內標注（message:send）');
});

test('b cB 不在 kickChats：只刪不踢，刪後群內標注', async () => {
  const r = await run({ config: base({ groupPolicies: bothGroups }), setup: flagOn, done: (x) => deleted(x) && chatSendsOf(x, 'cB').length >= 1 }, STOCK(), { channelId: 'cB' });
  assert.equal(r.deletes.length, 1); noKick(r);
  assert.ok(hasLog(r, 'stock-lure-flag', 'lot')); assert.ok(deleted(r));
  assert.ok(!hasLog(r, 'stock-lure-kick-exception')); assert.ok(!hasLog(r, 'stock-lure-kick-blocked'));
  assert.ok(chatSendsOf(r, 'cB').length >= 1);
});

test('c config.stockLure.kickChats 明確給 []：cA 也只刪不踢（不再沿用 shortUrlLineOa）', async () => {
  const r = await run({ config: base({ stockLure: { kickChats: [] } }), setup: flagOn, done: deleted });
  assert.equal(r.deletes.length, 1); noKick(r); assert.ok(!hasLog(r, 'stock-lure-kick-exception'));
});

test('c2 config.stockLure.kickChats 指定 cB 時，cA（雖在 shortUrlLineOa.kickChats）只刪不踢', async () => {
  const r = await run({ config: base({ stockLure: { kickChats: ['cB'] } }), setup: flagOn, done: deleted });
  assert.equal(r.deletes.length, 1); noKick(r);
});

test('c3 config.stockLure.kickChats 指定 cB：cB 內踢', async () => {
  const r = await run({ config: base({ groupPolicies: bothGroups, stockLure: { kickChats: ['cB'] } }), setup: flagOn, done: (x) => x.removes.length >= 1 }, STOCK(), { channelId: 'cB' });
  assert.equal(r.removes.length, 1); assert.ok(hasLog(r, 'stock-lure-kick', 'lot'));
});

test('d warnOnly 群：不刪不踢，有通知，delete-skipped warn-only', async () => {
  const r = await run({ config: base({ groupPolicies: { cA: { kickMode: 'notify', warnOnly: true } } }), setup: flagOn, done: (x) => hasLog(x, 'stock-lure-delete-skipped', 'lot') && chatSends(x).length >= 1 });
  assert.equal(r.deletes.length, 0); noKick(r); assert.ok(chatSends(r).length >= 1);
  assert.ok(r.logs.some((x) => x.action === 'stock-lure-delete-skipped' && x.reason === 'warn-only'));
  assert.ok(r.logs.some((x) => x.action === 'stock-lure-kick-blocked' && x.reason === 'warn-only'));
});

test('e noDeleteChats：不刪不踢', async () => {
  const r = await run({ config: base({ questionRedact: { noDeleteChats: ['cA'] } }), setup: flagOn, done: (x) => hasLog(x, 'stock-lure-delete-skipped', 'lot') });
  assert.equal(r.deletes.length, 0); noKick(r);
  assert.ok(r.logs.some((x) => x.action === 'stock-lure-delete-skipped' && x.reason === 'no-delete-permission'));
});

test('f excludeChats：不刪不踢不發通知（只記錄）', async () => {
  const r = await run({ config: base({ kickScope: { excludeChats: ['cA'] } }), setup: flagOn, done: (x) => hasLog(x, 'stock-lure-delete-skipped', 'lot') });
  noActions(r);
  assert.ok(r.logs.some((x) => x.action === 'stock-lure-delete-skipped' && x.reason === 'chat-policy'));
  assert.ok(r.logs.some((x) => x.action === 'stock-lure-kick-blocked' && x.reason === 'kick-scope-excluded'));
});

test('g GUARD_NO_KICK_CHATS 含 cA：不踢，退回刪文，kick-blocked no-kick-chats', async () => {
  const r = await run({ config: base(), setup: (dir) => { flagOn(dir); writeFileSync(join(dir, 'no-kick-chats'), 'cA\n'); }, done: deleted });
  assert.equal(r.deletes.length, 1); noKick(r);
  assert.ok(r.logs.some((x) => x.action === 'stock-lure-kick-blocked' && x.reason === 'no-kick-chats'));
  assert.ok(!hasLog(r, 'stock-lure-kick-exception'));
});

for (const [label, config, fields] of [
  ['senderRole 管理員', {}, { senderRole: 'admin' }],
  ['白名單', { whitelist: ['pRegular'] }, {}],
]) test(`h ${label}：什麼都不做，無 stock-lure-flag`, async () => {
  const r = await run({ config: base(config), setup: flagOn, done: () => true }, STOCK(), fields);
  noActions(r); assert.ok(!hasLog(r, 'stock-lure-flag'));
});

test('i 正常股市新聞討論（無加賴無暗號）→ 0 刪 0 踢，無 stock-lure-flag', async () => {
  const r = await run({ config: base(), setup: flagOn, done: () => true }, NORMAL);
  assert.equal(r.deletes.length, 0); noKick(r); assert.ok(!hasLog(r, 'stock-lure-flag'));
});

test('j 提醒型引用 → 0 刪 0 踢，無 stock-lure-flag', async () => {
  const r = await run({ config: base(), setup: flagOn, done: () => true }, REMIND);
  assert.equal(r.deletes.length, 0); noKick(r); assert.ok(!hasLog(r, 'stock-lure-flag'));
});

test('k stockLure.enabled=false：無 stock-lure-flag，照舊 friend-add-note（回歸舊行為）', async () => {
  const r = await run({ config: base({ stockLure: { enabled: false } }), setup: flagOn, done: (x) => x.logs.some((l) => l.action === 'friend-add-note') });
  assert.ok(!hasLog(r, 'stock-lure-flag')); assert.ok(hasLog(r, 'friend-add-note'));
  assert.equal(r.deletes.length, 0); noKick(r);
});

test('l1 soft（股票＋加賴＋url.kr，無暗號）雙模型 SCAM：不再 friend-add-note，改走 short-lineoa', async () => {
  const r = await run({ ...DUAL, config: base({ groupPolicies: bothGroups }), setup: flagOn, done: (x) => x.deletes.length >= 1 && hasLog(x, 'short-lineoa-deleted', 'lot') }, SOFT, { channelId: 'cB' });
  assert.ok(!hasLog(r, 'friend-add-note')); assert.ok(!hasLog(r, 'stock-lure-flag'));
  assert.ok(hasLog(r, 'short-lineoa-flag', 'lot'));
  assert.equal(r.deletes.length, 1); noKick(r);
});

test('l2 soft 但雙模型 OK：不刪不踢，也不是 friend-add-note', async () => {
  const r = await run({ ...BOTH_OK, config: base(), setup: flagOn, done: () => true }, SOFT);
  assert.ok(!hasLog(r, 'friend-add-note')); assert.ok(!hasLog(r, 'stock-lure-flag'));
  assert.equal(r.deletes.length, 0); noKick(r);
});

test('m 一般加好友：仍是 friend-add-note，0 刪 0 踢（回歸）', async () => {
  const r = await run({ config: base(), setup: flagOn, done: (x) => x.logs.some((l) => l.action === 'friend-add-note') }, FRIEND);
  assert.ok(hasLog(r, 'friend-add-note')); assert.ok(!hasLog(r, 'stock-lure-flag'));
  assert.equal(r.deletes.length, 0); noKick(r);
});

test('n 重送同 messageId：只踢一次', async () => {
  const m = msg('lot', { text: STOCK() });
  const r = await runGuard({ config: base(), setup: flagOn, done: (x) => x.removes.length >= 1, live: [m, m] });
  assert.equal(r.removes.length, 1);
  assert.equal(r.logs.filter((x) => x.action === 'stock-lure-kick-exception').length, 1);
});

test('o kill switch 開：0 刪 0 踢 0 send，日誌有 kill-switch 阻擋', async () => {
  const killed = (x) => x.logs.some((l) => (l.action === 'stock-lure-delete-skipped' && l.reason === 'kill-switch') || (l.action === 'stock-lure-kick-blocked' && l.reason === 'kill-switch'));
  const r = await run({ config: base({ enforcement: { killSwitch: true } }), setup: flagOn, done: killed });
  noActions(r); assert.ok(killed(r));
  assert.ok(!hasLog(r, 'stock-lure-kick-exception'));
});

// ───────── 暖場文、無連結變體、誤判、Tao、learnOnly ─────────
const summary = (x) => hasLog(x, 'warmup-summary');
const warmups = (n, now, extra = {}) => Array.from({ length: n }, (_, i) => msg(`w${i + 1}`, { senderId: 'pSpam', senderName: '試機者', text: '1', createdAt: now - 80_000 + i * 4_000, ...extra }));
const delCount = (r, id) => r.deletes.filter((d) => d.messageId === id).length + r.removes.filter((d) => d.messageId === id && d.deleteMessage).length;
const allDeleted = (x, ids) => ids.every((id) => delCount(x, id) >= 1);
const onlyOnce = (r, ids) => { for (const id of ids) assert.equal(delCount(r, id), 1, `${id} 應剛好刪一次：${JSON.stringify([r.deletes, r.removes])}`); };

test('p-i 主群無連結「+@111fakex 飆股」假資料：前 6 則「1」被靜默刪（各一次），m1 踢人，m2 後續處理不再踢', async () => {
  const now = Date.now();
  const W = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'];
  const live = [
    ...warmups(6, now),
    msg('m1', { senderId: 'pSpam', senderName: '試機者', text: '小資族群組不收費，+@111fakex 領每週 20% 飆股', createdAt: now - 10_000 }),
    msg('m2', { senderId: 'pSpam', senderName: '試機者', text: '最新飆股名單 url.kr/FkOa1', createdAt: now - 3_000 }),
  ];
  const r = await runGuard({ config: base(), setup: flagOn, live, done: (x) => summary(x) && allDeleted(x, W) && x.logs.some((l) => l.messageId === 'm2') });
  assert.equal(r.removes.length, 1); assert.equal(r.removes[0].messageId, 'm1');
  assert.ok(hasLog(r, 'stock-lure-kick', 'm1'));
  onlyOnce(r, W);
  const wd = r.logs.filter((x) => x.action === 'warmup-deleted');
  assert.ok(wd.every((x) => x.tag === 'stock-lure' && x.lureMessageId === 'm1'), JSON.stringify(wd));
  const wdIds = wd.map((x) => x.messageId);
  assert.equal(new Set(wdIds).size, wdIds.length);
  for (const id of W) assert.ok(wdIds.includes(id), `${id} 應為 warmup-deleted：${JSON.stringify(wdIds)}`);
  // warmup 不造成群內通知
  const notified = r.logs.filter((x) => x.action === 'notified');
  assert.ok(notified.every((x) => !wdIds.includes(x.messageId)), JSON.stringify(notified));
  assert.ok(r.logs.some((x) => x.messageId === 'm2' && /followup|deleted/.test(x.action)) || r.deletes.some((d) => d.messageId === 'm2'));
});

test('p-ii 黃仁勳案（cB 只刪）：前 3 則被靜默刪；10 分鐘外與別人的不刪；不踢；warmup 不發群內訊息', async () => {
  const now = Date.now();
  const who = { senderId: 'pSpam', senderName: '試機者', channelId: 'cB' };
  const live = [
    msg('old', { ...who, text: '大家早安今天天氣很好', createdAt: now - 11 * 60_000 }),
    msg('n1', { ...who, text: '早安，今天要加班嗎', createdAt: now - 5 * 60_000 }),
    msg('n2', { ...who, text: '中午想吃便當', createdAt: now - 3 * 60_000 }),
    msg('n3', { ...who, text: '下午有人要喝飲料嗎', createdAt: now - 45_000 }),
    msg('oth', { channelId: 'cB', senderId: 'pOther', senderName: '別人', text: '我也想喝飲料', createdAt: now - 30_000 }),
    msg('lot', { ...who, text: STOCK(), createdAt: now }),
  ];
  const N = ['n1', 'n2', 'n3'];
  const r = await runGuard({ config: base({ groupPolicies: bothGroups }), setup: flagOn, live, done: (x) => summary(x) && deleted(x) && allDeleted(x, N) });
  noKick(r);
  onlyOnce(r, [...N, 'lot']);
  const wdIds = r.logs.filter((x) => x.action === 'warmup-deleted').map((x) => x.messageId);
  for (const id of ['n1', 'n2']) assert.ok(wdIds.includes(id), JSON.stringify(wdIds));
  assert.equal(new Set(wdIds).size, wdIds.length);
  assert.ok(wdIds.every((id) => N.includes(id)), JSON.stringify(wdIds));
  assert.deepEqual(r.deletes.map((d) => d.messageId).sort(), ['lot', 'n1', 'n2', 'n3']);
  assert.equal(delCount(r, 'old'), 0); assert.equal(delCount(r, 'oth'), 0);
  const notified = r.logs.filter((x) => x.action === 'notified');
  assert.ok(notified.every((x) => !wdIds.includes(x.messageId)), JSON.stringify(notified));
});

test('p-iii 既有 short-lineoa（雙模型 SCAM、cB）：前 2 則被刪各一次，warmup-deleted tag short-lineoa', async () => {
  const now = Date.now();
  const who = { senderId: 'pSpam', senderName: '試機者', channelId: 'cB' };
  const live = [
    msg('w1', { ...who, text: '大家好', createdAt: now - 3 * 60_000 }),
    msg('w2', { ...who, text: '今天天氣真好', createdAt: now - 45_000 }),
    msg('lot', { ...who, text: SOFT, createdAt: now }),
  ];
  const W = ['w1', 'w2'];
  const r = await runGuard({ ...DUAL, config: base({ groupPolicies: bothGroups }), setup: flagOn, live, done: (x) => summary(x) && allDeleted(x, W) && hasLog(x, 'short-lineoa-flag', 'lot') });
  assert.ok(hasLog(r, 'short-lineoa-flag', 'lot'));
  onlyOnce(r, W);
  const wd = r.logs.filter((x) => x.action === 'warmup-deleted');
  const wdIds = wd.map((x) => x.messageId);
  assert.ok(wdIds.includes('w1'), JSON.stringify(wd));
  assert.equal(new Set(wdIds).size, wdIds.length);
  assert.ok(wd.every((x) => W.includes(x.messageId) && x.tag === 'short-lineoa'), JSON.stringify(wd));
  noKick(r);
});

for (const [label, config, reason] of [
  ['warnOnly', base({ groupPolicies: { cA: { kickMode: 'notify', warnOnly: true } } }), 'warn-only'],
  ['noDeleteChats', base({ questionRedact: { noDeleteChats: ['cA'] } }), 'no-delete-permission'],
  ['excludeChats', base({ kickScope: { excludeChats: ['cA'] } }), 'kick-scope-excluded'],
]) test(`p-iv 試機在 ${label} 群：0 個 message:delete，warmup-delete-skipped ${reason}`, async () => {
  const now = Date.now();
  const live = [
    msg('w1', { senderId: 'pSpam', text: '大家好', createdAt: now - 60_000 }),
    msg('w2', { senderId: 'pSpam', text: '今天天氣真好', createdAt: now - 30_000 }),
    msg('lot', { senderId: 'pSpam', text: STOCK(), createdAt: now }),
  ];
  const r = await runGuard({ config, setup: flagOn, live, done: (x) => x.logs.some((l) => l.action === 'warmup-delete-skipped') });
  assert.equal(r.deletes.length, 0); noKick(r);
  assert.ok(r.logs.some((x) => x.action === 'warmup-delete-skipped' && x.reason === reason), JSON.stringify(r.logs.filter((x) => /warmup/.test(x.action))));
  assert.ok(!hasLog(r, 'warmup-deleted'));
});

test('p-iv-b learnOnly 群：試機訊息與引流都不處理（0 刪 0 踢 0 send）', async () => {
  const now = Date.now();
  const live = [msg('w1', { senderId: 'pSpam', text: '大家好', createdAt: now - 30_000 }), msg('lot', { senderId: 'pSpam', text: STOCK(), createdAt: now })];
  const r = await runGuard({ config: base({ groupPolicies: { cA: { kickMode: 'notify', learnOnly: true } } }), setup: flagOn, live, done: () => true });
  noActions(r); assert.ok(!hasLog(r, 'warmup-deleted'));
});

test('p-ix warmupMinutes=1：3 分鐘前的訊息不刪（正數才採用）', async () => {
  const now = Date.now();
  const live = [
    msg('w1', { senderId: 'pSpam', text: '大家好', createdAt: now - 180_000 }),
    msg('lot', { senderId: 'pSpam', text: STOCK(), createdAt: now }),
  ];
  const r = await runGuard({ config: base({ stockLure: { warmupMinutes: 1 } }), setup: flagOn, live, done: (x) => x.removes.length >= 1 });
  assert.equal(r.removes.length, 1);
  assert.equal(delCount(r, 'w1'), 0); assert.ok(!hasLog(r, 'warmup-deleted'));
});

test('p-x enabled=false：不做暖場刪除（回舊行為）', async () => {
  const now = Date.now();
  const live = [
    msg('w1', { senderId: 'pSpam', text: '大家好', createdAt: now - 30_000 }),
    msg('lot', { senderId: 'pSpam', text: STOCK(), createdAt: now }),
  ];
  const r = await runGuard({ config: base({ stockLure: { enabled: false } }), setup: flagOn, live, done: (x) => hasLog(x, 'friend-add-note') });
  assert.equal(delCount(r, 'w1'), 0); assert.ok(!hasLog(r, 'warmup-deleted')); assert.ok(!hasLog(r, 'stock-lure-flag'));
});

test('p-v-1 無連結變體（拆字 LINE＋破括號暗號）在 cA → 踢', async () => {
  const r = await run({ config: base(), setup: flagOn, done: (x) => x.removes.length >= 1 }, '台股飆股群不收費 加 L I N E：@abc123 傳【7】7 7】');
  assert.equal(r.removes.length, 1); assert.ok(hasLog(r, 'stock-lure-kick', 'lot'));
});

test('p-v-2 旅行社無連結變體在 cB → 刪不踢', async () => {
  const r = await run({ config: base({ groupPolicies: bothGroups }), setup: flagOn, done: deleted }, '超便宜包團 保證獲利 加賴：tour88 私訊【777】', { channelId: 'cB' });
  assert.equal(r.deletes.length, 1); noKick(r); assert.ok(hasLog(r, 'stock-lure-flag', 'lot'));
});

for (const [label, text] of [
  ['提及他人', '@小明 台股今天好熱'],
  ['股市新聞無加賴暗號', '黃仁勳卸任了，台股明天怎麼看？'],
  ['一般團購私訊', '團購開跑，想要的私訊我「我要」'],
  ['Pionex官方 LINE@', '飆股跟單教學 加賴 @021gojrr 傳【777】'],
]) test(`p-vi 誤判：${label} → 0 刪 0 踢、無 stock-lure-flag`, async () => {
  const r = await run({ config: base(), setup: flagOn, done: () => true }, text);
  assert.equal(r.deletes.length, 0); noKick(r); assert.ok(!hasLog(r, 'stock-lure-flag'));
});

for (const [label, config, fields] of [
  ['管理員 ADMIN', {}, { senderRole: 'ADMIN' }],
  ['白名單', { whitelist: ['pSpam'] }, {}],
]) test(`p-vi ${label}（前面有試機訊息）發引流 → 0 刪 0 踢`, async () => {
  const now = Date.now();
  const live = [
    msg('w1', { senderId: 'pSpam', text: '大家好', createdAt: now - 30_000, ...fields }),
    msg('lot', { senderId: 'pSpam', text: STOCK(), createdAt: now, ...fields }),
  ];
  const r = await runGuard({ config: base(config), setup: flagOn, live, done: () => true });
  noActions(r); assert.ok(!hasLog(r, 'stock-lure-flag')); assert.ok(!hasLog(r, 'warmup-deleted'));
});

test('p-vii Tao 群：不踢、只刪，stock-lure-kick-blocked recorded-kick-note', async () => {
  const tao = TAO_NO_AUTO_KICK[0].chatId;
  const r = await run({
    extraChannels: [tao],
    config: { notify: { enabled: true, chats: ['cA', 'cB', tao], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 }, shortUrlLineOa: { kickChats: [tao] }, groupPolicies: taoPolicies({ [tao]: { kickMode: 'notify' } }) },
    setup: flagOn, done: deleted,
  }, STOCK(), { channelId: tao });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 1);
  assert.ok(r.logs.some((x) => x.action === 'stock-lure-kick-blocked' && x.reason === 'recorded-kick-note'));
});

// ───────── 弱語境（機票／團購／點數）：承諾字 strong、無承諾字走雙模型覆核 ─────────
const TICKET = '機票團報名中，加我 LINE 傳【0615】';
const SPLIT_SCAM_OK = { answer: 'SCAM\n測試第一層', reviewAnswer: 'OK\n測試覆核', modelName: 'claude-haiku-test' };
const OK_SCAM = { answer: 'OK\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'claude-haiku-test' };

test('q1 弱語境無承諾字、雙模型 SCAM → 按 stock-lure 處置（cB 刪文不踢，紀錄 reviewed）', async () => {
  const r = await run({ ...DUAL, config: base({ groupPolicies: bothGroups }), setup: flagOn, done: deleted }, TICKET, { channelId: 'cB' });
  assert.equal(r.deletes.length, 1); noKick(r);
  const f = r.logs.find((x) => x.action === 'stock-lure-flag' && x.messageId === 'lot');
  assert.ok(f); assert.equal(f.reviewed, true); assert.equal(f.review, 'SCAM');
});

test('q2 弱語境雙模型 SCAM、cA 在 kickChats → 內踢一次', async () => {
  const r = await run({ ...DUAL, config: base(), setup: flagOn, done: (x) => x.removes.length >= 1 }, TICKET);
  assert.equal(r.removes.length, 1); assert.ok(hasLog(r, 'stock-lure-kick', 'lot'));
});

for (const [label, opts] of [['第一層 OK', OK_SCAM], ['覆核 OK', SPLIT_SCAM_OK], ['雙 OK', BOTH_OK]]) {
  test(`q3 弱語境無承諾字、${label} → 不處置（0 刪 0 踢，無 stock-lure-flag）`, async () => {
    const r = await run({ ...opts, config: base(), setup: flagOn, done: () => true }, TICKET);
    assert.equal(r.deletes.length, 0); noKick(r); assert.ok(!hasLog(r, 'stock-lure-flag'));
  });
}

test('q4 弱語境＋承諾字（穩賺）→ strong，不需模型就刪（cB）', async () => {
  const r = await run({ ...BOTH_OK, config: base({ groupPolicies: bothGroups }), setup: flagOn, done: deleted }, '機票團 穩賺 加我 LINE 傳【0615】', { channelId: 'cB' });
  assert.equal(r.deletes.length, 1); noKick(r); assert.ok(hasLog(r, 'stock-lure-flag', 'lot'));
});

test('q5 簡體原文「+@111fakex 领每周 20%⬆️飙股」→ cA 踢', async () => {
  const r = await run({ config: base(), setup: flagOn, done: (x) => x.removes.length >= 1 }, '+@111fakex 领每周 20%⬆️飙股');
  assert.equal(r.removes.length, 1); assert.ok(hasLog(r, 'stock-lure-kick', 'lot'));
});

test('q6 單獨「免費領」＋加賴＋暗號 → 不處置', async () => {
  const r = await run({ ...DUAL, config: base(), setup: flagOn, done: () => true }, '免費領 加賴 abc123 傳【777】');
  assert.equal(r.deletes.length, 0); noKick(r); assert.ok(!hasLog(r, 'stock-lure-flag'));
});
