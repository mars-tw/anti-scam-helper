// 12/24（維護者「詐騙你沒處理到…請確認為什麼漏掉」「修 然後重啟」「冒用的規則需要有假換群才踢，因為有誤判過」）
// 規則一：假換群拆成好幾則貼（公告、讀不到的短網址或群邀請分開）→ 湊成一波整波刪文，不踢。
// 規則二：冒用管理員名字的帳號，同一波裡有確認過的假換群才不被「受保護名稱」暫緩；沒有假換群照舊不刪。
// 12/25 起規則三會把冒用名字的連人踢（見 guard-impersonator-kick-20261225.test.mjs）；這裡固定 kickImpersonators:false，繼續測只刪文的原流程。
// 全假資料（假 ID、假邀請碼）、loopback 假 LINE／假模型、mock 網路，不連外網。同一個守衛程序跑完所有情境，每個情境用不同的人。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { before, describe } from 'node:test';
import QRCode from 'qrcode';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { actionReasons, REASON_FAKE_GROUP } from '../guard/action-reason.mjs';
import { classifyProtectedName, makeEnforcementGate } from '../guard/enforcement-gate.mjs';
import { clearlyImpersonates, confirmedMoveText, LOOKALIKE_NAME, makeSplitMoveLedger, SPLIT_MOVE_NAME, splitMoveConfig } from '../guard/split-move.mjs';
import { outboundGate, strongFeature } from '../guard/strong-gate.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const NET_MOCK = pathToFileURL(join(ROOT, 'test/fixtures/net-mock-split-move-20261224.mjs')).href;
const MIN = 60_000;

// ── 單元 ──────────────────────────────────────────────
const JUDGED = { names: ['假群組公告'], verdict: 'SCAM', model: 'claude-haiku-5-5', review: 'SCAM', reviewModel: 'muse-wonder-1.0' };
test('確認的搬家文：規則是搬家文、兩個不同模型都判詐騙、原始分數到 6、不是提醒或詢問，缺一不可', () => {
  assert.equal(confirmedMoveText(JUDGED, { rawScore: 6 }), true);
  assert.equal(confirmedMoveText(JUDGED, { rawScore: 5 }), false);
  assert.equal(confirmedMoveText(JUDGED, { rawScore: 6, warning: true }), false);
  assert.equal(confirmedMoveText(JUDGED, {}), false, '沒有原始分數不算');
  for (const patch of [{ names: ['短網址'] }, { names: undefined }, { names: ['假群組公告', '提醒／詢問詐騙'] }, { review: 'OK' }, { review: 'UNAVAILABLE' }, { verdict: 'UNSURE' }, { reviewModel: 'claude-haiku-5-5' }, { reviewModel: 'none' }]) {
    assert.equal(confirmedMoveText({ ...JUDGED, ...patch }, { rawScore: 6 }), false, JSON.stringify(patch));
  }
});

