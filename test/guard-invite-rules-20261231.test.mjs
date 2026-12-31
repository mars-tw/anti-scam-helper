// 12/31（士軒「兩條都上線」；回測 11/26～12/31）：
// 規則 1：黑名單網域／已知詐騙邀請碼，能刪的群一律刪文，不踢人的群照樣不踢（Codex 群同一個黑名單網址一個月貼 19 次，都只貼評分沒刪）。
// 規則 2：新面孔（守衛看過的發言少於 5 則）貼別的 LINE 社群，介紹看起來正常也先刪文、請管理員確認，不踢；AI／行業社群、老成員、網站裡順帶的 LINE 連結不算。
// cA＝踢人群；cN＝不踢人但能刪文的群（像 Codex）；cW＝只警告的群。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { hr9Config } from '../guard/high-risk9.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-invite-rules-20261231.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && x.messageId === id);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.invite-rules-20261231-'));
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
      else if (f.type === 'message:delete') sendReply(opts.noDelete ? { type: 'error', ...id, code: 'MESSAGE_DELETE_FAILED' } : { type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cN', 'cW', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
    // 第一層用 Claude 名稱：線上第一層就是 Claude（強的第一層：Claude 判詐騙＋覆核判詐騙 → 踢）。
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'claude-haiku-test', apiKeyEnv: '', timeoutSeconds: 2 };
    const ADMINS = [{ id: 'pAdm', name: '群主' }];
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, model: 'muse-spark-test', baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      // cA＝踢人群；cW＝只警告的群（只發通知，不刪不踢）。
      groupPolicies: { cA: { kickMode: 'kick' }, cN: {}, cW: { warnOnly: true } }, scamDomains: ['black.test'], shortUrlLineOa: { kickChats: ['cA'] },
      unrecognizedLink: { enabled: true },
      notify: { enabled: true, chats: ['cA', 'cN', 'cW'], admins: { cA: ADMINS, cN: ADMINS, cW: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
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
    for (const c of ['cA', 'cN', 'cW']) send(msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '群主', senderRole: 'admin', text: '歡迎新朋友' }));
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
const SELF_ADMIN = ['cA', 'cN', 'cW'].map((channelId) => ({ messageId: `hSelf-${channelId}`, channelId, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }));
const go = (live, opts = {}) => runGuard({ history: SELF_ADMIN, ...opts, live });
const sendsIn = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);
const ad = (chatId, id, text) => msg(id, { channelId: chatId, senderId: `pAd${id}`, senderName: '小媽', text });
const BOTH_SCAM = { answer: 'SCAM\n二手引流', reviewAnswer: 'SCAM\n二手引流' };
const BOTH_OK = { answer: 'OK\n一般分享', reviewAnswer: 'OK\n一般分享' };
const namesOf = (r, id) => r.logs.filter((x) => x.messageId === id).flatMap((x) => x.names ?? []);

const CAMP = '週末一起露營吧 https://line.me/ti/g2/FakeCampTicket00000000000000000000000000';
const AI = '推薦一個開發者社群 https://line.me/ti/g2/FakeAiTicket0000000000000000000000000000';
const BLACK = '歡迎加入 https://go.black.test/x1';
const SITE = '露營筆記 https://www.travelblog.test/post/12';
const OLD = { highRisk9: { blacklistDelete: false, newcomerInvite: { enabled: false } } };
const member = (chatId, senderId) => Array.from({ length: 7 }, (_, i) => ({ messageId: `h${chatId}${i}`, channelId: chatId, senderId, senderName: '小媽', channelKind: 'square', contentType: 'NONE', text: `平常聊天 ${i}`, createdAt: Date.now() - (i % 3) * 86_400_000 - i * 60_000 }));
const settled = (id) => (s) => s.logs.some((x) => x.messageId === id && /deleted$|removed|delete-failed|link-score-only|notified|link-probe/.test(x.action));
const acted = (r) => ({ kicked: r.removes.length, deleted: r.deletes.length });
const textIn = (r, chat) => sendsIn(r, chat).map((f) => f.text).join('\n');
const run = (chat, id, text, opts = {}) => go([ad(chat, id, text)], { ...BOTH_SCAM, done: settled(id), ...opts });

