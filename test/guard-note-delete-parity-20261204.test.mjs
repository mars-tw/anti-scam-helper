// 12/4 記事本刪文比照聊天（維護者 11/18「記事本也要刪文」；12/3 23:19 Robin 群記事本短網址轉別群邀請，
// 第一層 UNSURE＋覆核 SCAM 只通知，一分鐘後同一條貼在聊天室同判定卻被刪）。
// 分岔點：聊天的「別群邀請」刪文路徑只看覆核 SCAM；記事本 noteDeleteEligible 還要求第一層也 SCAM。
// 修法：記事本補「第一層 UNSURE＋覆核 SCAM＋分數≥strongScore＋別群邀請（短網址展開或直貼）」這一格，只刪不踢。
// 全部使用假 ID、假網址、loopback 假 LINE／假 LLM；網路由 net-mock 擋掉，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { noteDeleteEligible, noteInviteParityEligible } from '../guard/notes.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-text-invite-1110.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// 23:19 那則的樣態：暗稱冒名＋換群話術＋短網址（reurl.cc 假轉址，導向別群邀請）。
const SHORT_TEXT = '本群廣告太多要解散，請大家加入新群 reurl.cc/FakeOther1';
const DIRECT_TEXT = '本群廣告太多要解散，請大家加入新群 https://line.me/ti/g2/FakeOtherTk1110';
const UNSURE = { answer: 'UNSURE\n測試', reviewAnswer: 'SCAM\n測試' };

// ── 純函式 ───────────────────────────────────────────────────

test('noteInviteParityEligible：只有 第一層 UNSURE＋覆核 SCAM＋分數≥strong＋邀請依據 才為 true', () => {
  const ok = { verdict: 'UNSURE', review: 'SCAM', score: 6, inviteParity: true };
  assert.equal(noteInviteParityEligible(ok), true);
  assert.equal(noteInviteParityEligible({ ...ok, score: 9 }), true);
  assert.equal(noteInviteParityEligible({ ...ok, score: 5 }), false); // 分數不到 strongScore
  assert.equal(noteInviteParityEligible({ ...ok, score: 7, strongScore: 8 }), false); // 自訂門檻
  assert.equal(noteInviteParityEligible({ ...ok, score: undefined }), false);
  assert.equal(noteInviteParityEligible({ ...ok, inviteParity: false }), false); // 沒有邀請依據
  assert.equal(noteInviteParityEligible({ ...ok, inviteParity: 'yes' }), false); // 必須是 true
  for (const review of ['OK', 'UNSURE', 'UNAVAILABLE', undefined]) assert.equal(noteInviteParityEligible({ ...ok, review }), false, `review ${review}`);
  for (const verdict of ['OK', 'SKIP', 'MODEL_UNAVAILABLE', undefined]) assert.equal(noteInviteParityEligible({ ...ok, verdict }), false, `verdict ${verdict}`);
  assert.equal(noteInviteParityEligible({}), false);
});

test('noteDeleteEligible：原條件不變（回歸），新增格只在 inviteParity 時成立', () => {
  const both = { verdict: 'SCAM', review: 'SCAM' };
  assert.equal(noteDeleteEligible({ ...both, score: 6 }), true);
  assert.equal(noteDeleteEligible({ ...both, score: 5 }), false);
  assert.equal(noteDeleteEligible({ verdict: 'UNSURE', review: 'SCAM', score: 9, link: true }), false); // 一般連結＋UNSURE：聊天也不刪，記事本照舊不刪
  assert.equal(noteDeleteEligible({ verdict: 'UNSURE', review: 'SCAM', score: 9, inviteExpanded: true }), false); // 沒有 parity 判斷（排除項）就不刪
  assert.equal(noteDeleteEligible({ verdict: 'UNSURE', review: 'SCAM', score: 6, inviteParity: true }), true);
  assert.equal(noteDeleteEligible({ verdict: 'OK', review: 'SCAM', score: 9, inviteParity: true }), false);
  assert.equal(noteDeleteEligible({ verdict: 'UNSURE', review: 'OK', score: 9, inviteParity: true }), false);
  assert.equal(noteDeleteEligible({ verdict: 'SCAM', review: 'OK', score: 9, link: true, inviteParity: true }), false);
  for (const v of [noteDeleteEligible({}), noteDeleteEligible({ verdict: 'UNSURE', review: 'SCAM', score: 9, inviteParity: true })]) assert.equal(typeof v, 'boolean');
});

// ── e2e：loopback 假 LINE／假 LLM ─────────────────────────────

