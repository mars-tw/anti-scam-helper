// 12/10（維護者）：「這是最近大家都在發的邀請廣告，可以開放白名單不要再備注，然後重啟守衛 生圖限制5分鐘一張，
// 生影每五分鐘重試相同提示詞直到產出，依率先發出排隊，有9分詐騙直接踢出不再進行標註同一位 刪除該用戶全部留言言論」
// 這裡測：Muse 邀請碼分享（維護者貼的兩則）不標註；9 分以上詐騙踢出後不發「已移出」、刪光這個人在這個群的訊息；設定預設值與開關。
// 生圖排隊的整合測試在 test/guard-image-gen-1127.test.mjs，生影片重做到產出在 test/guard-video-queue-retry-20261202.test.mjs。
// 全假資料、loopback 假 LINE／LLM、mock 網路，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { officialInviteShare } from '../guard/official-invite.mjs';
import { CAT_GAMBLING, hr9Config } from '../guard/high-risk9.mjs';
import { imageGenConfig } from '../guard/image-gen.mjs';
import { videoGenConfig, videoJobRetryable } from '../guard/video-gen.mjs';

// 維護者貼的兩則（邀請碼換成假的）。
const MUSE_1 = '快來試試專屬個人 AI 助理 Muse！只要在加入後的 48 小時內至「設定」中兌換我的邀請碼，我們雙方都能各自獲得 10 億枚 Muse 代幣。\n\n代碼：FAKE01\nhttps://muse.ai/join';
const MUSE_2 = '欸，我最近在玩一個個人 AI 助理 Muse，還幫它取名叫「哈哈」😂\n我還有 28 個邀請名額，你想試的話加入後 48 小時內到「設定」兌換我的碼，我們雙方各拿 10 億枚代幣。\n邀請碼：FAKE02\nhttps://muse.ai/join';
const GAMBLING = [
  '👑【換平台不用重練！玖發直接平轉】', '', '🎖 原有會員等級完整銜接', '🎁 新人送 $298 體驗金', '💰 首儲最高 100% 加碼',
  '🧧 週週紅包最高 $3,888', '🎂 生日／升級禮金最高 $58,888', '💦 返水最高 1.2%', '', '💎 還有專屬秘書服務', 'https://jf9888.com/ag/FakeAg09',
].join('\n');

// ── 單元 ──────────────────────────────────────────────
test('Muse 邀請碼：維護者貼的兩則（官方版、自己改寫的版本）都算官方邀請碼分享；只寫「代碼」「兌換我的碼」也算', () => {
  for (const text of [MUSE_1, MUSE_2, '我在用 Muse，兌換我的碼 FAKE03 雙方各拿代幣 https://muse.ai/join', 'Muse 代碼：FAKE04',
    // 維護者 12/10「Muse的邀請碼都加入白名單」：只寫邀請連結、只寫雙方拿代幣、英文版也算
    '用我的邀請連結加入 Muse 吧 https://muse.ai/invite/FAKE07', '加入 Muse 我們雙方各拿 10 億枚代幣 https://muse.ai/join?ref=FAKE08', 'Try Muse with my invite: https://muse.ai/join (code FAKE09)']) {
    assert.deepEqual(officialInviteShare(text), { ok: true, product: 'muse' }, text);
  }
});

test('Muse 邀請碼對抗：加 LINE／私訊、別的網址、短網址、仿冒網域、要錢 → 不算，照一般流程判', () => {
  for (const text of [
    `${MUSE_1}\n想要更多代幣加我賴 fakeid01`,
    `${MUSE_2}\n詳情私訊我`,
    `${MUSE_1}\nhttps://muse-ai.example.test/join`,
    `${MUSE_1}\nhttps://bit.ly/FakeMuse`,
    '快來試試 Muse，邀請碼 FAKE05 https://muse.ai.evil.test/join',
    'Muse 邀請碼 FAKE06，先儲值 100 元再兌換 https://muse.ai/join',
  ]) assert.equal(officialInviteShare(text).ok, false, text);
});

