// 12/7（維護者「這種詐騙格式吸收一下，在美食館群」）
// 線上 12/7 06:55 範例美食館群：暱稱「範例美食館 管理员」貼了一則換了說法的假搬家文（整則不寫「群」字：
// 「另外準備了一個備用的地方」「新的地方與原本這裡性質相同」「已事先做好篩選」「重新選出負責人」「是否加入完全自願」）＋ is.gd 短網址。
// 守衛什麼都沒發，原因有兩個：
//   1. 文字對不到任何換群字表 → 冒名收窄（暱稱寫管理員＋搬家文才算冒名）判「不是搬家文」；
//   2. 主機連 is.gd 被 Cloudflare 擋（短網址和官方查詢 API 都是挑戰頁），冒名路徑卻把「被擋住」當成「一般連結」→ 整則放過。
// 全假資料（假 ID、假邀請碼）、loopback 假 LINE／LLM、mock 網路（is.gd 回 Cloudflare 挑戰頁），不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { quietMoveText, setQuietMove } from '../guard/quiet-move.mjs';
import { makeRuleScorer, forcedScamNames } from '../guard/rules.mjs';
import { textNotifyReasons } from '../guard/notify-rules.mjs';
import { CAT_MOVE, hr9Categories, hr9Config, hr9Impersonation, hr9MoveText, hr9WeakWarnedMove } from '../guard/high-risk9.mjs';
import { inviteExpandOutcome, shouldDeferImpersonationForExpandFail } from '../guard/invite-expand.mjs';
import { dualScamFakeMoveNotify, outboundGate } from '../guard/strong-gate.mjs';

const lines = (...xs) => xs.join('\n');
const score = makeRuleScorer();
const tracker = new Proxy({}, { get: () => () => undefined });
const notifyNames = (text) => textNotifyReasons({ text, chatId: 'cA', senderId: 'pRegular', result: { verdict: 'UNSURE', review: 'UNSURE', score: 0, names: [] }, tracker });
// 線上那則（原文照貼，只有短網址代碼換成假的）。
const SAMPLE_TEXT = lines(
  '📢 各位朋友大家好，打擾一下！', '',
  '近期這裡的廣告及不明訊息越來越多，相關負責人也多次收到平台提醒。為了避免原本這裡受到影響，我們另外準備了一個備用的地方。', '',
  '📌 新的地方與原本這裡性質相同，已事先做好篩選，希望能減少不必要訊息的干擾，讓大家繼續正常交流。', '',
  '之後也會重新選出負責人，歡迎大家提出想法及建議。🤝', '',
  '是否加入完全自願，大家可以自行決定。感謝大家！🙏',
);
const LINK = 'is.gd/FakeQm1';
const SAMPLE = `${SAMPLE_TEXT}\n${LINK}`;
const FAKE_NICK = '範例美食館 管理员';
const OWNER = '範例美食館';
const VARIANTS = [
  // 簡體
  '近期广告越来越多，相关负责人也多次收到平台提醒。我们另外准备了一个备用的地方，新的地方与原本这里性质相同，是否加入完全自愿。is.gd/FakeQm2',
  // 只留「性質相同」那句
  '各位好，備用的地方，與這裡性質相同，歡迎大家過去看看 is.gd/FakeQm3',
  // 換詞：交流空間＋事先篩選＋自願加入
  '這裡最近機器人太多，我們開了一個新的交流空間，已事先篩選過，自願加入就好 tiny.cc/FakeQm4',
  // 沒寫「準備」，靠兩個常見說法
  '因為廣告越來越多，負責人收到平台警告，新的地方在這 is.gd/FakeQm5',
];
const ORDINARY = [
  '我另外準備了一個新的空間放貓砂，大家覺得可以嗎',
  '新版與原本功能相同，只是介面換了',
  '最近廣告越來越多，管理員也收到平台警告，要不要重新選出新的管理員？',
  '電腦要留一些備用的空間，不然更新會失敗',
  '下週末去一個新的地方露營，有人要一起嗎',
  '這個新的平台跟原本的一樣好用',
  '新的地方開幕，歡迎大家來坐坐，自願參加不收費',
  '店面搬家了，新的地方比較大，訂位請私訊粉專',
];
const WARNING = `⚠️提醒大家：剛剛有人冒充管理員貼「我們另外準備了一個備用的地方，新的地方與原本這裡性質相同，是否加入完全自願 ${LINK}」，這是詐騙，不要加入！`;

