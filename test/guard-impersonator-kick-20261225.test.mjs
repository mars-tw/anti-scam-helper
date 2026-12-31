// 12/25（維護者「改成『冒用管理員名字＋確認是假換群』就連人一起踢」「記事本也要確認」）
// 規則三：冒用管理員名字的帳號，貼了確認過的假換群（公告、連結、記事本）→ 連人踢並刪光他的訊息；其他人、真管理員、沒確認的都不動。
// 起因：12/25 10:17 有人用「Robin＋空白字元」在記事本和聊天室貼假換群。Robin 是那群的群主、不在設定檔的受保護名單，
// 守衛只刪了記事本；公告自己寫「注意冒充」所以聊天室那則被當成提醒；守衛剛重啟、還不知道自己是那群的管理員。這裡照樣重演。
// 全假資料（假 ID、假邀請碼）、loopback 假 LINE／假模型、mock 網路，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { before, describe } from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { buildNoteNotice } from '../guard/notes.mjs';
import { impersonatedAdmin, makeSplitMoveLedger, splitMoveConfig } from '../guard/split-move.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const NET_MOCK = pathToFileURL(join(ROOT, 'test/fixtures/net-mock-split-move-20261224.mjs')).href;
const MIN = 60_000;
const BLANK = '\u2800\u2800\u2800';

// ── 單元 ──────────────────────────────────────────────
test('算不算冒用管理員名字：同名、塞字、含長名字的算；剛好有 Ben、AI 的、一個字的名字不算；同名優先', () => {
  const names = ['Ben', 'AI', 'Robin', 'Tao0456', '利', 'MarkC'];
  const kind = (name) => impersonatedAdmin(name, names)?.kind;
  for (const [name, want] of [['Robin', 'exact'], [`Robin ${BLANK}`, 'forged'], [`${BLANK}Robin`, 'forged'], ['小幫手Tao0456', 'similar'], ['Tao0456x~', 'similar'], ['Ben', 'exact'], ['Ben Wang', undefined], ['AI 愛好者', undefined], ['利', undefined], ['路人甲', undefined], ['', undefined], [undefined, undefined]]) assert.equal(kind(name), want, String(name));
  assert.equal(impersonatedAdmin('Ben Tao0456', names).matched, 'Tao0456', '先比到短名字也要繼續比長的');
  assert.equal(impersonatedAdmin('Robin', undefined), undefined);
});

test('帳本：只有「兩個模型都判」或「連結確認」才算確認；只靠暱稱的不算；同一則留最強的；until 以前開口也算', () => {
  const book = makeSplitMoveLedger({ windowMs: 10 * MIN });
  const note = (senderId, messageId, min, marks) => book.note({ chatId: 'c', senderId, messageId, at: min * MIN, ...marks });
  const at = (senderId, min) => book.confirmed({ chatId: 'c', senderId, at: min * MIN });
  note('pNick', 'n1', 1, { move: 'nick' });
  assert.equal(at('pNick', 1), undefined);
  assert.equal(book.moved({ chatId: 'c', senderId: 'pNick', at: MIN }), true, '規則二照舊認');
  note('pNick', 'n1', 1, { move: 'two-model', judged: { score: 9 } });
  note('pNick', 'n1', 1, { move: 'nick' });
  assert.equal(at('pNick', 1).move, 'two-model', '後來的弱標記不蓋掉強的');
  assert.equal(at('pNick', 11).messageId, 'n1');
  assert.equal(at('pNick', 12), undefined, '超過 10 分鐘');
  note('pLure', 'l1', 1, { lure: 'invite' });
  assert.equal(at('pLure', 1), undefined, '只貼連結');
  note('pNote', 'note:1', 100, { move: 'confirmed', until: 500 * MIN });
  assert.equal(at('pNote', 499).messageId, 'note:1');
  assert.equal(at('pNote', 501), undefined);
  assert.equal(at('pNote', 80), undefined, '記事本以前說的話不算');
  assert.equal(book.confirmed(), undefined);
});

test('設定：預設連人踢；kickImpersonators:false 只關這條，enabled:false 全關', () => {
  assert.equal(splitMoveConfig().kickImpersonators, true);
  assert.deepEqual([splitMoveConfig({ kickImpersonators: false }).enabled, splitMoveConfig({ kickImpersonators: false }).kickImpersonators], [true, false]);
  assert.equal(splitMoveConfig({ enabled: false }).kickImpersonators, false);
});

