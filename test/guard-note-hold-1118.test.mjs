// 11/18 裁定：記事本「名字像受保護名單」不暫緩；只有作者 ID 是受保護本人／白名單成員才不刪。冒名（名字像、ID 不同）照原流程刪文。
// urlvanish.com 留在短網址名單（規則「短網址」+3）。
// 全部使用假 ID、假網址、loopback 假 LINE／假 LLM；不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { RULES, SHORTENERS, makeRuleScorer } from '../guard/rules.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-text-invite-1110.mjs', import.meta.url).href;
const SCAM_TEXT = '本群廣告太多要解散，請大家加入新群 https://fake-scam.invalid/x';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ── urlvanish ─────────────────────────────────────────────────

test('urlvanish.com 在短網址名單，規則「短網址」固定 +3，且只認完整網域', () => {
  assert.ok(SHORTENERS.includes('urlvanish.com'));
  const rule = RULES.find((r) => r.name === '短網址');
  assert.ok(rule, '找不到短網址規則');
  assert.equal(rule.score, 3);
  const score = makeRuleScorer();
  const hit = score({}, '您已被邀請加入，請點選 https://urlvanish.com/AbC123 加入');
  const plain = score({}, '您已被邀請加入，請點選 https://example.org/AbC123 加入');
  assert.ok(hit.names.includes('短網址'), JSON.stringify(hit.names));
  assert.ok(!plain.names.includes('短網址'), JSON.stringify(plain.names));
  assert.ok(hit.score >= plain.score + 2, `${hit.score} vs ${plain.score}`);
  for (const text of ['請看 urlvanish.com.evil.example/x', '請看 myurlvanish.com/x']) {
    const r = score({}, text);
    assert.ok(!r.names.includes('短網址'), `${text} ${JSON.stringify(r.names)}`);
  }
});

// ── e2e：loopback 假 LINE／假 LLM ─────────────────────────────

function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}

const note = (postId, fields = {}) => ({ postId, authorId: 'pAuthor', authorName: '假作者', text: SCAM_TEXT, createdAt: Date.now() - 60_000, channelId: 'cA', ...fields });
const noteDeletes = (r) => r.frames.filter((f) => f.type === 'note:delete');
const noRemove = (r) => assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
const lastScanned = (r) => r.logs.some((x) => x.action === 'notes-fetched' && x.chatId === 'cZ');

async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.note-hold-test-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [];
  let socket, child, output = '', sequence = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch();
    req.on('data', () => {});
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: review ? (opts.reviewAnswer ?? 'SCAM\n測試') : (opts.answer ?? 'SCAM\n測試') } }] }));
      active--; touch();
    });
  });
  const llm = llmServer(false), review = llmServer(true);
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const sendReply = (frame) => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
  const chans = opts.channels ?? [['cA', '同社群 / A'], ['cB', '同社群 / B'], ['cZ', '別的社群 / Z']];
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
      else if (f.type === 'notes:list') sendReply({ type: 'notes', ...id, chatId: f.chatId, notes: (opts.notes ?? [note('p-1')]).filter((n) => (n.channelId ?? 'cA') === f.chatId) });
      else if (f.type === 'note:delete') {
        if (opts.noteDeleteUnknown) sendReply({ type: 'error', ...id, code: 'UNKNOWN_TYPE' });
        else if (opts.noteDeleteFail) sendReply({ type: 'error', ...id, code: opts.noteDeleteFail });
        else sendReply({ type: 'note:deleted', ...id, chatId: f.chatId, postId: f.postId });
      } else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: chans.map(([channelId, name]) => ({ channelId, kind: 'square', name })) });
  });
  const snapshot = () => ({
    frames, logs: logsAt(logDir),
    removes: frames.filter((f) => f.type === 'member:remove'),
    deletes: frames.filter((f) => f.type === 'message:delete'),
    sends: frames.filter((f) => f.type === 'message:send'),
  });
  const until = async (predicate, label) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error(`guard 提早結束 ${child.exitCode}: ${output}`);
      const state = snapshot(); if (predicate(state)) return state;
      await sleep(25);
    }
    throw new Error(`${label}逾時\n${JSON.stringify(snapshot())}\n${output}`);
  };
  try {
    await Promise.all([
      new Promise((done) => llm.listen(0, '127.0.0.1', done)),
      new Promise((done) => review.listen(0, '127.0.0.1', done)),
      wss.address() ? Promise.resolve() : new Promise((done) => wss.once('listening', done)),
    ]);
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'fake', apiKeyEnv: '', timeoutSeconds: 2 };
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: true, ...opts.notesConfig },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, ...opts.notify },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, outboundGate: { enabled: false }, deletePace: { minGapMs: 0 },
      protectedMembers: [{ name: 'Tao0456', ids: ['pRealTao'] }], ...opts.config,
    };
    writeFileSync(join(logDir, 'notes-seen.json'), JSON.stringify({ baseline: Date.now() - 3_600_000, keys: {} }));
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT,
      env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    // 頻道依序掃描：最後一個聊天室（cZ）讀完，前面的記事本都已處理完。
    await until(opts.done ?? lastScanned, '記事本巡查');
    await until(() => !active && Date.now() - lastActivity >= 300, '通知回讀');
    return snapshot();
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

