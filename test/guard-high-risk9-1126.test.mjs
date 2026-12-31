// 維護者 11/26 13:44／13:48／13:49：超高詐騙評分（冒充管理員 9.9、七類＋假旅行團／假超商、網址一律展開、分享社群限高活躍成員、無法辨識 @管理員人工審核）整合測試。
// 全假資料（假 ID、假網域 .example.test、假暱稱）、loopback 假 LINE／LLM、mock 展開，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
// 12/14（維護者「同一人…只需進行一次提醒」「只需要發布一次踢人回應」「最好是連詐騙的id 也使用@標注」）：同一人只發一次（notify.personOnceMinutes）、
// @ 發文帳號（notify.mentionSender）、踢人前不發「處理中」（notify.kickPreview）、同一人有詐騙紀錄或第二次貼邀請就不放行（highRisk9.senderSignalMinutes）預設開。
// 這支舊測試照 12/10 的慣例固定舊設定，繼續測原本的流程；新行為見 guard-sender-signal-20261214、guard-person-notice-unit-20261214。
const legacyNotice1214 = (c) => ({ ...c, notify: { personOnceMinutes: 0, mentionSender: false, kickPreview: true, ...(c?.notify ?? {}) }, highRisk9: { senderSignalMinutes: 0, ...(c?.highRisk9 ?? {}) } });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-high-risk9-1126.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const noKick = (r) => assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
const noActions = (r) => { assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 0, JSON.stringify(r.sends)); };
const chatSends = (r) => r.sends.filter((f) => f.chatId === 'cA');
const chatSendsOf = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.high-risk9-1126-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [], timers = new Set();
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      // 12/4：一般網頁內文命中類別時守衛會把「網頁內容摘要」交兩個模型確認（hr9PageModelCheck）；pageAnswer／pageReviewAnswer 只管這種提問。
      const page = body.includes('網頁內容摘要');
      res.end(JSON.stringify({ choices: [{ message: { content: review ? ((page && opts.pageReviewAnswer) || (opts.reviewAnswer ?? 'SCAM\n測試覆核')) : ((page && opts.pageAnswer) || (opts.answer ?? 'OK\n測試正常')) } }] }));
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
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage === true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cBarrier', ...(opts.extraChannels ?? [])].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, ...(opts.reviewModelName ? { model: opts.reviewModelName } : {}), baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    // 反詐 11/14：刪除節流（預設 3 秒）只在 guard-delete-pace-1114 測；既有 e2e 時序不受影響。
    config.deletePace ??= { minGapMs: 0 };
  config.highRisk9 = { impersonationNarrowScope: false, silentKick: false, purgeSender: false, ...(config.highRisk9 ?? {}) }; // 12/10 起 9 分詐騙踢後不公告、刪光該人訊息（silentKick／purgeSender 預設開）；本檔驗舊行為，關掉。 // 12:07 收窄版預設開；本檔驗的是 9e3b292 舊冒名規則，所以測試設定關掉收窄（新規則見 guard-impinvite-5cat-1127.test.mjs）
    const cfgText = JSON.stringify(legacyNotice1214(config)); const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, cfgText);
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    await flush();
    if (opts.done) await until(opts.done, '非同步處理');
    await until(() => !active && !timers.size && Date.now() - lastActivity >= 120, '通知回讀');
    return { ...snapshot(), output, configBefore: cfgText, configAfter: readFileSync(cfgPath, 'utf8') };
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