test('記事本通知：踢不了的冒名帳號才加「請管理員移出」，@ 的位置不能跑掉', () => {
  const admins = [['pAdm', { name: '真群主', role: 'admin' }]];
  const plain = buildNoteNotice({ snippet: '新群', authorName: 'X', admins, deleted: true }, ['換群']);
  const need = buildNoteNotice({ snippet: '新群', authorName: 'X', admins, deleted: true, needsAdmin: true }, ['換群']);
  assert.doesNotMatch(plain.text, /移出/);
  assert.match(need.text, /已刪除這篇記事本。\n[^\n]*請管理員移出/);
  for (const n of [plain, need]) assert.equal(n.text.slice(n.mentions[0].start, n.mentions[0].end), '@真群主');
});

// ── 端對端 ────────────────────────────────────────────
const T1 = '請各位成員配合移至新2群，明日統一核準，新訊息通知會在新社群公佈， 給大家帶來不便之處希望諒解😊';
const PRETEXT = '近期有不明帳號冒充管理員，請各位成員注意詐騙，為了大家的安全請配合移至新2群，明日統一核準，新訊息會在新社群公佈 is.gd/FakeShare1';
const BLOCKED = 'https://is.gd/FakeBlk1';
const base = Date.now() - 20 * MIN;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const scene = (chat, senderId, senderName, posts) => posts.map(([messageId, text, sec, extra = {}]) => ({ messageId, channelId: chat, senderId, senderName, contentType: 'NONE', channelKind: 'square', createdAt: base + sec * 1000, text, ...extra }));

