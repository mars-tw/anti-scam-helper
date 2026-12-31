// 11/18 維護者「記事本也要刪文」（Grok Bot 核准）：記事本詐騙貼文依現行刪文規則刪除；只刪文、不新增踢人。
// 全部使用假 ID、假網址、loopback 假 LINE／假 LLM；不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { NoteDeleteLedger, buildNoteNotice, noteDeleteBlock, noteDeleteEligible } from '../guard/notes.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-text-invite-1110.mjs', import.meta.url).href;
const SCAM_TEXT = '本群廣告太多要解散，請大家加入新群 https://fake-scam.invalid/x';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ── 純函式 ───────────────────────────────────────────────────

test('noteDeleteEligible：條件矩陣', () => {
  const both = { verdict: 'SCAM', review: 'SCAM' };
  assert.equal(noteDeleteEligible({ ...both, score: 6 }), true); // 雙 SCAM＋分數到 strong
  assert.equal(noteDeleteEligible({ ...both, score: 0, link: true }), true); // 雙 SCAM＋連結
  assert.equal(noteDeleteEligible({ ...both, score: 0, inviteExpanded: true }), true); // 雙 SCAM＋短網址展開成邀請
  assert.equal(noteDeleteEligible({ ...both, score: 7, strongScore: 8 }), false); // 分數不到自訂門檻、沒連結
  assert.equal(noteDeleteEligible({ ...both, score: 5 }), false); // 沒連結沒展開且分數 < strong
  assert.equal(noteDeleteEligible({ verdict: 'SCAM', review: 'OK', score: 9, link: true }), false); // 單 SCAM
  assert.equal(noteDeleteEligible({ verdict: 'OK', review: 'SCAM', score: 9, link: true }), false); // verdict OK
  for (const review of ['UNAVAILABLE', 'OK', 'UNSURE', undefined]) assert.equal(noteDeleteEligible({ verdict: 'SCAM', review, score: 9, link: true }), false, String(review));
  for (const verdict of ['OK', 'UNSURE', undefined]) assert.equal(noteDeleteEligible({ verdict, review: 'SCAM', score: 9, link: true }), false, String(verdict));
  // 永遠只回 true／false
  for (const v of [noteDeleteEligible({}), noteDeleteEligible({ ...both, score: 9 }), noteDeleteEligible({ ...both, link: 'yes' })]) assert.equal(typeof v, 'boolean');
  assert.equal(noteDeleteEligible({ ...both, score: 0, link: 'yes' }), false); // link 必須是 true
});

const STEPS = [
  ['enabled', false, 'disabled'], ['supported', false, 'unsupported'], ['protectedAuthor', true, 'protected-author'],
  ['learnOnly', true, 'learn-only'], ['excluded', true, 'excluded-chat'], ['warnOnly', true, 'warn-only'],
  ['noDelete', true, 'no-delete-chat'], ['killSwitch', true, 'kill-switch'], ['deleteMessageOff', true, 'delete-disabled'],
  ['dryRun', true, 'dry-run'], ['notNotifyChat', true, 'not-notify-chat'], ['old', true, 'too-old'],
  ['redPacket', true, 'red-packet'], ['attempted', true, 'already-attempted'],
];

test('noteDeleteBlock：每個原因都測到、順序正確、全 false 回 null', () => {
  const clean = Object.fromEntries(STEPS.map(([key, bad]) => [key, !bad]));
  assert.equal(noteDeleteBlock(clean), null);
  assert.equal(noteDeleteBlock({}), null);
  STEPS.forEach(([key, bad, reason], i) => {
    assert.equal(noteDeleteBlock({ ...clean, [key]: bad }), reason, `${key} 單獨`);
    // 第 i 個與後面全部都有問題 → 回第 i 個（順序）
    const later = { ...clean };
    for (const [k, b] of STEPS.slice(i)) later[k] = b;
    assert.equal(noteDeleteBlock(later), reason, `${key} 順序`);
  });
  const allBad = Object.fromEntries(STEPS.map(([key, bad]) => [key, bad]));
  assert.equal(noteDeleteBlock(allBad), 'disabled');
});

