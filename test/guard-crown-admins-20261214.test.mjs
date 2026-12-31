// 維護者 12/14「@的前幾位都會是管理員 有皇冠標誌的」：沒權限的群，通知 @ 的管理員以 LINE 的皇冠名單（群主／共同管理員）為準，
// 群主第一、最近講過話的共同管理員優先，最多 3 位＋發文的詐騙帳號；舊版 LINE 服務（不認得 managers:list）或查詢失敗 → 照舊用學到的管理員。
// 全假資料（假 ID、假邀請碼）、loopback 假 LINE／LLM、mock 展開（沿用 net-mock-nonscam-invite-1127），不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-nonscam-invite-1127.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cN', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}

// managers：{ 聊天室: 名單 }；'old'＝舊版 LINE 服務（回沒有 requestId 的 UNKNOWN_TYPE）；'fail'＝查詢失敗（MANAGERS_FAILED）。
// 假 LINE 服務照新版規則准 @：最近講過話的人（看過的訊息發文者）或皇冠名單上的人，其他人在就整則 INVALID_REQUEST。
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.crown-admins-20261214-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [], timers = new Set(), speakers = new Set(['uMe']);
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: review ? 'SCAM\n測試覆核' : 'OK\n測試正常' } }] }));
      active--; touch();
    });
  });
  const llm = llmServer(false), review = llmServer(true);
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const sendReply = (frame) => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
  const crownOf = (chatId) => (Array.isArray(opts.managers?.[chatId]) ? opts.managers[chatId] : []);
  wss.on('connection', (ws) => {
    socket = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()); frames.push(f); touch();
      const id = { requestId: f.requestId };
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: [], hasMore: false });
      else if (f.type === 'managers:list') {
        const answer = opts.managers?.[f.chatId];
        if (answer === 'old') sendReply({ type: 'error', code: 'UNKNOWN_TYPE', message: '不認得的請求' });
        else if (answer === 'fail' || !answer) sendReply({ type: 'error', ...id, code: answer === 'fail' ? 'MANAGERS_FAILED' : 'MANAGERS_UNSUPPORTED' });
        else sendReply({ type: 'managers', ...id, chatId: f.chatId, managers: answer });
      } else if (f.type === 'message:send') {
        const crown = new Set(crownOf(f.chatId).map((m) => m.userId));
        const ok = (f.mentions ?? []).every((m) => speakers.has(m.userId) || crown.has(m.userId));
        sendReply(ok ? { type: 'sent', ...id, messageId: `sent${++sequence}` } : { type: 'error', ...id, code: 'INVALID_REQUEST' });
      } else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cN', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
  });
  const snapshot = () => ({ frames, logs: logsAt(logDir), sends: frames.filter((f) => f.type === 'message:send'), asks: frames.filter((f) => f.type === 'managers:list') });
  const until = async (predicate, label = 'guard 完成') => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error(`guard 提早結束 ${child.exitCode}: ${output}`);
      const state = snapshot(); if (predicate(state)) return state;
      await sleep(25);
    }
    throw new Error(`${label}逾時\n${JSON.stringify(snapshot().logs.slice(-40))}\n${output}`);
  };
  const send = (message) => { speakers.add(message.senderId); socket.send(JSON.stringify({ type: 'message', message: msg(message.messageId, message) })); };
  const flush = async () => {
    const id = `barrier${++barrier}`;
    send(msg(id, { channelId: 'cBarrier', senderId: `pBarrier${barrier}`, text: '分享今天午餐心得' }));
    await until((r) => hasLog(r, 'plain-share-skip', id), '處理佇列');
  };
  try {
    await Promise.all([new Promise((done) => llm.listen(0, '127.0.0.1', done)), new Promise((done) => review.listen(0, '127.0.0.1', done)), wss.address() ? Promise.resolve() : new Promise((done) => wss.once('listening', done))]);
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'claude-haiku-test', apiKeyEnv: '', timeoutSeconds: 2 };
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, model: 'muse-test', baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: false },
      scamLink: { deleteOnConfirmed: true }, unrecognizedLink: { enabled: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, highRisk9: { curlFallback: false }, questionRedact: { noDeleteChats: ['cN'] },
      notify: { enabled: true, chats: ['cN'], cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, crownDelayMs: 0, crownTimeoutMs: 400, ...opts.notify },
      deletePace: { minGapMs: 0 },
      ...opts.config,
    };
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    if (!opts.skipCrownWait) await until((r) => r.logs.some((x) => x.action === 'crown-admins' || x.action === 'crown-admins-unavailable'), '皇冠名單');
    for (const message of opts.live ?? []) send(message);
    await flush();
    for (const message of opts.scam ?? []) send(message);
    await flush();
    await until((r) => (opts.scam ?? []).every((m) => r.logs.some((x) => x.messageId === m.messageId && (x.action === 'notified' || x.action === 'notify-failed'))), '通知');
    await until(() => !active && Date.now() - lastActivity >= 120, '通知回讀');
    return { ...snapshot(), output };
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