// 聊天室：名稱「社群 / 子群」同前綴＝同一個社群。managers＝LINE 皇冠名單（守衛自己不在上面，跟線上一樣）。
// self：歷史訊息裡守衛自己那則帶不帶管理身分（預設帶；'none'＝沒帶，不是管理員；'unseen'＝最近沒有自己的訊息，重啟後不知道）。
const CHATS = {
  cRobin: { managers: [['pRobinReal', 'Robin']], self: 'unseen' },
  cTao: { managers: [['pRealTao', 'Tao0456'], ['pBenReal', 'Ben']] }, // 11/6 關掉自動踢人的群
  cKick: { managers: [['pSteven', '挖礦群主Steven']] },
  cWarn: { managers: [['pRealTao2', 'Tao0456']] }, cNoDel: { managers: [['pDan', 'Dan']], self: 'none' },
  cRefuse: { managers: [['pNova', 'Nova站長']] },
  cLate: { managers: [['pOther', 'Luna老師']], later: [['pLuna', 'Luna老師']] }, // 第二次問名單時才出現的新管理員
  cLast: { self: 'unseen' }, cNever: { self: 'unseen' }, // 重啟前記過有管理權的群、從來不知道的群
  cSubA: { name: 'AI 研究社 / 主群', managers: [['pOwner', '社長阿研']] }, cSubB: { name: 'AI 研究社 / 新手區', managers: [['pOwner', '社長阿研']] },
  cBarrier: {},
};
const SCENES = [
  scene('cRobin', 'pRobin1', `Robin ${BLANK}`, [['rv0', '大家早安', 0], ['rv1', PRETEXT, 60], ['rv2', '所有成員重新➕一下', 64], ['rv3', '快點喔', 66]]),
  scene('cRobin', 'pMember', '路人甲', [['mem1', PRETEXT, 0]]),
  scene('cRobin', 'pRobinReal', 'Robin', [['real1', T1, 0], ['real2', BLOCKED, 5]]),
  scene('cRobin', 'pRobin2', `${BLANK}Robin`, [['sm1', 'is.gd/FakeShare1', 0], ['sm2', T1, 5]]),
  scene('cTao', 'pTao1', `Tao0456 ${BLANK}`, [['hid1', T1, 0]]),
  scene('cTao', 'pNick1', '管理員小陳', [['nick1', T1, 0]]),
  scene('cTao', 'pNick2', '管理員小美', [['weak1', '大家轉移到新群聊聊（兩層都不確定）', 0], ['weak2', '大家早安', 5]]),
  scene('cTao', 'pSplit', '小幫手Tao0456', [['one1', `${T1}（只有第一層說是）`, 0]]),
  scene('cTao', 'pAsk', `Tao0456${BLANK}`, [['ask1', `大家小心詐騙，有人貼「${T1}」，不要加入`, 0]]),
  scene('cTao', 'pBenW', 'Ben Wang', [['ben1', T1, 0]]),
  scene('cTao', 'pNever', `Tao0456 ${BLANK}`, [['never1', T1, 0]]), // 設定檔「冒名永不踢」的 ID
  scene('cTao', 'pPlain', '路人乙', [['plain1', T1, 0], ['plain2', BLOCKED, 20]]),
  scene('cTao', 'pLink', '小幫手Tao0456b', [['lk1', '大家統一加入新群 is.gd/FakeNew1', 0]]),
  scene('cKick', 'pSteven1', `挖礦群主Steven ${BLANK}`, [['kk1', T1, 0]]),
  scene('cWarn', 'pWarn1', `Tao0456 ${BLANK}`, [['wn1', T1, 0], ['wn2', '所有成員重新➕一下', 9]]),
  scene('cNoDel', 'pDan1', `${BLANK}Dan`, [['nd1', T1, 0]]),
  scene('cRefuse', 'pNova1', `Nova站長${BLANK}`, [['rf0', '大家早安', 0], ['rf1', T1, 30]]),
  scene('cLate', 'pLuna', 'Luna老師', [['late1', T1, 0]]),
  scene('cLast', 'pPlainA', '路人戊', [['ls1', '大家統一加入新群 is.gd/FakeNew1', 0]]),
  scene('cNever', 'pPlainB', '路人己', [['nv1', '大家統一加入新群 is.gd/FakeNew1', 0]]),
];
// 記事本：postId → [聊天室, 作者 ID, 作者名字, 內文]；CHAT_FIRST 是作者先在聊天室說過的話。
const CHAT_FIRST = [
  ...scene('cRobin', 'pNote1', `Robin${BLANK} `, [['nt1', '大家好', 0]]),
  ...scene('cSubB', 'pNote5', `社長阿研${BLANK}`, [['nt5', '大家好', 0]]),
  ...scene('cTao', 'pNote6', `Tao0456${BLANK}.`, [['nt6', '大家好', 0]]),
  ...scene('cTao', 'pNote8', '路人丙', [['nt8', '大家好', 0]]),
  ...scene('cTao', 'pNote9', `Tao0456 ${BLANK}.`, [['nt9', '大家好', 0]]),
  ...scene('cTao', 'pNote10', 'Tao0456粉絲團', [['nt10', '大家好', 0]]),
];
const NOTES = {
  note1: ['cRobin', 'pNote1', `Robin${BLANK} `, PRETEXT],
  note2: ['cRobin', 'pNote2', `Robin ${BLANK} `, PRETEXT], // 只貼記事本、沒說過話
  note3: ['cRobin', 'pRobinReal', 'Robin', PRETEXT], // 真群主
  note4: ['cRobin', 'pNote4', '路人丁', PRETEXT],
  note5: ['cSubA', 'pNote5', `社長阿研${BLANK}`, T1], // 記事本先在主群掃到，話是在新手區說的
  note6: ['cTao', 'pNote6', `Tao0456${BLANK}.`, '大家統一加入新群（只有第一層說是） is.gd/FakeNew1'], // 模型意見不一，打開連結確認
  note7: ['cWarn', 'pNote7', `Tao0456${BLANK}`, T1],
  note8: ['cTao', 'pNote8', '路人丙', T1], // 公告放記事本、讀不到的連結貼聊天室
  note9: ['cTao', 'pNote9', `Tao0456 ${BLANK}.`, '今天午餐心得分享'],
  note10: ['cTao', 'pNote10', 'Tao0456粉絲團', '大家統一加入新群（只有第一層說是） is.gd/FakeNew1'], // 名字只是相近、模型也沒有都說是
};

const logsAt = (dir) => (!existsSync(dir) ? [] : readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } })));