test('NoteDeleteLedger：同 key、postId 索引、上限丟最舊', () => {
  const ledger = new NoteDeleteLedger();
  assert.equal(ledger.has('社群甲', 'p1'), false);
  ledger.set('社群甲', 'p1', { chatId: 'cA', outcome: 'attempting' });
  assert.equal(ledger.has('社群甲', 'p1'), true);
  assert.deepEqual(ledger.get('社群甲', 'p1'), { chatId: 'cA', outcome: 'attempting' });
  // 不同 squareKey 同 postId 也算同一篇（社群鍵由名稱推出，可能不準）
  assert.equal(ledger.has('別的社群', 'p1'), true);
  assert.equal(ledger.get('別的社群', 'p1').chatId, 'cA');
  assert.equal(ledger.has('社群甲', 'p2'), false);
  ledger.set('社群甲', 'p1', { chatId: 'cA', outcome: 'deleted' });
  assert.equal(ledger.get('社群甲', 'p1').outcome, 'deleted');
  // 沒有 postId 不記
  ledger.set('社群甲', undefined, { chatId: 'cA', outcome: 'x' });
  assert.equal(ledger.has('社群甲', undefined), false);
  // 上限：超過丟最舊（兩種建構寫法）
  for (const small of [new NoteDeleteLedger({ maxSize: 2 }), new NoteDeleteLedger(2)]) {
    small.set('s', 'a', { chatId: 'c', outcome: 'notified' });
    small.set('s', 'b', { chatId: 'c', outcome: 'notified' });
    small.set('s', 'c', { chatId: 'c', outcome: 'notified' });
    assert.equal(small.has('s', 'a'), false);
    assert.equal(small.has('other', 'a'), false); // 索引也一併清掉
    assert.equal(small.has('s', 'b'), true);
    assert.equal(small.has('s', 'c'), true);
  }
});

