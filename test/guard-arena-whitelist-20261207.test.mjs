// 12/7（維護者「https://arena.ai/ 白名單」）
// 線上 12/7 09:01：成員貼 arena.ai（AI 模型評比站），主機打開被 Cloudflare 人機驗證擋住，守衛發「請人工看」＋@管理員；
// 而且那則通知寫「短網址被擋住」——arena.ai 不是短網址（cf-challenge 原本一律用短網址那句）。
// 1. arena.ai 加進內建白名單（rules.mjs DEFAULT_BENIGN_DOMAINS；主機設定檔的 benignDomains 另外加）；
// 2. 一般網站被 Cloudflare 擋住時，通知改寫「這個連結要先過人機驗證」；短網址照舊寫「短網址被擋住」。
// 全假資料、loopback 假 LINE／LLM、mock 網路（Cloudflare 挑戰頁），不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { DEFAULT_BENIGN_DOMAINS, makeRuleScorer } from '../guard/rules.mjs';
import { CAPTCHA_REVIEW_HEAD, CF_CHALLENGE_REVIEW_HEAD, unrecognizedReviewHead } from '../guard/notice-wording.mjs';

const score = makeRuleScorer();
const ARENA = '大家可以到 https://arena.ai/ 比較各家模型，排行榜也在上面';

test('arena.ai 在內建白名單：連結不加分、不算疑似短網址（含路徑、子網域、不寫 https）', () => {
  assert.ok(DEFAULT_BENIGN_DOMAINS.includes('arena.ai'));
  for (const text of [ARENA, '看這個比較 https://arena.ai/leaderboard', '文字模型排行 https://arena.ai/text', '對話分享 arena.ai/c/abc123', 'https://www.arena.ai/', '測試版 https://beta.arena.ai/x']) {
    const r = score({}, text);
    assert.equal(r.score, 0, `${text} → ${JSON.stringify(r)}`);
    assert.deepEqual(r.names, [], text);
  }
  const before = makeRuleScorer(DEFAULT_BENIGN_DOMAINS.filter((d) => d !== 'arena.ai'));
  assert.ok(before({}, '文字模型排行 https://arena.ai/text').names.includes('疑似短網址'), '沒加之前：短網域＋短路徑（arena.ai/text）會被當成疑似短網址（一般成員一律判詐騙）');
  assert.deepEqual(before({}, ARENA).names, ['網址'], '沒加之前：一般網址 1 分，打開又被擋 → 請人工看');
});

test('仿冒網域不放行：arena.ai.evil.example、fakearena.ai、arena-ai.com、user@host 照舊算網址', () => {
  for (const text of ['https://arena.ai.evil.example/x', 'https://fakearena.ai/x', 'https://arena-ai.com/x', 'https://arena.ai@evil.example/x']) {
    assert.ok(score({}, text).score > 0, `${text} → ${JSON.stringify(score({}, text))}`);
  }
});

test('人工審核通知用語：Cloudflare 擋住一般網站寫「要先過人機驗證」；短網址或沒說的照舊寫「短網址被擋住」', () => {
  assert.equal(unrecognizedReviewHead('cf-challenge', [], { short: false }), CAPTCHA_REVIEW_HEAD);
  assert.equal(unrecognizedReviewHead('cf-challenge', [], { short: true }), CF_CHALLENGE_REVIEW_HEAD);
  assert.equal(unrecognizedReviewHead('cf-challenge', []), CF_CHALLENGE_REVIEW_HEAD);
  assert.equal(unrecognizedReviewHead('captcha', [], { short: true }), CAPTCHA_REVIEW_HEAD, '其他理由不受影響');
});