async function runGuard(extraConfig = {}) {
  const dir = mkdtempSync(join(ROOT, '.impersonator-kick-test-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const chatIds = Object.keys(CHATS);
  const frames = [], asked = {}; let socket, child, output = '', seq = 0, active = 0, last = Date.now(), notes = [];
  const touch = () => { last = Date.now(); };
  const model = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const scam = /移至新2群|重新➕|FakeNew1/.test(body) || /統一加入新群/.test(body);
      const ok = !/兩層都不確定/.test(body) && !(review && /只有第一層說是/.test(body));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: scam && ok ? 'SCAM\n假群組公告' : 'UNSURE\n看不出來' } }] }));
      active--; touch();
    });
  });
  const llm = model(false), review = model(true);
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const reply = (frame) => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
  const history = chatIds.filter((c) => CHATS[c].self !== 'unseen').map((c) => ({ messageId: `self-${c}`, channelId: c, senderId: 'uMe', senderName: '假機器人', ...(CHATS[c].self === 'none' ? {} : { senderRole: 'coAdmin' }), channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: base - MIN }));
  wss.on('connection', (ws) => {
    socket = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()); frames.push(f); touch();
      const id = { requestId: f.requestId };
      if (f.type === 'history:fetch') reply({ type: 'history', ...id, chatId: f.chatId, messages: history.filter((m) => m.channelId === f.chatId), hasMore: false });
      else if (f.type === 'managers:list') {
        asked[f.chatId] = (asked[f.chatId] ?? 0) + 1;
        const chat = CHATS[f.chatId];
        reply({ type: 'managers', ...id, chatId: f.chatId, managers: [...(chat.managers ?? []), ...(asked[f.chatId] > 1 ? chat.later ?? [] : [])].map(([key, name]) => ({ userId: memberId(key), name, role: 'admin' })) });
      } else if (f.type === 'message:send') reply({ type: 'sent', ...id, messageId: `sent${++seq}` });
      else if (f.type === 'member:remove' && f.chatId === 'cRefuse') reply({ type: 'error', ...id, code: 'REMOVE_FAILED', message: 'no permission' });
      else if (f.type === 'member:remove') reply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pX', messageDeleted: f.deleteMessage === true });
      else if (f.type === 'message:delete') reply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') reply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') reply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.type === 'notes:list') reply({ type: 'notes', ...id, chatId: f.chatId, notes: notes.filter((n) => n.chats.includes(f.chatId)) });
      else if (f.type === 'note:delete') reply({ type: 'note:deleted', ...id, chatId: f.chatId, postId: f.postId });
      else if (f.requestId) reply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    reply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    reply({ type: 'channels', channels: chatIds.map((channelId) => ({ channelId, kind: 'square', name: CHATS[channelId].name ?? channelId })) });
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
    for (const m of [...messages.map((m) => ({ ...m, senderId: memberId(m.senderId) })), { messageId: id, channelId: 'cBarrier', senderId: id, senderName: '路人', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), text: '分享今天午餐心得' }]) socket.send(JSON.stringify({ type: 'message', message: m }));
    await until(() => logsAt(logDir).some((x) => x.messageId === id), '處理訊息');
    await idle();
  };
  try {
    await Promise.all([new Promise((done) => llm.listen(0, '127.0.0.1', done)), new Promise((done) => review.listen(0, '127.0.0.1', done)), wss.address() ? 0 : new Promise((done) => wss.once('listening', done))]);
    const node = (server, name) => ({ backend: 'openai', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: name, apiKeyEnv: '', timeoutSeconds: 5 });
    // 規則設定照線上那份；只有 Tao0456 在設定檔的受保護名單，Robin、Nova站長、社長阿研這些只在 LINE 皇冠名單上。
    const config = {
      dryRun: false, deleteMessage: true, strongScore: 6, checkEveryMessage: false, kickPolicy: 'strict', reviewScore: 3, notifyScore: 3, localScreenAll: true, localBacklog: 500, reviewLocalScamMinScore: 1,
      kickMode: 'notify', scamLink: { deleteOnConfirmed: true }, impersonation: { kick: false, kickWithInvite: false }, fakeAdmin: { enabled: true, avatar: false }, unrecognizedLink: { enabled: true },
      protectedIds: [{ note: 'Tao0456（測試）', ids: [memberId('pRealTao')] }], questionRedact: { noDeleteChats: ['cNoDel'] },
      llm: node(llm, 'claude-haiku-5-5'), review: node(review, 'muse-wonder-1.0'), logDir,
      groupPolicies: { cTao: { autoKick: false, kickNote: '測試：不踢' }, cKick: { kickMode: 'kick' }, cWarn: { warnOnly: true } },
      notify: { enabled: true, chats: chatIds.slice(0, -1), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, crownDelayMs: 0 },
      forgedNameDelete: { followupKickNeverUserIds: [memberId('pNever')] }, highRisk9: { impersonationDelete: false, curlFallback: false }, kickCleanup: { enabled: false }, deletePace: { minGapMs: 0 },
      patterns: { enabled: false }, knowledge: { enabled: false, prefetch: false }, catchUp: { scanMinutes: 0 }, notes: { enabled: true, intervalMinutes: 600 },
      ...extraConfig,
    };
    // 昨天的狀態跟今天不一樣：要用最新那筆。
    for (const [daysAgo, canKick] of [[1, ['cNever']], [0, ['cLast']]]) {
      const day = new Date(Date.now() - daysAgo * 86_400_000);
      writeFileSync(join(logDir, `guard-${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}.jsonl`), `${JSON.stringify({ at: day.toISOString(), action: 'self-admin-status', canKick })}\n`);
    }
    const configPath = join(dir, 'guard.config.json'); writeFileSync(configPath, JSON.stringify(config)); writeFileSync(join(dir, 'no-kick-chats'), 'cTao\n');
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', configPath], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until(() => logsAt(logDir).some((x) => x.action === 'crown-admins'), '皇冠名單');
    await say([...SCENES.flat(), ...CHAT_FIRST]);
    // 記事本要比守衛啟動晚才會處置（啟用前就有的只記錄）。
    const now = Date.now();
    const chatOf = (id) => chatIds.filter((c) => (CHATS[c].name ?? c).split(' / ')[0] === (CHATS[id].name ?? id).split(' / ')[0]);
    notes = Object.entries(NOTES).map(([postId, [chat, author, authorName, text]]) => ({ postId, authorId: memberId(author), authorName, text, createdAt: now, chats: chatOf(chat) }));
    socket.send(JSON.stringify({ type: 'note:status', chatIds }));
    await until(() => new Set(logsAt(logDir).filter((x) => x.action === 'notes-fetched' && x.reason === 'note-status').map((x) => x.chatId)).size === chatIds.length, '掃記事本');
    await idle();
    await say([
      ...scene('cRobin', 'pNote2', `Robin ${BLANK} `, [['after2', '大家好', 0, { createdAt: Date.now() }]]),
      ...scene('cTao', 'pNote8', '路人丙', [['after8', BLOCKED, 0, { createdAt: Date.now() }]]),
      ...scene('cRefuse', 'pNova1', `Nova站長${BLANK}`, [['rf2', '所有成員重新➕一下', 0, { createdAt: Date.now() }]]),
    ]);
    const logs = logsAt(logDir);
    return {
      frames, logs, output, asked,
      deleted: new Set(frames.filter((f) => f.type === 'message:delete').map((f) => f.messageId)),
      kicked: frames.filter((f) => f.type === 'member:remove').map((f) => f.messageId),
      notesDeleted: frames.filter((f) => f.type === 'note:delete').map((f) => f.postId).sort(),
      sent: (key) => logs.filter((x) => x.action === 'notified' && String(x.messageId).startsWith(key)).map((x) => x.kind),
      saidIn: (chat) => frames.filter((f) => f.type === 'message:send' && f.chatId === chat),
    };
  } finally {
    if (child?.exitCode === null) { const gone = new Promise((done) => child.once('exit', done)); child.kill(); await gone; }
    for (const client of wss.clients) client.terminate();
    await new Promise((done) => wss.close(done));
    for (const server of [llm, review]) { server.closeAllConnections(); server.close(); }
    rmSync(dir, { recursive: true, force: true });
  }
}
/** 皇冠名單只收 LINE 那種成員 ID（p＋32 碼十六進位）。 */
function memberId(key) {
  return `p${Buffer.from(key).toString('hex').padEnd(32, '0').slice(0, 32)}`;
}