// ── 假資料 ──
// cA＝踢人群（groupPolicies kickMode=kick）；cB＝只通知群（全域 notify，且本帳號沒刪除權限 noDeleteChats）；cM＝mention 關閉（也沒刪除權限）；
// cW＝warnOnly；cL＝learnOnly；cX＝kickScope.excludeChats。
const EXTRA = ['cW', 'cL', 'cX', 'cM'];
const TAO = { senderId: 'pTaoReal', senderName: 'Tao', senderRole: 'admin', senderPictureId: 'avatar-p-FakeTaoPic1126' };
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const cfg = (extra = {}) => ({
  shortUrlLineOa: { kickChats: ['cA'] },
  protectedNames: ['Tao'],
  protectedIds: [{ name: 'Tao', ids: ['pTaoReal'] }],
  groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true }, cL: { learnOnly: true }, cM: { mention: false } },
  kickScope: { excludeChats: ['cX'] },
  questionRedact: { noDeleteChats: ['cB', 'cM'] },
  unrecognizedLink: { enabled: true },
  notify: { enabled: true, chats: ['cA', 'cB', 'cW', 'cL', 'cX', 'cM'], admins: { cA: ADMINS, cB: ADMINS, cW: ADMINS, cM: ADMINS, cX: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
});
// 活躍度檔（守衛既有的 followup-kick-activity.json 格式）：pActive 60 則、pSemi 12 則、其他人沒有紀錄。
const today = new Date(Date.now() + 8 * HOUR_MS()).toISOString().slice(0, 10);
function HOUR_MS() { return 3_600_000; }
const activity = (users) => (dir, config) => {
  const out = { version: 1, users: {} };
  for (const [chat, sender, total] of users) out.users[`${chat}\n${sender}`] = { total, days: { [today]: Math.min(total, 5) } };
  writeFileSync(join(config.logDir, 'followup-kick-activity.json'), JSON.stringify(out));
};
const ACT = activity([['cA', 'pActive', 60], ['cB', 'pActive', 60], ['cA', 'pSemi', 12]]);
// 真管理員先在各群講過話（伺服器只允許 @ 最近發過言的人）。
const ADMIN_MSGS = ['cA', 'cB', 'cM', 'cW'].map((c) => msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
const go = (live, opts = {}) => runGuard({ extraChannels: EXTRA, setup: ACT, ...opts, config: cfg(opts.config ?? {}), live: [...ADMIN_MSGS, ...live] });
const idx = (r, pred) => r.frames.findIndex(pred);
const sendsWith = (r, chatId, s) => r.sends.filter((f) => f.chatId === chatId && String(f.text).includes(s));
/** 踢人群處置順序：踢（不連帶刪）→ 回報管理員（9.9＋類別）→ 刪這則；之後沒有其他留言。 */
// LINE 群組禁字（notice.mjs DEFAULT_BLOCKED_WORDS）：通知裡「換群」一律換成「假群組」，否則別人看不到。
const shown = (category) => (category === '換群' ? '假群組' : category);
function assertKickOrder(r, id, category) {
  const kick = idx(r, (f) => f.type === 'member:remove' && f.messageId === id);
  assert.ok(kick >= 0, `沒有踢人 ${id}\n${JSON.stringify(r.logs.filter((x) => x.messageId === id).map((x) => x.action))}`);
  assert.equal(r.frames[kick].deleteMessage, false, '踢人時不能連帶刪（要先回報再刪）');
  assert.equal(r.frames[kick].highRisk9Kick, undefined, '本機旗標不能送到 LINE 服務');
  const note = idx(r, (f) => f.type === 'message:send' && f.chatId === 'cA' && String(f.text).includes(shown(category)) && /已將發訊者移出群組/.test(f.text) && (/這是詐騙/.test(f.text) || /AI 辨識為 9\.9 分詐騙/.test(f.text)));
  assert.ok(note > kick, `回報要在踢人之後\n${JSON.stringify(r.sends)}`);
  assert.ok(String(r.frames[note].text).includes('已將發訊者移出群組'));
  // 12/2 維護者 16:21「沒權限的群才 @管理員」：踢人成功＝本帳號在這群能踢，9.9 回報不再 @（原 noticeAdminsAlways 一律 @）。
  assert.ok(!String(r.frames[note].text).includes('@管理大大'), r.frames[note].text);
  assert.equal((r.frames[note].mentions ?? []).length, 0, JSON.stringify(r.frames[note]));
  assert.ok(String(r.frames[note].text).endsWith('（AI代理）'));
  const del = idx(r, (f) => f.type === 'message:delete' && f.messageId === id);
  assert.ok(del > note, '刪連結要在回報之後');
  assert.equal(r.frames[del].highRisk9, undefined, '本機旗標不能送到 LINE 服務');
  const after = r.frames.slice(del + 1).filter((f) => f.type === 'message:send' && f.chatId === 'cA');
  assert.equal(after.length, 0, `刪後不能再貼說明：${JSON.stringify(after)}`);
  assert.equal(r.sends.filter((f) => f.chatId === 'cA').length, 1, `踢人群只發一則回報：${JSON.stringify(r.sends)}`);
}
const noKickNoDelete = (r) => { assert.equal(r.removes.length, 0, JSON.stringify(r.removes)); assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes)); };
const no99 = (r) => assert.equal(r.sends.filter((f) => /9\.9|人工審核/.test(f.text)).length, 0, JSON.stringify(r.sends));

