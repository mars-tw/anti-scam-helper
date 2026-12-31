// 12/28（維護者「新的詐騙」）：旅遊促銷話術「說走就走的旅行 夏殺促銷等你搶」＋免費子網域隨機短碼連結，網址打開是 LINE 社群邀請。
// 12/20 同一套話術用 xxx.eu.cc 發過；換網域一直發，所以認話術和「字母＋數字子網域＋隨機短碼」。
// 維護者「重點是網址展開進去是line社團」：對方伺服器擋國外機房，主機常常展開不了，這時要靠話術＋兩個模型判斷。
// 詐騙網域照慣例用 .test 代稱（真實網域、邀請碼只放主機設定）。整合測試的假 LINE／假模型照 guard-gambling-promo-20261210。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { makeRuleScorer } from '../guard/rules.mjs';
import { actionReasons } from '../guard/action-reason.mjs';
import { CAT_TRAVEL, hr9Categories } from '../guard/high-risk9.mjs';
import { travelLureText } from '../guard/fake-brand-group.mjs';

const REVIEW = 3; // 設定預設 reviewScore：到這裡送模型覆核
const STRONG = 6; // strongScore
const LURE = '說走就走的旅行 夏殺促銷等你搶\n\ngo99.free-ip.test/8loBflL/';
const ruleScore = makeRuleScorer();
const names = (text) => ruleScore({}, text).names;

test('回報的那則：規則層 5 分（網址 1＋輪換子網域短碼 2＋旅遊促銷引流 2）→ 送覆核；9 分以上類別是「假旅行團社群」', () => {
  const r = ruleScore({}, LURE);
  assert.ok(r.names.includes('旅遊促銷引流') && r.names.includes('數字子網域短路徑'), r.names.join('、'));
  assert.ok(r.score >= REVIEW && r.score < STRONG, `score=${r.score}`);
  assert.deepEqual(hr9Categories(LURE, { nonBenignLink: true }), [CAT_TRAVEL]);
  assert.deepEqual(actionReasons({ names: ['旅遊促銷引流'] }), ['旅遊促銷話術附可疑網址']);
});
test('字拆開加空格、換一般子網域（12/20 那種）也認得', () => {
  const spaced = '說 走 就 走 的 旅 行 促 銷 等 你 搶\nhttps://okb.free.test/Ab3dE9';
  assert.ok(travelLureText(spaced));
  const r = ruleScore({}, spaced);
  assert.ok(r.names.includes('旅遊促銷引流'), r.names.join('、'));
  assert.equal(r.names.includes('數字子網域短路徑'), false, '純字母子網域不算輪換子網域');
  assert.ok(r.score >= REVIEW, `score=${r.score}`);
  assert.ok(hr9Categories(spaced, { nonBenignLink: true }).includes(CAT_TRAVEL));
});
test('沒有連結也沒有聯絡方式、在提醒別人小心：不算假旅行團社群', () => {
  assert.deepEqual(hr9Categories('說走就走的旅行，機票促銷等你搶'), []);
  assert.deepEqual(hr9Categories(`大家小心，「說走就走的旅行 促銷等你搶」這種是詐騙，不要點 go99.free-ip.test/8loBflL/`, { nonBenignLink: true }), []);
});
test('主機 scamDomains 放整個父網域：換 go88 這種子網域也算「已知詐騙網域」', () => {
  const score = makeRuleScorer(undefined, { scamDomains: ['free-ip.test'] });
  assert.ok(score({}, LURE).names.includes('已知詐騙網域'));
  assert.ok(score({}, 'go88.free-ip.test/aB3dE9f').names.includes('已知詐騙網域'));
});
test('一般聊天、一般網站、一般路徑不誤判', () => {
  assert.ok(!names('下個月來一場說走就走的旅行，去花蓮玩三天').includes('旅遊促銷引流'), '沒有搶、沒有連結');
  assert.ok(!names('說走就走的旅行，機票促銷等你搶').includes('旅遊促銷引流'), '沒有連結');
  assert.ok(!names('說走就走的旅行促銷等你搶 https://github.com/abc/def').includes('旅遊促銷引流'), '一般網站清單上的連結不算');
  for (const t of ['h5.shop.test/page2', 's3.amazonaws.com/my-bucket1', 'https://v2.docs.test/guide', 'https://www.example.com/docs/intro']) assert.ok(!names(t).includes('數字子網域短路徑'), t);
  assert.ok(names('6786.shop.test/ck3').includes('數字子網域短路徑'), '原本的純數字子網域照舊');
});

