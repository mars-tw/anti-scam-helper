// 12/2 17:42 上井生魚片群 is.gd：短網址展開被 Cloudflare 挑戰頁擋住時，人工審核改寫「短網址被擋住，看不到會連到哪，請人工看」，並附上已偵測到的類別名。
// 只改用語；通知閘、分數、刪文、踢人、@ 規則不變。全假資料（假 ID、假網域、假暱稱）、loopback 假 LINE／LLM，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import {
  noticeConfirmation, unrecognizedReviewHead, reviewSignalLabels,
  UNRECOGNIZED_REVIEW_HEAD, CF_CHALLENGE_REVIEW_HEAD, NEVER_CONFIRMED_KINDS,
} from '../guard/notice-wording.mjs';
import { outboundGate } from '../guard/strong-gate.mjs';
import { INTEL_DARK_NICK_SHORT } from '../guard/notify-rules.mjs';
// 12/2 每日學習：群內用語把內部規則名「暗稱」寫成「暱稱」。
const SHOWN_DARK_NICK = INTEL_DARK_NICK_SHORT.replace(/暗稱/g, '暱稱');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-cfchallenge-20261202.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && (id === undefined || x.messageId === id));
const noKickNoDelete = (r) => { assert.equal(r.removes.length, 0, JSON.stringify(r.removes)); assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes)); };
const sendsWith = (r, chatId, s) => r.sends.filter((f) => f.chatId === chatId && String(f.text).includes(s));
const URL_RE = /https?:\/\/|is\.gd|cf\.example|down\.example|line\.me|www\./i;
const ID_RE = /\bp[0-9a-f]{6,}\b/i;
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}

async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.cfchallenge-wording-20261202-'));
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
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'fake', apiKeyEnv: '', timeoutSeconds: 2 };
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, deletePace: { minGapMs: 0 }, ...opts.config,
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
    if (child && child.exitCode === null) { const pid = child.pid; const exited = new Promise((done) => child.once('exit', done)); child.kill(); await exited; void pid; }
    for (const client of wss.clients) client.terminate();
    await new Promise((done) => wss.close(done));
    llm.closeAllConnections(); review.closeAllConnections();
    await Promise.all([new Promise((done) => llm.close(done)), new Promise((done) => review.close(done))]);
    assert.ok(resolve(dir).startsWith(resolve(ROOT) + (process.platform === 'win32' ? '\\' : '/')));
    rmSync(dir, { recursive: true, force: true });
  }
}