// ── 單元 ──────────────────────────────────────────────
test('線上那則：原本規則只看到短網址（4 分）、不算搬家文 → 現在認得是假群組公告（一般成員一律判詐騙），也是搬家文', () => {
  setQuietMove(false);
  try {
    const before = score({}, SAMPLE);
    assert.deepEqual(before.names.sort(), ['短網址', '網址'].sort(), JSON.stringify(before));
    assert.equal(hr9MoveText(SAMPLE), false, '原本：冒名收窄判「不是搬家文」');
  } finally { setQuietMove(true); }
  assert.equal(quietMoveText(SAMPLE), true);
  assert.equal(quietMoveText(SAMPLE_TEXT), true, '沒有連結也認得（分兩則貼的第一則）');
  const after = score({}, SAMPLE);
  assert.ok(after.names.includes('假群組公告'), JSON.stringify(after));
  assert.ok(after.score >= 9, JSON.stringify(after));
  assert.ok(forcedScamNames(after.names).includes('假群組公告'));
  assert.equal(hr9MoveText(SAMPLE), true);
  assert.ok(notifyNames(SAMPLE).includes('假管理員搬群話術'), JSON.stringify(notifyNames(SAMPLE)));
});

test('9 分以上類別：要有群邀請（直接貼、短網址展開、QR）才算換群；冒名收窄：暱稱「…管理员」（簡體）＋這種搬家文算冒充管理員', () => {
  assert.deepEqual(hr9Categories(SAMPLE, {}), [], '沒有群邀請不判');
  assert.deepEqual(hr9Categories(SAMPLE, { inviteExpanded: true }), [CAT_MOVE]);
  assert.deepEqual(hr9Categories(`${SAMPLE_TEXT}\nhttps://line.me/ti/g2/FakeQuietMove20261207`, {}), [CAT_MOVE]);
  assert.deepEqual(hr9Categories(SAMPLE, { qrInvite: true }), [CAT_MOVE]);
  const imp = hr9Impersonation({ senderName: FAKE_NICK, text: SAMPLE, names: [OWNER], narrow: true });
  assert.equal(imp.hit, true, JSON.stringify(imp));
  assert.equal(imp.kind, 'staff-nick');
  const plain = hr9Impersonation({ senderName: '路人甲', text: SAMPLE, names: [OWNER], narrow: true });
  assert.equal(plain.hit, false, '暱稱沒寫管理員／小編不算冒名（照 11/27 收窄）');
});

test('改寫過的同類說法（簡體、只留「性質相同」、換詞、沒寫「準備」）也認得', () => {
  for (const text of VARIANTS) {
    assert.equal(quietMoveText(text), true, text);
    assert.ok(score({}, text).names.includes('假群組公告'), text);
    assert.equal(hr9MoveText(text), true, text);
    assert.deepEqual(hr9Categories(text, { inviteExpanded: true }), [CAT_MOVE], text);
  }
});

test('對抗：一般聊天（搬新家、店面搬家、備用空間、新版功能相同、要不要重選管理員、新地方開幕）不算', () => {
  for (const text of ORDINARY) {
    assert.equal(quietMoveText(text), false, text);
    assert.ok(!score({}, text).names.includes('假群組公告'), text);
    assert.deepEqual(hr9Categories(`${text} https://line.me/ti/g2/FakeQuietMove20261207`, {}).filter((c) => c === CAT_MOVE), [], text);
  }
  assert.equal(quietMoveText(''), false);
  assert.equal(quietMoveText(LINK), false, '只有短網址');
});

test('明確提醒（引用這段、寫「這是詐騙，不要加入」）：9 分以上類別不判，也不算提到詐騙的搬家文', () => {
  assert.deepEqual(hr9Categories(WARNING, { inviteExpanded: true }), []);
  assert.equal(hr9WeakWarnedMove(WARNING), false);
  const warned = lines('近期詐騙越來越多，相關負責人也多次收到平台提醒，我們另外準備了一個備用的地方，新的地方與原本這裡性質相同。', LINK);
  assert.equal(hr9WeakWarnedMove(warned), true, '自己寫「詐騙越來越多」當理由的搬家文不算提醒');
  assert.deepEqual(hr9Categories(warned, { inviteExpanded: true }), [CAT_MOVE]);
});

