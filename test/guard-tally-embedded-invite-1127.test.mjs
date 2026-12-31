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
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-tally-1127.mjs', import.meta.url).href;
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
  const dir = mkdtempSync(join(ROOT, '.tally-1127-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [], timers = new Set();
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
    const cfgText = JSON.stringify(config); const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, cfgText);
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
const no99 = (r) => assert.equal(r.sends.filter((f) => /9\.9|人工審核/.test(f.text)).length, 0, JSON.stringify(r.sends));

const FAKE_CURL = fileURLToPath(new URL('../scripts/fake-curl-link-read-1126.mjs', import.meta.url));
const hr9 = (extra = {}) => ({ highRisk9: { curlCommand: [process.execPath, FAKE_CURL], newcomerInvite: { enabled: false }, ...extra } }); // 12/31 規則 2（新面孔貼社群先刪）另有測試；這裡驗 11/27 原規則
const review = (r, chatId = 'cA') => r.sends.filter((f) => f.chatId === chatId && /人工審核/.test(f.text));
const flagLog = (r, id) => r.logs.find((x) => x.action === 'high-risk9-flag' && x.messageId === id);
const expandedLog = (r, id) => r.logs.find((x) => x.action === 'high-risk9-expanded' && x.messageId === id);


// ── 11/27 00:35 誤踢回歸（AI Agent 交流群）：成員先問「方便宣傳新書嗎」、守衛回可以，之後貼一個 tally 表單網址。
// 表單頁內寫死一條 LINE 群組邀請 → expandUrlSafe 標 invite:true → 054fdb0 的 high-risk9 把「展開後才知道是邀請」當成分享其他社群，
// 非高活躍成員 → 9.9 分「非高活躍成員分享其他社群／老師」→ 踢人＋刪文。士軒 11/26 21:03「如果是一般網站 不進行阻擋」。
// 修法：網址展開成功、沒確認任何五類、群邀請只來自一般網站頁面內嵌（訊息文字沒有邀請、最終網址不是邀請）→ 不算分享其他社群。全假資料。
const FORM = 'https://form.example.test/r/aB3dE9';
const form = (id, text, extra = {}) => msg(id, { senderId: `pF${id}`, senderName: `表單人${id}`, text, ...extra });
const formDone = (id) => (s) => s.logs.some((x) => x.action === 'high-risk9-expanded' && x.messageId === id) && s.logs.some((x) => x.messageId === id && (/^(?:high-risk9-share|link-read|high-risk9-skipped|high-risk9-embedded|high-risk9-nonscam-invite)/.test(x.action ?? '') || x.verdict));
const quiet = (r) => { noKickNoDelete(r); no99(r); assert.equal(r.sends.filter((f) => f.chatId !== 'cBarrier' && !/歡迎新朋友/.test(f.text)).length, 0, JSON.stringify(r.sends)); };

test('誤踢回歸（踢人群 cA）：一般表單網站頁面內嵌 LINE 邀請、非高活躍成員貼 → 不踢、不刪、不標（一般網站不阻擋）', async () => {
  const r = await go([form('t1', `想提前跟大家說一聲，我的電子書《Agent 理解地圖》預計明年一月底出版，有興趣的朋友先留信箱，出版時通知你：${FORM} 謝謝大家`)], { config: hr9(), done: (s) => hasLog(s, 'high-risk9-embedded-invite-hop', 't1') || hasLog(s, 'high-risk9-nonscam-invite', 't1') || hasLog(s, 'high-risk9-embedded-invite-normal', 't1') });
  quiet(r);
  assert.ok(!flagLog(r, 't1'));
  const ex = expandedLog(r, 't1'); assert.equal(ex.unrecognized, 0); assert.equal(ex.landings, 1); assert.equal(ex.invite, true);
});
test('誤踢回歸（線上 config 沒有 highRisk9 區塊、全用預設）：同樣不踢不刪不標', async () => {
  const r = await go([form('t0', `留信箱 ${FORM}`)], { done: (s) => hasLog(s, 'high-risk9-embedded-invite-hop', 't0') || hasLog(s, 'high-risk9-nonscam-invite', 't0') || hasLog(s, 'high-risk9-embedded-invite-normal', 't0') });
  quiet(r);
});
test('誤踢回歸（只通知群 cB）：同上不標', async () => {
  const r = await go([form('t2', `留信箱 ${FORM}`, { channelId: 'cB' })], { config: hr9(), done: (s) => hasLog(s, 'high-risk9-embedded-invite-hop', 't2') || hasLog(s, 'high-risk9-nonscam-invite', 't2') || hasLog(s, 'high-risk9-embedded-invite-normal', 't2') });
  noKickNoDelete(r); assert.equal(r.sends.filter((f) => f.chatId === 'cB' && /9\.9|人工審核/.test(f.text)).length, 0, JSON.stringify(r.sends));
});
test('誤踢回歸：沒有內嵌邀請的一般表單 → 照舊不標', async () => {
  const r = await go([form('t3', '留信箱 https://formonly.example.test/r/aB3dE9')], { config: hr9(), done: (s) => hasLog(s, 'link-read-normal', 't3') });
  quiet(r);
});

// ── 對抗：以下全部「照舊」──
test('對抗：頁面內嵌邀請，但頁面內容是投資老師引流 → 仍判高獲利老師，踢→回報→刪', async () => {
  const r = await go([form('x1', '免費課程 https://formlure.example.test/r/aB3dE9')], { config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'x1') });
  assertKickOrder(r, 'x1', '高獲利老師');
});
test('對抗：頁面內嵌邀請，頁面內容是假精品 → 仍判假精品，踢→回報→刪', async () => {
  const r = await go([form('x2', '特賣 https://formlux.example.test/r/aB3dE9')], { config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'x2') });
  assertKickOrder(r, 'x2', '假精品');
});
test('對抗：頁面內嵌邀請，頁面是新群公告 → 仍判新群，踢→回報→刪', async () => {
  const r = await go([form('x3', '公告 https://formnew.example.test/r/aB3dE9')], { config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'x3') });
  assertKickOrder(r, 'x3', '新群');
});
// 11/27 09:01 起（nonScamInviteNoAction 預設開）：讀到的是一般群（沒有詐騙特徵）就不踢不刪；下面兩則改在開關關閉時驗 38ee262 原規則（文字貼邀請仍算分享其他社群）。
test('對抗（開關 nonScamInviteNoAction:false＝9082e81）：訊息文字本身貼 LINE 邀請（新成員分享別群）→ 仍是分享其他社群，踢→回報→刪', async () => {
  const r = await go([form('x4', `看這個群 https://line.me/ti/g2/FkReaders1127 ${FORM}`)], { config: hr9({ nonScamInviteNoAction: false }), done: (s) => s.deletes.some((f) => f.messageId === 'x4') });
  assertKickOrder(r, 'x4', '拉人到非白名單群組');
});
test('對抗（開關 nonScamInviteNoAction:false＝9082e81）：只貼 LINE 邀請（沒有一般網址）→ 仍是分享其他社群，踢→回報→刪', async () => {
  const r = await go([form('x5', '推薦大家加入 https://line.me/ti/g2/FkReaders1127')], { config: hr9({ nonScamInviteNoAction: false }), done: (s) => s.deletes.some((f) => f.messageId === 'x5') });
  assertKickOrder(r, 'x5', '拉人到非白名單群組');
});
test('11/27 09:01 預設：同上兩則（邀請頁讀到一般讀者群、沒有詐騙特徵）→ 不踢不刪、不標分享其他社群', async () => {
  const r = await go([form('x4b', `看這個群 https://line.me/ti/g2/FkReaders1127 ${FORM}`), form('x5b', '推薦大家加入 https://line.me/ti/g2/FkReaders1127')], { config: hr9(), done: (s) => ['x4b', 'x5b'].every((id) => hasLog(s, 'high-risk9-nonscam-invite', id)) });
  noKickNoDelete(r);
  assert.ok(!hasLog(r, 'high-risk9-flag', 'x4b') && !hasLog(r, 'high-risk9-flag', 'x5b'));
});
test('對抗：已知詐騙網域（scamDomains）頁面內嵌邀請 → 不放行，照舊標分享其他社群', async () => {
  const r = await go([form('x6', '留信箱 https://formscam.example.test/r/aB3dE9')], { config: { ...hr9(), scamDomains: ['formscam.example.test'] }, done: (s) => hasLog(s, 'high-risk9-flag', 'x6') });
  assert.ok(flagLog(r, 'x6'), JSON.stringify(r.logs.filter((x) => x.messageId === 'x6').map((x) => x.action)));
  assert.ok(!hasLog(r, 'high-risk9-embedded-invite-normal', 'x6'));
});
test('對抗：表單＋另一個讀不到的連結（Cloudflare 擋）→ 頁內正常群仍不刪踢（讀不到不得加重），最多通知', async () => {
  const r = await go([form('x7', `留信箱 ${FORM} 另外 https://cfwall.example.test/x`)], { config: hr9(), done: (s) => hasLog(s, 'high-risk9-embedded-invite-hop', 'x7') || hasLog(s, 'unrecognized-review', 'x7') || hasLog(s, 'high-risk9-nonscam-invite', 'x7') });
  noKickNoDelete(r);
  assert.ok(!hasLog(r, 'high-risk9-flag', 'x7') || !(flagLog(r, 'x7')?.categories ?? []).includes('非高活躍成員分享其他社群'));
});
// 12/4 第三輪：表單頁裡有別群邀請（拉人到非白名單群組）＝有實證，不必等模型；通知裡的類別改白話。
test('對抗：老師官方帳號分享（文字有老師＋官方帳號連結）搭配表單 → 老師類不受影響，踢→回報→刪', async () => {
  const r = await go([form('x8', `推薦陳老師的官方帳號 https://lin.ee/FkTeacher1126 ${FORM}`)], { config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'x8') });
  assertKickOrder(r, 'x8', '拉人到非白名單群組');
});
test('對抗：warnOnly 群（cW）與 learnOnly 群（cL）貼表單 → 一樣不處置', async () => {
  const r = await go([form('x9', FORM, { channelId: 'cW' }), form('x10', FORM, { channelId: 'cL' })], { config: hr9() });
  noKickNoDelete(r);
});
test('對抗：開關 embeddedInviteHop:false 且 embeddedInviteNormal:false → 回 054fdb0 舊行為（會踢）', async () => {
  const r = await go([form('x11', `留信箱 ${FORM}`)], { config: hr9({ embeddedInviteNormal: false, embeddedInviteHop: false }), done: (s) => s.deletes.some((f) => f.messageId === 'x11') });
  assertKickOrder(r, 'x11', '拉人到非白名單群組');
});
test('12/14：已知短網址（url.kr）跳到「頁面內嵌邀請」的一般網域、讀到一般讀者群 → 不踢不刪', async () => {
  const r = await go([form('x12', '留信箱 https://url.kr/HrJmp1')], { config: hr9(), done: (s) => hasLog(s, 'high-risk9-embedded-invite-hop', 'x12') || hasLog(s, 'high-risk9-nonscam-invite', 'x12') });
  noKickNoDelete(r);
  assert.ok(!hasLog(r, 'high-risk9-flag', 'x12'));
});
test('12/14：自架轉址（跨網域 302）到內嵌邀請頁、讀到一般讀者群 → 不踢不刪', async () => {
  const r = await go([form('x13', '留信箱 https://redir.example.test/a')], { config: hr9(), done: (s) => hasLog(s, 'high-risk9-embedded-invite-hop', 'x13') || hasLog(s, 'high-risk9-nonscam-invite', 'x13') });
  noKickNoDelete(r);
  assert.ok(!hasLog(r, 'high-risk9-flag', 'x13'));
});
test('對抗：兩個一般表單都內嵌邀請 → 都讀到就不標；其中一個是投資老師頁 → 照舊踢', async () => {
  const r1 = await go([form('x14', `留信箱 ${FORM} 還有 https://form.example.test/r/zZ9yY8`)], { config: hr9(), done: (s) => hasLog(s, 'high-risk9-embedded-invite-hop', 'x14') || hasLog(s, 'high-risk9-nonscam-invite', 'x14') || hasLog(s, 'high-risk9-embedded-invite-normal', 'x14') });
  quiet(r1);
  const r2 = await go([form('x15', `留信箱 ${FORM} 還有 https://formlure.example.test/r/zZ9yY8`)], { config: hr9(), done: (s) => s.deletes.some((f) => f.messageId === 'x15') });
  assertKickOrder(r2, 'x15', '高獲利老師');
});