describe('端對端（假 LINE、假模型）', () => {
  let on, off;
  before(async () => { [on, off] = await Promise.all([runGuard(), runGuard({ splitMove: { kickImpersonators: false } })]); });
  const all = (r, ids) => ids.filter((id) => r.deleted.has(id));

  test('今早那種：冒用群主名字（不在設定檔、只在皇冠名單）、公告自己寫「注意冒充」、守衛剛重啟 → 踢人一次、刪光他的訊息、不另外公告', () => {
    assert.equal(on.kicked.filter((id) => id.startsWith('rv')).join(), 'rv1');
    assert.deepEqual(all(on, ['rv0', 'rv1', 'rv2', 'rv3']), ['rv0', 'rv1', 'rv2', 'rv3'], '踢之前說的話也刪');
    assert.deepEqual(on.sent('rv'), []);
    assert.deepEqual([off.kicked.some((id) => id.startsWith('rv')), all(off, ['rv0', 'rv1', 'rv2', 'rv3'])], [false, []], '修正前：人和訊息都留著');
  });

  test('只貼公告、完全沒附連結也踢（冒用名字的不必等連結）；11/6 關掉自動踢人的群、開踢人的群都一樣；暱稱自稱管理員也算', () => {
    for (const id of ['hid1', 'nick1', 'kk1']) {
      assert.ok(on.kicked.includes(id) && on.deleted.has(id), id);
      assert.deepEqual(on.sent(id), [], id);
    }
    assert.ok(!['hid1', 'nick1', 'kk1'].some((id) => off.kicked.includes(id)));
  });

  test('先貼的連結已經被刪、同一分鐘接著貼公告 → 公告照樣先判，連人踢', () => {
    assert.deepEqual(all(on, ['sm1', 'sm2']), ['sm1', 'sm2']);
    assert.ok(on.kicked.includes('sm2'));
  });

  test('連結讀得到、確認是新群 → 踢，只踢一次', () => {
    assert.deepEqual(on.kicked.filter((id) => id === 'lk1'), ['lk1']);
  });

  test('不該踢的都不踢：一般成員貼同樣內容、真群主（只在皇冠名單上）、只有一個模型說是、在提醒大家、名字剛好有 Ben、設定檔的永不踢名單、只有暱稱像管理員但模型都不確定', () => {
    for (const id of ['mem1', 'real1', 'real2', 'one1', 'ask1', 'ben1', 'never1', 'plain1', 'plain2', 'weak1', 'weak2']) assert.ok(!on.kicked.includes(id), id);
    assert.deepEqual(all(on, ['mem1', 'real1', 'real2', 'one1', 'ask1', 'ben1', 'never1', 'weak2']), []);
    assert.deepEqual(all(on, ['plain1', 'plain2']), ['plain1', 'plain2'], '一般成員拆開貼照 12/24 的規則只刪文');
  });

  test('踢之前再問一次皇冠名單：剛當上管理員的不踢、不刪', () => {
    assert.ok(on.asked.cLate > 1);
    assert.ok(!on.kicked.includes('late1') && !on.deleted.has('late1'));
    assert.ok(on.logs.some((x) => x.action === 'impersonator-move-skip' && x.reason === 'crown-manager' && x.messageId === 'late1'));
  });

  test('踢不了的群（只警告、沒有權限）→ 不刪不踢，講一次「這是詐騙」；沒有權限的 @ 管理員', () => {
    for (const [key, chat] of [['wn', 'cWarn'], ['nd', 'cNoDel']]) {
      assert.ok(!on.kicked.some((id) => id.startsWith(key)) && !on.deleted.has(`${key}1`), key);
      assert.deepEqual(on.sent(key), ['high-risk-99'], key);
      assert.ok(on.saidIn(chat).some((f) => /這是詐騙/.test(f.text)), key);
    }
    assert.ok(on.saidIn('cNoDel').some((f) => /@Dan/.test(f.text) && f.mentions?.length), JSON.stringify(on.saidIn('cNoDel')));
  });

  test('LINE 拒絕踢人 → 訊息照樣全刪、通知管理員一次；之後再貼就再試、再刪，不重複通知', () => {
    assert.deepEqual(on.kicked.filter((id) => id.startsWith('rf')), ['rf1', 'rf2']);
    assert.deepEqual(all(on, ['rf0', 'rf1', 'rf2']), ['rf0', 'rf1', 'rf2']);
    assert.deepEqual(on.sent('rf'), ['high-risk-99']);
    assert.ok(on.saidIn('cRefuse').some((f) => /@Nova站長/.test(f.text)));
  });

  test('記事本：冒用名字＋假換群 → 刪記事本，拿他在聊天室說過的話踢人；同社群別的子群說的也行；模型意見不一時打開連結確認', () => {
    for (const [note, anchor] of [['note1', 'nt1'], ['note5', 'nt5'], ['note6', 'nt6']]) {
      assert.ok(on.kicked.includes(anchor) && on.deleted.has(anchor), `${note} → ${anchor}`);
      assert.ok(!off.kicked.includes(anchor), `${note} 修正前不踢`);
    }
    assert.ok(on.notesDeleted.includes('note1') && on.notesDeleted.includes('note5'));
    assert.equal(on.frames.find((f) => f.type === 'member:remove' && f.messageId === 'nt5').chatId, 'cSubB');
  });

  test('只貼記事本、沒說過話 → 先刪記事本、請管理員移出；他之後一開口就踢', () => {
    assert.ok(on.notesDeleted.includes('note2'));
    const asks = on.saidIn('cRobin').filter((f) => /請管理員移出/.test(f.text));
    assert.equal(asks.length, 1, JSON.stringify(on.saidIn('cRobin').map((f) => f.text)));
    assert.match(asks[0].text, /@Robin/);
    assert.ok(on.kicked.includes('after2') && on.deleted.has('after2'));
    assert.ok(!off.kicked.includes('after2'));
  });

  test('記事本不該踢的：真群主的不刪不通知、一般成員只刪記事本、只警告的群照舊、內容正常的不動', () => {
    assert.ok(!on.notesDeleted.includes('note3') && !on.logs.some((x) => x.action === 'note-notified' && x.notePostId === 'note3'));
    assert.ok(on.notesDeleted.includes('note4') && !on.logs.some((x) => x.action === 'impersonator-note' && x.messageId === 'note:note4'));
    assert.ok(!on.notesDeleted.includes('note7') && !on.saidIn('cWarn').some((f) => /請管理員移出/.test(f.text)));
    assert.ok(!on.notesDeleted.includes('note9') && !on.kicked.includes('nt9') && !on.deleted.has('nt9'));
    assert.ok(!on.kicked.includes('nt10'), '名字只是相近的，記事本要兩個模型都說是詐騙才踢');
  });

  test('公告放記事本、讀不到的連結貼聊天室（一般成員）→ 也算同一波，連結刪掉、不踢', () => {
    assert.ok(on.notesDeleted.includes('note8') && on.deleted.has('after8'));
    assert.ok(!on.kicked.some((id) => id === 'nt8' || id === 'after8') && !on.deleted.has('nt8'));
  });

  test('守衛重啟：上次記過有管理權的群照樣踢（一般成員、連結確認是新群的既有規則）；從來不知道的群照舊只刪文', () => {
    assert.ok(on.kicked.includes('ls1') && off.kicked.includes('ls1'));
    assert.ok(!on.kicked.includes('nv1') && on.deleted.has('nv1'));
  });

  test('整體：每個人最多踢一次（被拒絕的除外）、送到 LINE 服務的請求不帶內部標記、沒有內部錯誤', () => {
    assert.deepEqual(on.kicked.slice().sort(), ['after2', 'hid1', 'kk1', 'lk1', 'ls1', 'nick1', 'nt1', 'nt5', 'nt6', 'rf1', 'rf2', 'rv1', 'sm2']);
    assert.ok(on.frames.every((f) => !Object.keys(f).some((k) => /^(highRisk9|highRisk9Kick|highRisk9Confirmed|lookalikeMove|forged)/.test(k))));
    assert.deepEqual(on.logs.filter((x) => x.action === 'error' && x.kind !== 'kick' && x.kind !== 'server').map((x) => `${x.kind} ${x.detail}`), []);
  });

  test('對照（kickImpersonators:false＝12/24 的行為）：只有原本就會踢的「連結確認是新群」那兩則照踢', () => {
    assert.deepEqual(off.kicked.slice().sort(), ['lk1', 'ls1']);
  });
});
