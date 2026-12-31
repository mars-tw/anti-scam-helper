// 11/13 mentionExclude：每群排除某些管理員不 @。全假資料、loopback 假 LINE／LLM，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { mentionExcludeIds, mentionTargets } from '../guard/policy.mjs';
import { safeMentionTargets } from '../guard/notice.mjs';
// 12/14（維護者「同一人…只需進行一次提醒」「只需要發布一次踢人回應」「最好是連詐騙的id 也使用@標注」）：同一人只發一次（notify.personOnceMinutes）、
// @ 發文帳號（notify.mentionSender）、踢人前不發「處理中」（notify.kickPreview）、同一人有詐騙紀錄或第二次貼邀請就不放行（highRisk9.senderSignalMinutes）預設開。
// 這支舊測試照 12/10 的慣例固定舊設定，繼續測原本的流程；新行為見 guard-sender-signal-20261214、guard-person-notice-unit-20261214。
const legacyNotice1214 = (c) => ({ ...c, notify: { personOnceMinutes: 0, mentionSender: false, kickPreview: true, ...(c?.notify ?? {}) }, highRisk9: { senderSignalMinutes: 0, ...(c?.highRisk9 ?? {}) } });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.mention-exclude-1113-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [];
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (answer) => createServer((req, res) => {
    active++; touch(); req.resume();
    req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: answer } }] })); active--; touch(); });
  });
  const llm = llmServer('SCAM\n測試第一層'), review = llmServer('SCAM\n測試覆核');
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const reply = (frame) => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
  wss.on('connection', (ws) => {
    socket = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()); frames.push(f); touch();
      const id = { requestId: f.requestId };
      if (f.type === 'history:fetch') reply({ type: 'history', ...id, chatId: f.chatId, messages: [], hasMore: false });
      else if (f.type === 'message:send') reply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') reply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: true });
      else if (f.type === 'message:delete') reply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') reply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') reply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) reply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    reply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    reply({ type: 'channels', channels: ['cA', 'cB', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'claude-haiku-test', apiKeyEnv: '', timeoutSeconds: 2 };
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, questionRedact: { noDeleteChats: ['cA', 'cB'] },
      notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(legacyNotice1214(config)));
    child = spawn(process.execPath, ['guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    await flush();
    for (const message of opts.then ?? []) send(message);
    if (opts.then?.length) await flush();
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
const admins = (chat) => [
  msg(`bump-${chat}`, { channelId: chat, senderId: 'pBoop', senderName: 'BOOP', senderRole: 'admin', text: '大家早安' }),
  msg(`mod2-${chat}`, { channelId: chat, senderId: 'pMod2', senderName: '其他管理員', senderRole: 'coAdmin', text: '大家早安' }),
];
const scam = (chat, code) => msg(`scam-${chat}`, { channelId: chat, senderId: 'pRegular', senderName: '一般成員', text: `大家好，我們換群了，請加入新群 https://line.me/ti/g2/${code}` });
const notice = (r, chat) => r.sends.find((f) => f.chatId === chat && /反詐小幫手/.test(f.text));
const ids = (frame) => (frame.mentions ?? []).map((m) => m.userId);
const notified = (...chats) => (r) => chats.every((chat) => notice(r, chat));
const run = (config, chats = ['cA', 'cB']) => runGuard({ config, live: chats.flatMap(admins), then: chats.map((chat) => scam(chat, `FAKEINVITECODE${chat}`)), done: notified(...chats) });
const NOTIFY = (extra = {}) => ({ enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, ...extra });

test('A. mentionExcludeIds 容錯，只取非空字串', () => {
  for (const bad of [undefined, null, 123, 'pX', {}, []]) assert.deepEqual([...mentionExcludeIds({ mentionExclude: bad })], []);
  assert.deepEqual([...mentionExcludeIds(undefined)], []);
  assert.deepEqual([...mentionExcludeIds(null)], []);
  assert.deepEqual([...mentionExcludeIds({ mentionExclude: ['', 1, null, 'pBoop', 'pBoop'] })], ['pBoop']);
});

test('B1. cA 排除 pBoop，cB 不受影響', async () => {
  const r = await run({ notify: NOTIFY(), groupPolicies: { cA: { mentionExclude: ['pBoop'] } } });
  const a = notice(r, 'cA'), b = notice(r, 'cB');
  assert.deepEqual(ids(a), ['pMod2']);
  assert.ok(!a.text.includes('BOOP') && a.text.includes('其他管理員'));
  assert.deepEqual(ids(b).sort(), ['pBoop', 'pMod2']);
  assert.ok(b.text.includes('BOOP'));
  assert.equal(r.deletes.length + r.removes.length, 0);
});

test('B2. 排除到沒人：照常通知、不 @', async () => {
  const r = await run({ notify: NOTIFY(), groupPolicies: { cA: { mentionExclude: ['pBoop', 'pMod2'] } } }, ['cA']);
  const a = notice(r, 'cA');
  assert.deepEqual(ids(a), []);
  assert.ok(!a.text.includes('BOOP') && !a.text.includes('其他管理員'));
});

test('B3. notify.admins 明確列出的管理員一樣被排除', async () => {
  const r = await run({ notify: NOTIFY({ admins: { cA: [{ id: 'pBoop', name: 'BOOP', role: 'admin' }] } }), groupPolicies: { cA: { mentionExclude: ['pBoop'] } } }, ['cA']);
  const a = notice(r, 'cA');
  assert.deepEqual(ids(a), ['pMod2']);
  assert.ok(!a.text.includes('BOOP'));
});

test('B4. mention:false 優先，仍不 @ 任何人', async () => {
  const r = await run({ notify: NOTIFY(), groupPolicies: { cA: { mention: false, mentionExclude: ['pBoop'] } } }, ['cA']);
  const a = notice(r, 'cA');
  assert.deepEqual(ids(a), []);
  assert.ok(!a.text.includes('@') && !a.text.includes('BOOP'));
});

test('B5. 格式錯誤＝沒有排除，守衛不崩潰', async () => {
  for (const bad of ['pBoop', {}, null]) {
    const r = await run({ notify: NOTIFY(), groupPolicies: { cA: { mentionExclude: bad } } }, ['cA']);
    assert.deepEqual(ids(notice(r, 'cA')).sort(), ['pBoop', 'pMod2']);
    assert.ok(!/未處理的例外/.test(r.output));
  }
});

test('B6. 被排除者仍是管理員：不刪、不踢、不通知', async () => {
  const r = await runGuard({ config: { notify: NOTIFY(), groupPolicies: { cA: { mentionExclude: ['pBoop'] } } }, live: admins('cA'), then: [msg('scam-bump', { channelId: 'cA', senderId: 'pBoop', senderName: 'BOOP', senderRole: 'admin', text: '大家好，我們換群了，請加入新群 https://line.me/ti/g2/FAKEINVITECODE' })] });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
  assert.ok(!notice(r, 'cA'));
});

const source = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
const fnBody = (name, isAsync = false) => {
  const start = source.indexOf(`${isAsync ? 'async ' : ''}function ${name}(`);
  assert.notEqual(start, -1, `${name} 必須存在`);
  const end = source.indexOf('\n}\n', start);
  assert.notEqual(end, -1);
  return source.slice(start, end + 2);
};

test('C1. 三個通知處都經過 noticeAdmins，且共用處套用 mentionExclude', () => {
  const body = fnBody('noticeAdmins');
  assert.match(body, /mentionExcludeIds\(/);
  assert.match(body, /mention === false/);
  for (const name of ['remindAsker', 'notifyNote', 'notifyAdmins']) {
    const text = fnBody(name, true);
    assert.match(text, /noticeAdmins\(/, name);
    assert.doesNotMatch(text, /notify\.admins/, name);
  }
});

test('C2. vm 抽出 noticeAdmins 驗證排除、mention:false、格式錯誤', () => {
  const code = fnBody('noticeAdmins');
  const make = (policy, canKick = false) => {
    const ctx = vm.createContext({ policyOf: () => policy, selfCanKick: () => canKick, adminsOf: () => [['pBoop', { name: 'BOOP', role: 'admin' }], ['pMod2', { name: '其他管理員', role: 'coAdmin' }]], mentionTargets, mentionExcludeIds, safeMentionTargets });
    vm.runInContext(`${code}\nglobalThis.fn = noticeAdmins;`, ctx);
    return ctx.fn;
  };
  const idsOf = (list) => JSON.stringify([...list].map(([id]) => id));
  assert.equal(idsOf(make({ mentionExclude: ['pBoop'] })('cA')), '["pMod2"]');
  assert.equal(idsOf(make({ mention: false, mentionExclude: ['pBoop'] })('cA')), '[]');
  for (const bad of ['pBoop', {}, null, 123, ['', 1, null]]) assert.equal(idsOf(make({ mentionExclude: bad })('cA')), '["pBoop","pMod2"]');
  assert.equal(idsOf(make({ mentionExclude: ['pBoop'] })('cA', ['pMod2'])), '[]');
  assert.equal(idsOf(make({ mentionExclude: ['pBoop'] }, true)('cA')), '[]');
});
