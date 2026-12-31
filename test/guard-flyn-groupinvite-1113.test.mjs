// 維護者 2026-11-13 13:26：flyn.co 短網址＋短網址落地別群邀請（刪文＋標注、高風險警告、再犯窄例外踢人）。資料全假；loopback 假 LINE／LLM；不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { TAO_FIXTURE as TAO_NO_AUTO_KICK, taoPolicies } from './tao-fixture.mjs';
import { SHORTENERS, makeRuleScorer } from '../guard/rules.mjs';
import { lureGroupCategory } from '../guard/fake-brand-group.mjs';
import { urlKind } from '../guard/notify-rules.mjs';
// 12/14（維護者「同一人…只需進行一次提醒」「只需要發布一次踢人回應」「最好是連詐騙的id 也使用@標注」）：同一人只發一次（notify.personOnceMinutes）、
// @ 發文帳號（notify.mentionSender）、踢人前不發「處理中」（notify.kickPreview）、同一人有詐騙紀錄或第二次貼邀請就不放行（highRisk9.senderSignalMinutes）預設開。
// 這支舊測試照 12/10 的慣例固定舊設定，繼續測原本的流程；新行為見 guard-sender-signal-20261214、guard-person-notice-unit-20261214。
const legacyNotice1214 = (c) => ({ ...c, notify: { personOnceMinutes: 0, mentionSender: false, kickPreview: true, ...(c?.notify ?? {}) }, highRisk9: { senderSignalMinutes: 0, ...(c?.highRisk9 ?? {}) } });

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-flyn-groupinvite-1113.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const m = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const notifyCfg = (extra = {}) => ({ enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, ...extra });
const warns = (r) => r.sends.filter((f) => /再次發文會/.test(f.text ?? ''));
const warned = (id) => (r) => hasLog(r, 'short-group-invite-warned', id);
const parsed = (r) => JSON.parse(r.warn.raw);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}

async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'flyn-gi-1113-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const fetchLog = join(dir, 'fetched.txt');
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
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: [], hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: opts.own ?? [] });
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
  const send = (message) => { const { ageMs = 0, ...rest } = message; socket.send(JSON.stringify({ type: 'message', message: { ...rest, createdAt: Date.now() - ageMs } })); };
  const flush = async () => {
    const id = `barrier${++barrier}`;
    send(m(id, { channelId: 'cBarrier', senderId: `pBarrier${barrier}`, text: '分享今天午餐心得' }));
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
      notify: notifyCfg(),
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    config.groupPolicies = taoPolicies(config.groupPolicies); // 線上 Tao 三群由 config autoKick=false 指定（真實 ID 不放 git）
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(legacyNotice1214(config)));
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats'), FLYN_FETCH_LOG: fetchLog },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    if (opts.live?.length) await flush();
    for (const step of opts.sequence ?? []) { send(step.message); await flush(); await until(step.done, '序列步驟'); }
    if (opts.done) await until(opts.done, '非同步處理');
    await until(() => !active && Date.now() - lastActivity >= 150, '通知回讀');
    const wf = join(logDir, 'short-group-invite-warnings.json');
    const warn = existsSync(wf) ? { raw: readFileSync(wf, 'utf8'), mode: statSync(wf).mode & 0o777 } : null;
    const fetched = existsSync(fetchLog) ? readFileSync(fetchLog, 'utf8').split('\n').filter(Boolean) : [];
    return { ...snapshot(), output, warn, fetched };
  } finally {
    if (child && child.exitCode === null) { const exited = new Promise((done) => child.once('exit', done)); child.kill(); await exited; }
    for (const client of wss.clients) client.terminate();
    await new Promise((done) => wss.close(done));
    llm.closeAllConnections(); review.closeAllConnections();
    await Promise.all([new Promise((done) => llm.close(done)), new Promise((done) => review.close(done))]);
    rmSync(dir, { recursive: true, force: true });
  }
}

