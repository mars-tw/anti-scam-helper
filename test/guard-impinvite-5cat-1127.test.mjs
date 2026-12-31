// 士軒 11/26 21:01「新群詐騙 假精品詐騙 色情福利詐騙 假換群詐騙 投資群詐騙 一律刪文直接踢」＋11/27 07:25「冒充管理員的人，聊天訊息也刪，但不踢」：
// 冒名／自稱小幫手＋外部群邀請（含短網址展開）那條（impersonation-invite），經確認屬五類 → 刪＋踢（含 Hao 三群、只通知群）；其餘照 9082e81。全假資料、loopback 假 LINE／LLM、mock 展開，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-impinvite-5cat-1127.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const noKick = (r) => assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
const noActions = (r) => { assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 0, JSON.stringify(r.sends)); };
const chatSends = (r) => r.sends.filter((f) => f.chatId === 'cA');
const chatSendsOf = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean)); // 守衛正在寫的最後一行可能不完整，略過（輪詢下一次再讀）
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.impinvite-5cat-1127-'));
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
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: (opts.history ?? []).filter((m) => m.channelId === f.chatId), hasMore: false });
      else if (f.type === 'message:send' && opts.rejectMentions && f.mentions?.length) sendReply({ type: 'error', ...id, code: 'MENTION_DENIED', message: 'x' });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove' && opts.kickError) sendReply({ type: 'error', ...id, code: opts.kickError, message: 'x' });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage === true });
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

