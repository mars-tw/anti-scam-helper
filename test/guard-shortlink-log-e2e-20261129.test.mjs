// 11/29 Grok Bot 准（P2 同分支）：短網址展開日誌加「可重開短網址＋落地標題」（遮罩）— 端到端等價證明。
// 同一份輸入跑兩次：本分支 guard.mjs vs.「只拿掉本次新增日誌欄位」的對照版；送出的 LINE 指令（刪／踢／發訊）與
// 日誌內容（扣掉新欄位與時間欄位）必須完全一樣。資料全假；loopback 假 LINE／LLM；不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-shortlink-log-20261129.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const m = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const notifyCfg = (extra = {}) => ({ enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, ...extra });
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}

async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shortlink-log-1129-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const fetchLog = join(dir, 'fetched.txt');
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
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: [], hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: opts.own ?? [] });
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
  const send = (message) => { const { ageMs = 0, ...rest } = message; socket.send(JSON.stringify({ type: 'message', message: { ...rest, createdAt: Date.now() - ageMs } })); };
  const flush = async () => {
    const id = `barrier${++barrier}`;
    send(m(id, { channelId: 'cBarrier', senderId: `pBarrier${barrier}`, text: '分享今天午餐心得' }));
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
      notify: notifyCfg(),
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, opts.guardFile ?? 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    if (opts.live?.length) await flush();
    for (const step of opts.sequence ?? []) { send(step.message); await flush(); await until(step.done, '序列步驟'); }
    if (opts.done) await until(opts.done, '非同步處理');
    await until(() => !active && Date.now() - lastActivity >= 150, '通知回讀');
    const wf = join(logDir, 'short-group-invite-warnings.json');
    const warn = existsSync(wf) ? { raw: readFileSync(wf, 'utf8'), mode: statSync(wf).mode & 0o777 } : null;
    const fetched = existsSync(fetchLog) ? readFileSync(fetchLog, 'utf8').split('\n').filter(Boolean) : [];
    return { ...snapshot(), output, warn, fetched };
  } finally {
    if (child && child.exitCode === null) { const exited = new Promise((done) => child.once('exit', done)); child.kill(); await exited; }
    for (const client of wss.clients) client.terminate();
    await new Promise((done) => wss.close(done));
    llm.closeAllConnections(); review.closeAllConnections();
    await Promise.all([new Promise((done) => llm.close(done)), new Promise((done) => review.close(done))]);
    rmSync(dir, { recursive: true, force: true });
  }
}


