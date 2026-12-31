// 維護者 12/14「沒有踢人」回歸測試：礦工群 lure01 先貼盤勢引流文（規則 0 分、兩個模型都判詐騙），再貼短網址群邀請、別的社群 QR；
// 邀請頁看起來是一般群，踢、刪都被「一般群邀請」擋下，只發「請管理員確認」。
//  (1) 同群同一人 30 分鐘內有別則被兩個模型都判詐騙 → 他之後貼的邀請不算一般群邀請（照原本刪、踢）。
//  (2) 那段盤勢引流文本身（早盤／盤勢／操作方向＋跟著社團…連續五天收穫＋進社團）→ 9 分股票引流。
// 全假資料（假 ID、假邀請碼）、loopback 假 LINE／LLM、mock 展開（沿用 net-mock-nonscam-invite-1127），不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import QRCode from 'qrcode';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-nonscam-invite-1127.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.sender-signal-20261214-'));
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
      // sendAnswer：模擬 LINE 服務退回（例如 @ 了最近沒講話的人 → INVALID_REQUEST）；沒給就一律送出。
      else if (f.type === 'message:send') { const custom = opts.sendAnswer?.(f); sendReply(custom ? { ...custom, ...id } : { type: 'sent', ...id, messageId: `sent${++sequence}` }); }
      // removeAnswer：模擬踢人被拒（例如 FORBIDDEN）。
      else if (f.type === 'member:remove') sendReply(opts.removeAnswer ? { ...opts.removeAnswer, ...id } : { type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage === true });
      else if (f.type === 'media:fetch') sendReply(opts.media?.[f.messageId] ? { type: 'media', ...id, mime: 'image/png', data: opts.media[f.messageId] } : { type: 'error', ...id, code: 'NOT_FOUND' });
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
    throw new Error(`${label}逾時\n${JSON.stringify(snapshot().logs.slice(-40))}\n${output}`);
  };
  const send = (message) => socket.send(JSON.stringify({ type: 'message', message: msg(message.messageId, message) }));
  const flush = async () => {
    const id = `barrier${++barrier}`;
    send(msg(id, { channelId: 'cBarrier', senderId: `pBarrier${barrier}`, text: '分享今天午餐心得' }));
    await until((r) => hasLog(r, 'plain-share-skip', id), '處理佇列');
  };
  try {
    await Promise.all([new Promise((done) => llm.listen(0, '127.0.0.1', done)), new Promise((done) => review.listen(0, '127.0.0.1', done)), wss.address() ? Promise.resolve() : new Promise((done) => wss.once('listening', done))]);
    // 模型名稱照正式環境：第一層 Claude（強的第一層）、覆核另一家，踢人群的踢／不踢判斷才和線上一樣（名稱只用來分家族，請求都打本機假伺服器）。
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: opts.modelName ?? 'claude-haiku-test', apiKeyEnv: '', timeoutSeconds: 2 };
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, model: opts.reviewModelName ?? 'muse-test', baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    config.deletePace ??= { minGapMs: 0 };
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    await flush();
    // 分段送：前一段的條件成立（例如兩個模型判完）才送下一段，順序和 12/14 實際發生的一樣。
    for (const phase of opts.phases ?? []) {
      for (const message of phase.live ?? []) send(message);
      await flush();
      if (phase.until) await until(phase.until, phase.label ?? '階段');
    }
    await until(() => !active && !timers.size && Date.now() - lastActivity >= 120, '通知回讀');
    return { ...snapshot(), output };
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