// ── 整合：真的跑 guard.mjs ─────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-travel-20261228.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && x.messageId === id);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.travel-20261228-'));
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
const ad = (chatId, id, text = LURE) => msg(id, { channelId: chatId, senderId: `pAd${id}`, senderName: '小旅', text });
const BOTH_SCAM = { answer: 'SCAM\n旅遊引流', reviewAnswer: 'SCAM\n旅遊引流' };
const namesOf = (r, id) => r.logs.filter((x) => x.messageId === id).flatMap((x) => x.names ?? []);

const catsOf = (r, id) => logOf(r, 'high-risk9-flag', id)?.categories;

test('踢人群、網址連不上（線上實況）：兩個模型都判詐騙 → 照假旅行團社群踢出並刪文（不公告）', async () => {
  const r = await go([ad('cA', 't1')], { ...BOTH_SCAM, done: (s) => s.removes.length > 0 && s.deletes.length > 0 });
  assert.equal(r.removes.length, 1, JSON.stringify(r.logs.filter((x) => x.messageId === 't1')));
  assert.ok(r.deletes.some((f) => f.messageId === 't1'));
  assert.deepEqual(catsOf(r, 't1'), [CAT_TRAVEL]);
  assert.ok(hasLog(r, 'high-risk9-ungrounded-confirmed', 't1'), '頁面讀不到 → 兩個模型看訊息本身');
  assert.equal(sendsIn(r, 'cA').length, 0, '12/10 起 9 分以上踢出不公告');
});
test('踢人群、網址連不上：兩個模型沒有都判詐騙 → 不踢不刪', async () => {
  for (const [id, answer, reviewAnswer] of [['t2a', 'OK\n一般分享', 'SCAM\n旅遊引流'], ['t2b', 'SCAM\n旅遊引流', 'OK\n一般分享']]) {
    const r = await go([ad('cA', id)], { answer, reviewAnswer });
    assert.equal(r.removes.length + r.deletes.length, 0, `${id} ${JSON.stringify([r.removes, r.deletes])}`);
  }
});
test('只警告的群、網址連不上：兩個模型都判詐騙 → 發 9.9 分「假旅行團社群」通知，不踢不刪', async () => {
  const r = await go([ad('cW', 't3')], { ...BOTH_SCAM, done: (s) => sendsIn(s, 'cW').length > 0 });
  assert.equal(r.removes.length + r.deletes.length, 0, JSON.stringify([r.removes, r.deletes]));
  const texts = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  assert.match(texts, /9\.9 分[^\n]*假旅行團社群/, texts);
  assert.doesNotMatch(texts, /free-ip\.test/, '通知不重貼詐騙連結');
});
test('網址連得上（從台灣看到的樣子）：自動轉到 LINE 社群、介紹寫「非官方」→ 照頁面算假旅行團社群，踢出', async () => {
  const r = await go([ad('cA', 't4')], { ...BOTH_SCAM, env: { MOCK_TRAVEL: 'ok' }, done: (s) => s.removes.length > 0 });
  assert.equal(r.removes.length, 1, JSON.stringify(r.logs.filter((x) => x.messageId === 't4')));
  assert.ok(catsOf(r, 't4')?.includes(CAT_TRAVEL), JSON.stringify(catsOf(r, 't4')));
});
test('主機 scamDomains 已列這個父網域：另外標「已知詐騙網域」，照樣踢出', async () => {
  const r = await go([ad('cA', 't5')], { ...BOTH_SCAM, config: { scamDomains: ['free-ip.test'] }, done: (s) => s.removes.length > 0 });
  assert.equal(r.removes.length, 1);
  assert.ok(ruleScore({}, LURE).score < makeRuleScorer(undefined, { scamDomains: ['free-ip.test'] })({}, LURE).score);
});
