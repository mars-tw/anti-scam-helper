// 12/4 Grok Bot 裁定（士軒 11/18 原話「比照聊天訊息的刪文規則」）：記事本新增的「第一層 UNSURE＋覆核 SCAM＋別群邀請」刪文，
// 也要走聊天室「讀邀請頁、確認是正常群就放行」的同一組函式（qrMarkNonScamInvite 讀頁登記＋nonScamInviteHeld 放行查詢）。
// 讀到正常群：不刪；讀到五類／已知詐騙網域：照刪；讀不到：照聊天室做法（不放行，照規則刪）。只刪不踢。
// 全部使用假 ID、假網址、loopback 假 LINE／假 LLM；網路由 net-mock 擋掉，不連外網。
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
const UNSURE = { answer: 'UNSURE\n測試', reviewAnswer: 'SCAM\n測試' };
const note = (postId, text, fields = {}) => ({ postId, authorId: 'pAuthor', authorName: '假作者', text, createdAt: Date.now() - 60_000, channelId: 'cA', ...fields });
const noteDeletes = (r) => r.frames.filter((f) => f.type === 'note:delete');
const lastScanned = (r) => r.logs.some((x) => x.action === 'notes-fetched' && x.chatId === 'cZ');
const noRemove = (r) => assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
const acts = (r) => r.logs.filter((x) => x.notePostId || /^note-|nonscam/.test(x.action)).map((x) => x.action + (x.reason ? `(${x.reason})` : '')).join(',');
const held = (r) => r.logs.some((x) => x.action === 'note-nonscam-invite') && r.logs.some((x) => x.action === 'note-delete-skipped' && x.reason === 'nonscam-invite');
const NORMAL_SHORT = '讀書會在這，大家加入新群 https://url.kr/NsRead';
const NORMAL_DIRECT = '大家加入新群 https://line.me/ti/g2/FkReadGrp1127';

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

test('1. 記事本：短網址展開成正常群（覆核誤判 SCAM、邀請頁讀到正常群名）→ 不刪、不踢，記 note-nonscam-invite 與 note-delete-skipped(nonscam-invite)', async () => {
  const r = await runGuard({ ...UNSURE, config: { kickMode: 'kick' }, notes: [note('p-1', NORMAL_SHORT)] });
  assert.equal(noteDeletes(r).length, 0, acts(r));
  assert.ok(held(r), acts(r));
  assert.equal(r.logs.some((x) => x.action === 'note-deleted'), false);
  noRemove(r); assert.equal(r.deletes.length, 0);
  assert.equal(r.sends.some((f) => /已刪除這篇記事本/.test(f.text)), false);
});

test('2. 記事本：直貼正常群邀請（讀到正常群名）→ 不刪、不踢', async () => {
  const r = await runGuard({ ...UNSURE, config: { kickMode: 'kick' }, notes: [note('p-2', NORMAL_DIRECT)] });
  assert.equal(noteDeletes(r).length, 0, acts(r));
  assert.ok(held(r), acts(r));
  noRemove(r);
});

test('3. 對抗：讀到五類（假精品、股票、福利）群 → 不放行，照刪（短網址、直貼都一樣）', async () => {
  for (const [id, text] of [['p-3a', '快看 https://url.kr/NsLux'], ['p-3b', '快看 https://url.kr/NsStock'], ['p-3c', '大家加入新群 https://line.me/ti/g2/FkLuxGrp1127'], ['p-3d', '大家加入新群 https://line.me/ti/g2/FkPornGrp1127'], ['p-3e', '請大家統一加入新群 https://line.me/ti/g2/FkNewGrp1127']]) {
    const r = await runGuard({ ...UNSURE, notes: [note(id, `搬家了 ${text}`)] });
    assert.equal(noteDeletes(r).length, 1, `${text}\n${acts(r)}`);
    assert.equal(r.logs.some((x) => x.action === 'note-nonscam-invite'), false, text);
    noRemove(r);
  }
});

test('4. 讀不到（404 失效、Cloudflare 擋、短網址落地失效）→ 照聊天室做法：不放行，照規則刪；與關掉放行開關的結果完全相同', async () => {
  for (const [id, text] of [['p-4a', '加入新群 https://line.me/ti/g2/FkDeadGrp1127'], ['p-4b', '加入新群 https://line.me/ti/g2/FkCfGrp1127'], ['p-4c', '加入新群 https://url.kr/NsDead']]) {
    const on = await runGuard({ ...UNSURE, notes: [note(id, text)] });
    const off = await runGuard({ ...UNSURE, config: { highRisk9: { nonScamInviteNoAction: false } }, notes: [note(id, text)] });
    assert.equal(on.logs.some((x) => x.action === 'note-nonscam-invite'), false, text);
    assert.equal(noteDeletes(on).length, noteDeletes(off).length, `${text}\non=${acts(on)}\noff=${acts(off)}`);
    assert.equal(noteDeletes(on).length, 1, `${text}\n${acts(on)}`);
    noRemove(on);
  }
});