// ── 1. 冒充管理員（Tao）──
test('冒充 Tao：零寬字元同名（無連結）→ 9.9 分、踢→回報→刪', async () => {
  const r = await go([msg('h1', { senderId: 'pFakeTao1', senderName: 'Ta\u200bo', text: '大家好，今天有新消息' })], { done: (s) => s.deletes.some((f) => f.messageId === 'h1') });
  assertKickOrder(r, 'h1', '冒充管理員');
  assert.ok(hasLog(r, 'high-risk9-impersonation', 'h1'));
});
test('冒充 Tao：全形字同名 → 9.9 分踢人', async () => {
  const r = await go([msg('h2', { senderId: 'pFakeTao2', senderName: 'Ｔａｏ', text: '早安' })], { done: (s) => s.deletes.some((f) => f.messageId === 'h2') });
  assertKickOrder(r, 'h2', '冒充管理員');
});
test('冒充 Tao：同頭像同名＋發連結 → 9.9 分踢人', async () => {
  const r = await go([
    msg('h3a', { ...TAO, text: '歡迎大家' }),
    msg('h3', { senderId: 'pFakeTao3', senderName: 'Tao', senderPictureId: TAO.senderPictureId, text: '資料在這 https://news.example.test/n' }),
  ], { done: (s) => s.deletes.some((f) => f.messageId === 'h3') });
  assertKickOrder(r, 'h3', '冒充管理員');
});
test('冒充：一般暱稱在文字自稱管理員公告＋群邀 → 9.9 分踢人', async () => {
  const r = await go([msg('h4', { senderId: 'pFakeAdm4', senderName: '小明', text: '我是本群管理員，公告：請大家點這裡加入 https://line.me/ti/g2/FkClaim1126' })], { done: (s) => s.deletes.some((f) => f.messageId === 'h4') });
  assertKickOrder(r, 'h4', '冒充管理員');
});
test('真 Tao 本人（ID 相同）貼連結、群邀 → 完全不處理', async () => {
  const r = await go([msg('h5', { ...TAO, text: '新群在這 大家請加入 https://line.me/ti/g2/FkTaoReal1126' })]);
  noKickNoDelete(r); no99(r);
  assert.ok(!hasLog(r, 'high-risk9-impersonation', 'h5'));
});
test('真 Tao 換新 ID 但暱稱一字不差、沒有連結 → 不踢（只記錄暫緩）', async () => {
  const r = await go([msg('h6', { senderId: 'pTaoNewId', senderName: 'Tao', text: '大家早安' })]);
  noKickNoDelete(r); no99(r);
  assert.ok(hasLog(r, 'high-risk9-impersonation-hold', 'h6'));
});
test('冒充 Tao 在只通知群（無刪除權限）→ 不刪不踢，只發 9.9 分＋冒充管理員＋@管理員', async () => {
  const r = await go([msg('h7', { channelId: 'cB', senderId: 'pFakeTao7', senderName: 'Ta\u200bo', text: '大家好' })], { done: (s) => sendsWith(s, 'cB', '9.9').length > 0 });
  noKickNoDelete(r);
  const s = sendsWith(r, 'cB', '9.9');
  assert.equal(s.length, 1, JSON.stringify(r.sends));
  assert.ok(s[0].text.includes('冒充管理員') && s[0].text.includes('AI 辨識為 9 分以上詐騙') && s[0].text.includes('@管理大大'));
  assert.ok(!s[0].text.includes('Ha'), '不點名');
});