test('帳本：同群同一人、時間差在視窗內才湊成一波；先貼連結或同一則都算；確認的換群類別只給規則二用', () => {
  const book = makeSplitMoveLedger({ windowMs: 10 * MIN });
  const at = (chatId, senderId, messageId, min, marks) => book.note({ chatId, senderId, messageId, at: min * MIN, ...marks });
  const ids = (chatId, senderId, messageId) => book.wave({ chatId, senderId, messageId })?.messages.map((x) => x.messageId);
  at('c1', 'pA', 'link', 1, { lure: 'unreadable' });
  assert.equal(ids('c1', 'pA', 'link'), undefined, '只有連結');
  at('c1', 'pA', 'text', 11, { move: 'two-model' });
  assert.deepEqual(ids('c1', 'pA', 'text'), ['link', 'text'], '剛好 10 分鐘，依時間排序');
  at('c1', 'pA', 'text2', 12, { move: 'two-model' });
  assert.equal(ids('c1', 'pA', 'text2'), undefined, '離連結 11 分鐘');
  assert.deepEqual(ids('c1', 'pA', 'link'), ['link', 'text']);
  at('c1', 'pB', 'other', 11, { lure: 'invite' });
  at('c2', 'pA', 'elsewhere', 11, { lure: 'invite' });
  assert.equal(ids('c1', 'pB', 'other'), undefined, '別人的連結');
  assert.equal(ids('c2', 'pA', 'elsewhere'), undefined, '別的群');
  at('c1', 'pC', 'one', 5, { lure: 'unreadable' });
  at('c1', 'pC', 'one', 5, { move: 'two-model', judged: { score: 9 } });
  assert.deepEqual(ids('c1', 'pC', 'one'), ['one'], '同一則兩樣都有');
  assert.equal(book.wave({ chatId: 'c1', senderId: 'pC', messageId: 'one' }).moves[0].judged.score, 9);
  at('c1', 'pD', 'invite', 5, { lure: 'invite', move: 'confirmed' });
  assert.equal(ids('c1', 'pD', 'invite'), undefined, '讀過連結確認是換群，不當規則一的搬家文');
  assert.equal(book.moved({ chatId: 'c1', senderId: 'pD', at: 15 * MIN }), true);
  assert.equal(book.moved({ chatId: 'c1', senderId: 'pD', at: 16 * MIN }), false);
  assert.equal(book.moved({ chatId: 'c1', senderId: 'pB', at: 11 * MIN }), false, '只貼過連結不算有假換群');
  for (const broken of [{}, { chatId: 'c1', senderId: 'pA' }, { chatId: 'c1', senderId: 'pA', messageId: 'x', at: NaN, move: 'two-model' }, { chatId: 'c1', senderId: 'pA', messageId: 'x', at: 1 }]) assert.equal(book.note(broken), false);
  assert.equal(book.wave(), undefined);
  assert.equal(book.moved(), false);
});

test('帳本有上限：人數與每人則數都只留最近的', () => {
  const book = makeSplitMoveLedger({ max: 3, perSender: 2 });
  for (let i = 0; i < 10; i++) book.note({ chatId: 'c', senderId: `p${i}`, messageId: 'm', at: i, move: 'two-model' });
  assert.equal(book.size(), 3);
  for (let i = 0; i < 5; i++) book.note({ chatId: 'c', senderId: 'p9', messageId: `n${i}`, at: i, lure: 'invite' });
  assert.equal(book.moved({ chatId: 'c', senderId: 'p9', at: 0 }), false, '最舊的那則已淘汰');
});

test('設定：預設開、10 分鐘；enabled:false 才關；視窗上限 60 分鐘，亂填用預設', () => {
  for (const raw of [undefined, null, [], 'x', {}, { windowMinutes: 0 }, { windowMinutes: 'abc' }]) assert.deepEqual(splitMoveConfig(raw), { enabled: true, kickImpersonators: true, windowMinutes: 10, windowMs: 10 * MIN }, JSON.stringify(raw));
  assert.equal(splitMoveConfig({ enabled: false }).enabled, false);
  assert.equal(splitMoveConfig({ windowMinutes: 600 }).windowMinutes, 60);
});

test('總關卡：同一波有假換群的冒名帳號只放行刪文；踢人、沒帶標記、受保護 ID、kill switch 照舊擋', () => {
  const make = (extra = {}) => makeEnforcementGate({ protectedIds: new Set(['pReal']), protectedNames: ['Tao0456'], kickModeOf: () => 'kick', ...extra });
  const del = { type: 'message:delete', chatId: 'c', messageId: 'm' };
  for (const senderName of ['Tao0456', 'Tao0456 \u2800\u2800', '小幫手Tao0456', 'Tao0456x~']) {
    const who = { senderId: 'pFake', senderName };
    assert.equal(make().check(del, who).reason, 'protected-name-hold', senderName);
    assert.equal(make().check(del, { ...who, lookalikeMove: true }).allow, true, senderName);
    assert.equal(make().check({ ...del, lookalikeMove: true }, who).allow, true, `${senderName}（標記在 frame 上，送出前第二道檢查）`);
    assert.equal(make().check({ ...del, type: 'member:remove' }, { ...who, lookalikeMove: true }).reason, 'protected-name-hold', `${senderName} 不踢`);
    assert.equal(make().check(del, { ...who, senderId: 'pReal', lookalikeMove: true }).reason, 'protected-id', `${senderName} 本人`);
    assert.equal(make({ killSwitch: () => true }).check(del, { ...who, lookalikeMove: true }).reason, 'kill-switch');
  }
});