function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}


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
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: opts.invites?.own ?? [] });
      else if (f.type === 'invite:lookup') sendReply(opts.invites?.lookup?.[f.ticket] ? { type: 'invite:lookup', ...id, chatId: f.chatId, found: true, squareMid: opts.invites.lookup[f.ticket] } : { type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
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
      kickCleanup: { enabled: false }, outboundGate: { enabled: false }, deletePace: { minGapMs: 0 },
      highRisk9: { curlFallback: false }, ...opts.config,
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

const note = (postId, fields = {}) => ({ postId, authorId: 'pAuthor', authorName: '假作者', text: SHORT_TEXT, createdAt: Date.now() - 60_000, channelId: 'cA', ...fields });
const noteDeletes = (r) => r.frames.filter((f) => f.type === 'note:delete');
const noRemove = (r) => assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
const lastScanned = (r) => r.logs.some((x) => x.action === 'notes-fetched' && x.chatId === 'cZ');
const parity = (r) => r.logs.filter((x) => x.action === 'note-invite-parity-check');
const NOT_DELETED = (r, why) => { assert.equal(noteDeletes(r).length, 0, `${why}：${JSON.stringify(noteDeletes(r))}`); assert.equal(r.logs.some((x) => x.action === 'note-deleted'), false, why); noRemove(r); assert.equal(r.deletes.length, 0, why); };

test('1. 重現 12/3 23:19：第一層 UNSURE＋覆核 SCAM＋短網址轉別群邀請 → 刪記事本（note:delete 1 次），不踢、不刪聊天訊息', async () => {
  const r = await runGuard({ ...UNSURE, config: { kickMode: 'kick' }, notes: [note('p-1')] });
  const d = noteDeletes(r);
  assert.equal(d.length, 1, JSON.stringify(r.logs.filter((x) => x.action?.startsWith('note'))));
  assert.equal(d[0].postId, 'p-1');
  assert.equal(r.logs.filter((x) => x.action === 'note-deleted').length, 1);
  assert.ok(parity(r).some((x) => x.act === true), JSON.stringify(parity(r)));
  const flagged = r.logs.find((x) => x.action === 'note-flag' || x.noteAction);
  assert.ok(flagged);
  noRemove(r);
  assert.equal(r.deletes.length, 0);
  assert.match(r.sends.filter((f) => f.chatId === 'cA').map((f) => f.text).join('\n'), /已刪除這篇記事本/);
});

test('2. 直貼別群邀請（記事本）＋第一層 UNSURE＋覆核 SCAM → 刪；不踢', async () => {
  const r = await runGuard({ ...UNSURE, config: { kickMode: 'kick' }, notes: [note('p-2', { text: DIRECT_TEXT })] });
  assert.equal(noteDeletes(r).length, 1, JSON.stringify(parity(r)));
  assert.ok(parity(r).some((x) => x.act === true && x.reason === 'foreign-invite'));
  noRemove(r);
});

test('3. 第一層 SCAM＋覆核 SCAM 的原路徑照舊刪（回歸）', async () => {
  const r = await runGuard({ config: { kickMode: 'kick' }, notes: [note('p-3')] });
  assert.equal(noteDeletes(r).length, 1);
  noRemove(r);
});

test('4. 對抗：正常記事本公告（正常連結、純文字、管理員公告）不刪', async () => {
  const normal = await runGuard({ answer: 'OK\n正常', reviewAnswer: 'OK\n正常', notes: [note('p-4a', { text: '本週聚會改在週六，詳情見 https://news.example.org/fake-article-1110' })] });
  NOT_DELETED(normal, '正常連結');
  const plain = await runGuard({ answer: 'OK\n正常', reviewAnswer: 'OK\n正常', notes: [note('p-4b', { text: '群規更新：請勿張貼廣告，感謝配合。' })] });
  NOT_DELETED(plain, '純文字公告');
  const admin = await runGuard({ ...UNSURE, notify: { admins: { cA: [{ id: 'pAuthor', name: '真管理員', role: 'admin' }] } }, notes: [note('p-4c')] });
  NOT_DELETED(admin, '管理員短網址公告');
  const shortNormal = await runGuard({ ...UNSURE, notes: [note('p-4d', { text: '看這篇文章 reurl.cc/FakeNormal1' })] });
  NOT_DELETED(shortNormal, '短網址轉正常文章');
});

test('5. 對抗：短網址無法展開（連不上）只通知、不刪', async () => {
  const r = await runGuard({ ...UNSURE, notes: [note('p-5', { text: '本群廣告太多要解散，請大家加入新群 reurl.cc/FakeFail1' })] });
  NOT_DELETED(r, '展開失敗');
});

test('6. 對抗：覆核不是 SCAM、或第一層 OK → 不刪', async () => {
  for (const extra of [{ answer: 'UNSURE\n測試', reviewAnswer: 'OK\n正常' }, { answer: 'UNSURE\n測試', reviewAnswer: 'UNSURE\n不確定' }, { answer: 'OK\n正常', reviewAnswer: 'SCAM\n測試' }]) {
    const r = await runGuard({ ...extra, notes: [note('p-6')] });
    NOT_DELETED(r, JSON.stringify(extra));
  }
});

test('7. 對抗：本群自己的邀請（invite:own 同邀請碼，短網址或直貼）→ 不刪', async () => {
  const own = { own: ['https://line.me/ti/g2/FakeOwnTk1110'] };
  NOT_DELETED(await runGuard({ ...UNSURE, invites: own, notes: [note('p-7a', { text: '請大家加入本群 reurl.cc/FakeOwn1' })] }), '短網址轉本群邀請');
  NOT_DELETED(await runGuard({ ...UNSURE, invites: own, notes: [note('p-7b', { text: '請大家加入本群 https://line.me/ti/g2/FakeOwnTk1110' })] }), '直貼本群邀請');
  NOT_DELETED(await runGuard({ ...UNSURE, invites: { lookup: { FakeOwnTk1110: 's-cA' } }, notes: [note('p-7c', { text: '請大家加入本群 reurl.cc/FakeOwn1' })] }), 'lookup 查到本群');
});

test('8. 對抗：qr.allow 白名單前綴的邀請、linkAllow 的短網址落地邀請 → 不刪', async () => {
  NOT_DELETED(await runGuard({ ...UNSURE, config: { qr: { enabled: false, allow: ['https://line.me/ti/g2/FakeOtherTk1110'] } }, notes: [note('p-8a')] }), 'qr.allow（短網址）');
  NOT_DELETED(await runGuard({ ...UNSURE, config: { qr: { enabled: false, allow: ['https://line.me/ti/g2/FakeOtherTk1110'] } }, notes: [note('p-8b', { text: DIRECT_TEXT })] }), 'qr.allow（直貼）');
  NOT_DELETED(await runGuard({ ...UNSURE, config: { linkAllow: ['https://line.me/ti/g2/FakeOtherTk1110'] }, notes: [note('p-8c')] }), 'linkAllow');
});

test('9. 對抗：詢問／提醒型文字（問這個群邀請是不是詐騙、提醒大家小心）不刪', async () => {
  for (const [id, text] of [['p-9a', '請問這個群是詐騙嗎？ reurl.cc/FakeOther1'], ['p-9b', '小心詐騙！千萬不要點這個連結加群 reurl.cc/FakeOther1']]) {
    const r = await runGuard({ ...UNSURE, notes: [note(id, { text })] });
    NOT_DELETED(r, text);
  }
});

test('10. 記事本路徑絕不踢人：kickMode=kick、kickScope 全開、一般成員＋刪文成立，仍 0 個 member:remove', async () => {
  const r = await runGuard({ ...UNSURE, config: { kickMode: 'kick', kickScope: { allChats: true }, impersonation: { kick: true, kickWithInvite: true } }, notes: [note('p-10'), note('p-10b', { text: DIRECT_TEXT, authorId: 'pAuthor2' })] });
  assert.equal(noteDeletes(r).length, 2);
  noRemove(r);
  assert.equal(r.logs.some((x) => /kick/.test(x.action ?? '') && x.notePostId), false);
});

// 11. 各個「不刪」群／人條件：新格也要被擋，並記 note-delete-skipped
const SKIP_CASES = [
  ['excludeChats', { config: { kickScope: { excludeChats: ['cA'] } } }, 'excluded-chat'],
  ['learnOnly', { config: { groupPolicies: { cA: { learnOnly: true } } } }, 'learn-only'],
  ['warnOnly（範例類）', { config: { groupPolicies: { cA: { warnOnly: true } } } }, 'warn-only'],
  ['noDeleteChats', { config: { questionRedact: { noDeleteChats: ['cA'] } } }, 'no-delete-chat'],
  ['kill switch', { config: { enforcement: { killSwitch: true } } }, 'kill-switch'],
  ['deleteMessage=false', { config: { deleteMessage: false } }, 'delete-disabled'],
  ['dryRun', { config: { dryRun: true } }, 'dry-run'],
  ['notes.deleteOnConfirmed=false', { notesConfig: { deleteOnConfirmed: false } }, 'disabled'],
  ['作者在 notify.admins（真管理員）', { notify: { admins: { cA: [{ id: 'pAuthor', name: '真管理員', role: 'admin' }] } } }, 'protected-author'],
  ['whitelist（依 ID）', { config: { whitelist: ['pAuthor'] } }, 'protected-author'],
  ['protectedMembers（依 ID）', { config: { protectedMembers: [{ name: '某位群主', ids: ['pAuthor'] }] } }, 'protected-author'],
  ['太舊', { notes: [note('p-old', { createdAt: Date.now() - 7_200_000 })] }, 'too-old'],
];
for (const [label, extra, reason] of SKIP_CASES) {
  test(`11. ${label}：不送 note:delete、不踢，不是 note-deleted`, async () => {
    const r = await runGuard({ ...UNSURE, ...extra, config: { kickMode: 'kick', ...extra.config } });
    NOT_DELETED(r, label);
    const skipped = r.logs.filter((x) => x.action === 'note-delete-skipped');
    // 受保護作者／learnOnly 在判斷「是否符合刪文」之前就被擋，不一定有 skipped 日誌；其餘一律要記原因。
    if (!['protected-author', 'learn-only'].includes(reason)) assert.ok(skipped.some((x) => x.reason === reason), `應記 ${reason}：${JSON.stringify(skipped)}`);
    else assert.equal(skipped.some((x) => x.reason !== reason), false, JSON.stringify(skipped));
    assert.equal(r.sends.some((f) => /已刪除這篇記事本/.test(f.text)), false);
  });
}

test('12. 白名單用 ID：同暱稱但 ID 不同者照規則處理（刪）；白名單 ID 本人不刪', async () => {
  const mine = await runGuard({ ...UNSURE, config: { whitelist: ['pTrusted'], protectedMembers: [{ name: '老朋友', ids: ['pTrusted'] }] }, notes: [note('p-12a', { authorId: 'pTrusted', authorName: '老朋友' })] });
  NOT_DELETED(mine, '白名單 ID 本人');
  const fake = await runGuard({ ...UNSURE, config: { whitelist: ['pTrusted'], protectedMembers: [{ name: '老朋友', ids: ['pTrusted'] }] }, notes: [note('p-12b', { authorId: 'pImposter', authorName: '老朋友' })] });
  assert.equal(noteDeletes(fake).length, 1, JSON.stringify(fake.logs.filter((x) => x.action?.startsWith('note'))));
  noRemove(fake);
});

test('13. 同一篇只嘗試一次（重複送達不重刪）', async () => {
  const r = await runGuard({ ...UNSURE, notes: [note('p-13'), note('p-13')] });
  assert.equal(noteDeletes(r).length, 1);
});

test('14. 原始碼：記事本路徑與新檢查函式沒有任何踢人請求；對外只讀查詢', () => {
  const guardSrc = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
  const noteSrc = guardSrc.slice(guardSrc.indexOf('async function handleNote('), guardSrc.indexOf('async function drain('));
  assert.ok(!/member:remove|sendKick|remove\(ws/.test(noteSrc), '記事本路徑不可踢人');
  const fn = guardSrc.slice(guardSrc.indexOf('async function noteInviteParityCheck('), guardSrc.indexOf('async function notifyNote('));
  assert.ok(fn.length > 200);
  assert.ok(!/member:remove|message:delete|note:delete|sendKick|remove\(ws|deleteOnly|notifyAdmins|call\(ws/.test(fn), '新檢查只能算 true／false');
  assert.match(noteSrc, /noteInviteParityCheck\(ws/);
});

test('15. strongScore 門檻：邀請類（FORCED_SCAM_NAMES）一般成員本來就會被拉到 strongScore，新格不另外放寬、也不改任何分數門檻', async () => {
  const hit = await runGuard({ ...UNSURE, notes: [note('p-15c')] });
  const flag = hit.logs.find((x) => x.action === 'note-deleted');
  assert.ok(flag);
  assert.ok(hit.logs.some((x) => x.notePostId === 'p-15c' && x.score >= 6), JSON.stringify(hit.logs.filter((x) => x.notePostId === 'p-15c').map((x) => [x.action, x.score])));
  // 純函式層：分數不到門檻一定不符合（見最上面 noteInviteParityEligible 測試）。
  assert.equal(noteInviteParityEligible({ verdict: 'UNSURE', review: 'SCAM', score: 5, inviteParity: true }), false);
});
