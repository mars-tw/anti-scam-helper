// 12/4 Grok Bot 裁定：舊的記事本刪文條件（第一層、覆核都 SCAM，11/18 已上線）在刪文前，也要走同一個邀請頁放行
//（共用 noteNonScamInviteHeld／nonScamInviteHeld，不複製）。讀到正常群：不刪，只通知；讀到五類／已知詐騙網域：照刪；
// 讀不到：照聊天室做法（不放行，與關掉放行開關相同）。沒有邀請連結的舊條件（一般詐騙網址）行為不變，照刪。只刪不踢。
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
const BOTH = { answer: 'SCAM\n測試', reviewAnswer: 'SCAM\n測試' }; // 預設也是雙 SCAM，這裡寫明舊條件
const SCAM_URL = '本群廣告太多要解散，請大家到這裡看 https://fake-scam.invalid/x';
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

test('1. 舊條件（雙 SCAM）＋短網址展開成正常群（覆核誤判 SCAM、邀請頁讀到正常群名）→ 不刪、不踢，只通知', async () => {
  const r = await runGuard({ ...BOTH, config: { kickMode: 'kick' }, notes: [note('p-L1', NORMAL_SHORT)] });
  assert.equal(noteDeletes(r).length, 0, acts(r));
  assert.ok(held(r), acts(r));
  assert.equal(r.logs.some((x) => x.action === 'note-deleted'), false);
  noRemove(r); assert.equal(r.deletes.length, 0);
  assert.equal(r.sends.some((f) => /已刪除這篇記事本/.test(f.text ?? '')), false);
  assert.ok(r.sends.some((f) => f.chatId === 'cA' && /記事本/.test(f.text ?? '')), '應只通知、不寫已刪除：' + r.sends.map((f) => f.text).join('|'));
});

test('2. 舊條件＋直貼正常群邀請（讀到正常群名）→ 不刪、不踢，只通知', async () => {
  const r = await runGuard({ ...BOTH, config: { kickMode: 'kick' }, notes: [note('p-L2', NORMAL_DIRECT)] });
  assert.equal(noteDeletes(r).length, 0, acts(r));
  assert.ok(held(r), acts(r));
  noRemove(r);
  assert.equal(r.sends.some((f) => /已刪除這篇記事本/.test(f.text ?? '')), false);
});

test('3. 舊條件對抗：讀到五類（假精品、股票、福利、新群）或已知詐騙網域 → 不放行，照刪', async () => {
  const cases = [
    ['p-L3a', '快看 https://url.kr/NsLux'],
    ['p-L3b', '快看 https://url.kr/NsStock'],
    ['p-L3c', '大家加入新群 https://line.me/ti/g2/FkLuxGrp1127'],
    ['p-L3d', '大家加入新群 https://line.me/ti/g2/FkPornGrp1127'],
    ['p-L3e', '請大家統一加入新群 https://line.me/ti/g2/FkNewGrp1127'],
  ];
  for (const [id, text] of cases) {
    const r = await runGuard({ ...BOTH, notes: [note(id, `搬家了 ${text}`)] });
    assert.equal(noteDeletes(r).length, 1, `${text}\n${acts(r)}`);
    assert.equal(r.logs.some((x) => x.action === 'note-nonscam-invite'), false, text);
    noRemove(r);
  }
  const known = await runGuard({ ...BOTH, config: { scamDomains: ['scamshop.example.test'] }, notes: [note('p-L3f', '會員 https://scamshop.example.test/x 加入新群 https://line.me/ti/g2/FkReadGrp1127')] });
  assert.equal(noteDeletes(known).length, 1, acts(known));
  noRemove(known);
});