test('設定預設：9 分踢出不標註＋刪光該人訊息、生圖每 5 分鐘一張排隊、生影每 5 分鐘重做到產出（24 小時防呆）；都可關', () => {
  const h = hr9Config({});
  assert.equal(h.silentKick, true); assert.equal(h.purgeSender, true);
  assert.equal(h.purgeLogDays, 3); assert.equal(h.purgeHistoryMessages, 300); assert.equal(h.purgeMax, 200);
  assert.equal(hr9Config({ silentKick: false }).silentKick, false);
  assert.equal(hr9Config({ purgeSender: false }).purgeSender, false);
  assert.equal(hr9Config({ purgeMax: 9999 }).purgeMax, 500, '上限 500');
  const ig = imageGenConfig({});
  assert.equal(ig.minIntervalSeconds, 300); assert.equal(ig.maxQueued, 20);
  assert.equal(imageGenConfig({ minIntervalSeconds: 0 }).minIntervalSeconds, 0, '0＝回舊行為（同時上限、人多回「人比較多」）');
  assert.equal(imageGenConfig({ minIntervalSeconds: -1 }).minIntervalSeconds, 300);
  const vg = videoGenConfig({}, { enabled: true, chats: ['cA'] });
  assert.equal(vg.retryUntilDone, true); assert.equal(vg.retryDelaySeconds, 300); assert.equal(vg.queueRetryIntervalSeconds, 300); assert.equal(vg.jobMaxMinutes, 1440);
  assert.equal(videoGenConfig({ retryUntilDone: false }, { enabled: true, chats: ['cA'] }).retryUntilDone, false);
  assert.equal(videoGenConfig({ jobMaxMinutes: 2880 }, { enabled: true, chats: ['cA'] }).jobMaxMinutes, 2880);
});

test('生影重做判斷：重做到產出時額度用完也再試；內容審核、明確拒絕、沒金鑰照舊不重做', () => {
  const quota = { ok: false, code: 'HTTP', status: 429, errorMessage: 'quota exceeded' };
  assert.equal(videoJobRetryable(quota), false, '舊行為：額度不重做');
  assert.equal(videoJobRetryable(quota, { quota: true }), true);
  assert.equal(videoJobRetryable({ ok: false, code: 'HTTP', status: 503 }, { quota: true }), true);
  assert.equal(videoJobRetryable({ ok: false, code: 'HTTP', status: 400, errorMessage: 'content policy violation' }, { quota: true }), false);
  assert.equal(videoJobRetryable({ ok: false, code: 'NO_KEY' }, { quota: true }), false);
  assert.equal(videoJobRetryable({ ok: false, code: 'HTTP', status: 403 }, { quota: true }), false);
});

// ── 整合：真的跑 guard.mjs ─────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-gambling-20261210.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && x.messageId === id);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.silent-kick-20261210-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [];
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
  const sendReply = (frame) => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
  wss.on('connection', (ws) => {
    socket = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()); frames.push(f); touch();
      const id = { requestId: f.requestId };
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: (opts.history ?? []).filter((m) => m.channelId === f.chatId), hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage === true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cW', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'fake', apiKeyEnv: '', timeoutSeconds: 2 };
    const ADMINS = [{ id: 'pAdm', name: '群主' }];
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, model: 'muse-spark-test', baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      // cA＝踢人群；cW＝只警告的群（只發通知，不刪不踢）。
      groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true } }, shortUrlLineOa: { kickChats: ['cA'] },
      unrecognizedLink: { enabled: true },
      notify: { enabled: true, chats: ['cA', 'cW'], admins: { cA: ADMINS, cW: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, deletePace: { minGapMs: 0 },
      ...opts.config,
      highRisk9: { curlFallback: false, ...(opts.config?.highRisk9 ?? {}) },
    };
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, ...(opts.env ?? {}), LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const c of ['cA', 'cW']) send(msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '群主', senderRole: 'admin', text: '歡迎新朋友' }));
    for (const message of opts.live ?? []) send(message);
    await flush();
    if (opts.done) await until(opts.done, '非同步處理');
    await until(() => !active && Date.now() - lastActivity >= 150, '通知回讀');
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
// 線上那種：本帳號是共同管理員（才看得到刪踢權限）。
const SELF_ADMIN = ['cA', 'cW'].map((channelId) => ({ messageId: `hSelf-${channelId}`, channelId, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }));
const go = (live, opts = {}) => runGuard({ history: SELF_ADMIN, ...opts, live });
const sendsIn = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);
const flagOf = (r, id) => logOf(r, 'high-risk9-flag', id);
const ad = (chatId, id, text = GAMBLING, senderId = `pAd${id}`) => msg(id, { channelId: chatId, senderId, senderName: '小玖', text });
const BOTH_SCAM = { answer: 'SCAM\n博弈招攬', reviewAnswer: 'SCAM\n博弈招攬' };
const t0 = Date.now();
const EARLIER = [
  { messageId: 'e1', channelId: 'cA', senderId: 'pAdk7', senderName: '小玖', contentType: 'NONE', channelKind: 'square', text: '大家好～', createdAt: t0 - 3_600_000 },
  { messageId: 'e2', channelId: 'cA', senderId: 'pAdk7', senderName: '小玖', contentType: 'NONE', channelKind: 'square', text: '有人在玩嗎', createdAt: t0 - 1_800_000 },
  { messageId: 'o1', channelId: 'cA', senderId: 'pOther', senderName: '路人', contentType: 'NONE', channelKind: 'square', text: '午安', createdAt: t0 - 1_700_000 },
];