test('通知：湊成一波可以發、理由寫假群組；理由和規則名稱都不含群組禁字；不影響踢人分類', () => {
  const entry = { verdict: 'SCAM', review: 'SCAM', score: 6, names: [LOOKALIKE_NAME, '假群組公告', SPLIT_MOVE_NAME] };
  assert.equal(strongFeature(entry, {}), SPLIT_MOVE_NAME);
  assert.equal(outboundGate(entry, {}).send, true);
  assert.equal(outboundGate({ ...entry, names: ['假群組公告'] }, {}).send, false, '單獨一則公告照 11/12 不標注');
  const reasons = actionReasons(entry);
  assert.ok(reasons.includes(REASON_FAKE_GROUP) && reasons.includes(LOOKALIKE_NAME), JSON.stringify(reasons));
  assert.doesNotMatch([SPLIT_MOVE_NAME, LOOKALIKE_NAME, ...reasons].join(), /換群/);
});

test('公告寫不寫「冒用管理員名字」：同名、塞字、含長名字的才寫；暱稱剛好有 AI、Ben 的不寫', () => {
  const says = (name) => clearlyImpersonates(classifyProtectedName(name, ['Tao0456', 'AI', 'Ben']));
  for (const name of ['Tao0456', 'Tao0456 \u2800\u2800', '小幫手Tao0456', 'Tao0456x~']) assert.equal(says(name), true, name);
  for (const name of ['AI 愛好者', 'Ben Wang', '路人甲']) assert.equal(says(name), false, name);
  assert.equal(clearlyImpersonates(undefined), false);
});