// ── 2. 各類別（展開後判定，mock）──
// 12/4：股票推薦群／假精品／色情／高獲利老師的落地頁是一般網頁（頁面裡沒有 LINE 群組邀請），內文關鍵字要兩個不同模型都判 SCAM 才算確認；
// 這裡讓兩個模型都看出是詐騙頁（第一層 fake、覆核 muse-spark-test，不同家族）。模型放行／意見不一見 guard-page-check-captcha-20261204.test.mjs。
// 12/4 第三輪：踢人群裡只靠文字關鍵字成立的類別（假名人 LINE@、推老師帳號、高獲利老師…，沒有別群邀請）也要兩個不同模型都判 SCAM 才踢；
// 股票推薦群照 11/26 09:09 不等模型。TEXT_SCAM＝第一層也看出這則是詐騙。
const TEXT_SCAM = { answer: 'SCAM' + String.fromCharCode(10) + '測試：訊息是詐騙引流', reviewModelName: 'muse-spark-test' };
const PAGE_SCAM = { pageAnswer: 'SCAM\n測試：頁面是詐騙引流', reviewModelName: 'muse-spark-test' };
const CASES = [
  ['換群', 'c1', '本群搬家，大家移到這裡 https://url.kr/HrMv1'],
  ['新群', 'c2', '群已滿，大家請加備用群 https://url.kr/HrNw1'],
  ['股票推薦群', 'c3', '好東西分享 https://url.kr/HrSk1'],
  ['假精品', 'c4', '好物推薦 https://lux.example.test/p'],
  ['色情', 'c5', '你懂的 https://porn.example.test/v'],
  ['高獲利老師', 'c6', '推薦一下 https://teach.example.test/c'],
  ['假名人 LINE@ 帳號', 'c7', '我是黃仁勳，加入官方LINE https://lin.ee/FkCeleb1126 領取'],
  ['假旅行團社群', 'c8', '旅行社官方福利群 優惠機票限時 https://url.kr/HrTr1'],
  ['假便利商店社群', 'c9', '7-11 會員贈點群 免費領點數 https://url.kr/HrSt1'],
];
for (const [category, id, text] of CASES) {
  test(`類別「${category}」（踢人群）→ 踢→回報→刪`, async () => {
    const r = await go([msg(id, { senderId: `pScam${id}`, senderName: `路人${id}`, text })], { ...PAGE_SCAM, ...TEXT_SCAM, done: (s) => s.deletes.some((f) => f.messageId === id) });
    assertKickOrder(r, id, category);
  });
}
test('類別「換群」在只通知群 → 只通知（9.9＋類別＋@管理員），不刪不踢', async () => {
  const r = await go([msg('n1', { channelId: 'cB', senderId: 'pScamN1', senderName: '路人N1', text: '本群搬家，大家移到這裡 https://url.kr/HrMv1' })], { done: (s) => sendsWith(s, 'cB', '這是詐騙').length > 0 });
  noKickNoDelete(r);
  const s = sendsWith(r, 'cB', '這是詐騙');
  assert.equal(s.length, 1); assert.ok(s[0].text.includes('這是詐騙（假群組）') && !s[0].text.includes('換群') && s[0].text.includes('@管理大大'));
  assert.doesNotMatch(s[0].text, /AI 辨識為/); assert.ok(s[0].mentions?.some((m) => m.userId === 'pAdm'), JSON.stringify(s[0]));
  assert.ok(!/https?:|url\.kr/.test(s[0].text), '不帶連結');
});
test('mention 關閉的群：9.9 分通知照發但不 @', async () => {
  const r = await go([msg('n2', { channelId: 'cM', senderId: 'pScamN2', senderName: '路人N2', text: '本群搬家，大家移到這裡 https://url.kr/HrMv1' })], { done: (s) => s.sends.some((f) => f.chatId === 'cM' && /這是詐騙/.test(f.text ?? '')) });
  const s = r.sends.filter((f) => f.chatId === 'cM' && /這是詐騙/.test(f.text));
  assert.equal(s.length, 1); assert.match(s[0].text, /這是詐騙（假群組）/); assert.ok(!s[0].text.includes('@')); assert.equal((s[0].mentions ?? []).length, 0);
});
test('excludeChats／learnOnly 群：超高分照舊靜默', async () => {
  const r = await go([
    msg('n3', { channelId: 'cX', senderId: 'pScamN3', senderName: '路人N3', text: '本群搬家，大家移到這裡 https://url.kr/HrMv1' }),
    msg('n4', { channelId: 'cL', senderId: 'pScamN4', senderName: '路人N4', text: '本群搬家，大家移到這裡 https://url.kr/HrMv1' }),
  ]);
  assert.equal(r.frames.filter((f) => ['cX', 'cL'].includes(f.chatId) && ['member:remove', 'message:delete', 'message:send'].includes(f.type)).length, 0);
});
test('warnOnly（範例）：超高分只通知、不刪不踢', async () => {
  const r = await go([msg('n5', { channelId: 'cW', senderId: 'pScamN5', senderName: '路人N5', text: '本群搬家，大家移到這裡 https://url.kr/HrMv1' })], { done: (s) => s.sends.some((f) => f.chatId === 'cW') });
  assert.equal(r.frames.filter((f) => f.chatId === 'cW' && ['member:remove', 'message:delete'].includes(f.type)).length, 0);
  assert.equal(r.sends.filter((f) => f.chatId === 'cW' && /這是詐騙/.test(f.text)).length, 1);
});
test('highRisk9.enabled=false：整條關閉（類別不再踢）', async () => {
  const r = await go([msg('n6', { senderId: 'pScamN6', senderName: '路人N6', text: '你懂的 https://porn.example.test/v' })], { config: { highRisk9: { enabled: false } } });
  assert.equal(r.removes.length, 0);
  assert.ok(!r.logs.some((x) => String(x.action).startsWith('high-risk9')));
});