test('buildNoteNotice：deleted=true 寫「已刪除這篇記事本」，其餘文字不變', () => {
  const deleted = buildNoteNotice({ snippet: '測試片段', admins: [], deleted: true }, []);
  assert.match(deleted.text, /已刪除這篇記事本。/);
  assert.doesNotMatch(deleted.text, /本帳號無法處理/);
  assert.doesNotMatch(deleted.text, /將刪除/);
  const plain = buildNoteNotice({ snippet: '測試片段', admins: [] }, []);
  assert.match(plain.text, /本帳號無法處理記事本，請群主／管理員確認後刪除。/);
  assert.doesNotMatch(plain.text, /已刪除/);
  const deleting = buildNoteNotice({ snippet: '測試片段', admins: [], deleting: true }, []);
  assert.match(deleting.text, /將刪除這篇記事本。/);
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
  const dir = mkdtempSync(join(ROOT, '.note-delete-test-'));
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
        else sendReply({ type: 'note:deleted', ...id, chatId: f.chatId, postId: f.postId, ...(opts.noteDeleteAlready ? { already: true } : {}) });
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
      kickCleanup: { enabled: false }, outboundGate: { enabled: false }, deletePace: { minGapMs: 0 }, ...opts.config,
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

test('a. 一般成員雙 SCAM＋連結：送出 1 個 note:delete、記 note-deleted、1 則「已刪除」通知，不踢不刪訊息', async () => {
  const r = await runGuard({ config: { kickMode: 'kick' }, notes: [note('p-a1')] });
  const deletes = noteDeletes(r);
  assert.equal(deletes.length, 1, JSON.stringify(deletes));
  assert.equal(deletes[0].chatId, 'cA');
  assert.equal(deletes[0].postId, 'p-a1');
  const done = r.logs.filter((x) => x.action === 'note-deleted');
  assert.equal(done.length, 1);
  assert.equal(done[0].notePostId, 'p-a1');
  assert.equal(done[0].already, false);
  const notices = r.sends.filter((f) => f.chatId === 'cA');
  assert.equal(notices.length, 1, JSON.stringify(notices));
  assert.match(notices[0].text, /已刪除這篇記事本/);
  noRemove(r);
  assert.equal(r.deletes.length, 0, '不可刪聊天訊息');
  assert.equal(r.logs.some((x) => x.action === 'note-delete-failed'), false);
});

test('a2. 不符合刪文條件（地端 OK、或覆核 OK）：不送 note:delete、不踢人', async () => {
  for (const extra of [{ answer: 'OK\n正常' }, { reviewAnswer: 'OK\n正常' }]) {
    const r = await runGuard({ ...extra, notes: [note('p-neg')] });
    assert.equal(noteDeletes(r).length, 0, JSON.stringify(extra));
    assert.equal(r.logs.some((x) => x.action === 'note-deleted'), false);
    noRemove(r);
  }
});

// b. 每個「不刪」條件各一個對抗測試
const SKIP_CASES = [
  ['excludeChats', { config: { kickScope: { excludeChats: ['cA'] } } }, 'excluded-chat'],
  ['warnOnly', { config: { groupPolicies: { cA: { warnOnly: true } } } }, 'warn-only'],
  ['noDeleteChats', { config: { questionRedact: { noDeleteChats: ['cA'] } } }, 'no-delete-chat'],
  ['kill switch', { config: { enforcement: { killSwitch: true } } }, 'kill-switch'],
  ['deleteMessage=false', { config: { deleteMessage: false } }, 'delete-disabled'],
  ['dryRun', { config: { dryRun: true } }, 'dry-run'],
  ['作者在 notify.admins', { notify: { admins: { cA: [{ id: 'pAuthor', name: '假管理員', role: 'admin' }] } } }, 'protected-author'],
  ['whitelist', { config: { whitelist: ['pAuthor'] } }, 'protected-author'],
  ['protectedMembers', { config: { protectedMembers: [{ name: '某位群主', ids: ['pAuthor'] }] } }, 'protected-author'],
  ['太舊（早於 notes-seen baseline）', { notes: [note('p-old', { createdAt: Date.now() - 7_200_000 })] }, 'too-old'],
  ['太舊（超過 maxAgeHours）', { notesConfig: { maxAgeHours: 0.01 }, notes: [note('p-age', { createdAt: Date.now() - 600_000 })] }, 'too-old'],
  ['notes.deleteOnConfirmed=false', { notesConfig: { deleteOnConfirmed: false } }, 'disabled'],
];

for (const [label, extra, reason] of SKIP_CASES) {
  test(`b. ${label}：0 個 note:delete、0 個 member:remove，記 note-delete-skipped(${reason})`, async () => {
    const r = await runGuard({ ...extra, config: { kickMode: 'kick', ...extra.config } });
    assert.equal(noteDeletes(r).length, 0, JSON.stringify(noteDeletes(r)));
    noRemove(r);
    assert.equal(r.deletes.length, 0);
    const skipped = r.logs.filter((x) => x.action === 'note-delete-skipped');
    assert.ok(skipped.some((x) => x.reason === reason), `應記 ${reason}：${JSON.stringify(skipped)}`);
    assert.equal(r.logs.some((x) => x.action === 'note-deleted'), false);
    assert.equal(r.sends.some((f) => /已刪除這篇記事本/.test(f.text)), false);
    if (label === 'warnOnly') {
      // 只警告群照原本流程：原本會通知就通知（1 則、非「已刪除」），原本不通知就不發。
      const original = skipped.find((x) => x.reason === reason).noteAction;
      assert.equal(r.sends.filter((f) => f.chatId === 'cA').length, original === 'notify' ? 1 : 0);
    }
  });
}

test('b. learnOnly 群：記事本只學習，沒有 note:delete、沒有踢人', async () => {
  const r = await runGuard({ config: { kickMode: 'kick', groupPolicies: { cA: { learnOnly: true } } }, notes: [note('p-learn')] });
  assert.equal(noteDeletes(r).length, 0);
  noRemove(r);
  assert.ok(r.logs.some((x) => x.action === 'learn-only-notes' && x.chatId === 'cA'));
  assert.equal(r.logs.some((x) => x.action === 'note-deleted'), false);
  assert.equal(r.sends.some((f) => f.chatId === 'cA'), false);
});

// 紅包例外（redPacket）：redPacketAllowed 需要 groupPolicies.redPacket 與官方紅包網址才會觸發，handleNote 在判斷之前就直接 return，
// 這裡不另做 e2e；noteDeleteBlock 的 red-packet 原因已在純函式測試涵蓋。

test('c. 跨聊天室去重：同社群、同 postId → 全程 1 個 note:delete、1 則通知，另一個聊天室略過', async () => {
  const r = await runGuard({ config: { kickMode: 'kick' }, notes: [note('p-dup', { channelId: 'cA' }), note('p-dup', { channelId: 'cB' })] });
  const deletes = noteDeletes(r);
  assert.equal(deletes.length, 1, JSON.stringify(deletes));
  assert.equal(deletes[0].postId, 'p-dup');
  assert.equal(r.sends.length, 1, JSON.stringify(r.sends));
  const other = deletes[0].chatId === 'cA' ? 'cB' : 'cA';
  assert.ok(r.logs.some((x) => x.chatId === other && ['note-duplicate-skip', 'note-delete-skipped'].includes(x.action)), JSON.stringify(r.logs.filter((x) => x.chatId === other)));
  noRemove(r);
  assert.equal(r.deletes.length, 0);
});

test('d. 刪除失敗退回原本通知；同一篇之後的版本不再送 note:delete', async () => {
  // 同一篇（同 postId）在同一輪出現兩個版本（updatedAt 不同）：第二個版本不可重試。
  const v1 = note('p-fail', { updatedAt: Date.now() - 50_000 });
  const v2 = note('p-fail', { updatedAt: Date.now() - 40_000 });
  const r = await runGuard({ noteDeleteFail: 'NOTE_DELETE_FORBIDDEN', notes: [v1, v2] });
  assert.equal(noteDeletes(r).length, 1, JSON.stringify(noteDeletes(r)));
  const failed = r.logs.filter((x) => x.action === 'note-delete-failed');
  assert.equal(failed.length, 1);
  assert.equal(failed[0].code, 'NOTE_DELETE_FORBIDDEN');
  const notices = r.sends.filter((f) => f.chatId === 'cA');
  assert.equal(notices.length, 1, JSON.stringify(notices));
  assert.match(notices[0].text, /請群主／管理員確認後刪除/);
  assert.doesNotMatch(notices[0].text, /已刪除/);
  assert.ok(r.logs.some((x) => x.action === 'note-delete-skipped' && x.reason === 'already-attempted'));
  assert.equal(r.logs.some((x) => x.action === 'note-deleted'), false);
  noRemove(r);
});

test('d2. 刪除失敗後，同社群另一個聊天室看到同一篇也不再送 note:delete', async () => {
  const r = await runGuard({ noteDeleteFail: 'NOTE_DELETE_FAILED', notes: [note('p-fail2', { channelId: 'cA' }), note('p-fail2', { channelId: 'cB' })] });
  assert.equal(noteDeletes(r).length, 1);
  assert.ok(r.logs.some((x) => x.action === 'note-delete-failed'));
  assert.equal(r.sends.length, 1);
  noRemove(r);
});

test('e. UNKNOWN_TYPE：記 note-delete-unsupported、退回通知，之後另一篇不再送 note:delete', async () => {
  const r = await runGuard({ noteDeleteUnknown: true, notes: [note('p-e1'), note('p-e2')] });
  const deletes = noteDeletes(r);
  assert.equal(deletes.length, 1, JSON.stringify(deletes));
  assert.equal(deletes[0].postId, 'p-e1');
  assert.ok(r.logs.some((x) => x.action === 'note-delete-failed' && x.code === 'UNKNOWN_TYPE'));
  const unsupported = r.logs.filter((x) => x.action === 'note-delete-unsupported');
  assert.equal(unsupported.length, 1);
  assert.equal(unsupported[0].code, 'UNKNOWN_TYPE');
  const notices = r.sends.filter((f) => f.chatId === 'cA');
  assert.ok(notices.length >= 1, '應退回通知');
  for (const { text } of notices) assert.doesNotMatch(text, /已刪除/);
  assert.ok(r.logs.some((x) => x.action === 'note-delete-skipped' && x.reason === 'unsupported' && x.notePostId === 'p-e2'));
  noRemove(r);
  assert.equal(r.deletes.length, 0);
});

// ── 11/28 11:16（Grok Bot 准，只修紀錄、不改動作）：noteAction 先定案實際動作再寫 log ──
// 起因：11/28 10:46 Gemini 實際刪了記事本（送 note:delete、收到 note:deleted），note-deleted 卻記 noteAction=notify。
const noteActions = (r, action) => r.logs.filter((x) => x.action === action).map((x) => x.noteAction);

test('g. 實際刪文：note-deleted 與後續 note-notified 的 noteAction 都是 delete（動作與刪文數量不變）', async () => {
  const r = await runGuard({ config: { kickMode: 'kick' }, notes: [note('p-g1')] });
  assert.equal(noteDeletes(r).length, 1);
  assert.deepEqual(noteActions(r, 'note-deleted'), ['delete']);
  assert.deepEqual(noteActions(r, 'note-notified'), ['delete']);
  const notices = r.sends.filter((f) => f.chatId === 'cA');
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /已刪除這篇記事本/);
  noRemove(r);
  assert.equal(r.deletes.length, 0);
});

test('g2. 決策函式算出 none（notifyScore 拉高）但刪文條件成立而實際刪了：noteAction 仍記 delete，不是 none／notify', async () => {
  const r = await runGuard({ config: { kickMode: 'kick', notifyScore: 99 }, notes: [note('p-g2')] });
  assert.equal(noteDeletes(r).length, 1, JSON.stringify(noteDeletes(r)));
  assert.deepEqual(noteActions(r, 'note-deleted'), ['delete']);
  noRemove(r);
});

test('g3. 服務端回 already=true（同社群已刪過）：記 note-deleted、noteAction=delete、already=true，不重複通知', async () => {
  const r = await runGuard({ noteDeleteAlready: true, notes: [note('p-g3')] });
  assert.equal(noteDeletes(r).length, 1);
  const done = r.logs.filter((x) => x.action === 'note-deleted');
  assert.equal(done.length, 1);
  assert.equal(done[0].noteAction, 'delete');
  assert.equal(done[0].already, true);
  assert.equal(r.sends.filter((f) => f.chatId === 'cA').length, 0, 'already 不重複通知（行為不變）');
});

test('g4. 刪除失敗退回通知：note-delete-failed 的 noteAction 記退回後實際的 notify（含決策原為 none 的情況），通知內容不變', async () => {
  for (const config of [{}, { notifyScore: 99 }]) {
    const r = await runGuard({ noteDeleteFail: 'NOTE_DELETE_FORBIDDEN', config, notes: [note('p-g4')] });
    assert.equal(noteDeletes(r).length, 1);
    assert.deepEqual(noteActions(r, 'note-delete-failed'), ['notify'], JSON.stringify(config));
    assert.equal(r.logs.some((x) => x.action === 'note-deleted'), false);
    const notices = r.sends.filter((f) => f.chatId === 'cA');
    assert.equal(notices.length, 1, JSON.stringify(config));
    assert.match(notices[0].text, /請群主／管理員確認後刪除/);
    assert.doesNotMatch(notices[0].text, /已刪除/);
    noRemove(r);
  }
});

test('g5. 沒刪（不符合條件／被擋）：不會有 noteAction=delete 的紀錄；skipped 的 noteAction 仍是原決策（不改動作、不改紀錄語意）', async () => {
  const blocked = await runGuard({ config: { kickMode: 'kick', groupPolicies: { cA: { warnOnly: true } } }, notes: [note('p-g5')] });
  assert.equal(noteDeletes(blocked).length, 0);
  assert.equal(blocked.logs.some((x) => x.noteAction === 'delete' && x.action !== 'note-delete-skipped'), false);
  const skipped = blocked.logs.filter((x) => x.action === 'note-delete-skipped');
  assert.ok(skipped.length >= 1);
  for (const x of skipped) assert.notEqual(x.noteAction, 'delete');
  const notEligible = await runGuard({ answer: 'OK\n正常', notes: [note('p-g5b')] });
  assert.equal(noteDeletes(notEligible).length, 0);
  assert.equal(notEligible.logs.some((x) => x.action === 'note-deleted'), false);
});

test('g6. 原始碼：note-deleted 與 note-delete-failed 之前已定案 noteAction（log 在賦值之後）', () => {
  const guardSrc = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
  const src = guardSrc.slice(guardSrc.indexOf('async function handleNote('), guardSrc.indexOf('async function drain('));
  const del = src.indexOf('record({ action: "note-deleted"');
  assert.ok(del > 0);
  assert.ok(src.lastIndexOf('entry.noteAction = "delete"', del) > src.lastIndexOf('const frame = await call(ws, { type: "note:delete"', del), 'note-deleted 前已設 delete');
  const failed = src.indexOf('record({ action: "note-delete-failed"');
  assert.ok(failed > del);
  assert.ok(src.lastIndexOf('entry.noteAction = action', failed) > del, 'note-delete-failed 前已設實際動作');
});

test('f. 守衛原始碼：記事本路徑沒有任何踢人請求，frame 層防線已加', () => {
  const guardSrc = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
  const noteSrc = guardSrc.slice(guardSrc.indexOf('async function handleNote('), guardSrc.indexOf('async function drain('));
  assert.ok(!/member:remove|sendKick|remove\(ws/.test(noteSrc), '記事本路徑不可踢人');
  assert.match(guardSrc, /const DESTRUCTIVE = new Set\(\["member:remove", "message:delete", "note:delete"\]\)/);
  assert.match(guardSrc, /frame\?\.type === "note:delete" && killSwitchOn\(\)/);
  assert.match(noteSrc, /noteLinkOutcome\(\{ expanded, action \}\)/);
  const policySrc = readFileSync(new URL('../guard/policy.mjs', import.meta.url), 'utf8');
  assert.match(policySrc, /LEARN_ONLY_BLOCKED_FRAMES = new Set\(\[[^\]]*"note:delete"/);
  assert.match(policySrc, /WARN_ONLY_BLOCKED_FRAMES = new Set\(\[[^\]]*"note:delete"/);
});