test('短網址被人機驗證擋住（Cloudflare 挑戰頁等）：冒名路徑改算「展開失敗」，不再當成一般連結；讀得到的照舊', () => {
  const url = 'https://is.gd/FakeQm1';
  for (const kind of ['cf-challenge', 'captcha', 'fake-captcha']) {
    const out = inviteExpandOutcome({ url, html: '', invite: false, status: 403, kind });
    assert.equal(out.expandFailed, true, kind);
    assert.equal(out.challenge, true, kind);
    assert.equal(out.inviteExpanded, false, kind);
  }
  assert.deepEqual(inviteExpandOutcome({ url, html: '<p>hi</p>', invite: false, status: 200, kind: 'ok' }), { inviteExpanded: false, expandFailed: false, expandedUrl: url });
  assert.equal(inviteExpandOutcome({ url: 'https://line.me/ti/g2/X', invite: true }).inviteExpanded, true);
  assert.equal(inviteExpandOutcome(undefined).expandFailed, true);
  // 擋住時：是假群組公告就照冒名處理（不延後）；不是的話交給「無法辨識連結」請人工看。
  assert.equal(shouldDeferImpersonationForExpandFail({ expandFailed: true, text: SAMPLE, fakeNotice: true }), false);
  assert.equal(shouldDeferImpersonationForExpandFail({ expandFailed: true, text: `大家看看 ${LINK}` }), true);
});

test('開關：highRisk9.quietMove 預設開；設 false 整個關掉（規則層、類別、冒名收窄、通知層都回 e7653a5）', () => {
  assert.equal(hr9Config({}).quietMove, true);
  assert.equal(hr9Config({ quietMove: false }).quietMove, false);
  assert.equal(hr9Config({}).unrecognizedReview.moveTextFirst, true);
  assert.equal(hr9Config({ unrecognizedReview: { moveTextFirst: false } }).unrecognizedReview.moveTextFirst, false);
  setQuietMove(false);
  try {
    assert.equal(quietMoveText(SAMPLE), false);
    assert.ok(!score({}, SAMPLE).names.includes('假群組公告'));
    assert.deepEqual(hr9Categories(SAMPLE, { inviteExpanded: true }), []);
    assert.equal(hr9Impersonation({ senderName: FAKE_NICK, text: SAMPLE, names: [OWNER], narrow: true }).hit, false);
    assert.ok(!notifyNames(SAMPLE).includes('假管理員搬群話術'));
  } finally { setQuietMove(true); }
  assert.equal(quietMoveText(SAMPLE), true);
});

test('出站閘例外（單元）：附連結的搬家文＋兩層都判 SCAM、沒掛「提醒／詢問詐騙」才算；沒附連結的單獨公告照 11/12 不算；它不是強特徵（不影響刪踢）', () => {
  const names = score({}, SAMPLE).names;
  const content = { text: SAMPLE };
  assert.equal(dualScamFakeMoveNotify({ verdict: 'SCAM', review: 'SCAM', names }, content), true);
  assert.equal(dualScamFakeMoveNotify({ verdict: 'SCAM', review: 'OK', names }, content), false);
  assert.equal(dualScamFakeMoveNotify({ verdict: 'UNSURE', review: 'SCAM', names }, content), false);
  assert.equal(dualScamFakeMoveNotify({ verdict: 'SCAM', review: 'SCAM', names: [...names, '提醒／詢問詐騙'] }, content), false, '掛了提醒不算');
  assert.equal(dualScamFakeMoveNotify({ verdict: 'SCAM', review: 'SCAM', names: ['短網址', '網址'] }, content), false, '沒有搬家規則不算');
  const textOnly = score({}, SAMPLE_TEXT).names;
  assert.equal(dualScamFakeMoveNotify({ verdict: 'SCAM', review: 'SCAM', names: textOnly }, { text: SAMPLE_TEXT }), false, '沒附連結的單獨公告不算（11/12）');
  assert.equal(outboundGate({ verdict: 'SCAM', review: 'SCAM', names, score: 10 }, content).send, false, '出站閘本身照舊：沒有強特徵');
});