const PRE = '🔥【雄獅旅遊代訂全台旅行社】限時優惠中！入群即享：社群獨家隱藏折扣💰最新機票/行程破盤價✈️一站式代訂各大旅行社🎒 ';
const S1 = `${PRE}flyn.co/lLxy1I`;
const at = (path) => `${PRE}flyn.co/${path}`;
const DUAL = { answer: 'SCAM\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'claude-haiku-test' };
const kc = (...chats) => ({ shortUrlGroupInvite: { kickChats: chats } });
const flagOn = (dir) => writeFileSync(join(dir, 'no-kick'), '1');
const seeded = (key = 'cA pRegular', extra = {}) => (dir) => writeFileSync(join(dir, 'logs', 'short-group-invite-warnings.json'), JSON.stringify({ [key]: { at: Date.now() - 60_000, kickWarned: true, count: 1, ...extra } }));
const chain = (...fns) => (dir, cfg) => fns.forEach((fn) => fn(dir, cfg));
const TAO = TAO_NO_AUTO_KICK[0].chatId;
const deleted = (id) => (r) => hasLog(r, 'short-group-invite-deleted', id);
// 既有 11/12「同一人同一分鐘」規則優先：警告後 60 秒內（以第一則 createdAt 起算）的再貼文會被 same-minute 刪除、不踢。
// 要測踢人例外，第一則 createdAt 必須是「送出當下往前 90 秒」（ageMs），第二則用送出當下（>60 秒、也晚於警告時間）。
const twice = (second = {}) => [{ message: m('s1', { text: S1, ageMs: 90_000 }), done: warned('s1') }, { message: m('s2', { text: S1, ...second }), done: (x) => x.logs.some((l) => l.messageId === 's2' && /^short-group-invite-(kick-exception|deleted|delete-skipped|kick-blocked)$/.test(l.action)) }];
const blocked = (r) => r.logs.find((x) => x.action === 'short-group-invite-kick-blocked');
const esc = (d) => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SHORT_URL = new RegExp(`(?:https?:\\/\\/)?(?<![\\w.-])(?:[a-z0-9-]+\\.)*(?:${SHORTENERS.map(esc).join('|')})\\/[\\w\\/?=&%.~-]+`, 'i');
const SHORT_LINK = new RegExp(`(?<![\\w.-])(?:[a-z0-9-]+\\.)*(${SHORTENERS.map(esc).join('|')})\\/[\\w-]`, 'i');
const HIT = ['flyn.co/lLxy1I', 'https://flyn.co/lLxy1I', 'FLYN.CO/abc'];
const MISS = ['flyn.co.evil.com/x', 'notflyn.co/x', 'flyn.com/x', 'flyn-co.com/x'];
test('U1 SHORTENERS 含 flyn.co；SHORT_URL／SHORT_LINK／規則「短網址」嚴格網域', () => {
  assert.ok(SHORTENERS.includes('flyn.co'));
  const score = makeRuleScorer();
  for (const t of HIT) {
    assert.ok(SHORT_URL.test(t) && SHORT_LINK.test(t), t);
    const names = score({}, t).names;
    assert.ok(names.includes('短網址'), t);
    assert.ok(!names.includes('疑似短網址'), `${t} 加入後不再走疑似短網址`);
  }
  for (const t of MISS) {
    assert.ok(!SHORT_URL.test(t) && !SHORT_LINK.test(t), t);
    const names = score({}, t).names;
    assert.ok(!names.includes('短網址') && !names.includes('子網域短網址'), t);
  }
});
test('U2 urlKind：flyn.co 短網址與仿冒網域不同類', () => {
  const kind = (u) => urlKind(u, { shorteners: SHORTENERS });
  for (const t of ['https://flyn.co.evil.com/x', 'https://notflyn.co/x', 'https://flyn.com/x', 'https://flyn-co.com/x']) assert.notEqual(kind(t), kind('https://flyn.co/lLxy1I'), t);
});
test('U3 lureGroupCategory：樣本／超商贈點／購物 → 類別；一般閒聊 → undefined', () => {
  assert.equal(lureGroupCategory(S1), '旅行社');
  assert.equal(lureGroupCategory('全家便利商店集點贈點活動，入群領點數'), '超商贈點');
  assert.equal(lureGroupCategory('團購代購隱藏折扣，入群即享，限量下單'), '購物');
  for (const t of ['我今天去全家買咖啡', '這個群有人去過日本旅遊嗎', '明天要去日本旅遊，有推薦的機票嗎', '今天天氣真好', '大家來這個群聊天 flyn.co/chat1', '']) assert.equal(lureGroupCategory(t), undefined, t);
});
test('S2a 樣本文（kickChats 不含該群）：刪 1 次、不踢、標注＋一則警告寫通知管理員；狀態檔一筆', async () => {
  const r = await runGuard({ ...DUAL, config: kc(), live: [m('s1', { text: S1 })], done: warned('s1') });
  assert.deepEqual(r.deletes.map((f) => f.messageId), ['s1']);
  assert.equal(r.removes.length, 0);
  assert.ok(r.sends.length >= 2);
  assert.equal(warns(r).length, 1);
  assert.match(warns(r)[0].text, /通知管理員處理/);
  assert.doesNotMatch(warns(r)[0].text, /會被踢/);
  assert.equal((warns(r)[0].text.match(/（AI代理）/g) ?? []).length, 1);
  assert.deepEqual({ ...parsed(r)['cA pRegular'], at: 0 }, { at: 0, kickWarned: false, count: 1 });
});
test('S2b kickChats 含該群：警告寫再次發文會被踢；狀態檔 kickWarned true', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), live: [m('s1', { text: S1 })], done: warned('s1') });
  assert.equal(r.deletes.length, 1); assert.equal(r.removes.length, 0);
  assert.equal(warns(r).length, 1); assert.match(warns(r)[0].text, /再次發文會被踢/);
  assert.equal(parsed(r)['cA pRegular'].kickWarned, true);
  const w = r.logs.find((x) => x.action === 'short-group-invite-warned');
  assert.deepEqual([w.chatId, w.messageId, w.senderId, w.category, w.kickWarned], ['cA', 's1', 'pRegular', '旅行社', true]);
  assert.ok(!JSON.stringify(r.logs).includes('雄獅'));
});
test('S3 再犯（kickChats 含該群）：先刪＋警告，第二則踢；GUARD_NO_KICK 全域檔開時例外也列 no-kick-global', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), setup: flagOn, sequence: twice() });
  assert.equal(r.removes.length, 1); assert.equal(r.removes[0].messageId, 's2'); assert.equal(r.removes[0].deleteMessage, true);
  assert.deepEqual(r.deletes.map((f) => f.messageId), ['s1']);
  const ex = r.logs.filter((x) => x.action === 'short-group-invite-kick-exception');
  assert.equal(ex.length, 1); assert.deepEqual(ex[0].bypassed, ['no-kick-global', 'kickMode-notify']);
  assert.ok(!JSON.stringify(ex[0]).includes('雄獅'));
});
test('S3b 同上但沒有全域檔：bypassed 只有 kickMode-notify', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), sequence: twice() });
  assert.equal(r.removes.length, 1);
  assert.deepEqual(r.logs.find((x) => x.action === 'short-group-invite-kick-exception').bypassed, ['kickMode-notify']);
});
// 既有 same-minute 規則優先：第二則在第一則 createdAt 60 秒內 → same-minute 刪除，不踢、不走 handleShortGroupInvite。
test('S3d 警告後 60 秒內再貼：same-minute 刪除、不踢（既有規則優先）', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), sequence: [{ message: m('s1', { text: S1 }), done: warned('s1') }, { message: m('s2', { text: S1 }), done: (x) => hasLog(x, 'same-minute-deleted', 's2') }] });
  assert.equal(r.removes.length, 0); assert.deepEqual(r.deletes.map((f) => f.messageId), ['s1', 's2']);
  assert.ok(hasLog(r, 'same-minute-flag', 's2'));
  assert.ok(!hasLog(r, 'short-group-invite-kick-exception') && !hasLog(r, 'short-group-invite-flag', 's2'));
  assert.equal(parsed(r)['cA pRegular'].count, 1);
});
test('S3c 不連坐：A 被警告後 B 發同類 → 只刪＋警告 B，不踢', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), sequence: [twice()[0], { message: m('s2', { text: S1, senderId: 'pOther', senderName: '另一位' }), done: warned('s2') }] });
  assert.equal(r.removes.length, 0); assert.deepEqual(r.deletes.map((f) => f.messageId), ['s1', 's2']);
  assert.deepEqual(Object.keys(parsed(r)).sort(), ['cA pOther', 'cA pRegular']);
});
test('S4 不同群分開算：cA 被警告，cB（也在 kickChats）發同類 → 只刪＋警告，不踢', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA', 'cB'), sequence: [twice()[0], { message: m('s2', { text: S1, channelId: 'cB' }), done: warned('s2') }] });
  assert.equal(r.removes.length, 0); assert.deepEqual(r.deletes.map((f) => f.messageId), ['s1', 's2']);
  assert.deepEqual(Object.keys(parsed(r)).sort(), ['cA pRegular', 'cB pRegular']);
});
test('S5a warnOnly（已預先有警告）：只標、不刪、不踢、不記警告', async () => {
  const r = await runGuard({ ...DUAL, config: { ...kc('cA'), groupPolicies: { cA: { warnOnly: true } } }, setup: seeded(), live: [m('s2', { text: S1 })], done: (x) => hasLog(x, 'short-group-invite-kick-blocked', 's2') });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
  assert.equal(blocked(r).reason, 'warn-only');
  assert.ok(!hasLog(r, 'short-group-invite-warned'));
  assert.equal(parsed(r)['cA pRegular'].count, 1);
});
test('S5b Tao 群（放進 kickChats、已有警告）：刪＋標注、不踢', async () => {
  const r = await runGuard({ ...DUAL, extraChannels: [TAO], config: { shortUrlGroupInvite: { kickChats: [TAO] }, groupPolicies: { [TAO]: { kickMode: 'notify' } }, notify: notifyCfg({ chats: ['cA', 'cB', TAO] }) }, setup: seeded(`${TAO} pRegular`), live: [m('s2', { channelId: TAO, text: S1 })], done: deleted('s2') });
  assert.equal(r.deletes.length, 1); assert.equal(r.removes.length, 0);
  assert.equal(blocked(r).reason, 'recorded-kick-note');
  assert.equal(parsed(r)[`${TAO} pRegular`].count, 2);
});
for (const [label, config, fields] of [
  ['learnOnly', { groupPolicies: { cA: { learnOnly: true } } }, {}],
  ['excludeChats', { kickScope: { excludeChats: ['cA'] } }, {}],
  ['notify.admins 管理員', { notify: notifyCfg({ admins: { cA: [{ id: 'pRegular', name: '管理員' }] } }) }, {}],
  ['senderRole 管理員', {}, { senderRole: 'admin' }],
]) test(`S5 ${label}：不刪不踢、不更新警告`, async () => {
  const r = await runGuard({ ...DUAL, config: { ...kc('cA'), ...config }, setup: seeded(), live: [m('s2', { text: S1, ...fields })], done: () => true });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
  assert.ok(!hasLog(r, 'short-group-invite-warned'));
  assert.equal(parsed(r)['cA pRegular'].count, 1);
  if (label === 'learnOnly') assert.equal(r.sends.length, 0);
});
test('S5c GUARD_NO_KICK_CHATS 按群檔含 cA：刪、不踢', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), setup: chain(seeded(), (dir) => writeFileSync(join(dir, 'no-kick-chats'), 'cA\n')), live: [m('s2', { text: S1 })], done: deleted('s2') });
  assert.equal(r.deletes.length, 1); assert.equal(r.removes.length, 0);
  assert.equal(blocked(r).reason, 'no-kick-chats');
});
for (const [label, config, own, path, reason] of [
  ['linkAllow 全域', { linkAllow: ['https://line.me/ti/g2/FAKEFLYNALLOW1113'] }, [], 'allow1', 'link-allow'],
  ['groupPolicies linkAllow', { groupPolicies: { cA: { linkAllow: ['https://line.me/ti/g2/FAKEFLYNALLOW1113'] } } }, [], 'allow1', 'link-allow'],
  ['qr.allow 前綴', { qr: { enabled: false, allow: ['https://line.me/ti/g2/FAKEFLYNQRA1113'] } }, [], 'qra1', 'qr-allow'],
  ['本群自己的邀請', {}, ['https://line.me/ti/g2/FAKEFLYNOWN1113'], 'own1', 'own-invite'],
]) test(`S6 白名單放行：${label}`, async () => {
  const r = await runGuard({ ...DUAL, own, config: { ...kc('cA'), ...config }, setup: seeded(), live: [m('w1', { text: at(path) })], done: (x) => hasLog(x, 'short-group-invite-allowed', 'w1') });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
  assert.equal(r.logs.find((x) => x.action === 'short-group-invite-allowed').reason, reason);
  assert.ok(!hasLog(r, 'short-group-invite-warned'));
  assert.equal(parsed(r)['cA pRegular'].count, 1);
});
test('S7 展開失敗（fetch failed）→ 不刪不踢不警告', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), live: [m('f1', { text: at('fail1') })], done: (x) => hasLog(x, 'short-url-expanded', 'f1') });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
  assert.ok(!hasLog(r, 'short-group-invite-flag') && r.warn === null);
});
test('S8a 非高風險＋覆核 OK：刪＋標注、不警告、不踢', async () => {
  const r = await runGuard({ ...DUAL, reviewAnswer: 'OK\n正常', config: kc('cA'), setup: seeded(), live: [m('c1', { text: '大家來這個群聊天 flyn.co/chat1' })], done: deleted('c1') });
  assert.equal(r.deletes.length, 1); assert.equal(r.removes.length, 0);
  assert.ok(!hasLog(r, 'short-group-invite-warned'));
  assert.equal(parsed(r)['cA pRegular'].count, 1);
});
test('S8b 非高風險＋雙 SCAM：刪＋標注、不警告、不記警告、不踢', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), setup: seeded(), live: [m('c1', { text: '大家來這個群聊天 flyn.co/chat1' })], done: deleted('c1') });
  assert.equal(r.deletes.length, 1); assert.equal(r.removes.length, 0);
  assert.ok(!hasLog(r, 'short-group-invite-warned'));
  assert.equal(parsed(r)['cA pRegular'].count, 1);
});
test('S8c requireReviewScam:true＋覆核 OK → 不刪', async () => {
  const r = await runGuard({ ...DUAL, reviewAnswer: 'OK\n正常', config: { shortUrlGroupInvite: { requireReviewScam: true, kickChats: ['cA'] } }, live: [m('c1', { text: '大家來這個群聊天 flyn.co/chat1' })], done: (x) => hasLog(x, 'short-url-expanded', 'c1') });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
});
test('S9 高風險但第一層 OK（只有覆核 SCAM）：只刪＋標注，不警告，再犯也不踢', async () => {
  const r = await runGuard({ ...DUAL, answer: 'OK\n正常', config: kc('cA'), setup: seeded(), sequence: [{ message: m('s1', { text: S1, ageMs: 90_000 }), done: deleted('s1') }, { message: m('s2', { text: S1 }), done: deleted('s2') }] });
  assert.equal(r.deletes.length, 2); assert.equal(r.removes.length, 0);
  assert.ok(!hasLog(r, 'short-group-invite-warned'));
  assert.equal(parsed(r)['cA pRegular'].count, 1);
});
test('S10 flyn.co.evil.com／notflyn.co 不當成 flyn.co 短網址：沒有 fetch flyn.co', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), live: [m('e1', { text: `${PRE}flyn.co.evil.com/x` }), m('e2', { text: `${PRE}notflyn.co/x` })], done: () => true });
  assert.ok(!r.fetched.includes('flyn.co'), JSON.stringify(r.fetched));
  assert.ok(!r.logs.some((x) => x.action === 'short-url-expanded' && ['e1', 'e2'].includes(x.messageId)));
  assert.ok(!hasLog(r, 'short-group-invite-warned'));
});
test('S11 同一則重複送達：只刪一次、只警告一次、不踢', async () => {
  const msg = m('d1', { text: S1 });
  const r = await runGuard({ ...DUAL, config: kc('cA'), live: [msg, msg], done: warned('d1') });
  assert.equal(r.deletes.length, 1); assert.equal(r.removes.length, 0);
  assert.equal(warns(r).length, 1);
  assert.equal(parsed(r)['cA pRegular'].count, 1);
});
test('S12a 狀態檔：0600、只含 ID 與時間欄位、不含內文', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), live: [m('s1', { text: S1 })], done: warned('s1') });
  if (process.platform !== 'win32') assert.equal(r.warn.mode, 0o600);
  for (const v of Object.values(parsed(r))) assert.deepEqual(Object.keys(v).sort(), ['at', 'count', 'kickWarned']);
  assert.ok(!/雄獅|flyn|旅行社|FAKEFLYN/i.test(r.warn.raw));
});
test('S12b 過期（早於 TTL）的警告不算：再犯只刪＋警告，不踢', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), setup: seeded('cA pRegular', { at: Date.now() - 31 * 86_400_000 }), live: [m('s2', { text: S1 })], done: warned('s2') });
  assert.equal(r.deletes.length, 1); assert.equal(r.removes.length, 0);
  assert.equal(parsed(r)['cA pRegular'].count, 1);
});
test('S13 設定範例有 shortUrlGroupInvite', () => {
  const ex = JSON.parse(readFileSync(new URL('../guard/guard.config.example.json', import.meta.url), 'utf8')).shortUrlGroupInvite;
  assert.equal(ex.enabled, true); assert.equal(ex.requireReviewScam, false); assert.equal(ex.warnTtlDays, 30);
  assert.ok(Array.isArray(ex.kickChats));
});
test('S14 enabled:false → 本規則整條不介入（不踢、不記警告）', async () => {
  const r = await runGuard({ ...DUAL, config: { shortUrlGroupInvite: { enabled: false, kickChats: ['cA'] } }, live: [m('x1', { text: S1 })], done: (x) => hasLog(x, 'short-url-expanded', 'x1') });
  assert.equal(r.removes.length, 0); assert.ok(!hasLog(r, 'short-group-invite-flag')); assert.equal(r.warn, null);
});
const ASK = '請問這個群是真的嗎？有人加過嗎？小心詐騙 flyn.co/chat1';
test('S15a 詢問型＋excludeChats：不發中性通知，只記 short-group-invite-ask-skipped', async () => {
  const r = await runGuard({ ...DUAL, config: { ...kc('cA'), kickScope: { excludeChats: ['cA'] } }, live: [m('q1', { text: ASK })], done: (x) => hasLog(x, 'short-group-invite-ask-skipped', 'q1') });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
  assert.equal(r.sends.filter((f) => /請不要點擊/.test(f.text ?? '')).length, 0);
  assert.ok(!hasLog(r, 'short-group-invite-flag'));
});
test('S15b 對照：詢問型、沒排除、覆核 SCAM → 仍發中性通知，不刪', async () => {
  const r = await runGuard({ ...DUAL, config: kc('cA'), live: [m('q1', { text: ASK })], done: (x) => x.sends.some((f) => /請不要點擊/.test(f.text ?? '')) });
  assert.equal(r.deletes.length, 0); assert.equal(r.removes.length, 0);
  assert.ok(!hasLog(r, 'short-group-invite-ask-skipped'));
});