test('設定：兩條規則預設開、各有開關', () => {
  assert.deepEqual([hr9Config().blacklistDelete, hr9Config().newcomerInvite], [true, { enabled: true, maxMessages: 5 }]);
  const off = hr9Config({ blacklistDelete: false, newcomerInvite: { enabled: false } });
  assert.equal(off.blacklistDelete || off.newcomerInvite.enabled, false);
});
test('規則 1｜不踢人的群、黑名單網址：兩個模型都判詐騙 → 刪文、不踢、只發一則「已刪除」（以前只貼評分）', async () => {
  const r = await run('cN', 'b1', BLACK);
  assert.deepEqual(acted(r), { kicked: 0, deleted: 1 });
  assert.equal(sendsIn(r, 'cN').length, 1);
  assert.match(textIn(r, 'cN'), /已刪除「小媽」[^\n]*貼已確認的詐騙網址/);
  assert.doesNotMatch(textIn(r, 'cN'), /black\.test/, '不重貼網址');
});
test('規則 1｜模型說正常也照刪（黑名單是人確認過的）', async () => {
  const r = await run('cN', 'b2', BLACK, { ...BOTH_OK });
  assert.deepEqual(acted(r), { kicked: 0, deleted: 1 });
  assert.equal(sendsIn(r, 'cN').length, 1, textIn(r, 'cN'));
});
test('規則 1｜只警告的群：不刪不踢，照舊只發通知', async () => {
  const r = await run('cW', 'b3', BLACK);
  assert.deepEqual(acted(r), { kicked: 0, deleted: 0 });
  assert.equal(sendsIn(r, 'cW').length, 1);
});
test('規則 2｜新面孔貼看起來正常的社群：先刪文、請管理員確認，用中性說法，不貼「認明這個帳號」', async () => {
  for (const [id, both] of [['n1', BOTH_SCAM], ['n2', BOTH_OK]]) {
    const r = await run('cN', id, CAMP, both);
    assert.deepEqual(acted(r), { kicked: 0, deleted: 1 }, id);
    assert.match(textIn(r, 'cN'), /已先刪除「小媽」貼的別群 LINE 社群邀請[^\n]*請管理員確認/);
    assert.doesNotMatch(textIn(r, 'cN'), /詐騙|認明這個帳號/, textIn(r, 'cN'));
  }
});
test('規則 2｜踢人的群：刪文但不因此踢人', async () => {
  const r = await run('cA', 'n3', CAMP, { done: (s) => s.deletes.length > 0 });
  assert.deepEqual(acted(r), { kicked: 0, deleted: 1 }, JSON.stringify(r.removes));
  assert.doesNotMatch(textIn(r, 'cA'), /認明這個帳號/);
});
test('規則 2 不算的：AI 社群、老成員、網站裡順帶的 LINE 連結 → 都不刪不踢', async () => {
  for (const [id, text, extra] of [['a1', AI, {}], ['m1', CAMP, { history: [...SELF_ADMIN, ...member('cN', 'pAdm1')] }], ['s1', SITE, { ...BOTH_OK, done: undefined }]]) {
    const r = await run('cN', id, text, extra);
    assert.deepEqual(acted(r), { kicked: 0, deleted: 0 }, `${id} ${JSON.stringify(r.logs.filter((x) => x.messageId === id).map((x) => x.action))}`);
  }
});
test('沒有刪文權限的群（像派網，LINE 拒絕刪）：試刪失敗只發一則通知請管理員處理，不連發', async () => {
  for (const [id, text] of [['p1', BLACK], ['p2', CAMP]]) {
    const r = await run('cN', id, text, { noDelete: true, done: (s) => s.sends.length > 0 && s.logs.some((x) => x.messageId === id && /delete-failed$/.test(x.action)) });
    assert.equal(r.removes.length, 0);
    assert.equal(sendsIn(r, 'cN').length, 1, `${id}\n${textIn(r, 'cN')}`);
    assert.match(textIn(r, 'cN'), id === 'p1' ? /9\.9 分[\s\S]*@群主/ : /無法刪除，請管理員確認[\s\S]*@群主/, textIn(r, 'cN'));
    if (id === 'p2') assert.doesNotMatch(textIn(r, 'cN'), /疑似詐騙|認明這個帳號/);
    assert.equal(r.deletes.length, 1, '不試第二次');
  }
});
test('礦工群的行業社群（二手礦機、顯卡）：新面孔貼也不因規則 2 刪', async () => {
  const r = await run('cN', 'g1', '交流一下 https://line.me/ti/g2/FakeRigTicket000000000000000000000000000');
  assert.deepEqual(acted(r), { kicked: 0, deleted: 0 }, textIn(r, 'cN'));
});
test('兩個開關都關 → 回到舊行為：黑名單只貼評分、新面孔只請管理員確認', async () => {
  for (const [id, text] of [['o1', BLACK], ['o2', CAMP]]) {
    const r = await run('cN', id, text, { config: OLD });
    assert.deepEqual(acted(r), { kicked: 0, deleted: 0 }, id);
  }
});
