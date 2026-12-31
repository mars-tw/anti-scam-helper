// 士軒 11/26 20:32（Grok Bot 轉述）「你沒有進去連結辨識是不是引流群組投資詐騙。你不要亂標註連結」回歸測試。
// 全假資料（假 ID、假網域 .example.test、假邀請碼）、loopback 假 LINE／LLM、mock 展開＋假 curl，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
// 12/14（士軒「同一人…只需進行一次提醒」「只需要發布一次踢人回應」「最好是連詐騙的id 也使用@標注」）：同一人只發一次（notify.personOnceMinutes）、
// @ 發文帳號（notify.mentionSender）、踢人前不發「處理中」（notify.kickPreview）、同一人有詐騙紀錄或第二次貼邀請就不放行（highRisk9.senderSignalMinutes）預設開。
// 這支舊測試照 12/10 的慣例固定舊設定，繼續測原本的流程；新行為見 guard-sender-signal-20261214、guard-person-notice-unit-20261214。
const legacyNotice1214 = (c) => ({ ...c, notify: { personOnceMinutes: 0, mentionSender: false, kickPreview: true, ...(c?.notify ?? {}) }, highRisk9: { senderSignalMinutes: 0, ...(c?.highRisk9 ?? {}) } });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-link-read-1126.mjs', import.meta.url).href;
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
  const dir = mkdtempSync(join(ROOT, '.link-read-1126-'));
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
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: (opts.history ?? []).filter((m) => m.channelId === f.chatId), hasMore: false });
      else if (f.type === 'message:send' && opts.rejectMentions && f.mentions?.length) sendReply({ type: 'error', ...id, code: 'MENTION_DENIED', message: 'x' });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove' && opts.kickError) sendReply({ type: 'error', ...id, code: opts.kickError, message: 'x' });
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
    config.highRisk9 = { silentKick: false, purgeSender: false, ...(config.highRisk9 ?? {}) }; // 12/10 起 9 分詐騙踢後不公告、刪光該人訊息（預設開）；本檔驗踢後公告等舊行為，關掉（新行為在 guard-silent-kick-muse-20261210 測）。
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
const HAO = { senderId: 'pHaoReal', senderName: 'Hao', senderRole: 'admin', senderPictureId: 'avatar-p-FakeHaoPic1126' };
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const cfg = (extra = {}) => ({
  shortUrlLineOa: { kickChats: ['cA'] },
  protectedNames: ['Hao'],
  protectedIds: [{ name: 'Hao', ids: ['pHaoReal'] }],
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
  // 12/2 士軒 16:21「沒權限的群才 @管理員」：踢人成功＝本帳號在這群能踢，9.9 回報不再 @（原 noticeAdminsAlways 一律 @）。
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
const REVIEW_NOTICE = /人工審核|請人工看/;
const no99 = (r) => assert.equal(r.sends.filter((f) => /9\.9/.test(f.text) || REVIEW_NOTICE.test(f.text)).length, 0, JSON.stringify(r.sends));

const FAKE_CURL = fileURLToPath(new URL('../scripts/fake-curl-link-read-1126.mjs', import.meta.url));
const hr9 = (extra = {}) => ({ highRisk9: { curlCommand: [process.execPath, FAKE_CURL], newcomerInvite: { enabled: false }, ...extra } }); // 12/31 規則 2（新面孔貼社群先刪）另有測試；這裡驗 11/27 原規則
// 12/4：落地頁是一般網頁（頁面裡沒有 LINE 群組邀請）時，內文關鍵字要兩個不同模型都判 SCAM 才算確認；這些「真的詐騙頁」讓兩個模型都看出來
// （第一層 fake、覆核 muse-spark-test，不同家族）。模型放行／意見不一見 guard-page-check-captcha-20261204.test.mjs。
// 12/4 第三輪：踢人群裡只靠文字關鍵字成立的類別（高獲利老師…，沒有別群邀請）也要兩個不同模型都判 SCAM 才踢。TEXT_SCAM＝第一層也看出這則是詐騙。
const TEXT_SCAM = { answer: 'SCAM' + String.fromCharCode(10) + '測試：訊息是詐騙引流', reviewModelName: 'muse-spark-test' };
const PAGE_SCAM = { pageAnswer: 'SCAM\n測試：頁面是詐騙引流', reviewModelName: 'muse-spark-test' };
const review = (r, chatId = 'cA') => r.sends.filter((f) => f.chatId === chatId && REVIEW_NOTICE.test(f.text));
const flagLog = (r, id) => r.logs.find((x) => x.action === 'high-risk9-flag' && x.messageId === id);
const expandedLog = (r, id) => r.logs.find((x) => x.action === 'high-risk9-expanded' && x.messageId === id);

// ── 第 1 步稽核的兩則標錯（11/26 16:53、20:30 台北，AI Agent 交流群）：Node fetch 被 Cloudflare 擋，curl 讀得到正常頁 ──
test('標錯回歸 A（20:30 蘋果仁類）：Node 拿到 Cloudflare 挑戰頁、curl 讀到正常科技媒體 → 不標人工審核、不刪不踢', async () => {
  const r = await go([msg('m1', { senderId: 'pM1', senderName: '路人M1', text: '學生優惠整理 https://techmedia.example.test/posts/1' })], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'high-risk9-expanded' && x.messageId === 'm1') });
  noKickNoDelete(r); no99(r);
  assert.equal(review(r).length, 0, JSON.stringify(r.sends));
  const ex = expandedLog(r, 'm1');
  assert.equal(ex.unrecognized, 0); assert.equal(ex.landings, 1);
  assert.equal(ex.reads[0].curl, true); assert.ok(ex.reads[0].titleChars > 0);
  assert.ok(!hasLog(r, 'unrecognized-review', 'm1'));
});
test('標錯回歸 B（16:53 兩個網址）：一個被 Cloudflare 擋 Node、一個正常 → 兩個都讀到，不標', async () => {
  const r = await go([msg('m2', { senderId: 'pM2', senderName: '路人M2', text: '我做的 AI 遊戲 https://aigame.example.test/ 跟日記 https://zlog.example.test/' })], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'high-risk9-expanded' && x.messageId === 'm2') });
  noKickNoDelete(r); no99(r);
  const ex = expandedLog(r, 'm2');
  assert.equal(ex.unrecognized, 0); assert.equal(ex.landings, 2);
  assert.deepEqual(ex.reads.map((x) => x.curl), [true, false]);
});
test('同上在只通知群（cB）也不標', async () => {
  const r = await go([msg('m3', { channelId: 'cB', senderId: 'pM3', senderName: '路人M3', text: 'https://techmedia.example.test/posts/2' })], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'high-risk9-expanded' && x.messageId === 'm3') });
  noKickNoDelete(r); assert.equal(review(r, 'cB').length, 0, JSON.stringify(r.sends));
});