const EXTRA = ['cW', 'cL', 'cX', 'cM'];
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const cfg = (extra = {}) => ({
  shortUrlLineOa: { kickChats: ['cA'] },
  groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true }, cL: { learnOnly: true }, cM: { mention: false } },
  kickScope: { excludeChats: ['cX'] },
  questionRedact: { noDeleteChats: ['cB', 'cM'] },
  unrecognizedLink: { enabled: true },
  notify: { enabled: true, chats: ['cA', 'cB', 'cW', 'cL', 'cX', 'cM'], admins: { cA: ADMINS, cB: ADMINS, cW: ADMINS, cM: ADMINS, cX: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
});
const ADMIN_MSGS = ['cA', 'cB', 'cM', 'cW', 'cL', 'cX'].map((c) => msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
const go = (live, opts = {}) => runGuard({ extraChannels: EXTRA, ...opts, config: cfg(opts.config ?? {}), live: [...ADMIN_MSGS, ...live] });

function assertNoLeak(text) {
  assert.doesNotMatch(String(text), URL_RE, String(text));
  assert.doesNotMatch(String(text), ID_RE, String(text));
  assert.doesNotMatch(String(text), /\d+\s*分/, String(text));
}

// ── 單元：用語與過濾 ──
test('U1. cf-challenge 無訊號用新用語，不加括號；不寫「AI 無法辨識」', () => {
  const text = unrecognizedReviewHead('cf-challenge', []);
  assert.equal(text, CF_CHALLENGE_REVIEW_HEAD);
  assert.match(text, /短網址被擋住，看不到會連到哪，請人工看/);
  assert.doesNotMatch(text, /AI 無法辨識/);
  assert.doesNotMatch(text, /[（(]/);
});
test('U2. cf-challenge 有訊號附上類別名；無訊號不加；佔位字「無法辨識，請人工審核」不算訊號', () => {
  assert.equal(
    unrecognizedReviewHead('cf-challenge', ['無法辨識，請人工審核', INTEL_DARK_NICK_SHORT]),
    `⚠️ 反詐小幫手：短網址被擋住，看不到會連到哪，請人工看（${SHOWN_DARK_NICK}）。`,
  );
  assert.equal(unrecognizedReviewHead('cf-challenge', ['無法辨識，請人工審核']), CF_CHALLENGE_REVIEW_HEAD);
  assert.deepEqual(reviewSignalLabels(['無法辨識，請人工審核']), []);
  assert.deepEqual(reviewSignalLabels([INTEL_DARK_NICK_SHORT, INTEL_DARK_NICK_SHORT]), [INTEL_DARK_NICK_SHORT]); // 日誌保留內部名
});
test('U3. 其他 reviewReason 用語不變', () => {
  for (const reason of [undefined, 'unreachable', 'http-404', 'embedded-invite-unread', 'share-unrecognized', 'share-semi-active']) {
    const withNames = unrecognizedReviewHead(reason, [INTEL_DARK_NICK_SHORT]);
    assert.equal(withNames, UNRECOGNIZED_REVIEW_HEAD, String(reason));
    assert.match(withNames, /這則內容 AI 無法辨識，請管理員人工審核/);
    assert.doesNotMatch(withNames, /短網址被擋住/);
  }
});
test('U4. 類別名過濾：不外洩連結、成員 ID、內部分數', () => {
  assert.deepEqual(reviewSignalLabels([
    'https://is.gd/ExCf42',
    '看看 is.gd/abc',
    'p4c6feea1234',
    '64319354',
    '評分 9.9 分',
    INTEL_DARK_NICK_SHORT,
  ]), [INTEL_DARK_NICK_SHORT]);
  const head = unrecognizedReviewHead('cf-challenge', ['https://is.gd/ExCf42', 'p4c6feea1234', '6 分', INTEL_DARK_NICK_SHORT]);
  assertNoLeak(head);
  assert.match(head, new RegExp(SHOWN_DARK_NICK.replace(/[＋／]/g, '\\$&')));
  assert.doesNotMatch(head, /暗稱/);
});
test('U5. 通知閘放行結果不變：暗稱冒名仍無強特徵；unrecognized-review 仍不視為已確認', () => {
  const dark = { verdict: 'DARK_NICK', names: [INTEL_DARK_NICK_SHORT], score: 0 };
  assert.deepEqual(outboundGate(dark, { text: '看看 https://is.gd/ExCf42' }), { send: false, reason: 'no-strong-feature', score: 0 });
  assert.ok(NEVER_CONFIRMED_KINDS.includes('unrecognized-review'));
  const conf = noticeConfirmation(
    { verdict: 'SCAM', review: 'SCAM', names: ['無法辨識，請人工審核', INTEL_DARK_NICK_SHORT, '已知詐騙網域'], highRisk9: true },
    { kind: 'unrecognized-review' },
  );
  assert.equal(conf.confirmed, false);
  assert.equal(conf.reason, 'kind');
});

// ── 整合：重現 17:42 與對照 ──
test('E1. cf-challenge 無訊號：新用語、通知仍發、不刪不踢、不外洩連結或 ID', async () => {
  const r = await go([
    msg('e1', { senderId: 'pWalker1', senderName: '路人甲', text: '看看 https://is.gd/ExCf42' }),
  ], { done: (s) => sendsWith(s, 'cA', '請人工看').length > 0 });
  noKickNoDelete(r);
  const review = logOf(r, 'unrecognized-review', 'e1');
  assert.equal(review?.reviewReason, 'cf-challenge');
  assert.equal(review?.verdict, 'UNRECOGNIZED');
  const s = sendsWith(r, 'cA', '請人工看');
  assert.equal(s.length, 1, JSON.stringify(r.sends));
  assert.match(s[0].text, /短網址被擋住，看不到會連到哪，請人工看/);
  assert.doesNotMatch(s[0].text, /AI 無法辨識/);
  assert.doesNotMatch(s[0].text, /暗稱冒名/);
  assert.ok(s[0].text.includes('@管理大大'));
  assert.doesNotMatch(s[0].text, /請人工審核/); // 12/2：開頭已寫「請人工看」，@ 後不重複
  assertNoLeak(s[0].text.replace(/@管理大大/g, ''));
  assert.ok(hasLog(r, 'notified', 'e1'));
});
test('E2. cf-challenge 有已偵測訊號（暗稱冒名＋短網址／記事本）：通知附上類別名，不貼連結或 ID', async () => {
  const r = await go([
    msg('e2', { senderId: 'pLook1', senderName: '管理大大 ', text: '看看 https://is.gd/ExCf42' }),
  ], { done: (s) => sendsWith(s, 'cA', '請人工看').length > 0 });
  noKickNoDelete(r);
  const flag = logOf(r, 'suspect-flag', 'e2');
  assert.equal(flag?.verdict, 'DARK_NICK');
  assert.ok(flag?.names?.includes(INTEL_DARK_NICK_SHORT));
  const gated = r.logs.find((x) => x.action === 'outbound-gated' && x.messageId === 'e2' && x.kind === 'suspect');
  assert.equal(gated?.reason, 'no-strong-feature');
  const review = logOf(r, 'unrecognized-review', 'e2');
  assert.equal(review?.reviewReason, 'cf-challenge');
  assert.ok(review?.names?.includes(INTEL_DARK_NICK_SHORT));
  const s = sendsWith(r, 'cA', '請人工看');
  assert.equal(s.length, 1, JSON.stringify(r.sends));
  assert.equal(
    s[0].text.split('\n')[0],
    `⚠️ 反詐小幫手：短網址被擋住，看不到會連到哪，請人工看（${SHOWN_DARK_NICK}）。`,
  );
  assert.doesNotMatch(s[0].text, /AI 無法辨識/);
  assertNoLeak(s[0].text.replace(/@管理大大/g, ''));
});
test('E3. 其他 reviewReason（一般網址展開失敗）用語仍是「AI 無法辨識」', async () => {
  const r = await go([
    msg('e3', { senderId: 'pWalker2', senderName: '路人乙', text: '看看這個 https://down.example.test/a' }),
  ], { done: (s) => sendsWith(s, 'cA', 'AI 無法辨識').length > 0 });
  noKickNoDelete(r);
  const s = sendsWith(r, 'cA', 'AI 無法辨識');
  assert.equal(s.length, 1, JSON.stringify(r.sends));
  assert.match(s[0].text, /這則內容 AI 無法辨識，請管理員人工審核/);
  assert.doesNotMatch(s[0].text, /短網址被擋住/);
  assert.ok(hasLog(r, 'unrecognized-review-deferred', 'e3'));
  assert.ok(hasLog(r, 'unrecognized-review', 'e3'));
  assertNoLeak(s[0].text.replace(/@管理大大/g, ''));
});
test('E4. 通知閘放行不變：cf-challenge 在守護群仍發；只學習群、排除群仍不發人工審核；不刪不踢', async () => {
  const r = await go([
    msg('e4a', { senderId: 'pG1', senderName: '路人丙', text: '看看 https://is.gd/ExCf42' }),
    msg('e4l', { channelId: 'cL', senderId: 'pG2', senderName: '路人丁', text: '看看 https://is.gd/ExCf43' }),
    msg('e4x', { channelId: 'cX', senderId: 'pG3', senderName: '路人戊', text: '看看 https://is.gd/ExCf44' }),
  ], { done: (s) => sendsWith(s, 'cA', '請人工看').length > 0 && hasLog(s, 'learn-only', 'e4l') && hasLog(s, 'outbound-gated', 'e4x') });
  noKickNoDelete(r);
  assert.equal(sendsWith(r, 'cA', '請人工看').length, 1);
  assert.equal(sendsWith(r, 'cL', '請人工看').length, 0);
  assert.equal(sendsWith(r, 'cX', '請人工看').length, 0);
  // 既有行為：只學習群在 handle 開頭就 learn-only 返回；排除群不進 high-risk9 展開／人工審核（handleHighRisk9Content 直接 false）。
  assert.ok(hasLog(r, 'learn-only', 'e4l'));
  assert.ok(!hasLog(r, 'unrecognized-review', 'e4l') && !hasLog(r, 'unrecognized-review', 'e4x'));
  assert.ok(hasLog(r, 'notified', 'e4a'));
});