// ── 3. 分享其他社群／老師（只限高活躍成員＋真 AI／行業社群）──
const AI_SHARE = '推薦大家加入 Claude Code 開發者交流社群 https://line.me/ti/g2/FkAiGood1126';
test('高活躍成員分享真 AI 社群 → 放行（不刪不踢不發話）', async () => {
  const r = await go([msg('s1', { senderId: 'pActive', senderName: '老成員', text: AI_SHARE })]);
  noKickNoDelete(r);
  assert.equal(r.sends.filter((f) => f.chatId === 'cA').length, 0, JSON.stringify(r.sends));
  assert.ok(hasLog(r, 'high-risk9-share-allowed', 's1'));
});
test('新成員分享同樣的 AI 社群連結 → 照詐騙處理（踢→回報→刪）', async () => {
  const r = await go([msg('s2', { senderId: 'pNewbie', senderName: '新朋友', text: AI_SHARE })], { done: (s) => s.deletes.some((f) => f.messageId === 's2') });
  assertKickOrder(r, 's2', '拉人到非白名單群組');
});
test('發言量中等（≥10 則、未達高活躍）分享像 AI 社群 → 不踢，@管理員人工審核', async () => {
  const r = await go([msg('s3', { senderId: 'pSemi', senderName: '半熟', text: AI_SHARE })], { done: (s) => sendsWith(s, 'cA', '人工審核').length > 0 });
  noKickNoDelete(r);
  assert.equal(sendsWith(r, 'cA', '人工審核').length, 1);
});
test('高活躍成員分享假旅行團社群 → 仍照詐騙處理', async () => {
  const r = await go([msg('s4', { senderId: 'pActive', senderName: '老成員', text: '旅行社官方福利群 優惠機票限時 https://line.me/ti/g2/FkTravel1126b' })], { done: (s) => s.deletes.some((f) => f.messageId === 's4') });
  assertKickOrder(r, 's4', '假旅行團社群');
});
test('高活躍成員分享認不出的社群 → 不刪不踢，@管理員人工審核', async () => {
  const r = await go([msg('s5', { senderId: 'pActive', senderName: '老成員', text: '這個群不錯 https://line.me/ti/g2/FkUnknown1126' })], { done: (s) => sendsWith(s, 'cA', '人工審核').length > 0 });
  noKickNoDelete(r);
  const s = sendsWith(r, 'cA', '人工審核')[0];
  assert.ok(s.text.includes('@管理大大') && !s.text.includes('line.me') && !s.text.includes('老成員'));
});
test('新成員分享老師官方帳號 → 照詐騙處理', async () => {
  const r = await go([msg('s6', { senderId: 'pNewbie2', senderName: '新朋友2', text: '推薦陳老師的官方帳號 https://lin.ee/FkTeacher1126' })], { ...TEXT_SCAM, done: (s) => s.deletes.some((f) => f.messageId === 's6') });
  assertKickOrder(r, 's6', '推不明的老師或帳號');
});