// ── 對抗：真的讀不到才人工審核；讀到的內容是詐騙照樣標 ──
test('對抗：Node 與 curl 都被 Cloudflare 擋（真的讀不到）→ 仍 @管理員人工審核一次，不刪不踢', async () => {
  const r = await go([msg('a1', { senderId: 'pA1', senderName: '路人A1', text: '看看 https://cfwall.example.test/x' })], { config: hr9(), done: (s) => s.sends.some((f) => REVIEW_NOTICE.test(f.text)) });
  noKickNoDelete(r);
  assert.equal(review(r).length, 1, JSON.stringify(r.sends));
  const ex = expandedLog(r, 'a1');
  assert.equal(ex.unrecognized, 1); assert.equal(ex.reads[0].curl, false); assert.equal(ex.reads[0].retried, 1);
});
test('對抗：Node 被擋、curl 讀到高獲利老師引流頁 → 照 9 分踢人群處置（踢→回報→刪）', async () => {
  const r = await go([msg('a2', { senderId: 'pA2', senderName: '路人A2', text: '課程資訊 https://cflure.example.test/c' })], { ...PAGE_SCAM, config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'a2') });
  assertKickOrder(r, 'a2', '高獲利老師');
});
test('對抗（群名是投資引流）：別群邀請的公開邀請頁群名「飆股報牌群」→ 讀到群名後判股票推薦群，踢人群踢', async () => {
  const r = await go([msg('a3', { senderId: 'pA3', senderName: '路人A3', text: '大家來看看 https://line.me/ti/g2/FkStockGrp1126' })], { config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'a3') });
  assertKickOrder(r, 'a3', '股票推薦群');
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-invite-read' && x.messageId === 'a3' && x.read === 1));
  assert.ok(flagLog(r, 'a3').categories.includes('股票推薦群'));
});
test('對抗（群名是投資引流）：只通知群也標 9.9＋@管理員，不踢', async () => {
  const r = await go([msg('a4', { channelId: 'cB', senderId: 'pA4', senderName: '路人A4', text: '推薦 https://line.me/ti/g2/FkStockGrp1126' })], { config: hr9(), done: (s) => s.sends.some((f) => f.chatId === 'cB' && (/9\.9/.test(f.text) || /這是詐騙/.test(f.text))) });
  assert.equal(r.removes.length, 0);
  assert.ok(flagLog(r, 'a4').categories.includes('股票推薦群'));
});
test('對抗：文字本身有「加我 LINE」聯絡方式＋高獲利老師，網址是正常頁 → 文字證據足夠，照樣標', async () => {
  const r = await go([msg('a5', { senderId: 'pA5', senderName: '路人A5', text: '王老師帶你穩賺 月入30萬 加我 LINE 詳情 https://news.example.test/n' })], { ...TEXT_SCAM, config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'a5') });
  assertKickOrder(r, 'a5', '高獲利老師');
});
test('對抗：讀到正常頁時類別不能只靠「訊息裡有網址」—老師＋高獲利但沒有任何聯絡方式、落地頁是科技新聞 → 不判 9 分（記 high-risk9-ungrounded）', async () => {
  const r = await go([msg('a6', { senderId: 'pA6', senderName: '路人A6', text: '王老師說穩賺 月入30萬 https://news.example.test/n' })], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'high-risk9-ungrounded' && x.messageId === 'a6') });
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.ok(!flagLog(r, 'a6'));
  assert.deepEqual(r.logs.find((x) => x.action === 'high-risk9-ungrounded' && x.messageId === 'a6').dropped, ['高獲利老師']);
});
test('對抗：邀請頁被 Cloudflare 擋 Node → curl 讀到群名「當沖跟單＆飆股報牌」→ 照樣判股票推薦群', async () => {
  const r = await go([msg('a8', { senderId: 'pA8', senderName: '路人A8', text: '來 https://line.me/ti/g2/FkCfGrp1126' })], { config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'a8') });
  assertKickOrder(r, 'a8', '股票推薦群');
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-invite-read' && x.messageId === 'a8' && x.read === 1));
});
test('文字已判出換群／新群（9 分）就不再連邀請頁（少一次外連）', async () => {
  const r = await go([msg('a9', { senderId: 'pA9', senderName: '路人A9', text: '新群在這 大家請加入 https://line.me/ti/g2/FkStockGrp1126' })], { config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'a9') });
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-invite-read' && x.messageId === 'a9'));
  assert.ok(flagLog(r, 'a9'));
});
// 11/27 09:01 起一般群邀請預設不踢不刪；這則改在開關關閉（9082e81）時驗「不因群名誤標投資」，預設行為另見下一則。
test('非投資群名的別群邀請（手機攝影同好會）→ 不判股票類（開關 nonScamInviteNoAction:false 時照既有分享規則，不因群名誤標投資）', async () => {
  const r = await go([msg('a7', { senderId: 'pA7', senderName: '路人A7', text: '大家來看看 https://line.me/ti/g2/FkTechGrp1126' })], { config: hr9({ nonScamInviteNoAction: false }), done: (s) => s.logs.some((x) => x.action === 'high-risk9-flag' && x.messageId === 'a7') });
  const f = flagLog(r, 'a7');
  assert.deepEqual(f.categories, ['非高活躍成員分享其他社群／老師'], JSON.stringify(f));
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-invite-read' && x.messageId === 'a7' && x.read === 1));
});
test('11/27 09:01 預設：同一則一般群邀請（手機攝影同好會）→ 沒有詐騙特徵，不標、不踢不刪', async () => {
  const r = await go([msg('a7b', { senderId: 'pA7b', senderName: '路人A7b', text: '大家來看看 https://line.me/ti/g2/FkTechGrp1126' })], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'high-risk9-nonscam-invite' && x.messageId === 'a7b') });
  noKickNoDelete(r); assert.ok(!flagLog(r, 'a7b'));
});