// ── 假資料 ── cN＝本帳號不是管理員、不能刪的群。皇冠名單：群主（從沒講話）＋4 位共同管理員（2 位講過話、2 位沒有）。
const P = (c) => `p${c.repeat(32)}`;
const OWNER = P('a'), QUIET1 = P('b'), OLD = P('c'), NEW = P('d'), QUIET2 = P('e'), DEMOTED = P('f');
const CROWN = [
  { userId: OWNER, name: '群主大大', role: 'admin' },
  { userId: QUIET1, name: '安靜副管', role: 'coAdmin' },
  { userId: OLD, name: '早上副管', role: 'coAdmin' },
  { userId: NEW, name: '剛剛副管', role: 'coAdmin' },
  { userId: QUIET2, name: '潛水副管', role: 'coAdmin' },
];
// 講過話的：早上副管（10 分鐘前）、剛剛副管（1 分鐘前），還有一位守衛學到、但已不在皇冠名單上的「前管理員」。
const CHATTER = [
  msg('t1', { senderId: OLD, senderName: '早上副管', senderRole: 'coAdmin', text: '早安大家', createdAt: Date.now() - 10 * 60_000 }),
  msg('t2', { senderId: NEW, senderName: '剛剛副管', senderRole: 'coAdmin', text: '午安大家', createdAt: Date.now() - 60_000 }),
  msg('t3', { senderId: DEMOTED, senderName: '前管理員', senderRole: 'coAdmin', text: '嗨嗨', createdAt: Date.now() - 5 * 60_000 }),
];
const LUX = 'https://line.me/ti/g2/FkLuxGrp1127';
const scam = (id, sender) => msg(id, { senderId: `p-${sender}`, senderName: `路人${sender}`, text: LUX });
const mentionIds = (frame) => (frame.mentions ?? []).map((m) => m.userId);

test('沒權限的群：@ 皇冠名單上的群主（從沒講話也 @）＋最近講過話的共同管理員（越近越前），最多 3 位＋發文帳號；不在名單上的前管理員不 @', async () => {
  const r = await runGuard({ managers: { cN: CROWN }, live: CHATTER, scam: [scam('c1', 'sa')] });
  assert.deepEqual(r.asks.map((f) => f.chatId), ['cN'], '只問守護群');
  const crown = r.logs.find((x) => x.action === 'crown-admins');
  assert.deepEqual(crown.counts, { cN: 5 });
  const sent = r.sends.filter((f) => f.chatId === 'cN');
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.deepEqual(mentionIds(sent[0]), [OWNER, NEW, OLD, 'p-sa'], JSON.stringify(sent[0]));
  assert.match(sent[0].text, /@群主大大/);
  assert.doesNotMatch(sent[0].text, /前管理員|安靜副管|潛水副管/);
  assert.equal(sent[0].replyTo, 'c1');
  const n = r.logs.find((x) => x.action === 'notified' && x.messageId === 'c1');
  assert.equal(n.noPermission, true);
  assert.deepEqual(n.mentionedIds, [OWNER, NEW, OLD, 'p-sa']);
  assert.equal(n.attempts, 1, '第一次就送出，不用縮小名單');
  assert.equal(n.mentionNote, undefined, '名單上的人都算可以 @');
  assert.match(r.output, /皇冠名單（群主／共同管理員）：cN 5 位/);
});

test('舊版 LINE 服務（不認得 managers:list）→ 逾時後這條連線不再問，照舊 @ 守衛學到的管理員＋發文帳號', async () => {
  const r = await runGuard({ managers: { cN: 'old' }, live: CHATTER, scam: [scam('c2', 'sb')] });
  assert.ok(hasLog(r, 'crown-admins-unavailable'), JSON.stringify(r.logs.filter((x) => /crown/.test(x.action))));
  assert.equal(r.asks.length, 1);
  const sent = r.sends.filter((f) => f.chatId === 'cN');
  assert.deepEqual(mentionIds(sent[0]), [OLD, NEW, DEMOTED, 'p-sb'], JSON.stringify(sent[0]));
});

test('查詢失敗（MANAGERS_FAILED）→ 記下失敗的群，那群照舊 @ 學到的管理員', async () => {
  const r = await runGuard({ managers: { cN: 'fail' }, live: CHATTER, scam: [scam('c3', 'sc')] });
  const crown = r.logs.find((x) => x.action === 'crown-admins');
  assert.deepEqual(crown.counts, {});
  assert.deepEqual(crown.failures, { cN: 'MANAGERS_FAILED' });
  const sent = r.sends.filter((f) => f.chatId === 'cN');
  assert.deepEqual(mentionIds(sent[0]), [OLD, NEW, DEMOTED, 'p-sc'], JSON.stringify(sent[0]));
});

test('開關 notify.mentionCrown:false → 不問名單，照舊 @ 學到的管理員', async () => {
  const r = await runGuard({ managers: { cN: CROWN }, notify: { mentionCrown: false }, skipCrownWait: true, live: CHATTER, scam: [scam('c4', 'sd')] });
  assert.equal(r.asks.length, 0);
  const sent = r.sends.filter((f) => f.chatId === 'cN');
  assert.deepEqual(mentionIds(sent[0]), [OLD, NEW, DEMOTED, 'p-sd'], JSON.stringify(sent[0]));
});