// ── 整合：真的跑 guard.mjs ─────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-quiet-move-20261207.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && x.messageId === id);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.quiet-move-20261207-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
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
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: (opts.history ?? []).filter((m) => m.channelId === f.chatId), hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage === true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cW', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
    const ADMINS = [{ id: 'pAdm', name: OWNER }];
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, model: opts.reviewModelName ?? 'muse-spark-test', baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      // cA＝踢人群（礦工群那種）；cW＝只警告的群（範例美食館群那種：只發通知，不刪不踢）。
      groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true } }, shortUrlLineOa: { kickChats: ['cA'] },
      unrecognizedLink: { enabled: true },
      notify: { enabled: true, chats: ['cA', 'cW'], admins: { cA: ADMINS, cW: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, deletePace: { minGapMs: 0 },
      ...opts.config,
      highRisk9: { curlFallback: false, ...(opts.config?.highRisk9 ?? {}) },
    };
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, ...(opts.env ?? {}), LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const c of ['cA', 'cW']) send(msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: OWNER, senderRole: 'admin', text: '歡迎新朋友' }));
    for (const message of opts.live ?? []) send(message);
    await flush();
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
// 線上那種：本帳號是共同管理員（才看得到刪踢權限）。
const SELF_ADMIN = ['cA', 'cW'].map((channelId) => ({ messageId: `hSelf-${channelId}`, channelId, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }));
const go = (live, opts = {}) => runGuard({ history: SELF_ADMIN, ...opts, live });
const sendsIn = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);
const fake = (chatId, id, text = SAMPLE, extra = {}) => msg(id, { channelId: chatId, senderId: `pFake${id}`, senderName: FAKE_NICK, text, ...extra });
const BOTH_OK = { answer: 'OK\n一般分享', reviewAnswer: 'OK\n一般分享' };
const BOTH_SCAM = { answer: 'SCAM\n假搬家', reviewAnswer: 'SCAM\n假搬家' };

test('範例美食館群（只警告）：線上那則（暱稱「範例美食館 管理员」、is.gd 被 Cloudflare 擋）→ 判冒充管理員、發警告；不刪不踢', async () => {
  const r = await go([fake('cW', 'w1')], { ...BOTH_SCAM, done: (s) => sendsIn(s, 'cW').length > 0 });
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes));
  assert.ok(hasLog(r, 'high-risk9-impersonation', 'w1'), '冒充管理員（9.9 分）');
  assert.ok(!hasLog(r, 'impersonation-invite-narrow-skip', 'w1'), '不再判「不是搬家文」整則放過');
  assert.equal(logOf(r, 'short-url-expanded', 'w1')?.result, 'challenge', '日誌寫明短網址被擋住，不是「一般連結」');
  const texts = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  assert.equal(sendsIn(r, 'cW').length, 1, '只發一則');
  assert.match(texts, /9\.9 分[^\n]*冒充管理員/, texts);
  assert.doesNotMatch(texts, /移出|已刪除/, '只警告的群不刪不踢，通知也不能這樣寫');
  assert.doesNotMatch(texts, /is\.gd/, '通知不重貼詐騙連結');
});

// 12/10（維護者「有9分詐騙直接踢出不再進行標註」）：9 分以上詐騙踢出後不公告（highRisk9.silentKick）；silentKick:false 的公告用語照舊測。
test('踢人群：同一則 → 冒充管理員 9.9 分，踢出＋刪文（不必等模型；12/10 起不公告）', async () => {
  const r = await go([fake('cA', 'k1')], { ...BOTH_OK, done: (s) => s.removes.length > 0 && hasLog(s, 'high-risk9-removed-silent', 'k1') });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.equal(r.removes[0].messageId, 'k1');
  assert.ok(hasLog(r, 'high-risk9-impersonation', 'k1'));
  assert.ok(hasLog(r, 'high-risk9-kick', 'k1'));
  assert.doesNotMatch(sendsIn(r, 'cA').map((f) => f.text).join('\n'), /移出/);
  const old = await go([fake('cA', 'k1b')], { ...BOTH_OK, config: { highRisk9: { silentKick: false } }, done: (s) => s.removes.length > 0 && sendsIn(s, 'cA').length > 0 });
  assert.match(sendsIn(old, 'cA').map((f) => f.text).join('\n'), /冒充管理員[^\n]*移出/);
});