test('Muse 邀請碼（維護者貼的兩則）：踢人群、只警告的群，兩個模型都判詐騙也不標註、不刪不踢', async () => {
  const r = await go([
    msg('m1', { channelId: 'cA', senderId: 'pM1', senderName: '路人一', text: MUSE_1 }),
    msg('m2', { channelId: 'cA', senderId: 'pM2', senderName: '路人二', text: MUSE_2 }),
    msg('m3', { channelId: 'cW', senderId: 'pM3', senderName: '路人三', text: MUSE_1 }),
    msg('m4', { channelId: 'cW', senderId: 'pM4', senderName: '路人四', text: MUSE_2 }),
  ], { answer: 'SCAM\n空投', reviewAnswer: 'SCAM\n空投' });
  assert.equal(r.sends.length, 0, JSON.stringify(r.sends));
  assert.equal(r.deletes.length + r.removes.length, 0);
  for (const id of ['m1', 'm2', 'm3', 'm4']) assert.ok(hasLog(r, 'official-invite-skip', id), id);
});

test('9 分以上詐騙（踢人群）：踢出後不發「已移出」標注；這個人在這個群的其他訊息全部刪掉，別人的不動', async () => {
  const r = await go([ad('cA', 'k7')], { ...BOTH_SCAM, history: [...SELF_ADMIN, ...EARLIER], done: (s) => s.removes.length > 0 && hasLog(s, 'sender-purge') });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.deepEqual(flagOf(r, 'k7')?.categories, [CAT_GAMBLING]);
  assert.equal(sendsIn(r, 'cA').length, 0, `不標註：${JSON.stringify(sendsIn(r, 'cA'))}`);
  assert.ok(hasLog(r, 'high-risk9-removed-silent', 'k7'));
  assert.deepEqual(r.deletes.map((f) => f.messageId).sort(), ['e1', 'e2', 'k7'], '踢完先刪這則，再刪他之前的兩則；路人的 o1 不動');
  const purge = r.logs.find((x) => x.action === 'sender-purge');
  assert.equal(purge.deleted, 2, JSON.stringify(purge));
  assert.equal(purge.failed, 0);
});

test('對照（highRisk9.silentKick:false、purgeSender:false，舊行為）：踢出後照舊發「已移出」，只刪這一則', async () => {
  const r = await go([ad('cA', 'k8', GAMBLING, 'pAdk7')], { ...BOTH_SCAM, history: [...SELF_ADMIN, ...EARLIER], config: { highRisk9: { silentKick: false, purgeSender: false } }, done: (s) => s.removes.length > 0 && sendsIn(s, 'cA').length > 0 && s.deletes.length > 0 });
  assert.equal(r.removes.length, 1);
  assert.match(sendsIn(r, 'cA').map((f) => f.text).join('\n'), /博弈廣告[^\n]*移出/);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ['k8']);
  assert.ok(!hasLog(r, 'sender-purge'));
});

test('只警告的群：踢不了就照舊發一則 9.9 分警告＋@管理員（不刪不踢）', async () => {
  const r = await go([ad('cW', 'w7')], { ...BOTH_SCAM, done: (s) => sendsIn(s, 'cW').length > 0 });
  assert.equal(r.removes.length + r.deletes.length, 0);
  assert.equal(sendsIn(r, 'cW').length, 1);
  assert.match(sendsIn(r, 'cW')[0].text, /9\.9 分[^\n]*博弈廣告/);
});
