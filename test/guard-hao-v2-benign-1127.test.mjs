// 士軒 11/27 07:25（Grok Bot 轉）原話：1)「冒充管理員的人，聊天訊息也刪，但不踢」 2)「applealmond.com 和 mobileai.net 列為安全網站」整合測試。
// 全假資料（假 ID、假暱稱、假網域 .example.test；兩個放行主機只在 mock 裡回 Cloudflare 挑戰頁）、loopback 假 LINE／LLM、curl 備援關閉，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-hao-v2-benign-1127.mjs', import.meta.url).href;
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
  const dir = mkdtempSync(join(ROOT, '.hao-v2-benign-1127-'));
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
  config.highRisk9 = { impersonationNarrowScope: false, ...(config.highRisk9 ?? {}) }; // 12:07 收窄版預設開；本檔驗的是 9e3b292 舊冒名規則，所以測試設定關掉收窄（新規則見 guard-impinvite-5cat-1127.test.mjs）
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
// cA＝踢人群（groupPolicies kickMode=kick）；cH＝Hao 型只通知群（全域 notify、本帳號有刪除權限）；cK＝踢人群但列在 Hao 禁踢檔（no-kick-chats）；
// cB＝本帳號沒刪除權限（noDeleteChats）；cW＝warnOnly（上井型）；cL＝learnOnly；cX＝kickScope.excludeChats。
const EXTRA = ['cH', 'cK', 'cW', 'cL', 'cX'];
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const HAO = { senderId: 'pHaoReal', senderName: 'Hao0321', senderRole: 'admin' };
const cfg = (extra = {}) => ({
  protectedNames: ['Hao0321'],
  protectedIds: [{ name: 'Hao0321', ids: ['pHaoReal'] }],
  whitelist: ['pWhite'],
  groupPolicies: { cA: { kickMode: 'kick' }, cK: { kickMode: 'kick' }, cW: { warnOnly: true }, cL: { learnOnly: true } },
  kickScope: { excludeChats: ['cX'] },
  questionRedact: { noDeleteChats: ['cB'] },
  unrecognizedLink: { enabled: true },
  highRisk9: { curlFallback: false, ...(extra.highRisk9 ?? {}) },
  notify: { enabled: true, chats: ['cA', 'cB', 'cH', 'cK', 'cW', 'cL', 'cX'], admins: Object.fromEntries(['cA', 'cB', 'cH', 'cK', 'cW', 'cX'].map((c) => [c, ADMINS])), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'highRisk9')),
});
const ADMIN_MSGS = ['cA', 'cB', 'cH', 'cK', 'cW'].map((c) => msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
const noKickFile = (chats) => (dir) => writeFileSync(join(dir, 'no-kick-chats'), chats.map((c) => `${c}\n`).join(''));
const go = (live, opts = {}) => runGuard({ extraChannels: EXTRA, setup: noKickFile(['cK']), ...opts, config: cfg(opts.config ?? {}), live: [...ADMIN_MSGS, ...live] });
const idx = (r, pred) => r.frames.findIndex(pred);
const sendsWith = (r, chatId, s) => r.sends.filter((f) => f.chatId === chatId && String(f.text).includes(s));
const deleted = (r, id) => r.deletes.filter((f) => f.messageId === id);
const deletedDone = (...ids) => (s) => ids.every((id) => s.logs.some((x) => /^high-risk9-impersonation-(deleted|delete-failed)$/.test(x.action) && x.messageId === id));
const LINK = '大家看這篇 https://news.example.test/n';
// 11/27 04:08 那型：「名字＋符號尾碼」仿冒 Hao（classifyProtectedName＝similar）＋引流訊號（外部連結）。
const FAKE = { senderId: 'pFakeHaoV2', senderName: 'Hao0321c%' };

// ── A. 冒充管理員：聊天訊息也刪，但不踢 ──
test('Hao 型只通知群：名字＋符號尾碼冒充 Hao＋連結 → 先發 9.9 分冒充管理員通知，再刪這則；不踢', async () => {
  const r = await go([msg('v1', { channelId: 'cH', ...FAKE, text: LINK })], { done: deletedDone('v1') });
  assert.equal(r.removes.length, 0, `不准踢：${JSON.stringify(r.removes)}`);
  assert.equal(deleted(r, 'v1').length, 1, JSON.stringify(r.deletes));
  assert.equal(r.frames[idx(r, (f) => f.type === 'message:delete' && f.messageId === 'v1')].highRisk9, undefined, '本機旗標不能送到 LINE 服務');
  const notes = sendsWith(r, 'cH', '9.9');
  assert.equal(notes.length, 1, JSON.stringify(r.sends));
  assert.ok(notes[0].text.includes('冒充管理員') && notes[0].text.includes('@管理大大'));
  assert.ok(idx(r, (f) => f.type === 'message:send' && f.chatId === 'cH' && String(f.text).includes('9.9')) < idx(r, (f) => f.type === 'message:delete' && f.messageId === 'v1'), '先通知再刪');
  const log = r.logs.find((x) => x.action === 'high-risk9-impersonation-deleted' && x.messageId === 'v1');
  assert.ok(log, JSON.stringify(r.logs.filter((x) => x.messageId === 'v1').map((x) => x.action)));
  assert.equal(log.kick, false); assert.equal(log.after, 'notice'); assert.equal(log.impersonation, 'similar');
  assert.ok(!r.logs.some((x) => /^(high-risk9-kick|removed|member:removed)$/.test(x.action)), '實際動作紀錄不能有踢人');
});
test('同一冒名者連發兩則（同群）→ 兩則都刪；9.9 分只標一次（notify-once 照舊）；不踢', async () => {
  const r = await go([
    msg('v2a', { channelId: 'cH', ...FAKE, text: LINK }),
    msg('v2b', { channelId: 'cH', ...FAKE, text: '資料在這 https://news.example.test/n2' }),
  ], { done: deletedDone('v2a', 'v2b') });
  assert.equal(r.removes.length, 0);
  assert.equal(deleted(r, 'v2a').length, 1); assert.equal(deleted(r, 'v2b').length, 1);
  assert.equal(sendsWith(r, 'cH', '9.9').length, 1, JSON.stringify(r.sends));
  assert.ok(r.logs.some((x) => x.action === 'notify-once-suppressed' && x.messageId === 'v2b'), 'notify-once 要擋第二則的標注');
});
test('零寬字元偽造名（forged）在 Hao 型群 → 刪、不踢', async () => {
  const r = await go([msg('v3', { channelId: 'cH', senderId: 'pFakeHaoZw', senderName: 'Ha\u200bo0321', text: '大家好，今天有新消息' })], { done: deletedDone('v3') });
  assert.equal(r.removes.length, 0); assert.equal(deleted(r, 'v3').length, 1);
});
test('踢人群但在 Hao 禁踢檔（no-kick-chats）→ 踢人被擋、通知照舊，聊天訊息照刪', async () => {
  const r = await go([msg('v4', { channelId: 'cK', ...FAKE, text: LINK })], { done: deletedDone('v4') });
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-kick-blocked' && x.reason === 'no-kick-chats' && x.messageId === 'v4'));
  assert.equal(deleted(r, 'v4').length, 1);
  assert.equal(sendsWith(r, 'cK', '9.9').length, 1, JSON.stringify(r.sends));
  const log = r.logs.find((x) => x.action === 'high-risk9-impersonation-deleted' && x.messageId === 'v4');
  assert.equal(log?.after, 'kick-blocked:no-kick-chats');
});

// ── 對抗：照舊不刪 ──
const settle = async (live, opts) => go(live, opts);
const nothingFor = (r, id) => { assert.equal(deleted(r, id).length, 0, JSON.stringify(r.deletes)); assert.equal(r.removes.length, 0, JSON.stringify(r.removes)); assert.ok(!r.logs.some((x) => x.action === 'high-risk9-impersonation-deleted' && x.messageId === id)); };
test('真 Hao 本人（ID 相同）貼連結 → 不刪不踢', async () => {
  const r = await settle([msg('n1', { channelId: 'cH', ...HAO, text: LINK })]);
  nothingFor(r, 'n1'); assert.ok(!r.logs.some((x) => x.action === 'high-risk9-impersonation' && x.messageId === 'n1'));
});
test('真 Hao 本人在 notify.admins 名單、沒帶 senderRole → 一樣不刪', async () => {
  const r = await settle([msg('n1b', { channelId: 'cH', senderId: 'pHaoReal', senderName: 'Hao0321', text: LINK })]);
  nothingFor(r, 'n1b');
});
test('白名單 ID、暱稱像 Hao＋連結 → 不刪', async () => {
  const r = await settle([msg('n2', { channelId: 'cH', senderId: 'pWhite', senderName: 'Hao0321c%', text: LINK })]);
  nothingFor(r, 'n2');
});
test('名字相近但沒有引流（防管理員換新 ID）→ 只記錄暫緩，不刪', async () => {
  const r = await settle([
    msg('n3', { channelId: 'cH', senderId: 'pHaoNewId', senderName: 'Hao0321', text: '大家早安' }),
    msg('n3b', { channelId: 'cH', senderId: 'pHao0322', senderName: 'Hao0322', text: '今天天氣不錯' }),
  ]);
  nothingFor(r, 'n3'); nothingFor(r, 'n3b');
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-impersonation-hold' && x.messageId === 'n3'));
});
test('名字有 Hao 但不是冒名（Haoran／小Hao）貼一般連結 → 不刪', async () => {
  const r = await settle([
    msg('n4', { channelId: 'cH', senderId: 'pHaoran', senderName: 'Haoran', text: LINK }),
    msg('n4b', { channelId: 'cH', senderId: 'pXiaoHao', senderName: '小Hao', text: LINK }),
  ]);
  nothingFor(r, 'n4'); nothingFor(r, 'n4b');
});
test('上井型 warnOnly 群冒名＋連結 → 不刪不踢（通知照舊）', async () => {
  const r = await settle([msg('n5', { channelId: 'cW', ...FAKE, text: LINK })], { done: (s) => sendsWith(s, 'cW', '9.9').length > 0 });
  nothingFor(r, 'n5');
  assert.equal(r.deletes.length, 0);
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-impersonation-delete-skipped' && x.reason === 'warn-only' && x.messageId === 'n5'));
});
test('learnOnly／excludeChats 群冒名＋連結 → 不刪不踢不發話', async () => {
  const r = await settle([msg('n6', { channelId: 'cL', ...FAKE, text: LINK }), msg('n6b', { channelId: 'cX', ...FAKE, text: LINK })]);
  nothingFor(r, 'n6'); nothingFor(r, 'n6b');
  assert.equal(r.sends.filter((f) => f.chatId === 'cL' || f.chatId === 'cX').length, 0, JSON.stringify(r.sends));
});
test('沒刪除權限的群（noDeleteChats）冒名＋連結 → 不刪不踢，只通知', async () => {
  const r = await settle([msg('n7', { channelId: 'cB', ...FAKE, text: LINK })], { done: (s) => sendsWith(s, 'cB', '9.9').length > 0 });
  nothingFor(r, 'n7');
});
test('deleteMessage=false → 不刪（記 delete-disabled）', async () => {
  const r = await settle([msg('n8', { channelId: 'cH', ...FAKE, text: LINK })], { config: { deleteMessage: false }, done: (s) => s.logs.some((x) => x.action === 'high-risk9-impersonation-delete-skipped' && x.messageId === 'n8') });
  nothingFor(r, 'n8');
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-impersonation-delete-skipped' && x.reason === 'delete-disabled'));
});
test('開關 highRisk9.impersonationDelete=false → 回到 38ee262：只通知不刪', async () => {
  const r = await settle([msg('n9', { channelId: 'cH', ...FAKE, text: LINK })], { config: { highRisk9: { impersonationDelete: false } }, done: (s) => sendsWith(s, 'cH', '9.9').length > 0 });
  nothingFor(r, 'n9');
  assert.equal(sendsWith(r, 'cH', '9.9').length, 1);
});
test('範圍外：暱稱自稱管理員（不是仿冒受保護管理員名字）＋連結 → 照 38ee262 只通知，不刪', async () => {
  const r = await settle([msg('n11', { channelId: 'cH', senderId: 'pStaffNick', senderName: '官方管理員小美', text: LINK })]);
  nothingFor(r, 'n11');
});
test('一般成員一般名字貼一般連結 → 不刪（不是冒名）', async () => {
  const r = await settle([msg('n10', { channelId: 'cH', senderId: 'pNormal', senderName: '小明', text: LINK })]);
  nothingFor(r, 'n10');
});

// ── B. applealmond.com、mobileai.net 列為安全網站（只放完整主機名；Grok Bot 11/27 08:03 另加 www. 兩個）──
// 36afff2：cf-challenge 群內用語改「請人工看」，並去掉 @ 後重複的「請人工審核」。這裡兩種都算人工審核通知。
const reviewSends = (r, chatId) => r.sends.filter((f) => f.chatId === chatId && /人工審核|請人工看/.test(String(f.text)));
for (const [id, url] of [['b1', 'https://applealmond.com/2026/11/26/post'], ['b2', 'https://mobileai.net/archives/123'], ['b3', 'applealmond.com/x'], ['b4', 'https://www.applealmond.com/2026/11/26/post'], ['b5', 'https://www.mobileai.net/archives/123'], ['b6', 'www.applealmond.com/x']]) {
  test(`放行主機（Cloudflare 擋）不再送人工審核、不刪不標：${url}`, async () => {
    const r = await settle([msg(id, { channelId: 'cA', senderId: `p${id}`, senderName: `路人${id}`, text: `看這篇 ${url}` })]);
    assert.equal(reviewSends(r, 'cA').length, 0, JSON.stringify(r.sends));
    assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
    assert.ok(!r.logs.some((x) => x.messageId === id && /^(unrecognized-review|high-risk9-flag|unrecognized-link)/.test(x.action)), JSON.stringify(r.logs.filter((x) => x.messageId === id).map((x) => x.action)));
  });
}
for (const [id, url] of [['e1', 'https://sub.applealmond.com/x'], ['e2', 'https://applealmond.com.evil.tld/x'], ['e3', 'https://www.applealmond.com.evil.tld/x'], ['e4', 'https://m.mobileai.net/x'], ['e5', 'https://mobileai.net.evil.tld/x'], ['e6', 'https://notapplealmond.com/x'], ['e7', 'https://mobileai.com/x'], ['e8', 'https://www.mobileai.net.evil.tld/x'], ['e9', 'https://www2.applealmond.com/x']]) {
  test(`對抗：非完整主機名照舊（Cloudflare 擋 → @管理員人工審核）：${url}`, async () => {
    const r = await settle([msg(id, { channelId: 'cA', senderId: `p${id}`, senderName: `路人${id}`, text: `看這篇 ${url}` })], { done: (s) => reviewSends(s, 'cA').length > 0 });
    assert.equal(reviewSends(r, 'cA').length, 1, JSON.stringify(r.sends));
    assert.equal(r.removes.length, 0);
  });
}