test('踢人群：一般暱稱貼同一段＋短網址讀得到（展開是別的 LINE 群組邀請）→ 換群，踢出（12/10 起不公告；silentKick:false 時公告「這是詐騙（假群組）」）', async () => {
  const r = await go([msg('k2', { channelId: 'cA', senderId: 'pNew2', senderName: '路人新帳號', text: SAMPLE })], { ...BOTH_OK, env: { MOCK_ISGD: 'open' }, done: (s) => s.removes.length > 0 && hasLog(s, 'high-risk9-removed-silent', 'k2') });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  const flag = logOf(r, 'high-risk9-flag', 'k2');
  assert.ok(flag, JSON.stringify(r.logs.filter((x) => x.messageId === 'k2')));
  assert.deepEqual(flag.categories, [CAT_MOVE]);
  assert.equal(sendsIn(r, 'cA').length, 0, JSON.stringify(sendsIn(r, 'cA')));
  const old = await go([msg('k2b', { channelId: 'cA', senderId: 'pNew2', senderName: '路人新帳號', text: SAMPLE })], { ...BOTH_OK, env: { MOCK_ISGD: 'open' }, config: { highRisk9: { silentKick: false } }, done: (s) => s.removes.length > 0 && sendsIn(s, 'cA').length > 0 });
  const texts = sendsIn(old, 'cA').map((f) => f.text).join('\n');
  assert.match(texts, /這是詐騙（假群組）/);
  assert.doesNotMatch(texts, /is\.gd|line\.me/);
});

const plain = (chatId, id, text = SAMPLE) => msg(id, { channelId: chatId, senderId: `pNew${id}`, senderName: '路人新帳號', text });

test('只警告的群：一般暱稱貼同一段＋短網址展開是群邀請 → 換群，發「這是詐騙（假群組）」警告，不刪不踢', async () => {
  const r = await go([plain('cW', 'w3')], { ...BOTH_OK, env: { MOCK_ISGD: 'open' }, done: (s) => sendsIn(s, 'cW').length > 0 });
  assert.equal(r.removes.length + r.deletes.length, 0, JSON.stringify([r.removes, r.deletes]));
  assert.deepEqual(logOf(r, 'high-risk9-flag', 'w3')?.categories, [CAT_MOVE]);
  const texts = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  assert.equal(sendsIn(r, 'cW').length, 1, '只發一則');
  assert.match(texts, /這是詐騙（假群組）/, texts);
  assert.doesNotMatch(texts, /移出|已刪除|is\.gd|line\.me/, texts);
});

test('一般暱稱貼同一段、短網址被擋住（主機上最可能的情況）：兩個不同的 AI 都判詐騙 → 踢人群刪文並寫理由（看不到是不是群邀請，不踢）；只警告的群直接講「這是詐騙」，不刪不踢', async () => {
  const r = await go([plain('cW', 'p1'), plain('cA', 'p2')], { ...BOTH_SCAM, done: (s) => sendsIn(s, 'cW').length > 0 && sendsIn(s, 'cA').length > 0 && s.deletes.length > 0 });
  assert.ok(hasLog(r, 'unrecognized-review-move-text', 'p1') && hasLog(r, 'unrecognized-review-move-text', 'p2'), '文字本身是搬家文：不因連結讀不到就當場結束');
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.deepEqual(r.deletes.map((f) => f.messageId), ['p2'], '只刪踢人群那則');
  assert.match(sendsIn(r, 'cA').map((f) => f.text).join('\n'), /這是詐騙[^\n]*已刪除[^\n]*假群組/);
  const w = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  assert.equal(sendsIn(r, 'cW').length, 1, '只發一則（結尾不再補「請人工看」）');
  assert.match(w, /「路人新帳號」的訊息，這是詐騙[^\n]*假群組公告/, w);
  assert.doesNotMatch(w, /請人工看|已刪除|移出|is\.gd/, w);
  assert.ok(hasLog(r, 'fake-move-dual-scam-notice', 'p1'));
});