// 對照版：把本次新增的日誌欄位原樣拿掉（每一處都必須命中，否則測試失敗）。
const NEW_SRC = readFileSync(join(ROOT, 'guard/guard.mjs'), 'utf8');
const REVERT = [
  [/\nimport \{ logLink, logTitle, shortLinkLog \} from "\.\/link-log\.mjs";/, ''],
  [/, shortLink: shortLinkLog\(probe\.shortUrl\) \}\);/, ' });'],
  [/, shortLink: shortLinkLog\(shortUrl, expanded\) \}\);/, ' });'],
  [/, shortLink: shortLinkLog\(redir, expanded\) \}\);/, ' });'],
  [/, result: "line-oa", shortLink: shortLinkLog\(susUrl\.trim\(\), expanded\) \}\);/, ', result: "line-oa" });'],
  [/, shortLink: shortLinkLog\(susUrl\.trim\(\), expanded\) \}\);/, ' });'],
  [/, shortLinks: \[\] \};/, ' };'],
  [/\n    \/\/ 11\/29 Grok Bot：短網址展開留可重開連結[^\n]*\n    if \(shortUrl && !extractOnly\) \{[^\n]*\n/, '\n'],
  [/, \.\.\.\(ex\.shortLinks\?\.length \? \{ shortLinks: ex\.shortLinks \} : \{\}\) \}\);/, ' });'],
];
function baselineSource() {
  let s = NEW_SRC;
  for (const [re, to] of REVERT) { assert.ok(re.test(s), `對照版還原點沒命中：${re}`); s = s.replace(re, to); }
  assert.doesNotMatch(s, /shortLinkLog|logLink|logTitle|shortLinks/);
  return s;
}
const NEW_FIELDS = new Set(['shortLink', 'shortLinks']);
const strip = (x) => JSON.parse(JSON.stringify(x, (k, v) => (NEW_FIELDS.has(k) || k === 'at' || k === 'ts' || k === 'time' || k === 'requestId' || k === 'createdAt' || /Ms$/.test(k) || k === 'ageSeconds' ? undefined : v)));
const decisionFrames = (r) => r.frames.filter((f) => !['history:fetch', 'invite:own', 'invite:lookup'].includes(f.type)).map(strip);
const DUAL = { answer: 'SCAM\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'claude-haiku-test' };
const SCENARIOS = [
  ['一般短網址→文件頁', { answer: 'OK\n正常', reviewAnswer: 'OK\n正常', live: [m('d1', { text: '大家看這份教學 bit.ly/doc1' })], done: (x) => hasLog(x, 'short-url-expanded', 'd1') }, 'd1'],
  ['短網址→別群邀請＋詐騙語意', { ...DUAL, live: [m('i1', { text: '🔥限時入群領飆股，老師帶單穩賺 reurl.cc/inv1' })], done: (x) => hasLog(x, 'short-url-expanded', 'i1') }, 'i1'],
];

for (const [label, opts, id] of SCENARIOS) test(`等價：${label}（踢／刪／發訊與日誌判斷欄位不變；只多遮罩過的 link／title）`, async () => {
  const baseFile = join(ROOT, 'guard', `.guard-baseline-shortlink-${process.pid}.mjs`);
  writeFileSync(baseFile, baselineSource());
  try {
    const now = await runGuard(opts);
    const base = await runGuard({ ...opts, guardFile: baseFile });
    assert.deepEqual(decisionFrames(now), decisionFrames(base));
    const keep = (r) => r.logs.filter((x) => x.messageId === id).map(strip);
    assert.deepEqual(keep(now), keep(base));
    const all = JSON.stringify(now.logs);
    assert.ok(!all.includes('FakeInviteToken0001XYZ'), '完整邀請碼不可入日誌');
    assert.ok(!all.includes('ref=fake') && !all.includes('utm_source'), 'query 不可入日誌');
    const ex = now.logs.filter((x) => x.action === 'short-url-expanded' && x.messageId === id).map((x) => x.shortLink ?? {});
    assert.ok(ex.length >= 1);
    const hr = now.logs.filter((x) => x.action === 'high-risk9-expanded' && x.messageId === id).flatMap((x) => x.shortLinks ?? []);
    const seen = [...ex, ...hr];
    if (id === 'd1') {
      assert.ok(seen.some((x) => x.link === 'bit.ly/doc1'), JSON.stringify(seen));
      assert.ok(seen.some((x) => x.final === 'docs.example.test/guide/intro'), JSON.stringify(seen));
      assert.ok(seen.some((x) => x.title === 'Node.js 入門教學 & 文件指南'), JSON.stringify(seen));
      assert.ok(seen.every((x) => !x.title || x.title === 'Node.js 入門教學 & 文件指南'), JSON.stringify(seen));
    } else {
      assert.ok(seen.some((x) => x.link === 'reurl.cc/inv1'), JSON.stringify(seen));
      assert.ok(seen.every((x) => !x.final || x.final === 'line.me/ti/g2/Fake…'), JSON.stringify(seen));
    }
    // 對照版日誌沒有新欄位（證明新欄位確實是本次新增）
    assert.ok(!base.logs.some((x) => x.action === 'short-url-expanded' && 'shortLink' in x));
  } finally { rmSync(baseFile, { force: true }); }
});