// ── 開關：回 1c7c507 行為 ──
test('curlFallback:false → 回 1c7c507：Cloudflare 擋 Node 就人工審核', async () => {
  const r = await go([msg('s1', { senderId: 'pS1', senderName: '路人S1', text: 'https://techmedia.example.test/posts/3' })], { config: hr9({ curlFallback: false }), done: (s) => s.sends.some((f) => REVIEW_NOTICE.test(f.text)) });
  noKickNoDelete(r); assert.equal(review(r).length, 1);
});
test('groundCategories:false → 回 1c7c507：老師＋高獲利＋任何網址就判 9 分', async () => {
  const r = await go([msg('s2', { senderId: 'pS2', senderName: '路人S2', text: '王老師說穩賺 月入30萬 https://news.example.test/n' })], { config: hr9({ groundCategories: false, textModelCheck: false }), done: (s) => s.deletes.some((f) => f.messageId === 's2') });
  assertKickOrder(r, 's2', '高獲利老師');
});

// ── 士軒 11/26 21:00–21:03：經展開確認的五類明確詐騙，在守衛有管理權限的群一律踢人＋刪文 ──
// cH＝「全域 notify、groupPolicies 沒有 kick、群在 GUARD_NO_KICK_CHATS」（11/26 20:43 案例那群的組合），本帳號是共同管理員。
const SELF_ADMIN_H = [{ messageId: 'hSelf', channelId: 'cH', senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }];
const noKickH = (dir, config) => { ACT(dir, config); writeFileSync(join(dir, 'no-kick-chats'), 'cH\n'); };
const goH = (live, opts = {}) => runGuard({ extraChannels: [...EXTRA, 'cH'], setup: noKickH, history: SELF_ADMIN_H, ...opts,
  config: { ...cfg(opts.config ?? {}), notify: { ...cfg().notify, chats: [...cfg().notify.chats, 'cH'], admins: { ...cfg().notify.admins, cH: ADMINS } } }, live });