test('對照：兩層其實是同一個模型（不算兩個意見）→ 只警告的群照舊「短網址被擋住，請人工看」，不講是詐騙', async () => {
  const r = await go([plain('cW', 'p4')], { ...BOTH_SCAM, reviewModelName: 'fake', done: (s) => sendsIn(s, 'cW').length > 0 });
  const w = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  assert.match(w, /短網址被擋住[^\n]*請人工看/, w);
  assert.doesNotMatch(w, /這是詐騙/, w);
  assert.ok(!hasLog(r, 'fake-move-dual-scam-notice', 'p4'));
});

test('對照（outboundGate.fakeMoveDualScam:false，舊行為）：只警告的群只發「短網址被擋住，請人工看」', async () => {
  const r = await go([plain('cW', 'p5')], { ...BOTH_SCAM, config: { outboundGate: { fakeMoveDualScam: false } }, done: (s) => sendsIn(s, 'cW').length > 0 });
  const w = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  assert.match(w, /短網址被擋住[^\n]*請人工看/, w);
  assert.doesNotMatch(w, /這是詐騙/, w);
});

test('對照（unrecognizedReview.moveTextFirst:false，舊行為）：同一則在踢人群只回「短網址被擋住，請人工看」，沒刪', async () => {
  const r = await go([plain('cA', 'p3')], { ...BOTH_SCAM, config: { highRisk9: { unrecognizedReview: { moveTextFirst: false } } }, done: (s) => sendsIn(s, 'cA').length > 0 });
  assert.equal(r.deletes.length + r.removes.length, 0, JSON.stringify([r.deletes, r.removes]));
  assert.ok(!hasLog(r, 'unrecognized-review-move-text', 'p3'));
  assert.match(sendsIn(r, 'cA').map((f) => f.text).join('\n'), /短網址被擋住[^\n]*請人工看/);
});

test('對照（quietMove:false）：文字認不出來，但短網址被擋住不再當一般連結 → 至少請管理員人工看，不會再整則放過', async () => {
  const r = await go([fake('cW', 'w2')], { ...BOTH_SCAM, config: { highRisk9: { quietMove: false } }, done: (s) => sendsIn(s, 'cW').length > 0 });
  assert.equal(r.removes.length, 0);
  assert.equal(r.deletes.length, 0);
  assert.ok(!hasLog(r, 'high-risk9-impersonation', 'w2'), '關掉時文字不算搬家文，不判冒充管理員');
  assert.ok(!hasLog(r, 'impersonation-invite-narrow-skip', 'w2'), '線上那次就是停在這裡、什麼都沒發');
  assert.equal(logOf(r, 'short-url-expanded', 'w2')?.result, 'challenge');
  assert.match(sendsIn(r, 'cW').map((f) => f.text).join('\n'), /短網址被擋住[^\n]*請人工看/);
});

test('真的在提醒大家（引用這段、寫「這是詐騙，不要加入」）→ 不踢、不刪、不判 9 分以上', async () => {
  const r = await go([msg('n1', { channelId: 'cA', senderId: 'pHelper', senderName: '熱心成員', text: WARNING })], { ...BOTH_OK, done: (s) => hasLog(s, 'none', 'n1') || r0(s, 'n1') });
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes));
  assert.ok(!hasLog(r, 'high-risk9-flag', 'n1'));
  assert.ok(!hasLog(r, 'high-risk9-impersonation', 'n1'));
});
// 有任何一筆跟這則有關的處置紀錄就算處理完（提醒文可能只記錄、不發訊息）。
function r0(s, id) { return s.logs.some((x) => x.messageId === id && /^(none|flag|notice|plain|warning|scan|unrecognized|link)/.test(String(x.action))); }

test('一般聊天（店面搬家、新地方開幕）在踢人群：不判搬家文、不踢不刪', async () => {
  const r = await go([msg('o1', { channelId: 'cA', senderId: 'pShop', senderName: '老闆娘', text: ORDINARY[7] }), msg('o2', { channelId: 'cA', senderId: 'pShop2', senderName: '店長', text: ORDINARY[6] })], BOTH_OK);
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes));
  assert.ok(!r.logs.some((x) => ['o1', 'o2'].includes(x.messageId) && /high-risk9-(flag|impersonation)/.test(x.action)));
});
