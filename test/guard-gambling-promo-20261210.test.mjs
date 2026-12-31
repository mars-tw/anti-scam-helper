// 12/10（維護者「新的詐騙」）：博弈平台招攬文（玖發）＋代理連結。
// 原本規則層只認得「首儲」（貸款博弈 2 分）＋網址 1 分＝3 分，9 分以上類別沒有博弈，整則只走一般流程。
// 改成：博弈招攬文（gambling-promo.mjs）＋連結／聯絡方式＝9 分以上「博弈廣告」；踢人群裡只靠文字成立時照 12/4 規則要兩個模型都判 SCAM 才踢。
// 全假資料（代理代碼、帳號都是假的）、loopback 假 LINE／LLM、mock 網路，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { gamblingPromoText, setGamblingPromo } from '../guard/gambling-promo.mjs';
import { makeRuleScorer } from '../guard/rules.mjs';
import { CAT_GAMBLING, HIGH_RISK9_CATEGORIES, HR9_CONFIRMED_KICK, hr9Categories, hr9Config, hr9VisionCategories } from '../guard/high-risk9.mjs';
import { actionReasons, HR9_CATEGORY_REASONS } from '../guard/action-reason.mjs';

const lines = (...xs) => xs.join('\n');
const score = makeRuleScorer();
const LINK = 'https://jf9888.com/ag/FakeAg01';
// 線上那則（原文照貼，只有代理代碼換成假的）。
const SAMPLE_TEXT = lines(
  '👑【換平台不用重練！玖發直接平轉】', '',
  '🎖 原有會員等級完整銜接', '🎁 新人送 $298 體驗金', '💰 首儲最高 100% 加碼', '🧧 週週紅包最高 $3,888',
  '🎂 生日／升級禮金最高 $58,888', '💦 返水最高 1.2%', '', '💎 還有專屬秘書服務',
);
const SAMPLE = `${SAMPLE_TEXT}\n${LINK}`;
const cats = (text) => hr9Categories(text, { nonBenignLink: /https?:\/\//.test(text) });
const VARIANTS = [
  // 拿掉「返水」：整套 VIP 福利（平轉、體驗金、首儲、週週紅包、升級禮金、專屬秘書）照樣認得
  SAMPLE.replace('💦 返水最高 1.2%', ''),
  // 簡體
  '换平台不用重练！会员等级完整衔接，新人送体验金，首充加码，返水最高1.5% https://jf9888.com/ag/FakeAg02',
  // 賭場字眼＋一個福利＋加 LINE
  '百家樂真人視訊，首存送 100%，加 LINE：@fakecasino01',
  // 娛樂城＋註冊送
  '新開娛樂城註冊送 888 體驗金 https://example-casino.test/r/FakeAg03',
];
const ORDINARY = [
  'AI 多智能體博弈論課程，限時優惠加碼 https://example.com/course',
  '威力彩頭獎彩金上看 10 億，台彩春節加碼 https://www.taiwanlottery.com/news/1',
  '這款新手遊首儲送 648 鑽，週週紅包領不完 https://game.example.com/abc',
  '交易所 VIP 等級平轉計畫：原有等級完整銜接，新人送體驗金，首儲加碼 https://exchange.example.com/ref/123',
  '他後來反水了，跑去另一邊 https://news.example.com/a',
  '中美博弈越來越激烈，科技股要小心 https://news.example.com/b',
];
const WARNING = `大家小心！這種「首儲加碼、返水 1.2%、體驗金」的都是博弈詐騙，不要點 ${LINK}`;

// ── 單元 ──────────────────────────────────────────────
test('線上那則：原本只有 3 分、沒有 9 分以上類別 → 現在是 9 分以上「博弈廣告」；規則層分數不變（首儲本來就算）', () => {
  setGamblingPromo(false);
  try {
    assert.deepEqual(cats(SAMPLE), [], '原本沒有類別');
    const before = score({}, SAMPLE);
    assert.deepEqual(before.names.sort(), ['網址', '貸款博弈'].sort(), JSON.stringify(before));
    assert.equal(before.score, 3);
  } finally { setGamblingPromo(true); }
  assert.equal(gamblingPromoText(SAMPLE), true);
  assert.deepEqual(cats(SAMPLE), [CAT_GAMBLING]);
  assert.equal(score({}, SAMPLE).score, 3);
  assert.deepEqual(cats(SAMPLE_TEXT), [], '沒附連結或聯絡方式不算（類別要有引流管道）');
});

test('改寫過的同類說法（拿掉返水、簡體、百家樂＋加 LINE、娛樂城註冊送）也認得；規則層「貸款博弈」也會加分', () => {
  for (const text of VARIANTS) {
    assert.equal(gamblingPromoText(text), true, text);
    assert.deepEqual(cats(text).filter((c) => c === CAT_GAMBLING), [CAT_GAMBLING], text);
    assert.ok(score({}, text).names.includes('貸款博弈'), text);
  }
});

test('對抗：博弈論課程、台彩彩金新聞、手遊首儲、交易所等級平轉、「他反水了」、中美博弈 → 都不算博弈廣告', () => {
  for (const text of ORDINARY) {
    assert.equal(gamblingPromoText(text), false, text);
    assert.ok(!cats(text).includes(CAT_GAMBLING), text);
  }
  assert.equal(gamblingPromoText(''), false);
  assert.equal(gamblingPromoText(LINK), false);
});

test('提醒大家（「都是博弈詐騙，不要點」）：不判 9 分以上；規則層也扣分', () => {
  assert.deepEqual(cats(WARNING), []);
  assert.ok(score({}, WARNING).names.includes('提醒／詢問詐騙'));
});

test('看圖理由寫到博弈網站廣告＋QR：也歸到博弈廣告（呼叫端要已過兩個模型 SCAM）', () => {
  assert.ok(hr9VisionCategories('圖片是線上娛樂城廣告：百家樂、首儲加碼、返水 1%，附 QR 碼').includes(CAT_GAMBLING));
  assert.ok(!hr9VisionCategories('台灣彩券春節加碼活動海報').includes(CAT_GAMBLING));
});

test('開關與理由：highRisk9.gambling 預設開、false 關掉；有白話理由；不在「確認就略過禁踢」五類裡', () => {
  assert.equal(hr9Config({}).gambling, true);
  assert.equal(hr9Config({ gambling: false }).gambling, false);
  assert.ok(HIGH_RISK9_CATEGORIES.includes(CAT_GAMBLING));
  assert.equal(HR9_CONFIRMED_KICK.includes(CAT_GAMBLING), false);
  assert.match(HR9_CATEGORY_REASONS[CAT_GAMBLING], /博弈/);
  assert.doesNotMatch(HR9_CATEGORY_REASONS[CAT_GAMBLING], /換群|[（）()]/, '理由不能有群組禁字、不用括號');
  assert.deepEqual(actionReasons({ categories: [CAT_GAMBLING] }), [HR9_CATEGORY_REASONS[CAT_GAMBLING]]);
  setGamblingPromo(false);
  try {
    assert.equal(gamblingPromoText(SAMPLE), false);
    for (const text of VARIANTS) assert.ok(!cats(text).includes(CAT_GAMBLING), text);
  } finally { setGamblingPromo(true); }
});

// ── 整合：真的跑 guard.mjs ─────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-gambling-20261210.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && x.messageId === id);
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.gambling-20261210-'));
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
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: 'fake', apiKeyEnv: '', timeoutSeconds: 2 };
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
const ad = (chatId, id, text = SAMPLE) => msg(id, { channelId: chatId, senderId: `pAd${id}`, senderName: '小玖', text });
const BOTH_OK = { answer: 'OK\n一般分享', reviewAnswer: 'OK\n一般分享' };
const BOTH_SCAM = { answer: 'SCAM\n博弈招攬', reviewAnswer: 'SCAM\n博弈招攬' };
const flagOf = (r, id) => logOf(r, 'high-risk9-flag', id);

test('踢人群：線上那則（連結打得開，是博弈平台首頁）＋兩個模型都判詐騙 → 9 分以上博弈廣告，踢出並刪文（12/10 第二輪起不公告）', async () => {
  const r = await go([ad('cA', 'k1')], { ...BOTH_SCAM, done: (s) => s.removes.length > 0 && s.deletes.length > 0 && hasLog(s, 'sender-purge') });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.equal(r.removes[0].messageId, 'k1');
  assert.deepEqual(r.deletes.map((f) => f.messageId), ['k1'], '踢完再刪這則');
  assert.deepEqual(flagOf(r, 'k1')?.categories, [CAT_GAMBLING], JSON.stringify(r.logs.filter((x) => x.messageId === 'k1')));
  assert.ok(hasLog(r, 'high-risk9-page-confirmed', 'k1'), '頁面內文交兩個模型確認');
  assert.equal(sendsIn(r, 'cA').length, 0, '維護者 12/10「有9分詐騙直接踢出不再進行標註」');
});
test('對照（highRisk9.silentKick:false）：踢出後公告「博弈廣告」與移出，不重貼詐騙連結', async () => {
  const r = await go([ad('cA', 'k1b')], { ...BOTH_SCAM, config: { highRisk9: { silentKick: false } }, done: (s) => s.removes.length > 0 && sendsIn(s, 'cA').length > 0 });
  const texts = sendsIn(r, 'cA').map((f) => f.text).join('\n');
  assert.match(texts, /博弈廣告/, texts);
  assert.match(texts, /移出/, texts);
  assert.doesNotMatch(texts, /jf9888|FakeAg/, '通知不重貼詐騙連結');
});

test('只警告的群：同一則 → 只發一則 9.9 分「博弈廣告」警告＋@管理員，不刪不踢', async () => {
  const r = await go([ad('cW', 'w1')], { ...BOTH_SCAM, done: (s) => sendsIn(s, 'cW').length > 0 });
  assert.equal(r.removes.length + r.deletes.length, 0, JSON.stringify([r.removes, r.deletes]));
  assert.deepEqual(flagOf(r, 'w1')?.categories, [CAT_GAMBLING]);
  const w = sendsIn(r, 'cW').map((f) => f.text).join('\n');
  assert.equal(sendsIn(r, 'cW').length, 1, w);
  assert.match(w, /9\.9 分[^\n]*博弈廣告/, w);
  assert.doesNotMatch(w, /移出|已刪除|jf9888/, w);
});

test('連結被 Cloudflare 擋住（主機上很可能）：兩個模型看訊息本身都判詐騙 → 照樣算博弈廣告，踢人群踢出', async () => {
  const r = await go([ad('cA', 'k2')], { ...BOTH_SCAM, env: { MOCK_JF: 'challenge' }, done: (s) => s.removes.length > 0 });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.deepEqual(flagOf(r, 'k2')?.categories, [CAT_GAMBLING]);
  assert.ok(hasLog(r, 'high-risk9-ungrounded-confirmed', 'k2'), '頁面沒辦法佐證 → 兩個模型確認');
});

test('兩個模型都說正常（例如真的是一般分享）：不踢、不刪、不判博弈廣告', async () => {
  const r = await go([ad('cA', 'k3')], BOTH_OK);
  assert.equal(r.removes.length + r.deletes.length, 0, JSON.stringify([r.removes, r.deletes]));
  assert.ok(!flagOf(r, 'k3'), JSON.stringify(r.logs.filter((x) => x.messageId === 'k3')));
});

test('主機設定 scamDomains 有 jf9888.com：已知詐騙網域，不必等模型（兩個都說正常也一樣），踢人群直接踢', async () => {
  const r = await go([ad('cA', 'k4')], { ...BOTH_OK, env: { MOCK_JF: 'challenge' }, config: { scamDomains: ['jf9888.com'] }, done: (s) => s.removes.length > 0 });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.deepEqual(flagOf(r, 'k4')?.categories, [CAT_GAMBLING]);
});

test('對照（highRisk9.gambling:false，舊行為）：同一則不判博弈廣告、不踢', async () => {
  const r = await go([ad('cA', 'k5')], { ...BOTH_SCAM, config: { highRisk9: { gambling: false } } });
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.ok(!r.logs.some((x) => x.messageId === 'k5' && x.action === 'high-risk9-flag' && (x.categories ?? []).includes(CAT_GAMBLING)));
});

test('真的在提醒大家（「都是博弈詐騙，不要點」＋連結）→ 不踢、不刪、不判 9 分以上', async () => {
  const r = await go([msg('n1', { channelId: 'cA', senderId: 'pHelper', senderName: '熱心成員', text: WARNING })], BOTH_OK);
  assert.equal(r.removes.length + r.deletes.length, 0, JSON.stringify([r.removes, r.deletes]));
  assert.ok(!flagOf(r, 'n1'));
});
