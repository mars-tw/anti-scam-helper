// 士軒 11/27 09:01（Grok Bot 轉述）「只要不符合詐騙特徵的群組也可以不踢不刪文」回歸測試（先寫測試再改程式）。
// 全假資料（假 ID、假網域 .example.test、假邀請碼）、loopback 假 LINE／LLM、mock 展開，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import QRCode from 'qrcode';
import { hr9Config, hr9NonScamInvite } from '../guard/high-risk9.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-nonscam-invite-1127.mjs', import.meta.url).href;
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
  const dir = mkdtempSync(join(ROOT, '.nonscam-invite-1127-'));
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
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    // 反詐 11/14：刪除節流（預設 3 秒）只在 guard-delete-pace-1114 測；既有 e2e 時序不受影響。
    config.deletePace ??= { minGapMs: 0 };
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
// cA＝踢人群（groupPolicies kick＋shortUrlGroupInvite.kickChats）；cN＝只通知群、本帳號有刪除權限；cH＝Hao 型（列在 no-kick-chats）；
// cW＝warnOnly（上井型）；cB＝沒刪除權限（noDeleteChats）；cL＝learnOnly；cX＝kickScope.excludeChats。
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const CHATS = ['cA', 'cN', 'cH', 'cW', 'cB', 'cL', 'cX'];
const cfg = (extra = {}) => ({
  kickMode: 'notify', impersonation: { kick: false, kickWithInvite: false }, qr: { enabled: true, allow: [], kickOnConfirmed: false },
  shortUrlGroupInvite: { kickChats: ['cA'] }, scamLink: { deleteOnConfirmed: true }, unrecognizedLink: { enabled: true },
  protectedNames: ['Hao0321'], protectedIds: [{ name: 'Hao0321', ids: ['pHaoReal'] }],
  groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true }, cL: { learnOnly: true } },
  kickScope: { excludeChats: ['cX'] }, questionRedact: { noDeleteChats: ['cB'] },
  notify: { enabled: true, chats: CHATS, admins: Object.fromEntries(CHATS.map((c) => [c, ADMINS])), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
  highRisk9: { curlFallback: false, newcomerInvite: { enabled: false }, ...(extra.highRisk9 ?? {}) }, // 12/31 規則 2（新面孔貼社群先刪）另有測試；這裡驗 11/27 原規則
});
const ADMIN_MSGS = CHATS.map((c) => msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
const SELF = CHATS.map((c) => ({ messageId: `self-${c}`, channelId: c, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }));
const setup = (dir) => writeFileSync(join(dir, 'no-kick-chats'), 'cH\n');
const qrPng = async (s) => (await QRCode.toBuffer(s, { width: 300 })).toString('base64');
const go = (live, opts = {}) => runGuard({ extraChannels: CHATS.filter((c) => c !== 'cA' && c !== 'cB'), setup, history: SELF, ...opts, config: cfg(opts.config ?? {}), live: [...ADMIN_MSGS, ...live] });
const who = (id) => ({ senderId: `p-${id}`, senderName: `路人${id}` });
const say = (id, chat, text, extra = {}) => msg(id, { channelId: chat, ...who(id), text, ...extra });
const pic = (id, chat) => msg(id, { channelId: chat, ...who(id), contentType: 'IMAGE' });
const deletedIds = (r) => new Set([...r.deletes.map((f) => f.messageId), ...r.removes.filter((f) => f.deleteMessage === true).map((f) => f.messageId)]);
const kickedIds = (r) => new Set(r.removes.map((f) => f.messageId));
const acts = (r, id) => r.logs.filter((x) => x.messageId === id).map((x) => x.action + (x.reason ? `(${x.reason})` : ''));
function noKickNoDelete(r, id) {
  assert.ok(!kickedIds(r).has(id), `不准踢 ${id}\n${acts(r, id)}`);
  assert.ok(!deletedIds(r).has(id), `不准刪 ${id}\n${acts(r, id)}`);
  assert.ok(!r.logs.some((x) => x.messageId === id && /^(removed|high-risk9-kick|.*-deleted)$/.test(x.action) && !/notice-skipped/.test(x.action)), `實際動作紀錄不能有刪踢 ${id}\n${acts(r, id)}`);
}
/** 沒刪沒踢就不能貼「已刪除／已移出」這種不實通知。 */
function noFalseClaim(r, chatId, id) {
  const bad = r.sends.filter((f) => f.chatId === chatId && /已刪除|移出|已將/.test(String(f.text)) && String(f.text).includes(`路人${id}`));
  assert.equal(bad.length, 0, `不能宣稱已刪或已踢：${JSON.stringify(bad)}`);
  const nine = r.sends.filter((f) => f.chatId === chatId && /9\.9 分詐騙/.test(String(f.text)) && /分享其他社群/.test(String(f.text)));
  assert.equal(nine.length, 0, `一般群邀請不能再標 9.9 分分享其他社群：${JSON.stringify(nine)}`);
}
function kickAndDelete(r, id) {
  assert.ok(kickedIds(r).has(id), `要踢 ${id}\n${acts(r, id)}`);
  assert.ok(deletedIds(r).has(id), `要刪 ${id}\n${acts(r, id)}`);
}
const nonscamLogged = (r, id) => r.logs.some((x) => x.messageId === id && /nonscam-invite$/.test(x.action));
const nonscamDone = (...ids) => (s) => ids.every((id) => nonscamLogged(s, id));

// ── A. 一般群邀請：不踢、不刪，最多通知 ──
for (const chat of ['cA', 'cN', 'cH']) {
  test(`一般群邀請（文字直貼，讀到正常群名）在 ${chat} → 不踢不刪`, async () => {
    const r = await go([say(`t1${chat}`, chat, '大家可以加這個讀書會 https://line.me/ti/g2/FkReadGrp1127')], { done: nonscamDone(`t1${chat}`) });
    noKickNoDelete(r, `t1${chat}`); noFalseClaim(r, chat, `t1${chat}`);
    const log = r.logs.find((x) => x.messageId === `t1${chat}` && x.action === 'high-risk9-nonscam-invite');
    assert.ok(log, acts(r, `t1${chat}`).join(','));
    assert.equal(log.invites, 1); assert.equal(log.read, 1);
  });
  test(`只貼一般群邀請連結（沒附文字）在 ${chat} → 不踢不刪`, async () => {
    const r = await go([say(`t2${chat}`, chat, 'https://line.me/ti/g2/FkPhotoGrp1127')], { done: nonscamDone(`t2${chat}`) });
    noKickNoDelete(r, `t2${chat}`); noFalseClaim(r, chat, `t2${chat}`);
  });
  test(`短網址展開成一般群邀請在 ${chat} → 不踢不刪`, async () => {
    const r = await go([say(`t3${chat}`, chat, '讀書會在這 https://url.kr/NsRead')], { done: nonscamDone(`t3${chat}`) });
    noKickNoDelete(r, `t3${chat}`); noFalseClaim(r, chat, `t3${chat}`);
  });
  test(`QR 解出一般群邀請在 ${chat}（覆核模型就算回 SCAM）→ 不踢不刪`, async () => {
    const r = await go([pic(`t4${chat}`, chat)], { media: { [`t4${chat}`]: await qrPng('https://line.me/ti/g2/FkReadGrp1127') }, done: nonscamDone(`t4${chat}`) });
    noKickNoDelete(r, `t4${chat}`); noFalseClaim(r, chat, `t4${chat}`);
    assert.ok(r.logs.some((x) => x.messageId === `t4${chat}` && x.action === 'qr-nonscam-invite'));
  });
}
test('一般群邀請、第一層與覆核模型都回 SCAM → 仍不踢不刪（模型單獨不算詐騙特徵）', async () => {
  const r = await go([say('t5', 'cA', 'https://line.me/ti/g2/FkReadGrp1127'), say('t5n', 'cN', 'https://line.me/ti/g2/FkReadGrp1127')], { answer: 'SCAM\n測試', done: nonscamDone('t5', 't5n') });
  noKickNoDelete(r, 't5'); noKickNoDelete(r, 't5n');
});
test('一般群邀請：通知照既有流程（同一則最多標一次），不貼 9.9 分', async () => {
  const r = await go([say('t6', 'cN', 'https://line.me/ti/g2/FkReadGrp1127')], { done: nonscamDone('t6') });
  noKickNoDelete(r, 't6');
  assert.ok(r.sends.filter((f) => f.chatId === 'cN').length <= 1, JSON.stringify(r.sends));
  assert.equal(r.sends.filter((f) => /9\.9/.test(String(f.text))).length, 0, JSON.stringify(r.sends));
});

// ── B. 五類照踢照刪（含 Hao 型三群：只通知群、no-kick-chats 群）──
const FIVE = [['lux', 'FkLuxGrp1127', '假精品'], ['porn', 'FkPornGrp1127', '色情'], ['stock', 'FkStockGrp1127', '股票推薦群'], ['move', 'FkMoveGrp1127', '換群'], ['new', 'FkNewGrp1127', '新群']];
for (const [k, code, cat] of FIVE) {
  test(`五類「${cat}」群邀請在 cA／cN／cH → 照舊踢＋刪`, async () => {
    const ids = ['cA', 'cN', 'cH'].map((c) => `f-${k}-${c}`);
    const r = await go(ids.map((id, i) => say(id, ['cA', 'cN', 'cH'][i], `https://line.me/ti/g2/${code}`)), { done: (s) => ids.every((id) => kickedIds(s).has(id) && deletedIds(s).has(id)) });
    for (const id of ids) { kickAndDelete(r, id); assert.ok(!nonscamLogged(r, id)); }
    const flag = r.logs.find((x) => x.messageId === ids[0] && x.action === 'high-risk9-flag');
    assert.ok(flag.categories.includes(cat), JSON.stringify(flag));
  });
}
test('短網址展開成五類（假精品、股票）群邀請 → 照舊踢＋刪', async () => {
  const r = await go([say('s1', 'cA', '快看 https://url.kr/NsLux'), say('s2', 'cN', '快看 https://url.kr/NsStock')], { done: (s) => ['s1', 's2'].every((id) => kickedIds(s).has(id) && deletedIds(s).has(id)) });
  kickAndDelete(r, 's1'); kickAndDelete(r, 's2');
});
test('QR 解出五類（假精品）群邀請 → 不算一般群，照舊處置（踢人群踢）', async () => {
  const r = await go([pic('q1', 'cA')], { media: { q1: await qrPng('https://line.me/ti/g2/FkLuxGrp1127') }, done: (s) => kickedIds(s).has('q1') });
  assert.ok(kickedIds(r).has('q1')); assert.ok(!nonscamLogged(r, 'q1'));
});
test('文字有高獲利老師＋一般群邀請 → 有詐騙特徵，照舊處置（不套用一般群）', async () => {
  const r = await go([say('k1', 'cA', '王老師帶你穩賺 月入30萬 https://line.me/ti/g2/FkReadGrp1127')], { done: (s) => kickedIds(s).has('k1') });
  kickAndDelete(r, 'k1'); assert.ok(!nonscamLogged(r, 'k1'));
});
test('一則裡一般群＋五類群兩個邀請 → 不套用一般群，照舊踢＋刪', async () => {
  const r = await go([say('k2', 'cA', 'https://line.me/ti/g2/FkReadGrp1127 還有 https://line.me/ti/g2/FkLuxGrp1127')], { done: (s) => kickedIds(s).has('k2') });
  kickAndDelete(r, 'k2'); assert.ok(!nonscamLogged(r, 'k2'));
});

// ── C. scamDomains、冒充管理員照舊 ──
test('已知詐騙網域（scamDomains）＋一般群邀請 → 不套用一般群，照舊刪', async () => {
  const r = await go([say('d1', 'cA', '會員 https://scamshop.example.test/x 群 https://line.me/ti/g2/FkReadGrp1127'), say('d2', 'cN', '會員 https://scamshop.example.test/x 群 https://line.me/ti/g2/FkReadGrp1127')],
    { config: { scamDomains: ['scamshop.example.test'] }, done: (s) => deletedIds(s).has('d1') && deletedIds(s).has('d2') });
  assert.ok(deletedIds(r).has('d1')); assert.ok(deletedIds(r).has('d2'));
  assert.ok(!nonscamLogged(r, 'd1')); assert.ok(!nonscamLogged(r, 'd2'));
});
// 士軒 11/27 12:07／12:08＋Grok Bot 13:35 裁定（冒名收窄，highRisk9.impersonationNarrowScope 預設開）：只是名字像受保護管理員、暱稱沒寫管理員／小編、貼的是一般群（非五類）→ 不刪、不踢（舊的 forged-name-delete 也一樣）。
const narrowSkipped = (s, id) => s.logs.some((x) => x.messageId === id && /^(impersonation-invite-narrow-skip|forged-name-narrow-skip|high-risk9-impersonation-hold)$/.test(x.action));
test('冒充管理員（名字＋符號尾碼仿 Hao）貼一般群邀請在只通知群 → 收窄後不刪、不踢', async () => {
  const r = await go([msg('i1', { channelId: 'cN', senderId: 'pFakeHao', senderName: 'Hao0321c%', text: 'https://line.me/ti/g2/FkReadGrp1127' })], { done: (s) => narrowSkipped(s, 'i1') && s.logs.some((x) => x.messageId === 'i1' && /nonscam|none|notified|high-risk9/.test(x.action)) });
  assert.ok(!deletedIds(r).has('i1')); assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
});
test('零寬字元偽造 Hao 名貼一般群邀請 → 收窄後不刪、不踢（forged-name-delete 也不觸發）', async () => {
  const r = await go([msg('i2', { channelId: 'cH', senderId: 'pFakeHaoZw', senderName: 'Ha\u200bo0321', text: 'https://line.me/ti/g2/FkReadGrp1127' })], { done: (s) => s.logs.some((x) => x.messageId === 'i2' && x.action === 'forged-name-narrow-skip') });
  assert.ok(!deletedIds(r).has('i2')); assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
});

// ── D. 讀不到的邀請：不套用新規則，維持 9082e81 現狀 ──
const outcome = (r, id) => ({ kick: kickedIds(r).has(id), del: deletedIds(r).has(id) });
for (const [k, code] of [['dead', 'FkDeadGrp1127'], ['cf', 'FkCfGrp1127']]) {
  test(`讀不到的群邀請（${k === 'dead' ? 'LINE 回 404／已失效' : 'Cloudflare 擋'}）→ 不套用一般群，處置與開關關閉（9082e81）完全相同`, async () => {
    const live = ['cA', 'cN', 'cH'].map((c) => say(`u-${k}-${c}`, c, `https://line.me/ti/g2/${code}`));
    const on = await go(live);
    const off = await go(live, { config: { highRisk9: { nonScamInviteNoAction: false } } });
    for (const c of ['cA', 'cN', 'cH']) {
      const id = `u-${k}-${c}`;
      assert.ok(!nonscamLogged(on, id));
      assert.deepEqual(outcome(on, id), outcome(off, id), `${id}\non=${acts(on, id)}\noff=${acts(off, id)}`);
    }
  });
}
test('一般群＋讀不到的群兩個邀請 → 不套用一般群（還有沒讀到的）', async () => {
  const r = await go([say('u3', 'cN', 'https://line.me/ti/g2/FkReadGrp1127 https://line.me/ti/g2/FkDeadGrp1127')]);
  assert.ok(!nonscamLogged(r, 'u3'), acts(r, 'u3').join(','));
});
test('短網址展開成失效邀請 → 不套用一般群', async () => {
  const r = await go([say('u4', 'cN', 'https://url.kr/NsDead')]);
  assert.ok(!nonscamLogged(r, 'u4'), acts(r, 'u4').join(','));
});

// ── E. 上井 warnOnly、learnOnly、excludeChats、noDelete、kill switch 不變 ──
test('上井型 warnOnly（cW）：五類群邀請、一般群邀請都不刪不踢', async () => {
  const r = await go([say('w1', 'cW', 'https://line.me/ti/g2/FkLuxGrp1127'), say('w2', 'cW', 'https://line.me/ti/g2/FkReadGrp1127')]);
  noKickNoDelete(r, 'w1'); noKickNoDelete(r, 'w2');
});
test('learnOnly／excludeChats／沒刪除權限群：五類群邀請照舊不刪不踢', async () => {
  const r = await go([say('e1', 'cL', 'https://line.me/ti/g2/FkLuxGrp1127'), say('e2', 'cX', 'https://line.me/ti/g2/FkLuxGrp1127'), say('e3', 'cB', 'https://line.me/ti/g2/FkLuxGrp1127')]);
  noKickNoDelete(r, 'e1'); noKickNoDelete(r, 'e2');
  assert.ok(!deletedIds(r).has('e3'), acts(r, 'e3').join(','));
});
test('kill switch 開：五類群邀請也不刪不踢（照舊）', async () => {
  const r = await go([say('ks1', 'cA', 'https://line.me/ti/g2/FkLuxGrp1127')], { config: { enforcement: { killSwitch: true } } });
  noKickNoDelete(r, 'ks1');
});

// ── F. 開關：nonScamInviteNoAction:false → 回 9082e81 ──
test('開關關閉：一般群邀請在踢人群 → 回 9082e81（標分享其他社群，踢＋刪）', async () => {
  const r = await go([say('o1', 'cA', 'https://line.me/ti/g2/FkReadGrp1127')], { config: { highRisk9: { nonScamInviteNoAction: false } }, done: (s) => kickedIds(s).has('o1') && deletedIds(s).has('o1') });
  kickAndDelete(r, 'o1'); assert.ok(!nonscamLogged(r, 'o1'));
  assert.ok(r.logs.some((x) => x.messageId === 'o1' && x.action === 'high-risk9-flag' && x.categories.includes('非高活躍成員分享其他社群／老師')));
});
test('開關關閉：只通知群一般群邀請、短網址、QR → 回 9082e81（刪）', async () => {
  const r = await go([say('o2', 'cN', 'https://line.me/ti/g2/FkReadGrp1127'), say('o3', 'cN', 'https://url.kr/NsRead'), pic('o4', 'cH')],
    { config: { highRisk9: { nonScamInviteNoAction: false } }, media: { o4: await qrPng('https://line.me/ti/g2/FkReadGrp1127') }, done: (s) => ['o2', 'o3', 'o4'].every((id) => deletedIds(s).has(id)) });
  for (const id of ['o2', 'o3', 'o4']) assert.ok(deletedIds(r).has(id));
});

// ── G. 單元：判定函式與開關預設 ──
const READ_OK = (n) => Array.from({ length: n }, () => ({ domain: 'line-invite', kind: 'ok', invite: true }));
test('單元：開關預設開，設 false 才關', () => {
  assert.equal(hr9Config({}).nonScamInviteNoAction, true);
  assert.equal(hr9Config({ nonScamInviteNoAction: false }).nonScamInviteNoAction, false);
  assert.equal(hr9Config({ nonScamInviteNoAction: 0 }).nonScamInviteNoAction, true);
});
test('單元：每個邀請都讀到、沒有任何特徵 → ok', () => {
  const v = hr9NonScamInvite({ inviteUrls: ['https://line.me/ti/g2/A', 'https://line.me/ti/g2/B'], reads: READ_OK(2) });
  assert.deepEqual(v, { ok: true, reason: 'ok', invites: 2, read: 2 });
  assert.equal(hr9NonScamInvite({ inviteUrls: ['u', 'u'], reads: READ_OK(1) }).ok, true, '同一邀請重複貼只算一個');
});
test('單元（對抗）：任何特徵或讀不到 → 不算一般群', () => {
  const base = { inviteUrls: ['https://line.me/ti/g2/A'], reads: READ_OK(1) };
  const cases = [
    [{ inviteUrls: [] , reads: [] }, 'no-invite'],
    [{ ...base, ownInvite: true }, 'own-invite'],
    [{ ...base, categories: ['假精品'] }, 'categories'],
    [{ ...base, scamDomain: true }, 'scam-domain'],
    [{ ...base, knownTicket: true }, 'known-scam-invite'],
    [{ ...base, impersonation: true }, 'impersonation'],
    [{ ...base, lineOa: true }, 'line-oa'],
    [{ ...base, unrecognized: 1 }, 'unreadable-link'],
    [{ ...base, notExpanded: 1 }, 'not-expanded'],
    [{ inviteUrls: ['a', 'b', 'c', 'd'], reads: READ_OK(4), maxExpand: 3 }, 'not-expanded'],
    [{ ...base, reads: [{ domain: 'line-invite', kind: 'http-404', invite: true }] }, 'invite-unreadable'],
    [{ ...base, reads: [{ domain: 'line-invite', kind: 'cf-challenge', invite: true }] }, 'invite-unreadable'],
    [{ ...base, reads: [] }, 'invite-unreadable'],
    [{ inviteUrls: ['a', 'b'], reads: READ_OK(1) }, 'invite-unreadable'],
    [{ ...base, reads: [{ domain: 'url.kr', kind: 'ok', invite: true }] }, 'invite-unreadable'],
  ];
  for (const [input, reason] of cases) {
    const v = hr9NonScamInvite(input);
    assert.equal(v.ok, false, JSON.stringify(input));
    assert.equal(v.reason, reason, JSON.stringify(input));
  }
});