function assertKickDeleteH(r, id, category) {
  const kick = idx(r, (f) => f.type === 'member:remove' && f.chatId === 'cH' && f.messageId === id);
  assert.ok(kick >= 0, `沒有踢人 ${id}\n${JSON.stringify(r.logs.filter((x) => x.messageId === id || x.action === 'self-admin-status'))}`);
  assert.equal(r.frames[kick].highRisk9Confirmed, undefined, '本機旗標不能送到 LINE 服務');
  const del = idx(r, (f) => f.type === 'message:delete' && f.chatId === 'cH' && f.messageId === id);
  assert.ok(del > kick, '踢人後要刪文');
  const note = r.sends.find((f) => f.chatId === 'cH' && (/這是詐騙/.test(f.text) || /9\.9 分詐騙/.test(f.text)));
  assert.ok(note && String(note.text).includes(shown(category)), JSON.stringify(r.sends));
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-confirmed-override' && x.messageId === id));
  assert.ok(r.logs.find((x) => x.action === 'high-risk9-flag' && x.messageId === id).confirmedCategories.includes(category));
}
const kickedH = (id) => (s) => s.deletes.some((f) => f.chatId === 'cH' && f.messageId === id);
const H = (id, text, extra = {}) => msg(id, { channelId: 'cH', senderId: `pH${id}`, senderName: `路人${id}`, text, ...extra });