test('5. 一般群＋讀不到的群兩個邀請 → 不放行（還有沒讀到的），照刪；一般群＋五類群 → 照刪', async () => {
  const a = await runGuard({ ...UNSURE, notes: [note('p-5a', '加入新群 https://line.me/ti/g2/FkReadGrp1127 https://line.me/ti/g2/FkDeadGrp1127')] });
  assert.equal(noteDeletes(a).length, 1, acts(a));
  const b = await runGuard({ ...UNSURE, notes: [note('p-5b', '加入新群 https://line.me/ti/g2/FkReadGrp1127 還有 https://line.me/ti/g2/FkLuxGrp1127')] });
  assert.equal(noteDeletes(b).length, 1, acts(b));
});

test('6. 放行開關比照聊天室：highRisk9.nonScamInviteNoAction=false → 正常群邀請照舊刪（回關閉放行的行為）', async () => {
  for (const text of [NORMAL_SHORT, NORMAL_DIRECT]) {
    const r = await runGuard({ ...UNSURE, config: { highRisk9: { nonScamInviteNoAction: false } }, notes: [note('p-6', text)] });
    assert.equal(noteDeletes(r).length, 1, `${text}\n${acts(r)}`);
  }
});

test('7. 對抗：已知詐騙網域（scamDomains）＋正常群邀請 → 有別的詐騙特徵，不放行，照刪', async () => {
  const r = await runGuard({ ...UNSURE, config: { scamDomains: ['scamshop.example.test'] }, notes: [note('p-7', `會員 https://scamshop.example.test/x 加入新群 https://line.me/ti/g2/FkReadGrp1127`)] });
  assert.equal(noteDeletes(r).length, 1, acts(r));
});

test('8. 排除條件不變：正常群放行不改變 excluded／learnOnly／warnOnly／noDelete／kill switch／受保護作者（都不刪；放行檢查不先讀頁）', async () => {
  const cases = [
    { config: { kickScope: { excludeChats: ['cA'] } } }, { config: { groupPolicies: { cA: { learnOnly: true } } } }, { config: { groupPolicies: { cA: { warnOnly: true } } } },
    { config: { questionRedact: { noDeleteChats: ['cA'] } } }, { config: { enforcement: { killSwitch: true } } }, { config: { whitelist: ['pAuthor'] } },
  ];
  for (const extra of cases) {
    for (const text of [NORMAL_SHORT, 'https://url.kr/NsLux 加入新群']) {
      const r = await runGuard({ ...UNSURE, ...extra, notes: [note('p-8', text)] });
      assert.equal(noteDeletes(r).length, 0, `${JSON.stringify(extra)} ${text}\n${acts(r)}`);
      assert.equal(r.logs.some((x) => x.action === 'note-nonscam-invite'), false, `${JSON.stringify(extra)} 不應先讀邀請頁`);
      noRemove(r);
    }
  }
});

test('9. 只刪不踢：放行檢查與刪除路徑沒有任何踢人請求（原始碼）；聊天室放行函式的預設行為不變', () => {
  const guardSrc = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
  const fn = guardSrc.slice(guardSrc.indexOf('async function noteNonScamInviteHeld('), guardSrc.indexOf('async function notifyNote('));
  assert.ok(fn.length > 200);
  assert.ok(!/member:remove|message:delete|note:delete|sendKick|remove\(ws|deleteOnly|notifyAdmins|call\(ws/.test(fn), '放行檢查只能算 true／false');
  // 共用同一組函式、沒有複製一份：記事本只呼叫聊天室的 qrMarkNonScamInvite／nonScamInviteHeld
  assert.match(fn, /await qrMarkNonScamInvite\(message, inviteContent, "note-nonscam-invite"\)/);
  assert.match(fn, /nonScamInviteHeld\(message, entry, "note-invite"\)/);
  assert.equal((guardSrc.match(/async function qrMarkNonScamInvite\(/g) ?? []).length, 1);
  assert.equal((guardSrc.match(/function nonScamInviteHeld\(/g) ?? []).length, 1);
  // 聊天室既有呼叫點不變：QR 仍用預設動作名（qr-nonscam-invite）
  assert.match(guardSrc, /async function qrMarkNonScamInvite\(message, content, action = "qr-nonscam-invite"\)/);
  assert.equal((guardSrc.match(/qrMarkNonScamInvite\(message, [a-zA-Z.]+\)/g) ?? []).length >= 1, true);
  assert.ok(!/NONSCAM_HOLD_TAGS = new Set\(\["foreign-invite", "short-group-invite", "text-short-invite", "qr-invite", "qr-lure"\]\)/.test(guardSrc), '新增 note-invite 標籤');
  for (const tag of ['foreign-invite', 'short-group-invite', 'text-short-invite', 'qr-invite', 'qr-lure']) assert.match(guardSrc, new RegExp(`NONSCAM_HOLD_TAGS = new Set\\(\\[[^\\]]*"${tag}"`));
});