// ── 4. 無法辨識 → @管理員人工審核（不刪不踢）──
// 12/7（arena.ai）：一般網站（不是短網址）被 Cloudflare 擋住，改寫「這個連結要先過人機驗證」；原本一律寫「短網址被擋住」。短網址的用語見 guard-arena-whitelist-20261207。
test('Cloudflare 挑戰頁（踢人群、只通知群都一樣）→ 不刪，一般網站寫「這個連結要先過人機驗證…請人工看」', async () => {
  const r = await go([
    msg('u1', { senderId: 'pU1', senderName: '路人U1', text: '看看 https://cf.example.test/x' }),
    msg('u2', { channelId: 'cB', senderId: 'pU2', senderName: '路人U2', text: '看看 https://cf.example.test/y' }),
  ], { done: (s) => sendsWith(s, 'cA', '請人工看').length && sendsWith(s, 'cB', '請人工看').length });
  noKickNoDelete(r);
  for (const c of ['cA', 'cB']) {
    const s = sendsWith(r, c, '請人工看');
    assert.equal(s.length, 1, JSON.stringify(r.sends));
    assert.ok(s[0].text.includes('這個連結要先過人機驗證，守衛看不到內容，請人工看') && s[0].text.includes('@管理大大') && !s[0].text.includes('cf.example') && !s[0].text.includes('路人'), s[0].text);
    assert.ok(!s[0].text.includes('短網址'), '不是短網址，不寫「短網址被擋住」');
    assert.ok(!s[0].text.includes('AI 無法辨識'));
  }
  assert.ok(!r.sends.some((f) => /已先刪除/.test(f.text)), '舊的「已先刪除」留言不再發');
});
test('短網址展開失敗 → @管理員人工審核；同一人 30 分鐘內第二則不重複發', async () => {
  const r = await go([
    msg('u3', { senderId: 'pU3', senderName: '路人U3', text: '這裡 https://url.kr/HrFail' }),
    msg('u4', { senderId: 'pU3', senderName: '路人U3', text: '再一次 https://url.kr/HrFail' }),
  ], { done: (s) => hasLog(s, 'notify-once-suppressed', 'u4') || hasLog(s, 'notify-skipped', 'u4') });
  noKickNoDelete(r);
  assert.equal(sendsWith(r, 'cA', '人工審核').length, 1, JSON.stringify(r.sends));
});
test('highRisk9.unrecognizedReview.enabled=false：Cloudflare 挑戰頁回到舊行為（刪文；不發人工審核）', async () => {
  const r = await go([msg('u5', { senderId: 'pU5', senderName: '路人U5', text: '看看 https://cf.example.test/z' })], { config: { highRisk9: { unrecognizedReview: { enabled: false } } }, done: (s) => s.deletes.some((f) => f.messageId === 'u5') });
  assert.equal(r.removes.length, 0);
  assert.ok(r.deletes.some((f) => f.messageId === 'u5'));
  assert.equal(sendsWith(r, 'cA', '人工審核').length, 0);
});
// 審查者 11/26 裁定（維護者 13:49「一律」）：任何連結展開失敗都算無法辨識 → 不刪不踢，handle() 結尾發一次人工審核 @管理員。
test('一般網址展開失敗（連不上）→ 踢人群、只通知群都 @管理員人工審核一次，不刪不踢', async () => {
  const r = await go([
    msg('x1', { senderId: 'pX1', senderName: '路人X1', text: '看看這個 https://down.example.test/a' }),
    msg('x2', { channelId: 'cB', senderId: 'pX2', senderName: '路人X2', text: '看看這個 https://down.example.test/b' }),
  ], { done: (s) => sendsWith(s, 'cA', '人工審核').length && sendsWith(s, 'cB', '人工審核').length });
  noKickNoDelete(r);
  for (const c of ['cA', 'cB']) {
    const s = sendsWith(r, c, '人工審核');
    assert.equal(s.length, 1, JSON.stringify(r.sends));
    assert.ok(s[0].text.includes('AI 無法辨識') && s[0].text.includes('@管理大大') && !s[0].text.includes('down.example'));
  }
  assert.ok(hasLog(r, 'unrecognized-review-deferred', 'x1') && hasLog(r, 'unrecognized-review', 'x1'));
});
test('一般網址回 404 → 人工審核一次；同一人 30 分鐘內第二則不重複發', async () => {
  const r = await go([
    msg('x3', { senderId: 'pX3', senderName: '路人X3', text: '這篇 https://gone.example.test/p' }),
    msg('x4', { senderId: 'pX3', senderName: '路人X3', text: '再貼 https://gone.example.test/q' }),
  ], { done: (s) => sendsWith(s, 'cA', '人工審核').length && (hasLog(s, 'notify-once-suppressed', 'x4') || hasLog(s, 'notify-skipped', 'x4') || hasLog(s, 'unrecognized-review-skipped', 'x4')) });
  noKickNoDelete(r);
  assert.equal(sendsWith(r, 'cA', '人工審核').length, 1, JSON.stringify(r.sends));
});
test('onExpandFail=short-only：一般網址展開失敗回到提案行為（不發人工審核）', async () => {
  const r = await go([msg('x5', { senderId: 'pX5', senderName: '路人X5', text: '看看這個 https://down.example.test/c' })], { config: { highRisk9: { unrecognizedReview: { onExpandFail: 'short-only' } } } });
  noKickNoDelete(r);
  assert.equal(sendsWith(r, 'cA', '人工審核').length, 0, JSON.stringify(r.sends));
  assert.ok(!hasLog(r, 'unrecognized-review-deferred', 'x5'));
});
test('一般網址展開失敗＋文字已是超高分類別（股票推薦群）→ 照 9 分踢，不改成人工審核', async () => {
  const r = await go([msg('x6', { senderId: 'pX6', senderName: '路人X6', text: '老師每日飆股推薦，加入官方LINE @fk88stock 免費領取 https://down.example.test/s' })], { done: (s) => s.deletes.some((f) => f.messageId === 'x6') });
  assert.ok(r.removes.some((f) => f.messageId === 'x6'), JSON.stringify(r.logs.filter((x) => x.messageId === 'x6').map((x) => x.action)));
  assert.equal(sendsWith(r, 'cA', '人工審核').length, 0, JSON.stringify(r.sends));
});
test('一般網址展開失敗＋既有流程只有被擋下的評分（outbound-gated）→ 仍只發一則人工審核，不刪不踢', async () => {
  const r = await go([msg('x7', { channelId: 'cB', senderId: 'pX7', senderName: '路人X7', text: '保證獲利 穩賺 私訊我 https://down.example.test/m' })], { answer: 'SCAM\n測試詐騙', reviewAnswer: 'SCAM\n測試詐騙', done: (s) => hasLog(s, 'unrecognized-review', 'x7') });
  noKickNoDelete(r);
  assert.equal(chatSendsOf(r, 'cB').length, 1, JSON.stringify(r.sends));
  assert.equal(sendsWith(r, 'cB', '人工審核').length, 1, JSON.stringify(r.sends));
});
test('一般網址展開失敗＋同一人剛因 9 分被踢 → 不再發人工審核', async () => {
  const r = await go([
    msg('x8', { senderId: 'pX8', senderName: '路人X8', text: '老師每日飆股推薦，加入官方LINE @fk99stock 免費領取' }),
    msg('x9', { senderId: 'pX8', senderName: '路人X8', text: '看看這個 https://down.example.test/k' }),
  ], { done: (s) => s.deletes.some((f) => f.messageId === 'x8') && s.logs.some((x) => x.messageId === 'x9') });
  assert.ok(r.removes.some((f) => f.messageId === 'x8'));
  assert.equal(sendsWith(r, 'cA', '人工審核').length, 0, JSON.stringify(r.sends));
});
test('展開成功的一般網頁（短網址→新聞）→ 不算無法辨識、不判 9 分', async () => {
  const r = await go([msg('u6', { senderId: 'pU6', senderName: '路人U6', text: '新聞 https://url.kr/HrNs1' })]);
  assert.equal(r.removes.length, 0); no99(r);
});