// ── 端對端 ────────────────────────────────────────────
const T1 = '請各位成員配合移至新2群，明日統一核準，新訊息通知會在新社群公佈， 給大家帶來不便之處希望諒解😊';
const T3 = '所有成員重新➕一下 辛苦大家啦～🥰';
const BLOCKED = 'https://is.gd/FakeBlk1';
const base = Date.now() - 20 * MIN;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let person = 0;
/** 一個情境＝同一個群、同一個人（可指定別人）依序貼的幾則；sec 是那則離第一則幾秒。 */
const scene = (chat, posts, { name = `路人${++person}`, id = `p${person}x${posts.length}` } = {}) => posts.map(([messageId, text, sec, extra = {}]) => ({
  messageId, channelId: chat, senderId: id, senderName: name, contentType: 'NONE', channelKind: 'square', createdAt: base + sec * 1000, text, ...extra,
}));
const three = (key, chat, who) => scene(chat, [[`${key}1`, T1, 0], [`${key}2`, BLOCKED, 21], [`${key}3`, T3, 31]], who);
const TAO = 'Tao0456';
const FORGED = `${TAO} \u2800\u2800`;
const SCENES = [
  // 規則一
  three('markc', 'cTao'), three('kick', 'cKick'), three('warn', 'cWarn'), three('noDel', 'cNoDel'),
  scene('cTao', [['rev1', BLOCKED, 0], ['rev2', T1, 120]]),
  scene('cNotify', [['one1', `${T1}\n${BLOCKED}\n${T3}`, 0]]), scene('cKick', [['oneK1', `${T1}\n${BLOCKED}`, 0]]), scene('cWarn', [['oneW1', `${T1}\n${BLOCKED}`, 0]]),
  scene('cNotify', [['inv1', T1, 0], ['inv2', 'https://line.me/ti/g2/FkSplitShare1', 200], ['inv3', '大家早安', 900]]),
  scene('cNotify', [['qr1', T1, 0], ['qr2', undefined, 200, { contentType: 'IMAGE' }]]),
  // 規則一：不該動的
  scene('cTao', [['text1', T1, 0], ['text2', T3, 20]]),
  scene('cTao', [['far1', T1, 0], ['far2', BLOCKED, 11 * 60]]),
  scene('cTao', [['mineA1', T1, 0]]), scene('cTao', [['otherB1', BLOCKED, 30]]),
  scene('cTao', [['split1', `${T1}（只有第一層說是）`, 0], ['split2', BLOCKED, 20]]),
  scene('cTao', [['remind1', `小心詐騙！有人貼「${T1}」，不要加入`, 0], ['remind2', BLOCKED, 20]]),
  scene('cTao', [['ask1', T1, 0], ['ask2', `這個連結是詐騙嗎？ ${BLOCKED}`, 20]]),
  scene('cTao', [['linkOnly1', BLOCKED, 0], ['linkOnly2', '大家早安', 20]]),
  // 規則二
  three('similar', 'cTao', { name: `小幫手${TAO}`, id: 'pSimilar' }),
  scene('cTao', [['forged1', T1, 0], ['forged2', '大家快點喔', 10], ['forged3', 'is.gd/FakeNew1', 20], ['forged4', '看上面那則', 30]], { name: FORGED, id: 'pForged' }),
  scene('cNotify', [['lux1', '大家早安', 0], ['lux2', 'is.gd/FakeLux1', 10], ['lux3', '看上面那則', 20]], { name: `${TAO}\u2800`, id: 'pLux' }),
  scene('cNotify', [['gone1', `${T1} is.gd/FakeNew1`, 0], ['gone2', '大家快點喔', 1]], { name: `小幫手${TAO}b`, id: 'pGone' }),
  scene('cNotify', [['share1', '大家早安', 0], ['share2', 'is.gd/FakeShare1', 10]], { name: `${TAO}7h9+`, id: 'pShare' }),
  three('real', 'cTao', { name: TAO, id: 'pRealTao' }), three('role', 'cNotify', { name: FORGED, id: 'pRole' }).map((m) => ({ ...m, senderRole: 'coAdmin' })),
];
const NOTE = { postId: 'note1', authorId: 'pNote', authorName: `${TAO} \u2800`, text: '新群連結 is.gd/FakeNew1', createdAt: base + 5_000, channelId: 'cNote' };
const NOTE_MESSAGE = scene('cNote', [['noteText1', T1, 20]], { name: NOTE.authorName, id: NOTE.authorId });

const logsAt = (dir) => (!existsSync(dir) ? [] : readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } })));
const CHATS = ['cTao', 'cKick', 'cWarn', 'cNoDel', 'cNotify', 'cNote', 'cBarrier'];