// ── 整合：真的跑 guard.mjs ─────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-arena-20261207.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: `p${messageId}`, senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.arena-20261207-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [];
  let socket, child, output = '', sequence = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = () => createServer((req, res) => {
    active++; touch(); req.on('data', () => {});
    req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: 'OK\n一般分享' } }] })); active--; touch(); });
  });
  const llm = llmServer(), review = llmServer();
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
  const until = async (predicate, label) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error(`guard 提早結束 ${child.exitCode}: ${output}`);
      const state = snapshot(); if (predicate(state)) return state;
      await sleep(25);
    }
    throw new Error(`${label}逾時\n${JSON.stringify(snapshot())}\n${output}`);
  };
  const send = (message) => socket.send(JSON.stringify({ type: 'message', message: msg(message.messageId, message) }));
  try {
    await Promise.all([new Promise((done) => llm.listen(0, '127.0.0.1', done)), new Promise((done) => review.listen(0, '127.0.0.1', done)), wss.address() ? Promise.resolve() : new Promise((done) => wss.once('listening', done))]);
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'fake', apiKeyEnv: '', timeoutSeconds: 2 };
    const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, model: 'muse-spark-test', baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true } }, unrecognizedLink: { enabled: true },
      notify: { enabled: true, chats: ['cA', 'cW'], admins: { cA: ADMINS, cW: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, deletePace: { minGapMs: 0 },
      ...opts.config,
      highRisk9: { curlFallback: false, ...(opts.config?.highRisk9 ?? {}) },
    };
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const c of ['cA', 'cW']) send(msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
    for (const message of opts.live ?? []) send(message);
    send(msg('barrier', { channelId: 'cBarrier', senderId: 'pBarrier', text: '分享今天午餐心得' }));
    await until((r) => hasLog(r, 'plain-share-skip', 'barrier'), '處理佇列');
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
const SELF_ADMIN = ['cA', 'cW'].map((channelId) => ({ messageId: `hSelf-${channelId}`, channelId, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }));
const go = (live, opts = {}) => runGuard({ history: SELF_ADMIN, ...opts, live });
const sendsIn = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);

test('白名單之後：踢人群、只警告群貼 arena.ai（打開會被人機驗證擋住）→ 不打開、不發任何訊息、不刪不踢', async () => {
  const r = await go([msg('a1', { channelId: 'cA', text: ARENA }), msg('a2', { channelId: 'cW', text: '對話分享 arena.ai/c/abc123' })]);
  assert.equal(r.sends.length, 0, JSON.stringify(r.sends));
  assert.equal(r.deletes.length + r.removes.length, 0);
  assert.ok(!r.logs.some((x) => ['a1', 'a2'].includes(x.messageId) && /unrecognized|outbound|flag/.test(String(x.action))), JSON.stringify(r.logs.filter((x) => ['a1', 'a2'].includes(x.messageId))));
});

test('對照（主機設定檔還沒加 arena.ai 的樣子）：一樣請管理員人工看，但用語改成「這個連結要先過人機驗證」，不再寫「短網址被擋住」', async () => {
  const r = await go([msg('b1', { channelId: 'cW', text: ARENA })], { config: { benignDomains: DEFAULT_BENIGN_DOMAINS.filter((d) => d !== 'arena.ai') }, done: (s) => sendsIn(s, 'cW').length > 0 });
  const text = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  assert.match(text, /這個連結要先過人機驗證/, text);
  assert.doesNotMatch(text, /短網址/, text);
  assert.equal(r.deletes.length + r.removes.length, 0);
  assert.equal(r.logs.find((x) => x.action === 'unrecognized-review' && x.messageId === 'b1')?.reviewShort, false);
});

test('其他一般網站被 Cloudflare 擋住也一樣寫「要先過人機驗證」；短網址被擋住照舊寫「短網址被擋住」', async () => {
  const r = await go([msg('c1', { channelId: 'cW', text: '大家看看 https://cf-only.example.test/page' }), msg('c2', { channelId: 'cA', text: '大家看看 is.gd/Ab12Cd' })], { done: (s) => sendsIn(s, 'cW').length > 0 && sendsIn(s, 'cA').length > 0 });
  const w = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  const a = sendsIn(r, 'cA').map((f) => f.text).join('\n');
  assert.match(w, /這個連結要先過人機驗證/, w);
  assert.match(a, /短網址被擋住/, a);
});