test('4. 舊條件讀不到（404、Cloudflare 擋、短網址落地失效）→ 照聊天室做法：不放行，與關掉放行開關的結果完全相同，照刪', async () => {
  for (const [id, text] of [['p-L4a', '加入新群 https://line.me/ti/g2/FkDeadGrp1127'], ['p-L4b', '加入新群 https://line.me/ti/g2/FkCfGrp1127'], ['p-L4c', '加入新群 https://url.kr/NsDead']]) {
    const on = await runGuard({ ...BOTH, notes: [note(id, text)] });
    const off = await runGuard({ ...BOTH, config: { highRisk9: { nonScamInviteNoAction: false } }, notes: [note(id, text)] });
    assert.equal(on.logs.some((x) => x.action === 'note-nonscam-invite'), false, text);
    assert.equal(noteDeletes(on).length, noteDeletes(off).length, `${text}\non=${acts(on)}\noff=${acts(off)}`);
    assert.equal(noteDeletes(on).length, 1, `${text}\n${acts(on)}`);
    noRemove(on);
  }
});

test('5. 沒有邀請連結的舊條件刪文（一般詐騙網址）→ 行為不變，照刪；不先讀邀請頁', async () => {
  const r = await runGuard({ ...BOTH, config: { kickMode: 'kick' }, notes: [note('p-L5', SCAM_URL)] });
  assert.equal(noteDeletes(r).length, 1, acts(r));
  assert.equal(r.logs.some((x) => x.action === 'note-nonscam-invite'), false, '沒有邀請連結不應讀邀請頁：' + acts(r));
  assert.equal(r.logs.some((x) => x.action === 'note-deleted'), true);
  noRemove(r);
  assert.equal(r.deletes.length, 0);
});

test('6. 舊條件：一般群＋讀不到的群兩個邀請 → 不放行，照刪；一般群＋五類群 → 照刪；關掉放行開關時正常群照舊刪', async () => {
  const a = await runGuard({ ...BOTH, notes: [note('p-L6a', '加入新群 https://line.me/ti/g2/FkReadGrp1127 https://line.me/ti/g2/FkDeadGrp1127')] });
  assert.equal(noteDeletes(a).length, 1, acts(a));
  const b = await runGuard({ ...BOTH, notes: [note('p-L6b', '加入新群 https://line.me/ti/g2/FkReadGrp1127 還有 https://line.me/ti/g2/FkLuxGrp1127')] });
  assert.equal(noteDeletes(b).length, 1, acts(b));
  for (const text of [NORMAL_SHORT, NORMAL_DIRECT]) {
    const r = await runGuard({ ...BOTH, config: { highRisk9: { nonScamInviteNoAction: false } }, notes: [note('p-L6c', text)] });
    assert.equal(noteDeletes(r).length, 1, `${text}\n${acts(r)}`);
  }
});

test('7. 只刪不踢：舊條件放行走同一個 noteNonScamInviteHeld，沒有複製、沒有踢人請求；聊天室行為與分數門檻不變', () => {
  const guardSrc = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
  const notesSrc = readFileSync(new URL('../guard/notes.mjs', import.meta.url), 'utf8');
  const start = guardSrc.indexOf('async function noteLegacyNonScamHeld(');
  const legacy = guardSrc.slice(start, guardSrc.indexOf('\n/**', start)); // 只看函式本體，不含下一函式註解
  assert.ok(legacy.length > 200 && legacy.includes('return noteNonScamInviteHeld'));
  assert.match(legacy, /return noteNonScamInviteHeld\(message, entry, urls\.join\("\\n"\)\)/);
  assert.ok(!/qrMarkNonScamInvite|nonScamInvites\.set|member:remove|note:delete|sendKick|remove\(ws/.test(legacy), '舊條件放行必須呼叫共用函式，不可複製讀頁或刪踢');
  assert.equal((guardSrc.match(/else if \(await noteLegacyNonScamHeld\(message, entry, text, expanded, result\)\)/g) ?? []).length, 1);
  assert.equal((guardSrc.match(/async function noteNonScamInviteHeld\(/g) ?? []).length, 1);
  assert.equal((guardSrc.match(/function nonScamInviteHeld\(/g) ?? []).length, 1);
  // 舊條件本身（noteDeleteEligible 第一層）與分數門檻沒改
  assert.match(notesSrc, /if \(review === "SCAM" && verdict === "SCAM" && \(score >= strongScore \|\| link === true \|\| inviteExpanded === true\)\) return true;/);
});