test('11/26 20:43 案例回歸（禁踢群）：Big5 跳板頁「包包 精品…」→ meta refresh 到 LINE 邀請，文字高仿精品 → 經展開確認假精品，禁踢群也踢＋刪', async () => {
  const r = await goH([H('k1', '高仿精品包包 1:1原單 https://lux-hop.example.test/')], { config: hr9(), done: kickedH('k1') });
  assertKickDeleteH(r, 'k1', '假精品');
});
test('五類之一 新群：跳板頁「新群公告｜請大家統一加入新群」→ 邀請 → 禁踢群踢＋刪', async () => {
  const r = await goH([H('k2', '看這裡 https://new-hop.example.test/')], { config: hr9(), done: kickedH('k2') });
  assertKickDeleteH(r, 'k2', '新群');
});
test('五類之一 假換群：跳板頁「本群搬家，舊群即將解散，請重新加入」→ 邀請 → 禁踢群踢＋刪', async () => {
  const r = await goH([H('k3', '公告 https://move-hop.example.test/')], { config: hr9(), done: kickedH('k3') });
  assertKickDeleteH(r, 'k3', '換群');
});
test('五類之一 色情福利：落地頁「宅男福利、福利片、福利姬」→ 禁踢群踢＋刪', async () => {
  const r = await goH([H('k4', '好康 https://fuli.example.test/')], { ...PAGE_SCAM, config: hr9(), done: kickedH('k4') });
  assertKickDeleteH(r, 'k4', '色情');
});
test('五類之一 投資群（股票推薦群）：落地頁「每日飆股、明牌、加入官方 LINE」→ 禁踢群踢＋刪', async () => {
  const r = await goH([H('k5', '參考 https://stock.example.test/a')], { ...PAGE_SCAM, config: hr9(), done: kickedH('k5') });
  assertKickDeleteH(r, 'k5', '股票推薦群');
});
test('五類之一 投資群（高獲利老師）：Cloudflare 擋 Node、curl 讀到老師穩賺頁 → 禁踢群踢＋刪', async () => {
  const r = await goH([H('k6', '課程 https://cflure.example.test/c')], { ...PAGE_SCAM, config: hr9(), done: kickedH('k6') });
  assertKickDeleteH(r, 'k6', '高獲利老師');
});
test('五類之一 投資群（群名）：別群邀請頁群名「飆股報牌群」→ 禁踢群踢＋刪', async () => {
  const r = await goH([H('k7', '大家來看看 https://line.me/ti/g2/FkStockGrp1126')], { config: hr9(), done: kickedH('k7') });
  assertKickDeleteH(r, 'k7', '股票推薦群');
});
test('踢人失敗（NO_PERMISSION）→ 仍刪文', async () => {
  const r = await goH([H('k8', '好康 https://fuli.example.test/')], { ...PAGE_SCAM, config: hr9(), kickError: 'NO_PERMISSION', done: kickedH('k8') });
  assert.ok(r.logs.some((x) => x.action === 'high-risk9-deleted' && x.messageId === 'k8' && x.after === 'kick-failed'));
});
test('對抗（禁踢群）：一般網站 → 不刪、不踢、不標、不 @，網址分數拿掉（link-read-normal）', async () => {
  const r = await goH([H('n1', '這篇不錯 https://news.example.test/n')], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'link-read-normal' && x.messageId === 'n1') });
  noKickNoDelete(r); assert.equal(r.sends.filter((f) => f.chatId === 'cH').length, 0, JSON.stringify(r.sends));
});
test('對抗（禁踢群）：真的讀不到（Node、curl 都被擋）→ 只人工審核，不踢不刪', async () => {
  const r = await goH([H('n2', '看看 https://cfwall.example.test/x')], { config: hr9(), done: (s) => s.sends.some((f) => f.chatId === 'cH' && REVIEW_NOTICE.test(f.text)) });
  noKickNoDelete(r);
});
test('對抗（禁踢群）：只有文字、沒經展開確認（高仿精品＋加賴、無網址）→ 照舊只通知，不踢', async () => {
  const r = await goH([H('n3', '高仿精品包包 1:1原單 要的加賴 fk_lux77')], { config: hr9(), done: (s) => s.sends.some((f) => f.chatId === 'cH' && (/9\.9/.test(f.text) || /這是詐騙/.test(f.text))) });
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-confirmed-override'));
});
test('對抗：本帳號在禁踢群沒有管理權限 → 確認的詐騙也只通知，不踢', async () => {
  const r = await goH([H('n4', '好康 https://fuli.example.test/')], { ...PAGE_SCAM, config: hr9(), history: [], done: (s) => s.sends.some((f) => f.chatId === 'cH' && (/9\.9/.test(f.text) || /這是詐騙/.test(f.text))) });
  assert.equal(r.removes.length, 0);
});
test('對抗：learnOnly（cL）／excludeChats（cX）收到確認的詐騙 → 不踢不刪', async () => {
  const r = await goH([msg('n5', { channelId: 'cL', senderId: 'pN5', senderName: '路人N5', text: '好康 https://fuli.example.test/' }), msg('n6', { channelId: 'cX', senderId: 'pN6', senderName: '路人N6', text: '好康 https://fuli.example.test/' })],
    { config: hr9(), history: [...SELF_ADMIN_H, { ...SELF_ADMIN_H[0], messageId: 'hL', channelId: 'cL' }, { ...SELF_ADMIN_H[0], messageId: 'hX', channelId: 'cX' }] });
  noKickNoDelete(r);
});
test('對抗：管理員本人貼確認的詐騙頁 → 不踢不刪', async () => {
  const r = await goH([H('n7', '好康 https://fuli.example.test/', { senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin' })], { config: hr9() });
  noKickNoDelete(r);
});
test('對抗：confirmedKickOverride:false → 回舊行為，禁踢群只通知', async () => {
  const r = await goH([H('n8', '好康 https://fuli.example.test/')], { ...PAGE_SCAM, config: hr9({ confirmedKickOverride: false }), done: (s) => s.sends.some((f) => f.chatId === 'cH' && (/9\.9/.test(f.text) || /這是詐騙/.test(f.text))) });
  assert.equal(r.removes.length, 0);
});
// 12/2 士軒 16:21「沒權限的群才 @管理員」：forced-try 只在本帳號沒權限的群（history: [] ＝ cH 不是共同管理員）；能踢人的群不 @（下一則）。
test('@管理員：管理員還沒在本次啟動後講話 → 9.9 分通知仍帶 @ 送一次（mentionNote=forced-try、mentioned=true）', async () => {
  const r = await goH([H('n9', '高仿精品包包 1:1原單 要的加賴 fk_lux77')], { config: hr9(), history: [], done: (s) => s.logs.some((x) => x.action === 'notified' && x.chatId === 'cH') });
  const n = r.logs.find((x) => x.action === 'notified' && x.chatId === 'cH');
  assert.equal(n.mentioned, true, JSON.stringify(n)); assert.equal(n.mentionNote, 'forced-try');
});
test('12/2：本帳號是共同管理員（能踢人）的群 → 9.9 分通知不 @、不記 forced-try', async () => {
  const r = await goH([H('n9b', '高仿精品包包 1:1原單 要的加賴 fk_lux77')], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'notified' && x.chatId === 'cH') });
  const n = r.logs.find((x) => x.action === 'notified' && x.chatId === 'cH');
  assert.equal(n.mentions.length, 0, JSON.stringify(n)); assert.equal(n.mentioned, false); assert.equal('mentionNote' in n, false);
  assert.ok(r.sends.filter((f) => f.chatId === 'cH').every((f) => !f.mentions?.length && !f.text.includes('@管理大大')), JSON.stringify(r.sends));
});
test('一般網址分數：讀到正常頁的「網址」分數拿掉，scamDomains 照算（不在這裡放行）', async () => {
  const r = await goH([H('n10', '這篇 https://news.example.test/n'), H('n11', '這篇 https://bad.example.test/x')], { config: { ...hr9(), scamDomains: ['bad.example.test'] }, done: (s) => s.logs.some((x) => x.action === 'link-read-normal' && x.messageId === 'n10') });
  assert.ok(!r.logs.some((x) => x.action === 'link-read-normal' && x.messageId === 'n11'));
});

// ── 誤判審查 11/26 小結 (1)：16:53 AI Agent 交流群人工審核 mentioned=false、沒真的 @ 到管理員（守衛重啟後管理員還沒講話）──
const reviewNotified = (r, chatId) => r.logs.find((x) => x.action === 'notified' && x.kind === 'unrecognized-review' && x.chatId === chatId);
test('16:53 回歸：重啟後管理員還沒講話、連結真的讀不到 → 人工審核通知仍帶 @ 管理員送出（mentioned=true、mentionNote=forced-try）', async () => {
  const r = await goH([H('r1', '看看 https://cfwall.example.test/r1')], { config: hr9(), history: [], done: (s) => s.logs.some((x) => x.action === 'notified' && x.kind === 'unrecognized-review') });
  noKickNoDelete(r);
  const sent = review(r, 'cH');
  assert.equal(sent.length, 1, JSON.stringify(r.sends));
  assert.ok(sent[0].mentions?.length >= 1, `通知要真的帶 @：${JSON.stringify(sent[0])}`);
  const n = reviewNotified(r, 'cH');
  assert.equal(n.mentioned, true, JSON.stringify(n)); assert.equal(n.mentionNote, 'forced-try'); assert.equal(n.mentionable, 0); assert.ok(n.mentions.length >= 1);
});
test('16:53 回歸（對抗）：LINE 拒絕 @ 還沒講話的人 → 退成不帶 @ 仍送出一則，log 如實記 mentioned=false＋mentionNote=forced-try', async () => {
  const r = await goH([H('r2', '看看 https://cfwall.example.test/r2')], { config: hr9(), history: [], rejectMentions: true, done: (s) => s.logs.some((x) => x.action === 'notified' && x.kind === 'unrecognized-review') });
  const n = reviewNotified(r, 'cH');
  assert.equal(n.mentioned, false); assert.equal(n.mentionNote, 'forced-try'); assert.equal(n.attempts, 2, JSON.stringify(n));
  const delivered = review(r, 'cH').filter((f) => !f.mentions);
  assert.equal(delivered.length, 1, '退回不帶 @ 的版本要送出且只一則');
});
test('16:53 回歸（對照）：管理員本次啟動後講過話 → 照常 @，log 不多記 mentionable／mentionNote', async () => {
  const r = await go([msg('r3', { senderId: 'pR3', senderName: '路人R3', text: '看看 https://cfwall.example.test/r3' })], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'notified' && x.kind === 'unrecognized-review') });
  const n = reviewNotified(r, 'cA');
  assert.equal(n.mentioned, true); assert.equal('mentionNote' in n, false); assert.equal('mentionable' in n, false);
});

