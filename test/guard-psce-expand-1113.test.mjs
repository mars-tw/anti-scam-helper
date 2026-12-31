// 11/13 psce.pw 子網域「只展開、不加分」：單元＋ruleScore＋整合（假網路、假 LINE／LLM，全假資料，不連外網）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { EXPAND_ONLY_DOMAINS, expandOnlyUrl, hostMatchesDomain } from '../guard/expand-only-hosts.mjs';
import { makeRuleScorer } from '../guard/rules.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-psce-expand-1113.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const chatSends = (r) => r.sends.filter((f) => f.chatId === 'cA');
const psceExpanded = (r) => r.logs.find((x) => x.action === 'short-url-expanded' && x.psce === true && x.messageId === 'm');
const namesOf = (r) => r.logs.filter((x) => x.messageId === 'm' && Array.isArray(x.names)).flatMap((x) => x.names);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.psce-expand-1113-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const fetchLog = join(dir, 'fetch.log');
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
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats'), PSCE_FETCH_LOG: fetchLog },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    await flush();
    if (opts.done) await until(opts.done, '非同步處理');
    await until(() => !active && !timers.size && Date.now() - lastActivity >= 120, '通知回讀');
    const fetched = existsSync(fetchLog) ? readFileSync(fetchLog, 'utf8').split('\n').filter(Boolean) : [];
    return { ...snapshot(), output, fetched, alive: child.exitCode === null };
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
const DUAL = { answer: 'SCAM\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'claude-haiku-test' };
const run = (text, opts = {}) => runGuard({ ...opts, live: [msg('m', { text })] });
const expanded = (r) => Boolean(psceExpanded(r));
const FORBID = ['短網址', '已知詐騙網域', '疑似短網址'];
const clean = (r) => { for (const n of FORBID) assert.ok(!namesOf(r).includes(n), n); };
test('單元：命中 psce.pw 與所有子網域（不分大小寫）', () => {
  assert.equal(expandOnlyUrl('看 user337685.psce.pw/xxxx 這個'), 'user337685.psce.pw/xxxx');
  assert.equal(expandOnlyUrl('USER1.PSCE.PW/x'), 'USER1.PSCE.PW/x');
  assert.equal(expandOnlyUrl('https://abc.psce.pw/x'), 'https://abc.psce.pw/x');
  assert.equal(expandOnlyUrl('psce.pw/abc'), 'psce.pw/abc');
  assert.deepEqual(EXPAND_ONLY_DOMAINS, ['psce.pw']);
});
test('單元：仿冒主機名都不命中', () => {
  for (const t of ['notpsce.pw/x', 'psce.pw.evil.com/x', 'psce.pwn.com/x', 'psce-pw.com/x', 'evilpsce.pw/x', 'https://notpsce.pw/x', 'a@psce.pw/x', '討論 psce.pw 這個網域']) assert.equal(expandOnlyUrl(t), undefined, t);
  assert.equal(hostMatchesDomain('a.psce.pw', 'psce.pw'), true); assert.equal(hostMatchesDomain('psce.pw.example.com', 'psce.pw'), false); assert.equal(hostMatchesDomain('EVILPSCE.PW', 'psce.pw'), false);
});
test('單元：scamDomains 已列名的主機（含其子網域）不展開，其餘 psce 子網域仍展開', () => {
  const scamDomains = ['op.psce.pw', 'huoshan688.psce.pw'];
  for (const t of ['op.psce.pw/x', 'HUOSHAN688.psce.pw/x', 'a.op.psce.pw/x']) assert.equal(expandOnlyUrl(t, { scamDomains }), undefined, t);
  assert.equal(expandOnlyUrl('user337685.psce.pw/x', { scamDomains }), 'user337685.psce.pw/x');
  assert.equal(expandOnlyUrl('user1.psce.pw/x', { scamDomains: ['psce.pw.example.com'] }), 'user1.psce.pw/x');
});
test('ruleScore：psce 子網域本身不帶短網址／已知詐騙網域；已列名的 op.psce.pw 照舊', () => {
  const score = makeRuleScorer(undefined, { scamDomains: ['op.psce.pw', 'huoshan688.psce.pw'] });
  const a = score({}, '看這個 user337685.psce.pw/abcd');
  assert.ok(!a.names.includes('短網址') && !a.names.includes('已知詐騙網域'), JSON.stringify(a));
  assert.ok(score({}, '看這個 op.psce.pw/x').names.includes('已知詐騙網域'));
});
test('a psce 子網域→正常文章：展開 normal、不處置、names 不含短網址／已知詐騙網域', async () => {
  const r = await run('看這篇整理 https://user337685.psce.pw/Nm', { done: (x) => expanded(x) });
  assert.equal(psceExpanded(r).result, 'normal');
  assert.ok(r.fetched.includes('user337685.psce.pw'));
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0); assert.equal(r.sends.length, 0, JSON.stringify(r.sends)); clean(r);
});
test('b psce→LINE 群組邀請：names 含短網址導向群組邀請，至少刪文或標注，不踢（notify）', async () => {
  const r = await run('大家快加入 https://xx.psce.pw/Inv', { ...DUAL, done: (x) => expanded(x) && (x.deletes.length >= 1 || chatSends(x).length >= 1) });
  assert.equal(psceExpanded(r).result, 'invite');
  assert.ok(namesOf(r).includes('短網址導向群組邀請'), JSON.stringify(namesOf(r)));
  assert.equal(r.removes.length, 0);
});
const OA = '內線消息穩賺翻倍，私我領名單 https://xx.psce.pw/Oa';
test('c psce→LINE 官方帳號、雙 SCAM：走既有 short-lineoa（刪文＋標注），kickChats 不含該群不踢', async () => {
  const r = await run(OA, { ...DUAL, config: { shortUrlLineOa: { kickChats: ['cB'] } }, done: (x) => expanded(x) && x.deletes.length >= 1 && hasLog(x, 'short-lineoa-deleted', 'm') });
  assert.equal(psceExpanded(r).result, 'line-oa');
  assert.equal(r.deletes.length, 1); assert.equal(r.removes.length, 0);
  assert.ok(chatSends(r).length >= 1);
});
test('d psce→假已知詐騙網域：改寫後本文被加已知詐騙網域', async () => {
  const r = await run('看看 https://xx.psce.pw/Sc', { config: { scamDomains: ['fakescam-1113.example'] }, done: (x) => expanded(x) && namesOf(x).includes('已知詐騙網域') });
  assert.ok(expanded(r)); assert.ok(namesOf(r).includes('已知詐騙網域'));
});
test('e psce 展開失敗：unreachable、不改寫、不加分、不崩潰', async () => {
  const r = await run('看看 https://xx.psce.pw/Fl', { done: (x) => expanded(x) });
  assert.equal(psceExpanded(r).result, 'unreachable'); clean(r);
  assert.ok(r.alive); assert.ok(!r.output.includes('未處理'), r.output);
});
test('f op.psce.pw 已在 scamDomains：不走 psce 展開改寫，照舊已知詐騙網域', async () => {
  const r = await run('看看 https://op.psce.pw/x', { config: { scamDomains: ['op.psce.pw', 'huoshan688.psce.pw'] }, done: (x) => namesOf(x).includes('已知詐騙網域') });
  assert.ok(!expanded(r));
  // 11/26 每日學習（維護者 21:03「一律打開連結檢查」）：highRisk9 連已知詐騙網域讀內容確認五類（只讀、不改寫、不放行）；
  // 有連線的話只能是 highRisk9 那一次，psce 改寫路徑仍不連。
  if (r.fetched.includes('op.psce.pw')) assert.ok(r.logs.some((x) => x.action === 'high-risk9-expanded' && x.messageId === 'm'), JSON.stringify(r.fetched));
  assert.ok(namesOf(r).includes('已知詐騙網域'));
});
test('g 仿冒主機名不展開', async () => {
  for (const t of ['notpsce.pw/x', 'psce.pw.evil.com/x']) {
    const r = await run(`看這個 ${t}`, { done: (x) => x.logs.some((l) => l.messageId === 'm') });
    // 11/26 13:44「網址一律展開」：highRisk9 會連一般網址看落地頁（mock），但不走 psce 改寫。
    assert.ok(!expanded(r), t);
  }
});
test('h shortUrlExpand=false：不展開', async () => {
  const r = await run('看這篇 https://xx.psce.pw/Nm', { config: { shortUrlExpand: false }, done: (x) => x.logs.some((l) => l.messageId === 'm') });
  assert.ok(!expanded(r)); assert.deepEqual(r.fetched, []);
});