async function runGuard(extraConfig = {}) {
  const dir = mkdtempSync(join(ROOT, '.split-move-test-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const png = (await QRCode.toBuffer('https://line.me/ti/g2/FkSplitShare1', { width: 300 })).toString('base64');
  const frames = []; let socket, child, output = '', seq = 0, active = 0, last = Date.now(), notes = [];
  const touch = () => { last = Date.now(); };
  const model = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const scam = /移至新2群|重新➕|FakeNew1|FakeShare1/.test(body) && !(review && /只有第一層說是/.test(body)) && !/QR code 解碼內容/.test(body);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: scam ? 'SCAM\n假群組公告' : 'UNSURE\n看不出來' } }] }));
      active--; touch();
    });
  });
  const llm = model(false), review = model(true);
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const reply = (frame) => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
  // 本帳號在每個群都是共同管理員（看得到刪踢權限）。
  const history = CHATS.map((c) => ({ messageId: `self-${c}`, channelId: c, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: base - MIN }));
  wss.on('connection', (ws) => {
    socket = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()); frames.push(f); touch();
      const id = { requestId: f.requestId };
      if (f.type === 'history:fetch') reply({ type: 'history', ...id, chatId: f.chatId, messages: history.filter((m) => m.channelId === f.chatId), hasMore: false });
      else if (f.type === 'message:send') reply({ type: 'sent', ...id, messageId: `sent${++seq}` });
      else if (f.type === 'member:remove') reply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pX', messageDeleted: f.deleteMessage === true });
      else if (f.type === 'message:delete') reply({ type: 'message:deleted', ...id });
      else if (f.type === 'media:fetch') reply({ type: 'media', ...id, mime: 'image/png', data: png });
      else if (f.type === 'invite:own') reply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') reply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.type === 'notes:list') reply({ type: 'notes', ...id, chatId: f.chatId, notes: notes.filter((n) => n.channelId === f.chatId) });
      else if (f.type === 'note:delete') reply({ type: 'note:deleted', ...id, chatId: f.chatId, postId: f.postId });
      else if (f.requestId) reply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    reply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    reply({ type: 'channels', channels: CHATS.map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
  });
  const until = async (predicate, label) => {
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`guard 提早結束 ${child.exitCode}: ${output.slice(-2000)}`);
      if (predicate()) return;
      await sleep(25);
    }
    throw new Error(`${label}逾時\n${output.slice(-2000)}`);
  };
  const idle = () => until(() => !active && Date.now() - last > 400, '等守衛閒下來');
  let barrier = 0;
  const say = async (messages) => {
    const id = `barrier${++barrier}`;
    for (const m of [...messages, { messageId: id, channelId: 'cBarrier', senderId: id, senderName: '路人', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), text: '分享今天午餐心得' }]) socket.send(JSON.stringify({ type: 'message', message: m }));
    await until(() => logsAt(logDir).some((x) => x.messageId === id), '處理訊息');
    await idle();
  };
  try {
    await Promise.all([new Promise((done) => llm.listen(0, '127.0.0.1', done)), new Promise((done) => review.listen(0, '127.0.0.1', done)), wss.address() ? 0 : new Promise((done) => wss.once('listening', done))]);
    const node = (server, name) => ({ backend: 'openai', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: name, apiKeyEnv: '', timeoutSeconds: 5 });
    const admins = [{ id: 'pAdm', name: '真群主' }];
    // 規則設定照 12/24 線上那份；cTao＝Tao 三群那種（不踢名單），cKick＝開踢人的群，cWarn＝只警告，cNoDel＝沒有刪除權限。
    const config = {
      dryRun: false, deleteMessage: true, strongScore: 6, checkEveryMessage: false, kickPolicy: 'strict', reviewScore: 3, notifyScore: 3, localScreenAll: true, localBacklog: 500, reviewLocalScamMinScore: 1,
      kickMode: 'notify', scamLink: { deleteOnConfirmed: true }, impersonation: { kick: false, kickWithInvite: false }, fakeAdmin: { enabled: true, avatar: false }, unrecognizedLink: { enabled: true },
      protectedIds: [{ note: `${TAO}（測試）`, ids: ['pRealTao'] }], questionRedact: { noDeleteChats: ['cNoDel'] },
      llm: node(llm, 'claude-haiku-5-5'), review: node(review, 'muse-wonder-1.0'), logDir,
      groupPolicies: { cTao: { autoKick: false, kickNote: '測試：不踢' }, cKick: { kickMode: 'kick' }, cWarn: { warnOnly: true } },
      notify: { enabled: true, chats: CHATS.slice(0, -1), admins: Object.fromEntries(CHATS.map((c) => [c, admins])), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      highRisk9: { impersonationDelete: false, curlFallback: false }, kickCleanup: { enabled: false }, deletePace: { minGapMs: 0 },
      patterns: { enabled: false }, knowledge: { enabled: false, prefetch: false }, catchUp: { scanMinutes: 0 }, notes: { enabled: true, intervalMinutes: 600 },
      ...extraConfig,
    };
    const configPath = join(dir, 'guard.config.json'); writeFileSync(configPath, JSON.stringify(config)); writeFileSync(join(dir, 'no-kick-chats'), 'cTao\n');
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', configPath], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until(() => logsAt(logDir).some((x) => x.action === 'self-admin-status'), '啟動');
    await say(SCENES.flat());
    // 公告在聊天室、邀請放記事本：記事本比較晚才掃到。
    await say(NOTE_MESSAGE);
    notes = [NOTE];
    socket.send(JSON.stringify({ type: 'note:status', chatIds: ['cNote'] }));
    await until(() => logsAt(logDir).some((x) => x.action === 'notes-fetched' && x.reason === 'note-status'), '掃記事本');
    await idle();
    const logs = logsAt(logDir);
    const deleted = new Set(frames.filter((f) => f.type === 'message:delete').map((f) => f.messageId));
    return {
      frames, logs, deleted, kicked: frames.filter((f) => f.type === 'member:remove').map((f) => f.messageId),
      sent: (key) => logs.filter((x) => x.action === 'notified' && String(x.messageId).startsWith(key)).map((x) => x.kind),
      said: (chat, re) => frames.some((f) => f.type === 'message:send' && f.chatId === chat && re.test(f.text)),
      held: (id) => logs.some((x) => x.action === 'enforcement-hold' && x.reason === 'protected-name-hold' && x.messageId === id),
    };
  } finally {
    if (child?.exitCode === null) { const gone = new Promise((done) => child.once('exit', done)); child.kill(); await gone; }
    for (const client of wss.clients) client.terminate();
    await new Promise((done) => wss.close(done));
    for (const server of [llm, review]) { server.closeAllConnections(); server.close(); }
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('端對端（假 LINE、假模型）', () => {
  let on, off;
  before(async () => { [on, off] = await Promise.all([runGuard({ splitMove: { kickImpersonators: false } }), runGuard({ splitMove: { enabled: false } })]); });
  const all = (r, ids) => ids.filter((id) => r.deleted.has(id));
  const ids3 = (key) => [1, 2, 3].map((n) => `${key}${n}`);

  test('線上那三則（公告／讀不到的短網址／重新➕一下，禁踢的群）→ 三則都刪、不踢、只公告一次而且講理由，不再叫人自己看', () => {
    assert.deepEqual(all(on, ids3('markc')), ids3('markc'));
    assert.deepEqual(on.sent('markc'), ['done-deleted']);
    assert.ok(on.said('cTao', /這是詐騙，已刪除[^\n]*原因：假群組/));
    assert.ok(on.logs.some((x) => x.action === 'split-move-wave' && x.messageId === 'markc2' && x.lures.join() === 'unreadable'));
  });

  test('先貼連結、兩分鐘後才貼公告 → 兩則都刪；踢人群同樣拆開貼也全刪；都不踢', () => {
    assert.deepEqual(all(on, ['rev1', 'rev2']), ['rev1', 'rev2']);
    assert.deepEqual(all(on, ids3('kick')), ids3('kick'));
  });

  test('公告和讀不到的 https:// 短網址寫在同一則 → 有交給模型判、刪文、只公告一次（之前沒問模型就叫人自己看）', () => {
    for (const id of ['one1', 'oneK1']) {
      assert.ok(on.deleted.has(id), id);
      assert.deepEqual(on.sent(id), ['done-deleted'], id);
    }
  });

  test('公告之後另外貼別群邀請連結或 QR → 都刪；同一人 15 分鐘後的一般聊天不動', () => {
    assert.deepEqual(all(on, ['inv1', 'inv2', 'inv3', 'qr1', 'qr2']), ['inv1', 'inv2', 'qr1', 'qr2']);
  });

  test('公告貼在聊天室、邀請放在記事本 → 聊天室的公告也刪', () => {
    assert.ok(on.deleted.has('noteText1'));
  });

  test('只警告的群、沒有刪除權限的群 → 不刪不踢，講一次「這是詐騙」，不叫人自己看', () => {
    for (const [key, chat] of [['warn', 'cWarn'], ['noDel', 'cNoDel']]) {
      assert.deepEqual(all(on, ids3(key)), [], key);
      assert.deepEqual(on.sent(key), ['suspect'], key);
      assert.ok(on.said(chat, /這是詐騙/), key);
    }
    assert.ok(!on.deleted.has('oneW1'));
    assert.deepEqual(on.sent('oneW1'), ['suspect']);
  });

  test('不該動的都不刪：只有公告沒連結、隔超過 10 分鐘、連結是別人貼的、只有一個模型說是詐騙、在提醒大家、連結那則在問是不是詐騙、只有連結', () => {
    assert.deepEqual(all(on, ['text1', 'text2', 'far1', 'far2', 'mineA1', 'otherB1', 'split1', 'split2', 'remind1', 'remind2', 'ask1', 'ask2', 'linkOnly1', 'linkOnly2']), []);
    for (const id of ['far2', 'otherB1', 'split2', 'remind2', 'linkOnly1']) assert.deepEqual(on.sent(id), ['unrecognized-review'], `${id} 照舊請人工看`);
  });

  test('冒用管理員名字＋假換群：名字相近、塞字的都整波刪，不踢；公告寫明是冒用名字', () => {
    assert.deepEqual(all(on, ids3('similar')), ids3('similar'));
    assert.deepEqual(all(on, ['forged1', 'forged2', 'forged3', 'forged4']), ['forged1', 'forged2', 'forged3', 'forged4']);
    assert.ok(on.said('cTao', /已刪除[^\n]*冒用管理員名字/));
  });

  test('冒用管理員名字但沒有假換群 → 其他則照舊暫緩不刪（維護者「需要有假換群才踢，因為有誤判過」）', () => {
    assert.deepEqual(all(on, ['lux1', 'lux2', 'lux3']), ['lux2'], '假精品邀請那則照原規則刪，其他則不動');
    assert.ok(on.held('lux1') && on.held('lux3'));
    assert.deepEqual(all(on, ['share1', 'share2']), []);
    assert.ok(on.held('share2'));
  });

  test('本人（受保護 ID）和有管理員身分的帳號貼同樣內容 → 完全不動', () => {
    assert.deepEqual(all(on, [...ids3('real'), ...ids3('role')]), []);
  });

  test('兩條規則都不踢人（只有原本就會踢的「連結讀得到、確認是新群」那則照踢，他後面那則不再被名字擋下）；送到 LINE 服務的請求不帶內部標記', () => {
    assert.deepEqual(on.kicked, ['gone1']);
    assert.ok(on.deleted.has('gone2') && !on.held('gone2') && off.held('gone2'));
    assert.ok(on.frames.every((f) => !('lookalikeMove' in f) && !('forgedNameDelete' in f)));
  });

  test('對照（splitMove.enabled:false＝修正前）：線上那三則都不刪、連結那則叫人自己看；冒名帳號只刪到一則，其他則被名字擋下', () => {
    assert.deepEqual(all(off, ids3('markc')), []);
    assert.deepEqual(off.sent('markc'), ['unrecognized-review']);
    assert.deepEqual(all(off, ['forged1', 'forged2', 'forged3', 'forged4']), ['forged3']);
    assert.ok(off.held('forged1') && off.held('forged2') && off.held('forged4'));
    assert.deepEqual(all(off, [...ids3('similar'), 'noteText1', 'inv1', 'qr1']), []);
    assert.deepEqual(off.kicked, on.kicked);
  });
});