// ── 5. 一般聊天不誤判 ──
const NORMAL = [
  ['g1', '今天台積電漲停，大家怎麼看後市？'],
  ['g2', '我在百貨公司買了 LV 包，專櫃正品，很開心'],
  ['g3', '團購牛軋糖，要的+1，週五面交'],
  ['g4', '星巴克官方帳號有買一送一 https://lin.ee/FkStarbuck1126'],
  ['g5', '提醒大家，有人說「本群搬家 https://line.me/ti/g2/FkWarn1126」這是詐騙，不要點'],
  ['g6', '老師今天上課講的 Python 範例很實用'],
];
for (const [id, text] of NORMAL) {
  test(`一般聊天不誤判：${text.slice(0, 16)}`, async () => {
    const r = await go([msg(id, { senderId: `pNorm${id}`, senderName: `會員${id}`, text })]);
    assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
    assert.ok(!r.logs.some((x) => x.messageId === id && /^high-risk9-(flag|impersonation|kick)$/.test(x.action)), JSON.stringify(r.logs.filter((x) => x.messageId === id)));
    no99(r);
  });
}

// ── 6. 維護者 11/26 13:52 截圖「100%詐騙」原文（網域在線上 scamDomains；另一版換成陌生亂碼網域、展開失敗）──
const T1352 = (domain) => `🚨【明早開盤前點火！雙熱門題材隱藏黑馬】🚨 主力底部吸籌完畢，明天正式啟動主升段！結合當前最強「低軌衛星 ＋ 3D 先進封裝」雙重爆發題材，錯過這波再等一年！🔥 💰 資金門檻：僅需 30,000 新台幣 🎯 波段潛力：目標直衝 130 萬（逾 40 倍驚人爆發力！）📈 股價區間：現價 35 元附近 ➔ 終極目標 681 元！買在起漲最底部，明早開盤前老師親自公布內部代碼，晚一步跳空鎖死就追不到！🎁 限時免費領取（完全免費）想跟上這波翻倍行情的股友，立刻點擊連結或加賴私訊【168】邀你進群參考👇 📲 加賴 ID：@281rwrcv 🔗 點擊直連：${domain}/UHDdgW`;
const NICK1352 = '用詐騙集團的年終換大家吃宵夜';
for (const [label, domain, extra] of [['已知詐騙網域', 'hjgjhhf.com', { scamDomains: ['hjgjhhf.com'] }], ['陌生亂碼網域、展開失敗', 'qzkxvbnw.example.test', {}]]) {
  test(`13:52 原文（${label}）踢人群 → ≥9 踢→回報→刪，不落到人工審核`, async () => {
    const r = await go([msg('k1', { senderId: 'pK1352', senderName: NICK1352, text: T1352(domain) })], { config: extra, done: (st) => st.deletes.some((f) => f.messageId === 'k1') });
    assertKickOrder(r, 'k1', '股票推薦群');
    assert.equal(sendsWith(r, 'cA', '人工審核').length, 0);
    const flag = r.logs.find((x) => x.action === 'high-risk9-flag' && x.messageId === 'k1');
    assert.ok(flag && flag.score >= 9 && flag.categories.includes('股票推薦群'), JSON.stringify(flag));
    assert.ok(!r.sends.some((f) => f.text.includes(NICK1352)), '不點名');
  });
  test(`13:52 原文（${label}）沒權限群 → 9.9 分＋@管理員，不刪不踢`, async () => {
    const r = await go([msg('k2', { channelId: 'cB', senderId: 'pK1352', senderName: NICK1352, text: T1352(domain) })], { config: extra, done: (st) => sendsWith(st, 'cB', '9.9').length > 0 || sendsWith(st, 'cB', '這是詐騙').length > 0 });
    noKickNoDelete(r);
    const s = r.sends.filter((f) => f.chatId === 'cB' && (/9\.9/.test(f.text) || /這是詐騙/.test(f.text)));
    assert.equal(s.length, 1, JSON.stringify(r.sends));
    assert.ok(s[0].text.includes('股票推薦群') && s[0].text.includes('@管理大大') && !s[0].text.includes(NICK1352) && !s[0].text.includes(domain));
    assert.equal(sendsWith(r, 'cB', '人工審核').length, 0);
  });
}
test('11/26 01:25 形狀：股票暱稱（加@ID＋免費領＋漲＋股）＋已知詐騙網域 → ≥9 踢→回報→刪', async () => {
  const r = await go([msg('k3', { senderId: 'pK0125', senderName: '加@fk963xyz免費領取漲20%股', text: '大家好 這裡有最新消息 https://hjgjhhf.com/a1' })], { config: { scamDomains: ['hjgjhhf.com'] }, done: (st) => st.deletes.some((f) => f.messageId === 'k3') });
  assertKickOrder(r, 'k3', '股票推薦群');
});
test('冒充 Tao＋展開失敗短網址（只通知群）→ 照 9.9 分冒充管理員，不改成人工審核', async () => {
  const r = await go([msg('h8', { channelId: 'cB', senderId: 'pFakeTao8', senderName: 'Ta\u200bo', text: '資料看這 https://url.kr/HrFail' })], { done: (s) => sendsWith(s, 'cB', '9.9').length > 0 });
  noKickNoDelete(r);
  const s = sendsWith(r, 'cB', '9.9');
  assert.equal(s.length, 1); assert.ok(s[0].text.includes('冒充管理員'));
  assert.equal(sendsWith(r, 'cB', '人工審核').length, 0);
});