// 12/25（士軒「冒用管理員名字＋確認是假換群就連人一起踢」）：下面標 DELETE_ONLY 的是「只刪不踢」的舊行為，固定關掉那條；新行為見 guard-impersonator-kick-20261225.test.mjs。
const DELETE_ONLY = { splitMove: { kickImpersonators: false } };
// ── 假資料 ──
// cH＝Hao 型（全域 notify、列在 no-kick-chats、本帳號是共同管理員）；cN＝一般只通知群（本帳號是共同管理員）；cA＝踢人群；
// cB＝本帳號沒刪除權限（noDeleteChats）；cM＝本帳號不是管理員；cW＝warnOnly（上井）；cL＝learnOnly；cX＝kickScope.excludeChats。
const EXTRA = ['cH', 'cN', 'cM', 'cW', 'cL', 'cX'];
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const selfAdmin = (c) => ({ messageId: `self-${c}`, channelId: c, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 });
const HISTORY = ['cH', 'cN', 'cA', 'cB', 'cW'].map(selfAdmin);
const cfg = (extra = {}) => ({
  protectedNames: ['Hao0321'],
  protectedIds: [{ name: 'Hao0321', ids: ['pHaoReal'] }],
  whitelist: ['pWhite'],
  groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true }, cL: { learnOnly: true } },
  kickScope: { excludeChats: ['cX'] },
  questionRedact: { noDeleteChats: ['cB'] },
  unrecognizedLink: { enabled: true },
  highRisk9: { curlFallback: false, newcomerInvite: { enabled: false }, ...(extra.highRisk9 ?? {}) }, // 12/31 規則 2（新面孔貼社群先刪）另有測試；這裡驗 11/27 原規則
  notify: { enabled: true, chats: ['cH', 'cN', 'cA', 'cB', 'cM', 'cW', 'cL', 'cX'], admins: Object.fromEntries(['cH', 'cN', 'cA', 'cB', 'cM', 'cW', 'cX'].map((c) => [c, ADMINS])), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'highRisk9')),
});
const ADMIN_MSGS = ['cH', 'cN', 'cA', 'cB', 'cM', 'cW'].map((c) => msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
const setup = (dir) => writeFileSync(join(dir, 'no-kick-chats'), 'cH\n');
const go = (live, opts = {}) => runGuard({ extraChannels: EXTRA, setup, history: HISTORY, ...opts, config: cfg(opts.config ?? {}), live: [...ADMIN_MSGS, ...live] });
const idx = (r, pred) => r.frames.findIndex(pred);
const handled = (id) => (s) => s.logs.some((x) => x.messageId === id && /^(impersonation-invite-handled|impersonation-score-only|removed)$/.test(x.action));
const removeOf = (r, id) => r.removes.filter((f) => f.messageId === id);
const deleted = (r, id) => r.deletes.filter((f) => f.messageId === id);
const sk = (r, id) => r.logs.find((x) => x.action === 'impersonation-invite-five-category-skip' && x.messageId === id);
const kl = (r, id) => r.logs.find((x) => x.action === 'impersonation-invite-five-category-kick' && x.messageId === id);
// 11/27 07:01／07:13 那兩型（原本暱稱「小幫手-」）。Grok Bot 15:56 裁定 1：冒名邀請踢人的暱稱字樣只認「管理員」「小編」，
// 所以走冒名路徑（impersonation-invite-five-category-kick）的測試改用「管理員- 娜娜」「小編- Puff」；「小幫手」「客服」改走一般暱稱路徑，見 H 段新增測試。
const NANA = { senderId: 'pFakeNana', senderName: '管理員- 娜娜' };
const PUFF = { senderId: 'pFakePuff', senderName: '小編- Puff' };
const HELPER = { senderId: 'pFakeHelper', senderName: '小幫手- 娜娜' };
const NEW_TEXT = '各位請統一加入新群，大家盡快 https://line.me/ti/g2/FkNewGrpImp1127';
const NEW_SHORT = '請大家統一加入新群 https://urlvanish.com/PufNew';
/** 踢人（連同這則一起刪）＋群內有「移出」通知；本機旗標不外流。 */
function assertKicked(r, id, chatId, categories) {
  const kick = removeOf(r, id);
  assert.equal(kick.length, 1, `沒踢或重複踢 ${id}\n${JSON.stringify(r.logs.filter((x) => x.messageId === id).map((x) => x.action))}`);
  assert.equal(kick[0].chatId, chatId);
  assert.equal(kick[0].deleteMessage, true);
  assert.equal(kick[0].highRisk9Confirmed, undefined, '本機旗標不能送到 LINE 服務');
  assert.equal(kick[0].highRisk9Kick, undefined);
  assert.ok(r.logs.some((x) => x.action === 'removed' && x.messageId === id), '要有 removed 紀錄');
  const log = kl(r, id);
  assert.ok(log, '要有 impersonation-invite-five-category-kick 紀錄');
  for (const c of categories) assert.ok(log.categories.includes(c), JSON.stringify(log));
}

// ── A. 這次補的：確認屬五類 → 刪＋踢 ──
test('07:01 型（Hao 禁踢群 cH）：暱稱「管理員- 娜娜」貼 line.me 群邀請＋要大家搬新群 → 踢＋刪（新群）', async () => {
  const r = await go([msg('a1', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a1') });
  assertKicked(r, 'a1', 'cH', ['新群']);
});
test('07:13 型（Hao 禁踢群 cH）：「小編- Puff」貼 urlvanish 短網址、展開是群邀請＋叫大家加入新群 → 踢＋刪', async () => {
  const r = await go([msg('a2', { channelId: 'cH', ...PUFF, text: NEW_SHORT })], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a2') });
  assertKicked(r, 'a2', 'cH', ['新群']);
});
test('一般只通知群 cN（不在禁踢檔）：同樣 → 踢＋刪', async () => {
  const r = await go([msg('a3', { channelId: 'cN', ...NANA, text: NEW_TEXT })], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a3') });
  assertKicked(r, 'a3', 'cN', ['新群']);
});
test('假換群：「本群搬家，舊群即將解散，請重新加入」＋邀請 → 踢＋刪', async () => {
  const r = await go([msg('a4', { channelId: 'cH', ...NANA, text: '本群搬家，舊群即將解散，請重新加入 https://line.me/ti/g2/FkMoveImp1127' })], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a4') });
  assertKicked(r, 'a4', 'cH', ['換群']);
});
test('投資群：自稱管理員貼別群邀請、邀請頁群名「飆股報牌群」（短網址展開後讀邀請頁）→ 踢＋刪', async () => {
  const r = await go([msg('a5', { channelId: 'cH', ...PUFF, text: '大家來看看 https://urlvanish.com/PufStock' })], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a5') });
  assertKicked(r, 'a5', 'cH', ['股票推薦群']);
});
test('假精品：自稱管理員貼短網址、跳板頁標題精品、再轉群邀請，文字高仿 1:1 → 踢＋刪', async () => {
  const r = await go([msg('a6', { channelId: 'cH', ...PUFF, text: '高仿精品包包 1:1原單 https://urlvanish.com/PufLux' })], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a6') });
  assertKicked(r, 'a6', 'cH', ['假精品']);
});
test('踢完同一人再貼 → 只刪後續、不再踢第二次', async () => {
  const r = await go([msg('a7', { channelId: 'cH', ...NANA, text: NEW_TEXT }), msg('a7b', { channelId: 'cH', ...NANA, text: '再貼一次 https://line.me/ti/g2/FkNewGrpImp1127' })], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a7') && s.deletes.some((f) => f.messageId === 'a7b') });
  assertKicked(r, 'a7', 'cH', ['新群']);
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
});
test('第一則是一般群邀請（只刪不踢）、十分鐘內第二則才是新群公告 → 第二則踢＋刪', async () => {
  const r = await go([
    msg('a8a', { channelId: 'cH', ...NANA, text: '歡迎加入手機攝影同好會 https://line.me/ti/g2/FkTechGrp1126' }),
    msg('a8b', { channelId: 'cH', ...NANA, text: NEW_TEXT }),
  ], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a8b') });
  assert.equal(removeOf(r, 'a8a').length, 0);
  assertKicked(r, 'a8b', 'cH', ['新群']);
});
test('踢人失敗（NO_PERMISSION）→ 仍刪這則', async () => {
  const r = await go([msg('a9', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { kickError: 'NO_PERMISSION', done: (s) => s.logs.some((x) => x.action === 'high-risk9-deleted' && x.messageId === 'a9') });
  assert.equal(removeOf(r, 'a9').length, 1);
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-deleted' && x.messageId === 'a9' && x.after === 'kick-failed'), JSON.stringify(r.logs.filter((x) => x.messageId === 'a9').map((x) => x.action)));
  assert.equal(deleted(r, 'a9').length, 1);
});
test('踢人群 cA 照舊（既有 kickWithInvite 路徑）：只踢一次', async () => {
  const r = await go([msg('a10', { channelId: 'cA', ...NANA, text: NEW_TEXT })], { done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'a10') });
  assert.equal(removeOf(r, 'a10').length, 1, JSON.stringify(r.removes));
  assert.ok(!kl(r, 'a10'), '踢人群走既有路徑，不走五類補丁');
});

// ── B. 對抗：不踢 ──
test('真管理員本人（同 ID、senderRole）貼相同內容 → 不刪不踢', async () => {
  const r = await go([msg('b1', { channelId: 'cH', senderId: 'pAdm', senderName: '小幫手- 娜娜', senderRole: 'admin', text: NEW_TEXT })]);
  noKick(r); assert.equal(deleted(r, 'b1').length, 0, JSON.stringify(r.deletes));
});
test('真管理員（在 notify.admins 名單、沒帶 senderRole、暱稱像管理員）貼相同內容 → 不刪不踢', async () => {
  const r = await go([msg('b1b', { channelId: 'cH', senderId: 'pAdm', senderName: '小幫手- 娜娜', text: NEW_TEXT })]);
  noKick(r); assert.equal(deleted(r, 'b1b').length, 0, JSON.stringify(r.deletes));
});
test('受保護 ID（protectedIds，真 Hao）暱稱像管理員貼相同內容 → 不刪不踢', async () => {
  const r = await go([msg('b2', { channelId: 'cH', senderId: 'pHaoReal', senderName: '小幫手- 娜娜', text: NEW_TEXT })]);
  noKick(r); assert.equal(deleted(r, 'b2').length, 0, JSON.stringify(r.deletes));
});
test('白名單 ID 暱稱像管理員貼相同內容 → 不踢', async () => {
  const r = await go([msg('b3', { channelId: 'cH', senderId: 'pWhite', senderName: '小幫手- 娜娜', text: NEW_TEXT })]);
  noKick(r);
});
test('完全同名受保護暱稱（Hao0321、不同 ID）貼新群邀請 → 不踢（受保護名字永不踢，維持 9082e81）', async () => {
  const r = await go([msg('b4', { channelId: 'cH', senderId: 'pFakeHaoExact', senderName: 'Hao0321', text: NEW_TEXT })]);
  noKick(r);
});
test('名字相似受保護名（Hao0321c%）直貼新群邀請（邀請頁確認新群）→ 15:56 裁定 2：與短網址同樣走 high-risk9 經確認五類例外（不走冒名路徑）；完全同名 Hao0321 另有 b4 永不踢', async () => {
  const r = await go([msg('b5', { channelId: 'cH', senderId: 'pFakeHaoSim', senderName: 'Hao0321c%', text: NEW_TEXT }), msg('b5s', { channelId: 'cH', senderId: 'pFakeHaoSim2', senderName: 'Hao0321c%', text: NEW_SHORT })], { done: (s) => s.logs.some((x) => x.messageId === 'b5' && x.action === 'removed') && s.logs.some((x) => x.messageId === 'b5s' && x.action === 'removed') });
  assert.equal(removeOf(r, 'b5').length, 1); assert.equal(removeOf(r, 'b5s').length, 1, '直貼與短網址結果要一致');
  assert.ok(!kl(r, 'b5') && !kl(r, 'b5s'), '不走冒名五類踢');
});
test('暱稱像管理員但短網址讀不到（展開失敗）→ 不踢', async () => {
  const r = await go([msg('b6', { channelId: 'cH', ...PUFF, text: '請大家統一加入新群 https://urlvanish.com/PufDead' })]);
  noKick(r);
});
test('暱稱像管理員貼一般群邀請（邀請頁「手機攝影同好會」、非五類、文字也不是搬家文）→ 12:07 收窄：不刪不踢', async () => {
  const r = await go([msg('b7', { channelId: 'cH', ...PUFF, text: '大家看看 https://urlvanish.com/PufTech' })], { done: (s) => s.logs.some((x) => x.action === 'impersonation-invite-narrow-skip' && x.messageId === 'b7') });
  noKick(r);
  assert.equal(deleted(r, 'b7').length, 0, JSON.stringify(r.logs.filter((x) => x.messageId === 'b7').map((x) => x.action)));
});
test('暱稱像管理員貼一般群邀請文字（沒有換群／新群字眼、邀請頁是攝影同好會）→ 不刪不踢', async () => {
  const r = await go([msg('b8', { channelId: 'cH', ...NANA, text: '歡迎加入我們的攝影同好會 https://line.me/ti/g2/FkTechGrp1126' })], { done: (s) => s.logs.some((x) => x.action === 'impersonation-invite-narrow-skip' && x.messageId === 'b8') });
  noKick(r); assert.equal(deleted(r, 'b8').length, 0);
});
test('提醒口氣（「小心詐騙，不要加入這個新群」）貼邀請（一般暱稱路徑）→ 不踢', async () => {
  const r = await go([msg('b9', { channelId: 'cH', ...HELPER, text: '小心詐騙！不要加入這個新群 https://line.me/ti/g2/FkNewGrpImp1127' })]);
  noKick(r);
});
test('上井型 warnOnly 群 → 不刪不踢', async () => {
  const r = await go([msg('b10', { channelId: 'cW', ...NANA, text: NEW_TEXT })], { done: (s) => s.sends.some((f) => f.chatId === 'cW') });
  noKick(r); assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes));
});
test('learnOnly／excludeChats 群 → 不刪不踢（learnOnly 不發話；excludeChats 維持 9082e81 只通知）', async () => {
  const r = await go([msg('b11', { channelId: 'cL', ...NANA, text: NEW_TEXT }), msg('b11b', { channelId: 'cX', ...NANA, text: NEW_TEXT })]);
  noKick(r); assert.equal(r.deletes.length, 0); assert.equal(r.sends.filter((f) => f.chatId === 'cL').length, 0, JSON.stringify(r.sends));
});
test('沒刪除權限的群（noDeleteChats）→ 不踢', async () => {
  const r = await go([msg('b12', { channelId: 'cB', ...NANA, text: NEW_TEXT })], { done: (s) => s.sends.some((f) => f.chatId === 'cB') });
  noKick(r);
});
test('本帳號不是該群管理員（沒有踢人權限）→ 不踢（照 9082e81 只刪）', async () => {
  const r = await go([msg('b13', { channelId: 'cM', ...NANA, text: NEW_TEXT })], { config: DELETE_ONLY, done: handled('b13') });
  noKick(r);
});
test('kill switch → 不踢不刪', async () => {
  const r = await go([msg('b14', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { config: { enforcement: { killSwitch: true } } });
  noKick(r); assert.equal(r.deletes.length, 0);
});
test('dryRun → 不踢不刪', async () => {
  const r = await go([msg('b15', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { config: { dryRun: true } });
  noKick(r); assert.equal(r.deletes.length, 0);
});
test('deleteMessage=false → 不踢', async () => {
  const r = await go([msg('b16', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { config: { deleteMessage: false } });
  noKick(r);
});
test('只是同名／相近名（Hao0321c%）貼一般連結 → 12:07 收窄：不刪不踢（9082e81 會刪）', async () => {
  const r = await go([msg('b17', { channelId: 'cH', senderId: 'pFakeHaoSim2', senderName: 'Hao0321c%', text: '大家看這篇 https://news.example.test/n' })], { done: (s) => s.logs.some((x) => x.action === 'high-risk9-impersonation-hold' || x.action === 'none' ? x.messageId === 'b17' : false) });
  noKick(r); assert.equal(deleted(r, 'b17').length, 0);
  assert.ok(!r.logs.some((x) => x.messageId === 'b17' && /impersonation-deleted/.test(x.action)));
});
test('暱稱像管理員只貼一般網站連結 → 不踢', async () => {
  const r = await go([msg('b18', { channelId: 'cH', ...NANA, text: '看這篇 https://news.example.test/n' })]);
  noKick(r);
});
test('一般成員（非冒名）貼新群邀請 → 不走本補丁（不踢）', async () => {
  const r = await go([msg('b19', { channelId: 'cN', senderId: 'pRegular', senderName: '一般成員', text: NEW_TEXT })]);
  assert.ok(!kl(r, 'b19'));
});

// ── C. 開關 ──
test('開關 highRisk9.impersonationInviteFiveCategoryKick=false → 回 9082e81：只刪不踢', async () => {
  const r = await go([msg('c1', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { config: { ...DELETE_ONLY, highRisk9: { impersonationInviteFiveCategoryKick: false } }, done: handled('c1') });
  noKick(r); assert.equal(deleted(r, 'c1').length, 1, JSON.stringify(r.logs.filter((x) => x.messageId === 'c1').map((x) => x.action)));
  assert.ok(!kl(r, 'c1'));
});
test('開關 highRisk9.confirmedKickOverride=false → 同樣回只刪不踢', async () => {
  const r = await go([msg('c2', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { config: { highRisk9: { confirmedKickOverride: false } }, done: handled('c2') });
  noKick(r);
});

// ── D. 線上 config 型（impersonation.kickWithInvite=false、kickMode=notify）──
test('線上 config 型（kickWithInvite:false）：五類仍踢＋刪（五類不看 kickWithInvite）', async () => {
  const r = await go([msg('d1', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { config: { impersonation: { kick: false, kickWithInvite: false } }, done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'd1') });
  assertKicked(r, 'd1', 'cH', ['新群']);
});
test('線上 config 型（kickWithInvite:false）：一般群邀請（非搬家文、非五類）不刪不踢', async () => {
  const r = await go([msg('d2', { channelId: 'cH', ...NANA, text: '歡迎加入我們的攝影同好會 https://line.me/ti/g2/FkTechGrp1126' })], { config: { impersonation: { kick: false, kickWithInvite: false } }, done: (s) => s.logs.some((x) => x.action === 'impersonation-invite-narrow-skip' && x.messageId === 'd2') });
  noKick(r); assert.equal(deleted(r, 'd2').length, 0);
});

// ── E. 12:07／12:08 收窄：冒名＝暱稱寫管理員／小編等字樣 ＋ 搬家文（換群／新群／詐騙太多要搬到新地方）或連結確認是這類群 ──
// config 基準（Grok Bot 12:09／12:12）：highRisk9.impersonationDelete:false；pa52e6d4…（星語）已加 protectedIds——測試裡的 STAR 故意「不在 protectedIds／白名單」，證明不靠保護名單也不刪。
const STAR_ID = 'pStarNotProtected';
const STAR = { senderId: STAR_ID, senderName: '星語' };
const AGNES = ['看看這個 https://agnes-ai.com/zh', '這個工具不錯 https://agnes-ai.com/pricing', '教學在這 https://agnes-ai.com/docs', '大家參考 https://www.agnes-ai.com/blog'];
const STAR_CFG = { protectedNames: ['Hao0321', '星語'], highRisk9: { impersonationDelete: false } };
const none = (r, ids) => { noKick(r); for (const id of ids) assert.equal(deleted(r, id).length, 0, `${id} 不該被刪\n${JSON.stringify(r.logs.filter((x) => x.messageId === id).map((x) => x.action))}`); };
test('11:51 型：同名（星語＝受保護名、不同 ID、不在保護名單）連貼 4 則 agnes-ai.com 一般網站 → 不刪不踢，也不連刪', async () => {
  const ids = ['e1', 'e2', 'e3', 'e4'];
  const r = await go(ids.map((id, i) => msg(id, { channelId: 'cH', ...STAR, text: AGNES[i] })), { config: STAR_CFG, done: (s) => ids.every((id) => s.logs.some((x) => x.messageId === id && x.action === 'link-read-normal')) });
  none(r, ids);
  assert.ok(!r.logs.some((x) => /impersonation-(deleted|invite-handled)/.test(x.action)), JSON.stringify(r.logs.map((x) => x.action)));
});
test('同名（星語）同一則 agnes 連結在一般只通知群 cN 也不動；開 impersonationDelete 預設值也一樣（收窄蓋過舊刪文）', async () => {
  const r = await go([msg('e5', { channelId: 'cN', ...STAR, text: AGNES[0] })], { config: { protectedNames: ['Hao0321', '星語'] }, done: (s) => s.logs.some((x) => x.messageId === 'e5' && x.action === 'link-read-normal') });
  none(r, ['e5']);
});
test('「ｼ星語」（暱稱沒寫管理員／小編）貼 agnes 連結 → 不動', async () => {
  const r = await go([msg('e6', { channelId: 'cH', senderId: 'pStarFake', senderName: 'ｼ星語', text: AGNES[0] })], { config: STAR_CFG, done: (s) => s.logs.some((x) => x.messageId === 'e6' && x.action === 'link-read-normal') });
  none(r, ['e6']);
});
test('e7 同名（星語，暱稱沒寫管理員／小編）貼新群邀請（五類經確認）→ 不走冒名刪踢；舊 forged-name-delete 依「邀請確認五類」只刪、不踢', async () => {
  const r = await go([msg('e7', { channelId: 'cH', ...STAR, text: NEW_TEXT })], { config: STAR_CFG, done: (s) => s.logs.some((x) => x.messageId === 'e7' && x.action === 'forged-name-narrow-qualified') && deleted(s, 'e7').length > 0 });
  noKick(r);
  assert.ok(!kl(r, 'e7'));
  const q = r.logs.find((x) => x.messageId === 'e7' && x.action === 'forged-name-narrow-qualified');
  assert.equal(q.by, 'five-category'); assert.ok(q.categories.includes('新群'), JSON.stringify(q));
  assert.equal(deleted(r, 'e7').length, 1);
  assert.ok(!r.logs.some((x) => x.messageId === 'e7' && /^(impersonation-invite-handled|high-risk9-impersonation-deleted)$/.test(x.action)));
});
test('暱稱寫「管理員」但貼一般分享（沒有連結）→ 不動', async () => {
  const r = await go([msg('e8', { channelId: 'cH', senderId: 'pAdminNick', senderName: '管理員', text: '大家今天有人試過新的寫作方法嗎，分享一下心得' })], { config: STAR_CFG });
  none(r, ['e8']);
});
test('暱稱寫「管理員」貼 agnes 一般網站連結（link-read-normal 不算引流）→ 不動', async () => {
  const r = await go([msg('e9', { channelId: 'cH', senderId: 'pAdminNick', senderName: '管理員', text: AGNES[0] })], { config: STAR_CFG, done: (s) => s.logs.some((x) => x.messageId === 'e9' && x.action === 'impersonation-invite-narrow-skip') });
  none(r, ['e9']);
  assert.ok(!r.logs.some((x) => x.messageId === 'e9' && /impersonation-score-only|notified/.test(x.action)), '連評分提示也不該發');
});
test('暱稱寫「小編」貼一般群邀請（邀請頁是攝影同好會）→ 不動', async () => {
  const r = await go([msg('e10', { channelId: 'cH', senderId: 'pEditor', senderName: '小編', text: '推薦大家 https://line.me/ti/g2/FkTechGrp1126' })], { config: STAR_CFG, done: (s) => s.logs.some((x) => x.action === 'impersonation-invite-narrow-skip' && x.messageId === 'e10') });
  none(r, ['e10']);
});
test('暱稱寫「管理員」＋搬家文（詐騙太多要移到新的地方，無連結）→ 刪、不踢（文字未經確認五類）', async () => {
  const r = await go([msg('e11', { channelId: 'cH', senderId: 'pAdminMove', senderName: '群管理員', text: '因為詐騙太多，群組要移到新的地方，請大家盡快加我 LINE' })], { config: STAR_CFG, done: (s) => s.logs.some((x) => x.action === 'high-risk9-impersonation-deleted' && x.messageId === 'e11') });
  noKick(r); assert.equal(deleted(r, 'e11').length, 1, JSON.stringify(r.logs.filter((x) => x.messageId === 'e11').map((x) => x.action)));
});
test('同一個冒名者：第一則搬家文被刪，之後的一般聊天不連刪', async () => {
  const r = await go([
    msg('e12', { channelId: 'cH', senderId: 'pAdminMove2', senderName: '群管理員', text: '因為詐騙太多，群組要移到新的地方，請大家盡快加我 LINE' }),
    msg('e13', { channelId: 'cH', senderId: 'pAdminMove2', senderName: '群管理員', text: '今天天氣很好' }),
  ], { config: STAR_CFG, done: (s) => s.logs.some((x) => x.action === 'high-risk9-impersonation-deleted' && x.messageId === 'e12') });
  noKick(r); assert.equal(deleted(r, 'e12').length, 1); assert.equal(deleted(r, 'e13').length, 0);
});
test('暱稱「管理員」＋新群邀請（五類確認）仍刪＋踢（07:01 型在收窄版的判法）', async () => {
  const r = await go([msg('e14', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { config: STAR_CFG, done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'e14') });
  assertKicked(r, 'e14', 'cH', ['新群']);
});
test('暱稱「管理員」＋短網址展開成新群邀請（五類確認，07:13 型）仍刪＋踢', async () => {
  const r = await go([msg('e15', { channelId: 'cH', ...PUFF, text: NEW_SHORT })], { config: STAR_CFG, done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'e15') });
  assertKicked(r, 'e15', 'cH', ['新群']);
});
test('收窄開關 highRisk9.impersonationNarrowScope=false → 回 9e3b292：同名（星語）貼一般連結照舊被刪（impersonationDelete 預設開時）', async () => {
  const r = await go([msg('e16', { channelId: 'cH', ...STAR, text: AGNES[0] })], { config: { protectedNames: ['Hao0321', '星語'], highRisk9: { impersonationNarrowScope: false } }, done: (s) => s.logs.some((x) => x.action === 'high-risk9-impersonation-deleted' && x.messageId === 'e16') });
  noKick(r); assert.equal(deleted(r, 'e16').length, 1);
});
test('真管理員（同 ID、senderRole）暱稱「管理員」貼搬家文 → 不刪不踢（收窄版）', async () => {
  const r = await go([msg('e17', { channelId: 'cH', senderId: 'pAdm', senderName: '管理員', senderRole: 'admin', text: '因為詐騙太多，群組要移到新的地方，請大家盡快加我 LINE' })], { config: STAR_CFG });
  none(r, ['e17']);
});

// ── F. Grok Bot 13:35：舊 forged-name-delete 也套收窄（同名／相近名／偽造名本身不觸發刪文與連刪）──
test('i2 型：零寬字元偽造 Hao 名貼一般群邀請（攝影同好會）→ 不刪不踢、記 forged-name-narrow-skip', async () => {
  const r = await go([msg('f1', { channelId: 'cH', senderId: 'pFakeHaoZw', senderName: 'Ha\u200bo0321', text: 'https://line.me/ti/g2/FkTechGrp1126' })], { done: (s) => s.logs.some((x) => x.messageId === 'f1' && x.action === 'forged-name-narrow-skip') });
  none(r, ['f1']);
});
test('偽造 Hao 名貼短網址、展開是一般群 → 不刪不踢', async () => {
  const r = await go([msg('f2', { channelId: 'cH', senderId: 'pFakeHaoZw2', senderName: 'Ha\u200bo0321', text: '看看 https://urlvanish.com/PufTech' })], { done: (s) => s.logs.some((x) => x.messageId === 'f2' && x.action === 'forged-name-narrow-skip') });
  none(r, ['f2']);
});
test('偽造 Hao 名第一則新群邀請（五類確認）被刪；同帳號 5 分鐘後再貼一般群短網址 → forged-name 後續不連刪、不踢', async () => {
  const r = await go([
    msg('f3', { channelId: 'cH', senderId: 'pFakeHaoZw3', senderName: 'Ha\u200bo0321', text: NEW_TEXT }),
    msg('f4', { channelId: 'cH', senderId: 'pFakeHaoZw3', senderName: 'Ha\u200bo0321', text: '再看 https://urlvanish.com/PufTech', createdAt: Date.now() + 5 * 60_000 }),
  ], { config: DELETE_ONLY, done: (s) => deleted(s, 'f3').length > 0 && s.logs.some((x) => x.messageId === 'f4' && x.action === 'forged-name-narrow-skip') });
  noKick(r); assert.equal(deleted(r, 'f3').length, 1); assert.equal(deleted(r, 'f4').length, 0, JSON.stringify(r.logs.filter((x) => x.messageId === 'f4').map((x) => x.action)));
});
test('相近名（Hao0321c%）貼新群邀請 → 不走冒名踢（暱稱沒寫管理員）；是否踢由 high-risk9 一般路徑決定（b5）', async () => {
  const r = await go([msg('f5', { channelId: 'cH', senderId: 'pFakeHaoSim5', senderName: 'Hao0321c%', text: NEW_TEXT })], { done: (s) => s.logs.some((x) => x.messageId === 'f5' && x.action === 'removed') });
  assert.ok(!kl(r, 'f5'));
  assert.ok(!r.logs.some((x) => x.messageId === 'f5' && x.action === 'impersonation-invite-handled'));
});
test('收窄開關 false → forged-name-delete 回 9e3b292：偽造 Hao 名貼一般群邀請照舊刪', async () => {
  const r = await go([msg('f6', { channelId: 'cH', senderId: 'pFakeHaoZw6', senderName: 'Ha\u200bo0321', text: 'https://line.me/ti/g2/FkTechGrp1126' })], { config: { highRisk9: { impersonationNarrowScope: false } }, done: (s) => deleted(s, 'f6').length > 0 });
  noKick(r); assert.equal(deleted(r, 'f6').length, 1);
});

// ── G. Grok Bot 14:31：暱稱字樣只認管理員／小編；同名貼一般連結即使 Meta 判 SCAM 也不發疑似冒名通知 ──
const MOVE_NOLINK = '因為詐騙太多，群組要移到新的地方，請大家盡快過來';
const quiet = (r, ids) => {
  none(r, ids);
  assert.equal(r.sends.length, 0, `不該發通知 ${JSON.stringify(r.sends)}`);
  const bad = r.logs.filter((x) => ids.includes(x.messageId) && /^(impersonation-suspect|impersonation-flag|fake-admin-notify|notified|high-risk9-impersonation$|high-risk9-impersonation-deleted|impersonation-invite-handled|removed)$/.test(x.action));
  assert.equal(bad.length, 0, JSON.stringify(bad.map((x) => ({ action: x.action, messageId: x.messageId }))));
};
test('星語貼 agnes-ai.com（同名、Meta 覆核預設 SCAM）→ 不刪不踢不通知', async () => {
  const r = await go([msg('g1', { channelId: 'cH', ...STAR, text: AGNES[0] })], { config: STAR_CFG, reviewAnswer: 'SCAM\n測試覆核', done: (s) => s.logs.some((x) => x.messageId === 'g1' && (x.action === 'link-read-normal' || x.action === 'impersonation-narrow-skip')) });
  quiet(r, ['g1']);
});
test('暱稱寫「小幫手」的人貼搬家文（無五類邀請）→ 不刪不踢不通知', async () => {
  const r = await go([msg('g2', { channelId: 'cH', senderId: 'pHelperMove', senderName: '小幫手', text: MOVE_NOLINK })], { config: STAR_CFG });
  quiet(r, ['g2']);
});
test('暱稱寫「客服」的人貼搬家文（無五類邀請）→ 不刪不踢不通知', async () => {
  const r = await go([msg('g3', { channelId: 'cH', senderId: 'pCsMove', senderName: '客服', text: MOVE_NOLINK })], { config: STAR_CFG });
  quiet(r, ['g3']);
});

// ── H. Grok Bot 15:56 裁定 2：一般暱稱「直貼」line.me 邀請，讀邀請頁群名確認五類 → 比照短網址展開，Hao 群 cH、只通知群 cN 也刪＋踢；上井 cW 直貼、短網址都不刪不踢。
// 94630dc 基準（15:34 box 差異測試）：直貼 cH／cN 刪不踢、短網址 cH／cN 刪＋踢、cW 都不動。本包只改直貼：cH／cN 變刪＋踢（開關 highRisk9.directInviteFiveCategoryKick，預設開）。
// 冒名邀請路徑（impersonation-invite-five-category-kick，只認管理員／小編）一律不觸發。
const H_EXPECT = { 'cH:direct': 1, 'cN:direct': 1, 'cW:direct': 0, 'cH:short': 1, 'cN:short': 1, 'cW:short': 0 };
const hDone = (id) => (s) => s.logs.some((x) => x.messageId === id && /^(high-risk9-(confirmed-override|deleted|notice|flag)|foreign-invite-(deleted|delete-skipped)|removed)/.test(x.action));
for (const [cid, label] of [['cH', 'Hao 禁踢群'], ['cN', '只通知群'], ['cW', '上井 warnOnly 群']]) {
  for (const kind of ['direct', 'short']) {
    test(`H 一般暱稱貼五類新群邀請（${kind === 'short' ? '短網址' : '直貼'}，${label} ${cid}）→ 直貼與短網址同樣：${H_EXPECT[`${cid}:${kind}`] ? '刪＋踢' : '不刪不踢'}，不走冒名踢`, async () => {
      const id = `h-${cid}-${kind}`;
      const r = await go([msg(id, { channelId: cid, senderId: `pOrd${cid}${kind}`, senderName: '王小明', text: kind === 'short' ? NEW_SHORT : NEW_TEXT })], { done: hDone(id) });
      const removes = removeOf(r, id).length;
      assert.ok(!kl(r, id), '冒名邀請五類踢不該觸發');
      assert.equal(removes, H_EXPECT[`${cid}:${kind}`], JSON.stringify(r.logs.filter((x) => x.messageId === id).map((x) => x.action)));
      if (cid === 'cW') { assert.equal(deleted(r, id).length, 0); noKick(r); }
      else { assert.equal(deleted(r, id).length, 1); assert.ok(r.logs.some((x) => x.messageId === id && x.action === 'high-risk9-confirmed-override')); }
      if (kind === 'direct') assert.ok(r.logs.some((x) => x.messageId === id && x.action === 'high-risk9-direct-invite-read' && x.read === 1), '直貼要讀邀請頁');
    });
  }
}
test('H 直貼＝短網址：Hao 群 cH 兩種貼法踢人數一致（各 1 次）', async () => {
  const r = await go([msg('hs-d', { channelId: 'cH', senderId: 'pOrdA', senderName: '王小明', text: NEW_TEXT }), msg('hs-s', { channelId: 'cH', senderId: 'pOrdB', senderName: '李小華', text: NEW_SHORT })], { done: (s) => hDone('hs-d')(s) && hDone('hs-s')(s) && s.logs.filter((x) => x.action === 'removed').length >= 2 });
  assert.equal(removeOf(r, 'hs-d').length, 1); assert.equal(removeOf(r, 'hs-s').length, 1);
});
test('H 假換群：一般暱稱直貼邀請（邀請頁「本群搬家」）→ cH 刪＋踢', async () => {
  const r = await go([msg('h-move', { channelId: 'cH', senderId: 'pOrdM', senderName: '王小明', text: '本群搬家，舊群即將解散，請重新加入 https://line.me/ti/g2/FkMoveImp1127' })], { done: hDone('h-move') });
  assert.equal(removeOf(r, 'h-move').length, 1); assert.ok(!kl(r, 'h-move'));
});
test('H 直貼邀請讀不到（邀請頁抓取失敗）→ 不踢（維持原狀：不確認就不踢），不走冒名踢', async () => {
  const r = await go([msg('h-dead', { channelId: 'cH', senderId: 'pOrdD', senderName: '王小明', text: '各位請統一加入新群，大家盡快 https://line.me/ti/g2/FkDeadInv1127' })], { done: (s) => s.logs.some((x) => x.messageId === 'h-dead' && x.action === 'high-risk9-direct-invite-read') && s.logs.some((x) => x.messageId === 'h-dead' && /^(notified|high-risk9-deleted|foreign-invite-flag|foreign-invite-deleted)$/.test(x.action)) });
  noKick(r); assert.ok(!kl(r, 'h-dead'));
  const rd = r.logs.find((x) => x.messageId === 'h-dead' && x.action === 'high-risk9-direct-invite-read');
  assert.equal(rd.read, 0); assert.deepEqual(rd.confirmed, []);
  assert.ok(!r.logs.some((x) => x.messageId === 'h-dead' && x.action === 'high-risk9-confirmed-override'));
});
test('H 直貼邀請是一般群（邀請頁「手機攝影同好會」、文字沒有新群／換群）→ 不刪不踢（通知照舊）', async () => {
  const r = await go([msg('h-ok', { channelId: 'cH', senderId: 'pOrdO', senderName: '王小明', text: '歡迎加入我們的攝影同好會 https://line.me/ti/g2/FkTechGrp1126' })], { done: (s) => s.logs.some((x) => x.messageId === 'h-ok' && x.action === 'high-risk9-nonscam-invite-skip') || s.logs.some((x) => x.messageId === 'h-ok' && x.action === 'high-risk9-invite-read') });
  // 士軒 11/27 09:01「不符合詐騙特徵的群組不踢不刪文」：通知照舊（94630dc 既有 foreign-invite-flag＋notified，本包沒改），只驗不刪不踢。
  noKick(r); assert.equal(deleted(r, 'h-ok').length, 0); assert.ok(!kl(r, 'h-ok'));
  assert.ok(!r.logs.some((x) => x.messageId === 'h-ok' && /^(high-risk9-direct-invite-read|high-risk9-confirmed-override|removed)$/.test(x.action)));
});
test('H 文字說新群但邀請頁是一般群（手機攝影同好會）→ 沒確認五類，不踢（只維持原狀的刪／通知）', async () => {
  const r = await go([msg('h-claim', { channelId: 'cH', senderId: 'pOrdC', senderName: '王小明', text: '各位請統一加入新群，大家盡快 https://line.me/ti/g2/FkTechGrp1126' })], { done: (s) => s.logs.some((x) => x.messageId === 'h-claim' && x.action === 'high-risk9-direct-invite-read') && s.logs.some((x) => x.messageId === 'h-claim' && /^(notified|high-risk9-deleted|foreign-invite-flag|foreign-invite-deleted)$/.test(x.action)) });
  noKick(r); assert.ok(!kl(r, 'h-claim'));
});
test('H 開關 highRisk9.directInviteFiveCategoryKick=false → 回 94630dc：直貼 cH 只刪不踢（短網址照舊踢）', async () => {
  const r = await go([msg('h-off', { channelId: 'cH', senderId: 'pOrdF', senderName: '王小明', text: NEW_TEXT }), msg('h-off-s', { channelId: 'cH', senderId: 'pOrdG', senderName: '李小華', text: NEW_SHORT })], { config: { highRisk9: { directInviteFiveCategoryKick: false } }, done: (s) => hDone('h-off')(s) && s.logs.some((x) => x.messageId === 'h-off-s' && x.action === 'removed') });
  assert.equal(removeOf(r, 'h-off').length, 0); assert.equal(removeOf(r, 'h-off-s').length, 1);
  assert.ok(!r.logs.some((x) => x.messageId === 'h-off' && x.action === 'high-risk9-direct-invite-read'));
});
test('H 直貼五類：白名單、受保護 ID、真管理員、kill switch、learnOnly、excludeChats 一樣不踢', async () => {
  const mk = (id, c, f = {}) => msg(id, { channelId: c, senderId: 'pOrdZ' + id, senderName: '王小明', text: NEW_TEXT, ...f });
  const r = await go([mk('hz1', 'cH', { senderId: 'pWhite' }), mk('hz2', 'cH', { senderId: 'pHaoReal' }), mk('hz3', 'cH', { senderId: 'pAdm', senderRole: 'admin' }), mk('hz4', 'cL'), mk('hz5', 'cX')]);
  noKick(r);
});
test('H kill switch：直貼五類不踢不刪', async () => {
  const r = await go([msg('hk', { channelId: 'cH', senderId: 'pOrdK', senderName: '王小明', text: NEW_TEXT })], { config: { enforcement: { killSwitch: true } } });
  noKick(r); assert.equal(r.deletes.length, 0);
});

// ── 15:56 裁定 1：「小幫手」「客服」不再走冒名路徑；貼五類邀請改走一般暱稱路徑（high-risk9 經確認五類）仍刪＋踢，貼沒有連結的搬家文不動。
test('小幫手貼五類新群邀請（直貼，cH）→ 仍刪＋踢，走五類路徑（high-risk9-confirmed-override），不走冒名路徑', async () => {
  const r = await go([msg('hp1', { channelId: 'cH', ...HELPER, text: NEW_TEXT })], { done: hDone('hp1') });
  assert.equal(removeOf(r, 'hp1').length, 1); assert.equal(deleted(r, 'hp1').length, 1);
  assert.ok(r.logs.some((x) => x.messageId === 'hp1' && x.action === 'high-risk9-confirmed-override'));
  assert.ok(!kl(r, 'hp1') && !sk(r, 'hp1'));
  assert.ok(!r.logs.some((x) => x.messageId === 'hp1' && /^impersonation-invite-/.test(x.action)), JSON.stringify(r.logs.filter((x) => x.messageId === 'hp1').map((x) => x.action)));
});
test('小幫手貼五類新群邀請（短網址，cN）→ 仍刪＋踢，走五類路徑', async () => {
  const r = await go([msg('hp2', { channelId: 'cN', senderId: 'pFakeHelper2', senderName: '小幫手- Puff', text: NEW_SHORT })], { done: hDone('hp2') });
  assert.equal(removeOf(r, 'hp2').length, 1); assert.ok(!kl(r, 'hp2'));
  assert.ok(r.logs.some((x) => x.messageId === 'hp2' && x.action === 'high-risk9-confirmed-override'));
});
test('客服貼五類新群邀請（直貼，cH）→ 仍刪＋踢，走五類路徑', async () => {
  const r = await go([msg('hp3', { channelId: 'cH', senderId: 'pFakeCs', senderName: '客服 小美', text: NEW_TEXT })], { done: hDone('hp3') });
  assert.equal(removeOf(r, 'hp3').length, 1); assert.ok(!kl(r, 'hp3'));
});
test('小幫手貼五類新群邀請（直貼，上井 cW）→ 不刪不踢（上井維持現狀）', async () => {
  const r = await go([msg('hp4', { channelId: 'cW', ...HELPER, text: NEW_TEXT })], { done: (s) => s.logs.some((x) => x.messageId === 'hp4' && x.action === 'notified') });
  noKick(r); assert.equal(deleted(r, 'hp4').length, 0);
});
test('小幫手貼沒有連結的搬家文（cN、預設設定）→ 不刪不踢不通知', async () => {
  const r = await go([msg('hp5', { channelId: 'cN', ...HELPER, text: MOVE_NOLINK })]);
  quiet(r, ['hp5']);
});
test('管理員貼同樣的五類新群邀請 → 仍走冒名五類踢（認得出簡體、拆字、全形、零寬寫法）', async () => {
  const names = ['管理员 阿明', '管 理 員', '管\u200b理員', '小编- 阿花', '小\u200d編', 'ＭＭ 管理員'];
  const r = await go(names.map((n, i) => msg(`hq${i}`, { channelId: 'cH', senderId: `pFakeQ${i}`, senderName: n, text: NEW_TEXT })), { done: (s) => names.every((_, i) => s.logs.some((x) => x.messageId === `hq${i}` && x.action === 'removed')) });
  for (let i = 0; i < names.length; i++) assert.equal(removeOf(r, `hq${i}`).length, 1, names[i]);
  assert.ok(names.some((_, i) => kl(r, `hq${i}`)), '至少部分走冒名五類路徑');
});

// ── Grok Bot 11/29 10:43（依士軒 11/27 12:07）：冒名暱稱字樣只認「管理員」「小編」，收窄開關關掉也一樣；只收窄冒名判斷，不動其他刪／踢／計分路徑。
const IMP_ACTION = /^(impersonation-invite-|high-risk9-impersonation|fake-admin)/;
const impLogs = (r, id) => r.logs.filter((x) => x.messageId === id && IMP_ACTION.test(x.action)).map((x) => x.action);
for (const [label, who] of [['小幫手', HELPER], ['客服', { senderId: 'pFakeCsOff', senderName: '客服 小美' }], ['官方', { senderId: 'pFakeOfficialOff', senderName: '官方 娜娜' }], ['群主', { senderId: 'pFakeOwnerOff', senderName: '群主- 阿明' }]]) {
  test(`收窄關閉（impersonationNarrowScope=false）：暱稱「${label}」＋換群搬家文 → 不判冒名（沒有任何冒名紀錄）`, async () => {
    const id = `nz-${who.senderId}`;
    const r = await go([msg(id, { channelId: 'cH', ...who, text: NEW_TEXT })], { config: { highRisk9: { impersonationNarrowScope: false } }, done: (s) => s.logs.some((x) => x.messageId === id && /^(removed|notified|high-risk9-confirmed-override|deleted)$/.test(x.action)) });
    assert.deepEqual(impLogs(r, id), [], JSON.stringify(r.logs.filter((x) => x.messageId === id).map((x) => x.action)));
    assert.ok(!kl(r, id) && !sk(r, id));
  });
}
test('收窄關閉：暱稱「管理員」＋換群搬家文 → 仍判冒名（走冒名五類踢）', async () => {
  const r = await go([msg('nz-adm', { channelId: 'cH', ...NANA, text: NEW_TEXT })], { config: { highRisk9: { impersonationNarrowScope: false } }, done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'nz-adm') });
  assertKicked(r, 'nz-adm', 'cH', ['新群']);
});
test('收窄關閉：暱稱「小編」＋換群搬家文（短網址）→ 仍判冒名（走冒名五類踢）', async () => {
  const r = await go([msg('nz-ed', { channelId: 'cH', ...PUFF, text: NEW_SHORT })], { config: { highRisk9: { impersonationNarrowScope: false } }, done: (s) => s.logs.some((x) => x.action === 'removed' && x.messageId === 'nz-ed') });
  assertKicked(r, 'nz-ed', 'cH', ['新群']);
});