function assertDeletedOnce(r, postId) {
  const dels = noteDeletes(r);
  assert.equal(dels.length, 1, JSON.stringify(dels));
  assert.equal(dels[0].postId, postId);
  assert.equal(r.logs.filter((x) => x.action === 'note-deleted').length, 1);
  assert.equal(r.logs.some((x) => x.action === 'note-delete-held'), false);
  assert.equal(r.logs.some((x) => x.action === 'enforcement-hold'), false);
  assert.equal(r.logs.some((x) => x.action === 'note-delete-failed'), false);
  const notices = r.sends.filter((f) => f.chatId === 'cA');
  assert.equal(notices.length, 1, JSON.stringify(notices));
  assert.match(notices[0].text, /已刪除這篇記事本/);
  noRemove(r);
  assert.equal(r.deletes.length, 0);
}

const FAKES = [['Tao0456\u3164', 'pFakeTao1'], ['Tao0456\u200B', 'pFakeTao2'], ['Tao0456', 'pFakeTao3']];
for (const [name, authorId] of FAKES) {
  test(`對抗 1. 冒名 ${JSON.stringify(name)}（${authorId}）：照原流程刪除、通知「已刪除」、不暫緩、不踢人`, async () => {
    const postId = `p-fake-${authorId}`;
    const r = await runGuard({ notes: [note(postId, { authorId, authorName: name })] });
    assertDeletedOnce(r, postId);
  });
}

test('2. 真 Tao（pRealTao）：protected-author，不刪；名字換成 Tao0456\\u3164 仍以 ID 認定本人', async () => {
  for (const authorName of ['Tao0456', 'Tao0456\u3164']) {
    const r = await runGuard({ notes: [note('p-real', { authorId: 'pRealTao', authorName })] });
    assert.equal(noteDeletes(r).length, 0);
    assert.ok(r.logs.some((x) => x.action === 'note-delete-skipped' && x.reason === 'protected-author'), JSON.stringify(r.logs.filter((x) => x.action === 'note-delete-skipped')));
    assert.equal(r.logs.some((x) => x.action === 'note-delete-held'), false);
    noRemove(r);
  }
});

test('3. 白名單成員（pWhite，名字 Tao0456）：protected-author，不刪', async () => {
  const r = await runGuard({ config: { whitelist: ['pWhite'] }, notes: [note('p-white', { authorId: 'pWhite', authorName: 'Tao0456' })] });
  assert.equal(noteDeletes(r).length, 0);
  assert.ok(r.logs.some((x) => x.action === 'note-delete-skipped' && x.reason === 'protected-author'));
  assert.equal(r.logs.some((x) => x.action === 'note-delete-held'), false);
  noRemove(r);
});

test('4. 一般作者刪除失敗：1 個 note:delete、1 則退回通知；同篇第二版本不重試', async () => {
  const v1 = note('p-fail', { updatedAt: Date.now() - 50_000 });
  const v2 = note('p-fail', { updatedAt: Date.now() - 40_000 });
  const r = await runGuard({ noteDeleteFail: 'NOTE_DELETE_FORBIDDEN', notes: [v1, v2] });
  assert.equal(noteDeletes(r).length, 1, JSON.stringify(noteDeletes(r)));
  assert.equal(r.logs.filter((x) => x.action === 'note-delete-failed').length, 1);
  const notices = r.sends.filter((f) => f.chatId === 'cA');
  assert.equal(notices.length, 1, JSON.stringify(notices));
  assert.match(notices[0].text, /請群主／管理員確認後刪除/);
  assert.ok(r.logs.some((x) => x.action === 'note-delete-skipped' && x.reason === 'already-attempted'));
  noRemove(r);
});

test('5. 一般作者刪除成功：1 個 note:delete、1 則「已刪除這篇記事本」', async () => {
  const r = await runGuard({ notes: [note('p-ok')] });
  assertDeletedOnce(r, 'p-ok');
});

test('6. 排除群：照舊 excluded-chat，不刪', async () => {
  const r = await runGuard({ config: { kickScope: { excludeChats: ['cA'] } }, notes: [note('p-excl', { authorId: 'pFakeTao4', authorName: 'Tao0456\u3164' })] });
  assert.equal(noteDeletes(r).length, 0);
  assert.ok(r.logs.some((x) => x.action === 'note-delete-skipped' && x.reason === 'excluded-chat'));
  assert.equal(r.logs.some((x) => x.action === 'note-delete-held'), false);
  noRemove(r);
});

// ── 原始碼檢查 ───────────────────────────────────────────────

test('原始碼：記事本路徑沒有踢人、沒有 noteHoldDecision／note-delete-held；noteDeleteEligible 沒變', () => {
  const guardSrc = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
  const noteSrc = guardSrc.slice(guardSrc.indexOf('async function handleNote('), guardSrc.indexOf('async function drain('));
  assert.ok(noteSrc.length > 100);
  assert.ok(!/member:remove|sendKick|remove\(ws/.test(noteSrc), '記事本路徑不可踢人');
  assert.ok(!/noteHoldDecision/.test(noteSrc));
  assert.ok(!/note-delete-held/.test(noteSrc));
  assert.ok(!/noteHoldDecision/.test(guardSrc));
  const notesSrc = readFileSync(new URL('../guard/notes.mjs', import.meta.url), 'utf8');
  assert.ok(!/noteHoldDecision/.test(notesSrc));
  assert.match(notesSrc, /export function noteDeleteEligible[\s\S]*?score >= strongScore \|\| link === true \|\| inviteExpanded === true/);
});
