// 12/31（維護者「新的詐騙」）：「您已被邀請加入「媽咪母嬰用品二手交流」！請點選以下連結加入社群！」＋短網址（supr.link 中間頁 → LINE 社群邀請）。
// 假二手交易社群：先拉人進二手群，再由假買家、假客服要人做金流／實名認證騙錢。社群介紹看起來很正常，以前被當成一般社群放過（不踢不刪）。
// 整合測試的假 LINE／假模型照 guard-travel-lure-20261228；邀請碼是假的（真的只放主機 scam-invites.json）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { secondhandLureGroup } from '../guard/fake-brand-group.mjs';
import { CAT_SECONDHAND, HIGH_RISK9_CATEGORIES, HR9_CONFIRMED_KICK, hr9Categories, hr9NonScamInvite } from '../guard/high-risk9.mjs';
import { actionReasons } from '../guard/action-reason.mjs';

const INVITE = '您已被邀請加入「媽咪母嬰用品二手交流」！請點選以下連結加入社群！\nhttps://supr.link/Fake31';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-secondhand-20261231.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && x.messageId === id);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.secondhand-20261231-'));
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
    // 第一層用 Claude 名稱：線上第一層就是 Claude（強的第一層：Claude 判詐騙＋覆核判詐騙 → 踢）。
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'claude-haiku-test', apiKeyEnv: '', timeoutSeconds: 2 };
    const ADMINS = [{ id: 'pAdm', name: '群主' }];
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, model: 'muse-spark-test', baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      // cA＝踢人群；cW＝只警告的群（只發通知，不刪不踢）。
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
    for (const c of ['cA', 'cW']) send(msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '群主', senderRole: 'admin', text: '歡迎新朋友' }));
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
const ad = (chatId, id, text = INVITE) => msg(id, { channelId: chatId, senderId: `pAd${id}`, senderName: '小媽', text });
const BOTH_SCAM = { answer: 'SCAM\n二手引流', reviewAnswer: 'SCAM\n二手引流' };
const BOTH_OK = { answer: 'OK\n一般分享', reviewAnswer: 'OK\n一般分享' };
const namesOf = (r, id) => r.logs.filter((x) => x.messageId === id).flatMap((x) => x.names ?? []);

const catsOf = (r, id) => logOf(r, 'high-risk9-flag', id)?.categories;
const TICKET = 'FakeBabyTicket00000000000000000000000000';
const DIRECT = INVITE.replace('https://supr.link/Fake31', `https://line.me/ti/g2/${TICKET}`);
const REDIRECT = INVITE.replace('https://supr.link/Fake31', 'https://bit.ly/3Fake31');
const PAGE = '媽咪母嬰用品二手交流 出售 / 轉讓自家閒置的母嬰好物（衣服、玩具、推車、安全座椅） 免費贈送 群規：只發布與母嬰二手機相關內容';

test('文字、邀請頁都認得「假二手交易社群」（介紹裡的「二手機」不會讓它漏掉）；沒有群邀請不算', () => {
  assert.ok(secondhandLureGroup(PAGE) && secondhandLureGroup('您已被邀請加入「媽 咪 母 嬰 二 手 交 流」！'));
  assert.deepEqual(hr9Categories(INVITE, { inviteExpanded: true }), [CAT_SECONDHAND]);
  assert.deepEqual(hr9Categories(PAGE, { inviteExpanded: true }), [CAT_SECONDHAND]);
  assert.deepEqual(hr9Categories('有人要二手嬰兒推車嗎？可以面交'), [], '群裡自己賣東西不算');
  assert.ok(HIGH_RISK9_CATEGORIES.includes(CAT_SECONDHAND) && !HR9_CONFIRMED_KICK.includes(CAT_SECONDHAND));
  assert.deepEqual(actionReasons({ categories: [CAT_SECONDHAND] }), ['假二手交易社群，拉人到非白名單群組']);
});
test('礦機／顯卡二手群、AI 社群、提醒別人小心：不算', () => {
  for (const t of ['二手礦機、顯卡交流 玩具出清也可以 https://line.me/ti/g2/x', 'AI 程式交流討論區 https://line.me/ti/g2/x', '大家小心「媽咪母嬰用品二手交流」這種社群是詐騙，不要加入 https://line.me/ti/g2/x']) assert.ok(!hr9Categories(t, { inviteExpanded: true }).includes(CAT_SECONDHAND), t);
});
test('以前會放過：介紹看起來正常的社群 → 有類別就不再當一般社群', () => {
  const base = { inviteUrls: ['https://line.me/ti/g2/x'], reads: [{ invite: true, domain: 'line-invite', kind: 'ok' }] };
  assert.equal(hr9NonScamInvite({ ...base, categories: [] }).ok, true, '沒有類別時的舊行為');
  assert.equal(hr9NonScamInvite({ ...base, categories: [CAT_SECONDHAND] }).ok, false);
});
for (const [label, text] of [['短網址中間頁（回報的那種）', INVITE], ['直接貼 LINE 邀請連結', DIRECT], ['一般轉址短網址', REDIRECT]]) {
  test(`踢人群｜${label}：社群介紹看起來正常、模型說正常也一樣 → 踢出並刪文`, async () => {
    const r = await go([ad('cA', 'k', text)], { ...BOTH_OK, done: (s) => s.removes.length > 0 && s.deletes.length > 0 });
    assert.equal(r.removes.length, 1, JSON.stringify(r.logs.filter((x) => x.messageId === 'k').map((x) => x.action)));
    assert.deepEqual(catsOf(r, 'k'), [CAT_SECONDHAND]);
  });
}
test('只警告的群：發 9.9 分「假二手交易社群」通知，不踢不刪', async () => {
  const r = await go([ad('cW', 'w', DIRECT)], { ...BOTH_OK, done: (s) => sendsIn(s, 'cW').length > 0 });
  assert.equal(r.removes.length + r.deletes.length, 0);
  assert.match(sendsIn(r, 'cW').map((f) => f.text).join('\n'), /9\.9 分[^\n]*假二手交易社群/);
});
test('高活躍成員貼二手社群：請管理員確認，不踢不刪', async () => {
  const day = 86_400_000, now = Date.now();
  const active = Array.from({ length: 28 }, (_, i) => ({ messageId: `h${i}`, channelId: 'cA', senderId: 'pAdact', senderName: '小媽', channelKind: 'square', contentType: 'NONE', text: `平常聊天 ${i}`, createdAt: now - (i % 7) * day - i * 60_000 }));
  const r = await go([ad('cA', 'act', DIRECT)], { ...BOTH_OK, history: [...SELF_ADMIN, ...active], done: (s) => s.logs.some((x) => x.messageId === 'act' && /review|notified|removed/.test(x.action)) });
  assert.equal(r.removes.length + r.deletes.length, 0, JSON.stringify(r.logs.filter((x) => x.messageId === 'act').map((x) => x.action)));
  assert.ok(logOf(r, 'high-risk9-share', 'act')?.active === true, JSON.stringify(logOf(r, 'high-risk9-share', 'act')));
});
test('礦工群會有的「二手礦機」社群：照舊只請管理員確認，不踢不刪', async () => {
  const r = await go([ad('cA', 'rig', DIRECT.replace('媽咪母嬰用品二手交流', '二手礦機、顯卡交流'))], { ...BOTH_OK, env: { MOCK_BABY: 'miner' }, done: (s) => hasLog(s, 'notified', 'rig') });
  assert.equal(r.removes.length + r.deletes.length, 0);
  assert.ok(!catsOf(r, 'rig')?.includes(CAT_SECONDHAND));
});