// ── 假資料 ── cA＝踢人群（礦工型）；cN＝只通知群、本帳號有刪除權限。
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const CHATS = ['cA', 'cN'];
const cfg = (extra = {}) => ({
  kickMode: 'notify', impersonation: { kick: false, kickWithInvite: false }, qr: { enabled: true, allow: [], kickOnConfirmed: false },
  shortUrlGroupInvite: { kickChats: ['cA'] }, scamLink: { deleteOnConfirmed: true }, unrecognizedLink: { enabled: true },
  groupPolicies: { cA: { kickMode: 'kick' } },
  notify: { enabled: true, chats: CHATS, admins: Object.fromEntries(CHATS.map((c) => [c, ADMINS])), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
  highRisk9: { curlFallback: false, ...(extra.highRisk9 ?? {}) },
});
const ADMIN_MSGS = CHATS.map((c) => msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
const SELF = CHATS.map((c) => ({ messageId: `self-${c}`, channelId: c, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }));
const qrPng = async (s) => (await QRCode.toBuffer(s, { width: 300 })).toString('base64');
const go = (opts = {}) => runGuard({ extraChannels: ['cN'], history: SELF, ...opts, config: cfg(opts.config ?? {}), live: [...ADMIN_MSGS, ...(opts.live ?? [])] });
const by = (id, chat, sender, text, extra = {}) => msg(id, { channelId: chat, senderId: `p-${sender}`, senderName: `路人${sender}`, text, ...extra });
const pic = (id, chat, sender) => msg(id, { channelId: chat, senderId: `p-${sender}`, senderName: `路人${sender}`, contentType: 'IMAGE' });
const deletedIds = (r) => new Set([...r.deletes.map((f) => f.messageId), ...r.removes.filter((f) => f.deleteMessage === true).map((f) => f.messageId)]);
const kickedIds = (r) => new Set(r.removes.map((f) => f.messageId));
const acts = (r, id) => r.logs.filter((x) => x.messageId === id).map((x) => x.action + (x.reason ? `(${x.reason})` : ''));
function noKickNoDelete(r, id) {
  assert.ok(!kickedIds(r).has(id), `不准踢 ${id}\n${acts(r, id)}`);
  assert.ok(!deletedIds(r).has(id), `不准刪 ${id}\n${acts(r, id)}`);
}
const signalled = (id) => (s) => hasLog(s, 'sender-scam-signal', id);
const nonscamSeen = (id) => (s) => s.logs.some((x) => x.messageId === id && /nonscam-invite$/.test(x.action));
// 規則 0 分、不含盤勢字庫的引流話術（換句話說版）：只有兩個模型會判詐騙，股票引流字庫不會中，用來單獨測 (1)。
const PITCH_PLAIN = '新的一週開始了，大家準備好了嗎？我們這邊每天早上都會一起討論方向，上個月很多朋友都有不錯的成果，想了解的朋友可以私下聊聊看喔。';
// 12/14 礦工群實際話術（無個資）：(2) 字庫要直接認得。
const PITCH_LURE01 = '新的一週又要開始啦～📈週一早盤還沒想好要怎麼操作的朋友，可以進社團一起交流看看喔！上週跟著社團一起研究盤勢、分享操作方向，連續五天都有不錯的收穫，真的很開心！大家一起加油，希望這週也能有好的表現～😊';
const INVITE = 'https://line.me/ti/g2/FkReadGrp1127';

// ── (1) 同一人先被兩個模型判詐騙，再貼一般群邀請 ──
test('踢人群：同一人先貼兩個模型都判詐騙的文字，再貼一般群邀請 → 不再當一般群放行，踢＋刪', async () => {
  const r = await go({ answer: 'SCAM\n測試', phases: [
    { live: [by('p1', 'cA', 'x', PITCH_PLAIN)], until: signalled('p1'), label: '引流文判完' },
    { live: [by('i1', 'cA', 'x', INVITE)], until: (s) => kickedIds(s).has('i1') && deletedIds(s).has('i1'), label: '邀請被踢' },
  ] });
  assert.ok(kickedIds(r).has('i1'), acts(r, 'i1').join(','));
  assert.ok(deletedIds(r).has('i1'), acts(r, 'i1').join(','));
  const ov = r.logs.find((x) => x.messageId === 'i1' && x.action === 'nonscam-invite-overridden');
  assert.ok(ov, acts(r, 'i1').join(','));
  assert.equal(ov.reason, 'sender-scam-signal'); assert.equal(ov.signalMessageId, 'p1');
  assert.equal(r.logs.filter((x) => x.messageId === 'i1' && x.action === 'nonscam-invite-overridden').length, 1, '同一則只記一次');
  assert.ok(!r.logs.some((x) => x.messageId === 'i1' && x.reason === 'nonscam-invite'), acts(r, 'i1').join(','));
});
test('踢人群：同一人先被判詐騙，再貼一般群 QR → 不再當一般群放行（不記 nonscam 略過）', async () => {
  const r = await go({ answer: 'SCAM\n測試', media: { q1: await qrPng(INVITE) }, phases: [
    { live: [by('p2', 'cA', 'y', PITCH_PLAIN)], until: signalled('p2'), label: '引流文判完' },
    { live: [pic('q1', 'cA', 'y')], until: (s) => deletedIds(s).has('q1') || kickedIds(s).has('q1'), label: 'QR 被處置' },
  ] });
  assert.ok(deletedIds(r).has('q1') || kickedIds(r).has('q1'), acts(r, 'q1').join(','));
  assert.ok(r.logs.some((x) => x.messageId === 'q1' && x.action === 'nonscam-invite-overridden'), acts(r, 'q1').join(','));
  assert.ok(!r.logs.some((x) => x.messageId === 'q1' && x.reason === 'nonscam-invite'), acts(r, 'q1').join(','));
});
test('別人被判詐騙、這個人只貼一般群邀請 → 照舊放行（看人不看群）', async () => {
  const r = await go({ answer: 'SCAM\n測試', phases: [
    { live: [by('p3', 'cA', 'other', PITCH_PLAIN)], until: signalled('p3'), label: '引流文判完' },
    { live: [by('i3', 'cA', 'z', INVITE)], until: nonscamSeen('i3'), label: '一般群判定' },
  ] });
  noKickNoDelete(r, 'i3');
  assert.ok(!hasLog(r, 'nonscam-invite-overridden', 'i3'));
});
test('在別的群被判詐騙、到踢人群貼一般群邀請 → 照舊放行（只看同一群）', async () => {
  const r = await go({ answer: 'SCAM\n測試', phases: [
    { live: [by('p4', 'cN', 'w', PITCH_PLAIN)], until: signalled('p4'), label: '引流文判完' },
    { live: [by('i4', 'cA', 'w', INVITE)], until: nonscamSeen('i4'), label: '一般群判定' },
  ] });
  noKickNoDelete(r, 'i4');
  assert.ok(!hasLog(r, 'nonscam-invite-overridden', 'i4'));
});
test('senderSignalMinutes:0 → 關閉：不記紀錄，同一人的一般群邀請照舊放行', async () => {
  const r = await go({ answer: 'SCAM\n測試', config: { highRisk9: { senderSignalMinutes: 0 } }, phases: [
    { live: [by('p5', 'cA', 'v', PITCH_PLAIN)], until: (s) => s.logs.some((x) => x.messageId === 'p5' && x.zeroScoreScamReviewed === true), label: '引流文判完' },
    { live: [by('i5', 'cA', 'v', INVITE)], until: nonscamSeen('i5'), label: '一般群判定' },
  ] });
  assert.ok(!hasLog(r, 'sender-scam-signal'));
  noKickNoDelete(r, 'i5');
});
test('模型沒判詐騙（第一層 OK）→ 不記紀錄，一般群邀請照舊放行', async () => {
  const r = await go({ phases: [
    { live: [by('p6', 'cA', 'u', PITCH_PLAIN)] },
    { live: [by('i6', 'cA', 'u', INVITE)], until: nonscamSeen('i6'), label: '一般群判定' },
  ] });
  assert.ok(!hasLog(r, 'sender-scam-signal', 'p6'), acts(r, 'p6').join(','));
  noKickNoDelete(r, 'i6');
});

// ── (2) 那段盤勢引流文本身 → 9 分（超高分類別「股票推薦群」共用 stock-lure9 的單則判斷，比 stockLure9 先接手）──
const hr9Silent = (s, id) => hasLog(s, 'high-risk9-removed-silent', id) && hasLog(s, 'high-risk9-deleted', id);
const hr9Notice = (s, id) => s.logs.some((x) => x.messageId === id && x.action === 'notified' && x.kind === 'high-risk-99');
test('lure01 盤勢引流文在踢人群 → 9 分「股票推薦群」靜默踢＋刪；只通知群標 9.9 分不踢', async () => {
  const r = await go({ live: [by('L1', 'cA', 'lure01', PITCH_LURE01), by('L2', 'cN', 'lure012', PITCH_LURE01)],
    phases: [{ until: (s) => hr9Silent(s, 'L1') && hr9Notice(s, 'L2'), label: '股票引流處置' }] });
  const flag = r.logs.find((x) => x.messageId === 'L1' && x.verdict === 'HIGH_RISK9');
  assert.ok(flag?.categories?.includes('股票推薦群'), acts(r, 'L1').join(','));
  assert.ok(kickedIds(r).has('L1'), acts(r, 'L1').join(','));
  assert.ok(deletedIds(r).has('L1'), acts(r, 'L1').join(','));
  assert.ok(!kickedIds(r).has('L2'), acts(r, 'L2').join(','));
  assert.ok(!deletedIds(r).has('L2'), acts(r, 'L2').join(','));
  assert.equal(r.sends.filter((f) => f.chatId === 'cA').length, 0, `踢人群靜默踢，不發通知：${JSON.stringify(r.sends)}`);
});
// ── (3) 通知：同一人（同社群所有子群）只提醒一次、踢人回應只發一次、沒權限只 @ 管理員一次、@ 發文帳號 ──
// 維護者 12/14：「相同的群組子群如果有相同的就不再額外進行標註回應，只需要發布一次踢人回應就可以了，避免連續發文造成我的帳號連續回應被鎖」
//            「同一人連續張貼的詐騙，直接踢掉 只需進行一次提醒 不要連續貼，沒有管理員權限的需要標注管理員一次 不要連續發文，最好是連詐騙的id 也使用@標注該用戶」
// cA2＝和 cA 同一個社群的子群（社群成員 ID 整個社群共用，測試用同一個 p 開頭 ID 表示同一人）；cB、cB2＝同一個社群裡本帳號不是管理員、不能刪的兩個子群（不在 SELF 歷史裡）。
// 同一群連貼兩則「文字」原本就有 notifyOnce（同群同人文字類只發第一則）；這裡測它管不到的：先文字後 QR 圖、跨子群、踢過之後。
const NCHATS = ['cA', 'cA2', 'cN', 'cB', 'cB2'];
const ADMINS3 = [{ id: 'pAdm', name: '管理大大' }, { id: 'pAdm2', name: '管理二號' }, { id: 'pAdm3', name: '管理三號' }];
const ncfg = (extra = {}, admins = ADMINS) => cfg({
  ...extra,
  groupPolicies: { cA: { kickMode: 'kick' }, cA2: { kickMode: 'kick' }, ...(extra.groupPolicies ?? {}) },
  shortUrlGroupInvite: { kickChats: ['cA', 'cA2'] },
  questionRedact: { noDeleteChats: ['cB', 'cB2'] },
  notify: { enabled: true, chats: NCHATS, admins: Object.fromEntries(NCHATS.map((c) => [c, admins])), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, ...(extra.notify ?? {}) },
});
const nAdminMsgs = (admins = ADMINS) => NCHATS.flatMap((c) => admins.map((a) => msg(`adm-${a.id}-${c}`, { channelId: c, senderId: a.id, senderName: a.name, senderRole: 'admin', text: '歡迎新朋友' })));
const NSELF = ['cA', 'cA2', 'cN'].map((c) => ({ messageId: `self-${c}`, channelId: c, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }));
// speakingAdmins：只有這些管理員在群裡講過話（其他人只在設定的 notify.admins 名單上，守衛沒看過他講話）。
const ngo = (opts = {}) => runGuard({ extraChannels: ['cN', 'cA2', 'cB', 'cB2'], history: NSELF, ...opts, config: ncfg(opts.config ?? {}, opts.admins), live: [...nAdminMsgs(opts.speakingAdmins ?? opts.admins), ...(opts.live ?? [])] });
const sendsIn = (r, chat) => r.sends.filter((f) => f.chatId === chat);
const LUX = 'https://line.me/ti/g2/FkLuxGrp1127';
const PORN = 'https://line.me/ti/g2/FkPornGrp1127';

test('沒權限的群：同一人先貼詐騙邀請、再貼 QR 圖 → 只發一則、@ 管理員一次，也 @ 發文帳號', async () => {
  const r = await ngo({ media: { b2: await qrPng(PORN) }, phases: [
    { live: [by('b1', 'cB', 'nb', LUX)], until: (s) => sendsIn(s, 'cB').length >= 1, label: '第一則通知' },
    { live: [pic('b2', 'cB', 'nb')], until: (s) => hasLog(s, 'notify-person-suppressed', 'b2'), label: '第二則不再發' },
  ] });
  const sent = sendsIn(r, 'cB');
  assert.equal(sent.length, 1, JSON.stringify(sent));
  const ids = (sent[0].mentions ?? []).map((m) => m.userId);
  assert.ok(ids.includes('pAdm'), JSON.stringify(sent[0]));
  assert.ok(ids.includes('p-nb'), JSON.stringify(sent[0]));
  const m = sent[0].mentions.find((x) => x.userId === 'p-nb');
  assert.equal(sent[0].text.slice(m.start, m.end), '@路人nb');
  assert.match(sent[0].text, /@路人nb 請大家認明這個帳號/);
  const sup = r.logs.find((x) => x.messageId === 'b2' && x.action === 'notify-person-suppressed');
  assert.equal(sup.reason, 'already-noticed'); assert.equal(sup.firstMessageId, 'b1');
});
test('開關 personOnceMinutes:0 → 舊行為：同一人先文字後 QR 圖各發一則', async () => {
  const r = await ngo({ config: { notify: { personOnceMinutes: 0 } }, media: { b4: await qrPng(PORN) }, phases: [
    { live: [by('b3', 'cB', 'nc', LUX)], until: (s) => sendsIn(s, 'cB').length >= 1, label: '第一則通知' },
    { live: [pic('b4', 'cB', 'nc')], until: (s) => sendsIn(s, 'cB').length >= 2, label: '第二則通知' },
  ] });
  assert.equal(sendsIn(r, 'cB').length, 2);
  assert.ok(!hasLog(r, 'notify-person-suppressed'));
});
test('同社群兩個子群（都沒權限）：同一人各貼一則 → 只在第一個子群發一則；關掉開關則兩邊各一則', async () => {
  const live = [
    { live: [by('x1', 'cB', 'nx', LUX)], until: (s) => sendsIn(s, 'cB').length >= 1, label: '第一個子群通知' },
    { live: [by('x2', 'cB2', 'nx', PORN)], label: '第二個子群' },
  ];
  const on = await ngo({ phases: [live[0], { ...live[1], until: (s) => hasLog(s, 'notify-person-suppressed', 'x2') }] });
  assert.equal(sendsIn(on, 'cB').length, 1); assert.equal(sendsIn(on, 'cB2').length, 0, JSON.stringify(sendsIn(on, 'cB2')));
  const off = await ngo({ config: { notify: { personOnceMinutes: 0 } }, phases: [live[0], { ...live[1], until: (s) => sendsIn(s, 'cB2').length >= 1 }] });
  assert.equal(sendsIn(off, 'cB').length, 1); assert.equal(sendsIn(off, 'cB2').length, 1);
});
test('開關 mentionSender:false → 不 @ 發文帳號（管理員照 @）', async () => {
  const r = await ngo({ config: { notify: { mentionSender: false } }, live: [by('b5', 'cB', 'nd', LUX)], phases: [{ until: (s) => sendsIn(s, 'cB').length >= 1, label: '通知' }] });
  const sent = sendsIn(r, 'cB')[0];
  const ids = (sent.mentions ?? []).map((x) => x.userId);
  assert.ok(ids.includes('pAdm') && !ids.includes('p-nd'), JSON.stringify(sent));
  assert.doesNotMatch(sent.text, /請大家認明這個帳號/);
});
// ── 12/14 第三則（維護者「如果沒有權限 那就一定要@管理員 +詐騙者」）──
test('沒權限的群、管理員 3 位 → 3 位管理員＋發文帳號都 @（發文帳號不佔名額、不讓位）', async () => {
  const r = await ngo({ admins: ADMINS3, live: [by('b6', 'cB', 'ne', LUX)], phases: [{ until: (s) => sendsIn(s, 'cB').length >= 1, label: '通知' }] });
  const sent = sendsIn(r, 'cB')[0];
  const ids = (sent.mentions ?? []).map((x) => x.userId);
  assert.deepEqual(ids, ['pAdm', 'pAdm2', 'pAdm3', 'p-ne'], JSON.stringify(sent));
  assert.match(sent.text, /@路人ne 請大家認明這個帳號/);
  const n = r.logs.find((x) => x.action === 'notified' && x.chatId === 'cB');
  assert.equal(n.noPermission, true); assert.deepEqual(n.mentionedIds, ['pAdm', 'pAdm2', 'pAdm3', 'p-ne']);
});
const QUIET = { id: 'pQuiet', name: '安靜管理員' };
test('沒權限的群、有位管理員守衛沒看過他講話 → 照樣先 @ 他；LINE 服務退回 → 改 @ 講過話的管理員＋發文帳號', async () => {
  const rejectQuiet = (f) => ((f.mentions ?? []).some((m) => m.userId === 'pQuiet') ? { type: 'error', code: 'INVALID_REQUEST' } : undefined);
  const r = await ngo({ admins: [...ADMINS, QUIET], speakingAdmins: ADMINS, sendAnswer: rejectQuiet, live: [by('q1', 'cB', 'nq', LUX)], phases: [{ until: (s) => hasLog(s, 'notified', 'q1'), label: '通知' }] });
  const sent = sendsIn(r, 'cB');
  assert.deepEqual(sent.map((f) => (f.mentions ?? []).map((m) => m.userId)), [['pAdm', 'pQuiet', 'p-nq'], ['pAdm', 'p-nq']], JSON.stringify(sent));
  assert.ok(sent.every((f) => f.replyTo === 'q1'), '都引用那則詐騙訊息');
  assert.doesNotMatch(sent[1].text, /安靜管理員/);
  const n = r.logs.find((x) => x.action === 'notified' && x.messageId === 'q1');
  assert.equal(n.mentionNote, 'forced-try'); assert.deepEqual(n.mentionedIds, ['pAdm', 'p-nq']); assert.equal(n.attempts, 2);
});
test('沒權限的群、管理員都沒在守衛面前講過話，但 LINE 服務准（500 則內講過）→ 第一次就 @ 到管理員＋發文帳號', async () => {
  const r = await ngo({ admins: [QUIET], speakingAdmins: [], live: [by('q2', 'cB', 'nr', LUX)], phases: [{ until: (s) => hasLog(s, 'notified', 'q2'), label: '通知' }] });
  const sent = sendsIn(r, 'cB');
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.deepEqual((sent[0].mentions ?? []).map((m) => m.userId), ['pQuiet', 'p-nr']);
});
test('沒權限的群、冒充管理員的公告 → @ 管理員＋「@發文帳號」（點下去是冒充者本人），不寫出仿冒的名字', async () => {
  const fake = msg('i1', { channelId: 'cB', senderId: 'p-imp', senderName: '管理員小周', text: '請各位注意一下，本群要關閉請移到新群' });
  const r = await ngo({ live: [fake], phases: [{ until: (s) => hasLog(s, 'notified', 'i1'), label: '通知' }] });
  const sent = sendsIn(r, 'cB').at(-1);
  const ids = (sent.mentions ?? []).map((m) => m.userId);
  assert.deepEqual(ids, ['pAdm', 'p-imp'], JSON.stringify(sent));
  const m = sent.mentions.find((x) => x.userId === 'p-imp');
  assert.equal(sent.text.slice(m.start, m.end), '@發文帳號');
  assert.ok(!sent.text.includes('管理員小周'), sent.text);
});
test('交易群式設定（mention:false，維護者 10/19「通知不 @ 管理員」）照舊不 @ 管理員，但發文帳號照 @', async () => {
  const r = await ngo({ config: { groupPolicies: { cB: { mention: false } } }, live: [by('w1', 'cB', 'nw', LUX)], phases: [{ until: (s) => hasLog(s, 'notified', 'w1'), label: '通知' }] });
  const sent = sendsIn(r, 'cB')[0];
  assert.deepEqual((sent.mentions ?? []).map((m) => m.userId), ['p-nw'], JSON.stringify(sent));
});
test('踢人群踢不掉（LINE 回 FORBIDDEN）→ 這次等於沒權限：通知 @ 管理員＋發文帳號', async () => {
  const r = await ngo({ removeAnswer: { type: 'error', code: 'FORBIDDEN' }, live: [by('k1', 'cA', 'nk', LUX)], phases: [{ until: (s) => hasLog(s, 'kickFailed', 'k1') && s.logs.some((x) => x.messageId === 'k1' && (x.action === 'notified' || x.action === 'notify-failed')), label: '踢不掉後通知' }] });
  const n = r.logs.find((x) => x.action === 'notified' && x.messageId === 'k1');
  assert.ok(n, acts(r, 'k1').join(','));
  assert.equal(n.noPermission, true);
  assert.deepEqual(n.mentionedIds, ['pAdm', 'p-nk'], JSON.stringify(n));
});
test('踢人群：同一人先收過一則沒 @ 管理員的提醒（一般群 QR），之後踢不掉 → 再准一則 @ 管理員＋發文帳號（只准一次）', async () => {
  const r = await ngo({ removeAnswer: { type: 'error', code: 'FORBIDDEN' }, media: { e1: await qrPng(INVITE) }, phases: [
    { live: [pic('e1', 'cA', 'ne1')], until: (s) => hasLog(s, 'notified', 'e1'), label: '第一則（QR 提醒）' },
    { live: [by('e2', 'cA', 'ne1', LUX)], until: (s) => hasLog(s, 'kickFailed', 'e2') && s.logs.some((x) => x.messageId === 'e2' && /^(notified|notify-failed|notify-person-suppressed|notify-once-suppressed)$/.test(x.action)), label: '踢不掉後' },
  ] });
  const first = r.logs.find((x) => x.action === 'notified' && x.messageId === 'e1');
  assert.ok(!(first.mentionedIds ?? []).includes('pAdm'), '第一則（能踢人的群）不 @ 管理員');
  assert.ok(hasLog(r, 'notify-person-escalated', 'e2'), acts(r, 'e2').join(','));
  const n = r.logs.find((x) => x.action === 'notified' && x.messageId === 'e2');
  assert.ok(n, acts(r, 'e2').join(','));
  assert.deepEqual(n.mentionedIds, ['pAdm', 'p-ne1'], JSON.stringify(n));
});
test('對照：踢人群踢成功 → 照舊不 @ 管理員（只回報已移出）', async () => {
  const r = await ngo({ live: [by('k2', 'cA', 'nk2', LUX)], phases: [{ until: (s) => hasLog(s, 'removed', 'k2'), label: '踢出' }] });
  for (const f of sendsIn(r, 'cA')) assert.ok(!(f.mentions ?? []).some((m) => m.userId === 'pAdm'), JSON.stringify(f));
});
test('踢人群：同一人踢過後，同社群子群他剛貼的訊息只靜默刪，不再踢、不再發文；踢人回應只有一則', async () => {
  const r = await ngo({ answer: 'SCAM\n測試', phases: [
    { live: [by('s1', 'cA', 'ns', PITCH_PLAIN)], until: signalled('s1'), label: '引流文判完' },
    { live: [by('s2', 'cA', 'ns', INVITE)], until: (s) => kickedIds(s).has('s2') && hasLog(s, 'removed', 's2'), label: '踢出' },
    { live: [by('s3', 'cA2', 'ns', LUX)], until: (s) => s.logs.some((x) => x.messageId === 's3' && /followup-deleted$/.test(x.action)), label: '子群靜默刪' },
  ] });
  assert.equal(r.removes.length, 1, `只踢一次：${JSON.stringify(r.removes)}`);
  assert.ok(deletedIds(r).has('s3'), acts(r, 's3').join(','));
  assert.equal(r.logs.find((x) => x.messageId === 's3' && /followup-deleted$/.test(x.action)).via, 'community');
  assert.equal(sendsIn(r, 'cA2').length, 0, JSON.stringify(sendsIn(r, 'cA2')));
  assert.ok(sendsIn(r, 'cA').length <= 1, JSON.stringify(sendsIn(r, 'cA')));
});
test('9 分靜默踢之後：同一人在子群的訊息靜默刪，兩個群都不發任何通知', async () => {
  const r = await ngo({ phases: [
    { live: [by('l1', 'cA', 'nl', PITCH_LURE01)], until: (s) => hasLog(s, 'high-risk9-removed-silent', 'l1'), label: '9 分靜默踢' },
    { live: [by('l2', 'cA2', 'nl', LUX)], until: (s) => s.logs.some((x) => x.messageId === 'l2' && /followup-deleted$/.test(x.action)), label: '子群靜默刪' },
  ] });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.equal(sendsIn(r, 'cA').length + sendsIn(r, 'cA2').length, 0, JSON.stringify(r.sends));
});
test('只通知群：同一人第二次貼別群邀請 → 不再當一般群放行（重複引流），整段最多一則通知', async () => {
  const r = await ngo({ phases: [
    { live: [by('n1', 'cN', 'nn', INVITE)], until: nonscamSeen('n1'), label: '第一則一般群' },
    { live: [by('n2', 'cN', 'nn', 'https://url.kr/NsRead')], until: (s) => hasLog(s, 'nonscam-invite-overridden', 'n2'), label: '第二則改判' },
  ] });
  const ov = r.logs.find((x) => x.messageId === 'n2' && x.action === 'nonscam-invite-overridden');
  assert.equal(ov.reason, 'repeat-invite'); assert.equal(ov.signalMessageId, 'n1');
  assert.ok(deletedIds(r).has('n2'), acts(r, 'n2').join(','));
  assert.ok(!r.logs.some((x) => x.messageId === 'n2' && x.reason === 'nonscam-invite'), acts(r, 'n2').join(','));
  assert.ok(sendsIn(r, 'cN').length <= 1, JSON.stringify(sendsIn(r, 'cN')));
});

test('修改前的字庫認不得這段（對照組）：同一段換掉盤勢字與社團字 → 不成立 9 分', async () => {
  const masked = PITCH_LURE01.replace('早盤', '早上').replace('盤勢', '方向').replace('分享操作方向', '分享心得').replace('進社團', '聊聊');
  const r = await go({ live: [by('M1', 'cA', 'm', masked)] });
  assert.ok(!r.logs.some((x) => x.messageId === 'M1' && x.verdict === 'HIGH_RISK9'), acts(r, 'M1').join(','));
  noKickNoDelete(r, 'M1');
});