// ── 11/26 每日學習：已知詐騙網域（scamDomains）也要展開讀內容（士軒 21:03「一律打開連結檢查」）──
// 根因：9237160 的 hr9Expand 對 scamDomains 直接略過不連，類別只能靠文字推定 → 不算「經展開確認」，
// 20:43 那則（網域已在 scamDomains）在禁踢群部署後仍只會通知。全假資料：luxsub／luxdead.example.test。
const SD = (domains, extra = {}) => ({ ...hr9(extra), scamDomains: domains });
test('scamDomains 回歸（禁踢群）：已知詐騙網域子網域的 Big5 假精品跳板頁 → 展開確認假精品，踢＋刪', async () => {
  const r = await goH([H('sd1', '高仿精品包包 1:1原單 https://6786.luxsub.example.test/')], { config: SD(['luxsub.example.test']), done: kickedH('sd1') });
  assertKickDeleteH(r, 'sd1', '假精品');
  assert.ok(expandedLog(r, 'sd1')?.landings >= 1, JSON.stringify(expandedLog(r, 'sd1')));
});
test('對抗（禁踢群）：已知詐騙網域讀不到 → 不踢、不送人工審核；12/31 起黑名單網域照刪（士軒「兩條都上線」），公告寫詐騙', async () => {
  const r = await goH([H('sd3', '高仿精品包包 1:1原單 https://6786.luxdead.example.test/')], { config: SD(['luxdead.example.test']), done: (s) => s.sends.some((f) => f.chatId === 'cH' && (/9\.9/.test(f.text) || /這是詐騙/.test(f.text))) });
  assert.equal(r.removes.length, 0); assert.deepEqual(r.deletes.map((f) => f.messageId), ['sd3']);
  assert.equal(r.sends.filter((f) => f.chatId === 'cH' && REVIEW_NOTICE.test(f.text)).length, 0, JSON.stringify(r.sends));
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-confirmed-override'));
  assert.ok(!(flagLog(r, 'sd3')?.confirmedCategories ?? []).length);
});
test('對抗（禁踢群）：已知詐騙網域落地是正常頁 → 不確認、不踢，也不記成一般網站（scamDomains 照算）', async () => {
  const r = await goH([H('sd4', '這篇 https://news.example.test/n')], { config: SD(['news.example.test']), done: (s) => s.logs.some((x) => x.action === 'high-risk9-expanded' && x.messageId === 'sd4') });
  await sleep(300);
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-confirmed-override'));
  assert.ok(!r.logs.some((x) => x.action === 'link-read-normal' && x.messageId === 'sd4'));
});
test('對抗：warnOnly 群（上井型）貼已知詐騙網域假精品跳板頁 → 確認了也不踢不刪（士軒 22:25 上井維持只警告）', async () => {
  const r = await go([msg('sd5', { channelId: 'cW', senderId: 'pSd5', senderName: '路人Sd5', text: '高仿精品包包 1:1原單 https://6786.luxsub.example.test/' })], { config: SD(['luxsub.example.test']), done: (s) => s.logs.some((x) => x.action === 'high-risk9-flag' && x.messageId === 'sd5') });
  noKickNoDelete(r);
});
