// 12/5（維護者「長文案沒有連結，也沒有引流為什麼被標示可疑，假精品 色情假群為什麼詐騙評分這麼低」）
// 1. 編號清單（接龍、名單）裡的「5.Austin/2」「7.LJ/1」不是網址：線上 12/4 三則長名單因此被拿去「打開」、打不開又回「無法辨識，請管理員人工審核」。
// 2. 假精品：文字明講「頂級 1:1 複刻產品」＋連結，連結打不開（12/1）或只讀到主機商的頁面（12/4）→ 9 分以上類別被丟掉，
//    落回規則分數，群裡只貼「可能是詐騙（詐騙評分 4 分／3 分）」、沒刪。改成兩個模型都判詐騙就照假精品處理；確認假精品不當「一般連結」。
// 3. 色情假群：「您已被邀請加入『福利澀💕』」「『看片領域😍』」這兩個實際出現過的群名補進色情字表。
// 4. 通知上的詐騙評分用 11/5 定的有效分數（確認的強特徵、已知詐騙網域至少 6 分），不再印規則原始分數。
// 全假資料（假 ID、假網域 .example.test）、loopback 假 LINE／LLM、mock 網路，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { hasListNumberWord, unlinkListNumbers } from '../guard/list-number.mjs';
import { hasLink, hasScamSignal, sanitizeLinks } from '../guard/policy.mjs';
import { extractUrls } from '../guard/redpacket.mjs';
import { makeRuleScorer } from '../guard/rules.mjs';
import { textNotifyReasons } from '../guard/notify-rules.mjs';
import { CAT_LUXURY, CAT_PORN, hr9Categories, hr9ClearWarning, hr9Config, hr9Warning, hr9WeakWarnedMove } from '../guard/high-risk9.mjs';
import { effectiveScore, strongFeature } from '../guard/strong-gate.mjs';
import { KICK_FAKE_LUXURY } from '../guard/kick-scope.mjs';
import { OFFICIAL_INVITE_PRODUCTS, officialInviteShare } from '../guard/official-invite.mjs';

const lines = (...xs) => xs.join('\n');
// 線上那三則的樣子：活動名單，每行「編號.名字/人數」，名字有中文也有英文。
const ROSTER = lines('12/7（六）聚餐報名，目前名單：', '1.小明/2', '2.阿德/1', '3.Devin/2', '4.小美/1', '5.Austin/2', '6.阿芳/3', '7.LJ/1', '8.大雄/2', '還要報名的請自己接下去，週四晚上截止。');
const score = makeRuleScorer();

// ── 單元：編號清單不是網址 ───────────────────────────────────────
test('為什麼要改：沒修之前，名單裡的「5.Austin/2」「7.LJ/1」會被網址規則當成網址', () => {
  const urlRule = /(?<![\w.@-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/[\w-]/i;
  assert.ok(urlRule.test('5.Austin/2'));
  assert.ok(urlRule.test('7.LJ/1'));
});

test('名單（接龍）裡的「N.英文名字/…」不再是網址：不計分、抽不出連結、不算有連結', () => {
  assert.equal(hasLink(ROSTER), false);
  assert.deepEqual(extractUrls(ROSTER), []);
  assert.deepEqual(score({}, ROSTER), { score: 0, names: [] });
  assert.equal(hasScamSignal(ROSTER), false);
  const clean = sanitizeLinks(ROSTER).text;
  assert.equal(hasLink(clean), false);
  assert.deepEqual(extractUrls(clean), []);
  assert.match(clean, /5、Austin\/2/);
  assert.match(clean, /7、LJ\/1/);
  assert.match(clean, /1\.小明\/2/, '中文名字的行不動');
  assert.equal(hasListNumberWord(ROSTER), true);
});

test('去空白之後也不會變回網址（規則另外比對「去掉所有空白」的版本）', () => {
  const spaced = lines('報 名 名 單', '1. 小明', '2. Amy/2', '3. 阿德', '4.Tom/1');
  assert.deepEqual(score({}, spaced), { score: 0, names: [] });
  assert.deepEqual(score({}, lines('1.小明', '2.Amy/2', '3.Tom/1')), { score: 0, names: [] });
});

test('各種清單寫法都認得：項目符號、括號、全形空白開頭、名字全大寫或全小寫', () => {
  for (const text of [
    lines('• 1.小明', '• 2.amy/2', '• 3.阿德'),
    lines('　1.小明/1', '　2.TOM/2', '　3.阿德/1'),
    lines('1) 小明', '2.Jay/2', '3) 阿德'),
    lines('（1）小明', '2.Ben/a', '（3）阿德'),
    lines('1、小明', '2.Ray/x', '3、阿德'),
  ]) {
    assert.equal(hasLink(text), false, text);
    assert.deepEqual(extractUrls(text), [], text);
  }
});

test('真的網址照舊算網址：常見網域結尾、有 http、多層網域、LINE 邀請、清單裡另外貼的連結', () => {
  const real = {
    '清單編號後面是常見網域結尾（小寫）': [lines('1.點我加入', '2.cc/abc', '3.領取獎勵'), '2.cc/abc'],
    '同上（故意大寫想躲）': [lines('1.點我加入', '2.CC/abc', '3.領取獎勵'), '2.CC/abc'],
    '數字網域＋vip': [lines('1.第一步', '168.vip/go', '3.第三步'), '168.vip/go'],
    '多層網域（數字子網域短路徑）': [lines('1.小明', '2.阿德', '6786.rickcee.example/ck3'), '6786.rickcee.example/ck3'],
    'www 開頭': [lines('1.小明', '2.www.evil.example/x', '3.阿德'), 'www.evil.example/x'],
    '清單項目另外貼的連結': [lines('1.小明', '2.Amy/2', '3.報名表 https://forms.example.test/abc123'), 'https://forms.example.test/abc123'],
  };
  for (const [name, [text, url]] of Object.entries(real)) {
    assert.equal(hasLink(text), true, name);
    assert.ok(extractUrls(text).some((u) => u.includes(url)), `${name}: ${JSON.stringify(extractUrls(text))}`);
  }
  const invite = lines('1.先加入', '2.line.me/ti/g2/FakeTicket0001', '3.完成');
  assert.equal(hasLink(invite), true);
  assert.ok(score({}, invite).names.includes('群組邀請連結'), 'LINE 群組邀請不受影響');
});

test('不是清單就不動：單獨一句、只有一個編號、版本號、小數', () => {
  for (const text of ['請看 5.Austin/abc 這個', '5.Austin/abc', '版本 v1.2.3 已發布', '圓周率 3.14', 'Node 22.Next/LTS']) {
    assert.equal(unlinkListNumbers(text), text, text);
  }
  assert.equal(hasLink('5.Austin/abc'), true, '沒有清單上下文時維持原本判斷（寧可多看）');
  assert.equal(unlinkListNumbers(lines('1.小明', '5.Austin/2')), lines('1.小明', '5.Austin/2'), '只有兩個不相鄰的編號不算清單');
  assert.equal(unlinkListNumbers(''), '');
  assert.equal(unlinkListNumbers(undefined), '');
});

test('通知層（notify-rules）也不把名單當成有連結', () => {
  const tracker = new Proxy({}, { get: () => () => undefined });
  const names = textNotifyReasons({ text: ROSTER, chatId: 'cA', senderId: 'pRegular', result: { verdict: 'OK', score: 0, names: [] }, tracker });
  assert.deepEqual(names, []);
});

// ── 單元：色情假群群名 ───────────────────────────────────────────
test('色情假群：線上確認過的邀請文（福利澀、看片領域）現在算色情類；沒有邀請或連結不算', () => {
  const fuli = '您 已 被 邀 請 加 入「福 利 澀 💕」！請 點 選 以 下 連 結 加 入 社 群！';
  const kanpian = '您已被邀請加入「看片領域😍😍」！請點選以下連結加入社群！';
  for (const text of [fuli, kanpian]) {
    assert.ok(hr9Categories(text, { inviteExpanded: true }).includes(CAT_PORN), text);
    assert.ok(hr9Categories(`${text} https://jump.example.test/a`, { nonBenignLink: true }).includes(CAT_PORN), text);
    assert.equal(hr9Categories(text, {}).includes(CAT_PORN), false, '沒有邀請、沒有連結 → 不算');
  }
});

test('對抗：一般用語不會被當色情（看影片、茶澀澀的、形形色色、成人教育）', () => {
  for (const text of ['週末一起看片學英文 https://club.example.test/a', '這款茶喝起來澀澀的 https://tea.example.test/a', '形形色色的 AI 工具整理 https://tools.example.test/a', '成人教育課程報名 https://edu.example.test/a', '員工福利社公告 https://corp.example.test/a']) {
    assert.equal(hr9Categories(text, { nonBenignLink: true }).includes(CAT_PORN), false, text);
    assert.equal(hr9Categories(text, { inviteExpanded: true }).includes(CAT_PORN), false, text);
  }
});

// ── 單元：通知上的分數 ───────────────────────────────────────────
test('有效分數（11/5）：確認假精品規則分數只有 3～4 分，但強特徵成立 → 至少 6 分', () => {
  const entry = { score: 3, names: ['仿冒精品連結'], verdict: 'SCAM', review: 'SCAM' };
  const feature = strongFeature(entry, { text: '頂級1:1複刻產品 https://dead.example.test/x' });
  assert.equal(feature, KICK_FAKE_LUXURY);
  assert.equal(effectiveScore(entry, feature), 6);
  assert.equal(effectiveScore({ score: 12 }, feature), 12, '本來就高的不動');
  assert.equal(effectiveScore({ score: 1, names: ['網址'] }, undefined), 1, '沒有強特徵照規則分數');
  assert.equal(strongFeature({ score: 3, names: ['仿冒精品連結'], verdict: 'OK', review: 'OK' }, { text: '我用 AI 1:1 複刻了這個網站 https://demo.example.test/' }), undefined, '模型判正常就不是確認假精品');
});

test('設定：ungroundedModelCheck 預設開，可關回舊行為', () => {
  assert.equal(hr9Config({}).ungroundedModelCheck, true);
  assert.equal(hr9Config({ ungroundedModelCheck: false }).ungroundedModelCheck, false);
});

test('假精品文字本身：有連結才成立；拿掉連結（照 11/26 20:32 只看展開內容）就沒有類別 → 這就是線上被丟掉的原因', () => {
  const ad = '頂 級 1 : 1 複 刻 產 品';
  assert.ok(hr9Categories(`${ad} https://dead.example.test/x`, { nonBenignLink: true }).includes(CAT_LUXURY));
  assert.deepEqual(hr9Categories(ad, { nonBenignLink: false }), []);
});

// ── 整合：假 LINE＋假模型＋mock 網路 ─────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-score-20261205.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.score-20261205-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [];
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const asked = { first: 0, review: 0 };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      asked[review ? 'review' : 'first'] += 1;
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
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cH', 'cS', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
  });
  const snapshot = () => ({ frames, asked: { ...asked }, logs: logsAt(logDir), deletes: frames.filter((f) => f.type === 'message:delete'), removes: frames.filter((f) => f.type === 'member:remove'), sends: frames.filter((f) => f.type === 'message:send') });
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
    const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, model: opts.reviewModelName ?? 'muse-spark-test', baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      groupPolicies: { cA: { kickMode: 'kick' } }, shortUrlLineOa: { kickChats: ['cA'] },
      questionRedact: { noDeleteChats: ['cB'] }, unrecognizedLink: { enabled: true },
      notify: { enabled: true, chats: ['cA', 'cB', 'cH'], admins: { cA: ADMINS, cB: ADMINS, cH: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, deletePace: { minGapMs: 0 },
      ...opts.config,
      highRisk9: { curlFallback: false, ...(opts.config?.highRisk9 ?? {}) },
    };
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    opts.setup?.(dir, config);
    // cA＝踢人群；cB＝本帳號沒有刪除權限的群；cH＝本帳號是共同管理員、但列在不踢人名單的群。
    writeFileSync(join(dir, 'no-kick-chats'), 'cH\n');
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, ...(opts.env ?? {}), LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const c of ['cA', 'cB', 'cH']) send(msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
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
const SELF_ADMIN_H = [{ messageId: 'hSelf', channelId: 'cH', senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }];
const inChat = (chatId, id, text) => msg(id, { channelId: chatId, senderId: `p${id}`, senderName: `路人${id}`, text });
const go = (live, opts = {}) => runGuard({ history: SELF_ADMIN_H, ...opts, live });
const sendsIn = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && x.messageId === id);
const quiet = (r, chatId) => { assert.equal(r.removes.length, 0, JSON.stringify(r.removes)); assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes)); assert.equal(sendsIn(r, chatId).length, 0, JSON.stringify(r.sends)); };
const BOTH_SCAM = { answer: 'SCAM\n賣仿冒品', reviewAnswer: 'SCAM\n賣仿冒品' };
const BOTH_OK = { answer: 'OK\n一般分享', reviewAnswer: 'OK\n一般分享' };
const AD_DEAD = '頂 級 1 : 1 複 刻 產 品 https://dead.example.test/shop';
const AD_PARKED = '頂 級 1 : 1 複 刻 產 品 https://parked.example.test/shop';

for (const chatId of ['cA', 'cB', 'cH']) {
  test(`長名單（接龍）在 ${chatId}：不去打開「5.Austin」、不發任何訊息、不刪不踢`, async () => {
    const r = await go([inChat(chatId, 'r1', ROSTER)], BOTH_OK);
    quiet(r, chatId);
    assert.ok(!hasLog(r, 'high-risk9-expanded', 'r1'), '沒有東西可以展開');
    assert.ok(!hasLog(r, 'unrecognized-review-deferred', 'r1'));
    assert.ok(!hasLog(r, 'unrecognized-review', 'r1'));
    const none = logOf(r, 'none', 'r1');
    assert.ok(!none || (none.score === 0 && !(none.names ?? []).includes('網址')), JSON.stringify(none));
  });
}

test('對照：不在清單裡的「5.Austin/abc」維持原本做法（當成連結去看，打不開就請人工看）', async () => {
  const r = await go([inChat('cH', 's1', '大家參考 5.Austin/abc')], { ...BOTH_OK, done: (s) => sendsIn(s, 'cH').length > 0 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  assert.ok(hasLog(r, 'unrecognized-review', 's1'));
});

// 12/10（維護者「有9分詐騙直接踢出不再進行標註」）：9 分以上詐騙踢出後不再公告（highRisk9.silentKick）；公告用語另見 silentKick:false 的對照。
test('假精品＋連結打不開，兩個模型都判詐騙 → 踢人群：照假精品踢出並刪文（12/10 起不公告）', async () => {
  const r = await go([inChat('cA', 'k1', AD_DEAD)], { ...BOTH_SCAM, done: (s) => s.removes.length > 0 && s.deletes.some((f) => f.messageId === 'k1') });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  const flag = logOf(r, 'high-risk9-flag', 'k1');
  assert.deepEqual(flag.categories, ['假精品']);
  assert.equal(flag.hr9ModelConfirmed, true);
  assert.equal(flag.hr9Confirmed, undefined, '不是「經展開確認」，不啟用不踢人群的例外');
  assert.equal(logOf(r, 'high-risk9-ungrounded', 'k1').modelCheck, 'confirmed');
  assert.ok(hasLog(r, 'high-risk9-removed-silent', 'k1'));
  assert.equal(sendsIn(r, 'cA').length, 0, JSON.stringify(sendsIn(r, 'cA')));
});
test('對照（highRisk9.silentKick:false）：假精品踢出後公告寫明是假精品、不貼「詐騙評分 3 分」、不重貼連結', async () => {
  const r = await go([inChat('cA', 'k1b', AD_DEAD)], { ...BOTH_SCAM, config: { highRisk9: { silentKick: false } }, done: (s) => s.removes.length > 0 && sendsIn(s, 'cA').length > 0 });
  const texts = sendsIn(r, 'cA').map((f) => f.text).join('\n');
  assert.match(texts, /這是詐騙（假精品）/);
  assert.match(texts, /移出/);
  assert.doesNotMatch(texts, /詐騙評分 [0-5] 分/);
  assert.doesNotMatch(texts, /dead\.example\.test/);
});

test('假精品＋連結打不開，兩個模型都判詐騙 → 沒刪除權限的群：標「這是詐騙（假精品）」請管理員處理，不再貼「詐騙評分 3 分」', async () => {
  const r = await go([inChat('cB', 'n1', AD_DEAD)], { ...BOTH_SCAM, done: (s) => sendsIn(s, 'cB').length > 0 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  const s = sendsIn(r, 'cB');
  assert.equal(s.length, 1, JSON.stringify(s));
  assert.match(s[0].text, /這是詐騙（假精品）/);
  assert.doesNotMatch(s[0].text, /詐騙評分 [0-5] 分/);
  assert.ok(hasLog(r, 'high-risk9-notice-flag', 'n1'));
});

test('線上 12/4 那種（連結讀得到，但只是主機商的頁面）→ 一樣交兩個模型，都判詐騙就照假精品標', async () => {
  const r = await go([inChat('cB', 'n2', AD_PARKED)], { ...BOTH_SCAM, done: (s) => sendsIn(s, 'cB').length > 0 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  const u = logOf(r, 'high-risk9-ungrounded', 'n2');
  assert.equal(u.landings, 1); assert.equal(u.modelCheck, 'confirmed');
  const s = sendsIn(r, 'cB');
  assert.equal(s.length, 1, JSON.stringify(s));
  assert.match(s[0].text, /這是詐騙（假精品）/);
});

test('假精品＋兩個模型都判詐騙 → 有刪除權限但不踢人的群：刪文並公告理由（確認假精品不當「一般連結」只貼評分）', async () => {
  const r = await go([inChat('cH', 'd1', AD_DEAD)], { ...BOTH_SCAM, done: (s) => s.deletes.length > 0 && sendsIn(s, 'cH').length > 0 });
  assert.equal(r.removes.length, 0, '不是經展開確認，不踢');
  assert.equal(r.deletes.length, 1, JSON.stringify(r.deletes));
  assert.equal(r.deletes[0].messageId, 'd1');
  const texts = sendsIn(r, 'cH').map((f) => f.text).join('\n');
  assert.match(texts, /這是詐騙，已刪除「路人d1」的訊息（原因：賣仿冒精品）/);
  assert.doesNotMatch(texts, /詐騙評分 [0-5] 分/);
  assert.ok(!hasLog(r, 'link-score-only', 'd1'), '不再降成只貼評分');
});

test('真實成員分享自己的作品（「我用 AI 1:1 複刻了這個網站」），兩個模型都說正常 → 踢人群也不踢、不刪、不發訊息', async () => {
  const r = await go([inChat('cA', 'ok2', '我用 AI 1:1 複刻了這個網站，給大家玩玩看 https://demo.example.test/')], { ...BOTH_OK, done: (s) => hasLog(s, 'high-risk9-ungrounded', 'ok2') });
  quiet(r, 'cA');
  assert.equal(logOf(r, 'high-risk9-ungrounded', 'ok2').modelCheck, 'cleared');
  assert.ok(!hasLog(r, 'high-risk9-flag', 'ok2'));
});

test('同一句話但連結打不開，兩個模型都說正常 → 不踢、不刪、不標詐騙；連結打不開照原本規則請管理員人工看', async () => {
  const r = await go([inChat('cA', 'ok1', '我用 AI 1:1 複刻了這個網站，給大家玩玩看 https://dead.example.test/demo')], { ...BOTH_OK, done: (s) => sendsIn(s, 'cA').length > 0 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  assert.equal(logOf(r, 'high-risk9-ungrounded', 'ok1').modelCheck, 'cleared');
  assert.ok(!hasLog(r, 'high-risk9-flag', 'ok1'));
  const s = sendsIn(r, 'cA');
  assert.equal(s.length, 1, JSON.stringify(s));
  assert.match(s[0].text, /無法辨識，請管理員人工審核/);
  assert.doesNotMatch(s[0].text, /這是詐騙|假精品/);
});

test('兩個模型意見不一（第一層詐騙、覆核正常）→ 類別照舊丟掉：不踢、不刪', async () => {
  const r = await go([inChat('cA', 'm1', AD_DEAD)], { answer: 'SCAM\n可疑', reviewAnswer: 'OK\n一般', done: (s) => hasLog(s, 'high-risk9-ungrounded', 'm1') });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  assert.equal(logOf(r, 'high-risk9-ungrounded', 'm1').modelCheck, 'unverified');
  assert.ok(!hasLog(r, 'high-risk9-flag', 'm1'));
  assert.doesNotMatch(sendsIn(r, 'cA').map((f) => f.text).join('\n'), /這是詐騙/);
});

test('只有一家模型（兩層同一個）都判詐騙 → 不算確認，不踢', async () => {
  const r = await go([inChat('cA', 'm2', AD_DEAD)], { ...BOTH_SCAM, reviewModelName: 'fake', done: (s) => hasLog(s, 'high-risk9-ungrounded', 'm2') });
  assert.equal(r.removes.length, 0);
  assert.equal(logOf(r, 'high-risk9-ungrounded', 'm2').modelCheck, 'unverified');
});

test('對照（舊行為 ungroundedModelCheck:false）：類別被丟掉，沒刪除權限的群只貼評分；評分現在顯示有效分數 6 分，不是 3～4 分', async () => {
  const r = await go([inChat('cB', 'o1', AD_DEAD)], { ...BOTH_SCAM, config: { highRisk9: { ungroundedModelCheck: false } }, done: (s) => sendsIn(s, 'cB').length > 0 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  assert.equal(logOf(r, 'high-risk9-ungrounded', 'o1').modelCheck, undefined);
  assert.ok(!hasLog(r, 'high-risk9-flag', 'o1'));
  const s = sendsIn(r, 'cB');
  assert.equal(s.length, 1, JSON.stringify(s));
  assert.match(s[0].text, /可能是詐騙/);
  assert.match(s[0].text, /詐騙評分 6 分/);
  const only = logOf(r, 'link-score-only', 'o1');
  assert.ok(only.score < 6, `日誌照舊記規則原始分數：${only.score}`);
});

test('色情假群（「您已被邀請加入『福利澀💕』」＋轉址到 LINE 社群邀請）→ 展開確認是色情：有權限的群踢出刪文（12/10 起不公告；silentKick:false 時公告寫色情）', async () => {
  const text = '您 已 被 邀 請 加 入「福 利 澀 💕」！請 點 選 以 下 連 結 加 入 社 群！ https://jump.example.test/abc';
  const r = await go([inChat('cH', 'p1', text)], { ...BOTH_SCAM, done: (s) => s.removes.length > 0 && s.deletes.some((f) => f.messageId === 'p1') });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  const flag = logOf(r, 'high-risk9-flag', 'p1');
  assert.ok(flag.categories.includes('色情'), JSON.stringify(flag));
  assert.equal(flag.hr9Confirmed, true);
  assert.ok(flag.confirmedCategories.includes('色情'));
  assert.equal(sendsIn(r, 'cH').length, 0, JSON.stringify(sendsIn(r, 'cH')));
  const old = await go([inChat('cH', 'p1b', text)], { ...BOTH_SCAM, config: { highRisk9: { silentKick: false } }, done: (s) => s.removes.length > 0 && sendsIn(s, 'cH').length > 0 });
  assert.match(sendsIn(old, 'cH').map((f) => f.text).join('\n'), /這是詐騙（[^）]*色情[^）]*）/);
});

test('已知詐騙網域＋兩個模型都判詐騙，只貼評分的通知 → 顯示 6 分（原本是 4 分）', async () => {
  const r = await go([inChat('cB', 'x1', '好康報你知 https://scam.example.test/go')], { ...BOTH_SCAM, config: { scamDomains: ['scam.example.test'] }, done: (s) => sendsIn(s, 'cB').length > 0 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  const s = sendsIn(r, 'cB');
  assert.equal(s.length, 1, JSON.stringify(s));
  assert.match(s[0].text, /詐騙評分 6 分/);
  assert.doesNotMatch(s[0].text, /詐騙評分 4 分/);
});

// ── 維護者 12/5「這是正常行為」：成員貼的 AI 工具註冊教學（官方註冊頁＋網頁代理站＋編號步驟）──
// 線上 12/5 03:09 這則（211 字）守衛讀過兩個連結後判定正常：0 分、第一層 OK、沒發通知、沒刪沒踢。這裡把它固定下來。
const TUTORIAL = lines('muse 免費代理切日本區3分鐘直接成功', '免信用卡   ', '', '填上  生日  記得  要成年人的生日', '', '1.準備信箱,我用的Google信箱', '', '2.開啟手機瀏覽器無痕模式或電腦', '', 'https://muse.ai/join', '', '3.網頁代理位址點選開啟： https://ip-info.com/web-proxy', '', '4.選Japan（日本），輸入 muse.ai 跳轉註冊頁面。', '', '5.輸入郵箱取得驗證碼自己補入資訊直接搞定。');
const NOT_SCAM_WORDING = /這是詐騙|疑似詐騙|可能是詐騙|詐騙評分|移出|已刪除/;

test('註冊教學（規則層）：muse.ai 是內建安全網站，不算不明短網址；整則只有代理站那個網址 1 分，沒有任何 9 分以上類別，編號步驟不被改寫', () => {
  assert.equal(TUTORIAL.length, 211);
  assert.deepEqual(score({}, TUTORIAL), { score: 1, names: ['網址'] });
  assert.deepEqual(score({}, 'https://muse.ai/join'), { score: 0, names: [] });
  assert.deepEqual(hr9Categories(TUTORIAL, { nonBenignLink: true }), []);
  assert.equal(unlinkListNumbers(TUTORIAL), TUTORIAL);
  assert.ok(score({}, '快來 https://muse.ai.evil.example/join').names.includes('網址'), '仿冒網域（muse.ai.evil.example）不放行');
});

for (const chatId of ['cA', 'cB', 'cH']) {
  test(`註冊教學在 ${chatId}：兩個連結都讀得到 → 0 分、不發任何訊息、不刪不踢`, async () => {
    const r = await go([inChat(chatId, 't1', TUTORIAL)], { ...BOTH_OK, done: (s) => hasLog(s, 'none', 't1') });
    quiet(r, chatId);
    const none = logOf(r, 'none', 't1');
    assert.equal(none.score, 0); assert.deepEqual(none.names, []); assert.equal(none.decision, 'none');
    assert.ok(hasLog(r, 'link-read-normal', 't1'));
    assert.ok(!hasLog(r, 'high-risk9-flag', 't1'));
  });
  test(`註冊教學在 ${chatId}：就算兩個模型都誤判成詐騙 → 沒有任何詐騙特徵，照樣不發訊息、不刪不踢`, async () => {
    const r = await go([inChat(chatId, 't2', TUTORIAL)], { ...BOTH_SCAM, done: (s) => hasLog(s, 'none', 't2') });
    quiet(r, chatId);
    assert.equal(logOf(r, 'none', 't2').decision, 'none');
    assert.ok(!hasLog(r, 'kick-out-of-scope', 't2'));
  });
  test(`註冊教學在 ${chatId}：最壞情況（代理站打不開＋兩個模型都誤判）→ 不刪不踢、不標詐騙；只有「連結打不開請人工看」那一則`, async () => {
    const r = await go([inChat(chatId, 't3', TUTORIAL)], { ...BOTH_SCAM, env: { MOCK_DEAD_HOSTS: 'ip-info.com' }, done: (s) => sendsIn(s, chatId).length > 0 });
    assert.equal(r.removes.length, 0, JSON.stringify(r.removes)); assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes));
    const s = sendsIn(r, chatId);
    assert.equal(s.length, 1, JSON.stringify(s));
    assert.match(s[0].text, /無法辨識，請管理員人工審核/);
    assert.doesNotMatch(s[0].text, NOT_SCAM_WORDING);
    assert.ok(!hasLog(r, 'kick-out-of-scope', 't3'), 'muse.ai/join 不再被當不明短網址強制判詐');
    assert.ok(!r.logs.some((x) => x.messageId === 't3' && (x.names ?? []).includes('疑似短網址')));
  });
}

// ── 維護者 12/5「Muse也有邀請碼 可以加入排除名單」：官方邀請碼分享不列入詐騙判斷 ──
// Muse App 內建的分享文（線上守衛資料裡的實際樣子，代碼換成假的）。模型常把它判成 SCAM（線上 11/16、11/19、11/20）。
const INVITE = '快來試試專屬個人 AI 助理 Muse！只要在加入後的 48 小時內至「設定」中兌換我的邀請碼，我們雙方都能各自獲得 10 億枚 Muse 代幣。 代碼：T3ST99';
const INVITE_LINK = `${INVITE} https://muse.ai/join?code=T3ST99`;

test('排除名單（單元）：Muse 官方邀請碼分享——沒有連結、連結在 muse.ai（含 www、子網域、不寫 http）都算；可以 @ 朋友', () => {
  assert.ok(OFFICIAL_INVITE_PRODUCTS.some((p) => p.id === 'muse' && p.hosts.includes('muse.ai')));
  for (const text of [INVITE, INVITE_LINK, `@小明 ${INVITE_LINK}`, `填入我的邀請碼唷 ${INVITE}`, 'Muse 邀請碼 T3ST99 muse.ai/join', 'Muse 邀請碼 T3ST99 https://www.muse.ai/invite/T3ST99', 'Muse 推薦碼 T3ST99 https://app.muse.ai/i/T3ST99', 'my Muse invite code: T3ST99 https://muse.ai/join']) {
    assert.deepEqual(officialInviteShare(text), { ok: true, product: 'muse' }, text);
  }
});

test('排除名單（對抗）：夾了別的連結、仿冒網域、短網址、LINE 邀請、加賴／私訊、要錢或要驗證碼、搬家或自稱管理員 → 不排除，照一般流程', () => {
  const no = {
    '另外附別的網址': `${INVITE_LINK} 另外看這個 https://other.example.test/a`,
    '仿冒網域（官方網域當子網域）': `${INVITE} https://muse.ai.evil.example/join`,
    '仿冒網域（長得像）': `${INVITE} https://muse-ai.example/join`,
    '短網址': `${INVITE} https://reurl.cc/abc123`,
    'LINE 群組邀請': `${INVITE} https://line.me/ti/g2/FakeTicket0001`,
    'LINE 官方帳號': `${INVITE} https://lin.ee/abcdefg`,
    '把真正主機藏在 @ 後面': `${INVITE} https://muse.ai@evil.example/join`,
    '只寫出別的網域名': `${INVITE} 到 evil.example 領`,
    '加賴': `${INVITE_LINK} 加我 LINE 領更多`,
    'LINE ID': `${INVITE_LINK} line id: abc123`,
    '私訊': 'Muse 邀請碼私訊我拿',
    '要驗證碼': `${INVITE_LINK} 註冊後把驗證碼傳給我`,
    '要錢': `${INVITE_LINK} 先轉帳 100 元手續費`,
    '帶單老師': `${INVITE_LINK} 老師帶單保證獲利`,
    '搬家': `${INVITE_LINK} 本群要搬家到新群`,
    '自稱管理員': `管理員公告：${INVITE_LINK}`,
  };
  for (const [name, text] of Object.entries(no)) assert.equal(officialInviteShare(text).ok, false, name);
});

test('排除名單（範圍）：只認「產品名＋邀請碼」；沒提產品、沒講邀請碼、別的詞裡剛好有 muse 都不算', () => {
  assert.equal(officialInviteShare('邀請碼：T3ST99 快來領代幣').reason, 'no-product');
  assert.equal(officialInviteShare('博物館 museum 的邀請碼 ABC123').reason, 'no-product');
  assert.equal(officialInviteShare('Muse 真的好用，大家可以試試 https://muse.ai/join').reason, 'no-invite-word');
  assert.equal(officialInviteShare(TUTORIAL).ok, false, '註冊教學不是邀請碼分享（照一般流程，本來就判正常）');
  assert.equal(officialInviteShare('').ok, false);
  assert.equal(officialInviteShare(undefined).ok, false);
});

for (const chatId of ['cA', 'cB', 'cH']) {
  test(`Muse 邀請碼分享在 ${chatId}：直接排除——不送模型、不計分、不發訊息、不刪不踢（就算模型會判詐騙）`, async () => {
    const r = await go([inChat(chatId, 'i1', INVITE_LINK), inChat(chatId, 'i2', INVITE)], { ...BOTH_SCAM, done: (s) => hasLog(s, 'official-invite-skip', 'i1') && hasLog(s, 'official-invite-skip', 'i2') });
    quiet(r, chatId);
    assert.equal(logOf(r, 'official-invite-skip', 'i1').product, 'muse');
    assert.equal(r.asked.first, 0, '沒有問第一層模型');
    assert.equal(r.asked.review, 0, '沒有問覆核模型');
    assert.ok(!hasLog(r, 'none', 'i1') && !hasLog(r, 'none', 'i2'), '不進計分');
    assert.ok(!hasLog(r, 'high-risk9-flag', 'i1') && !hasLog(r, 'suspect-flag', 'i1') && !hasLog(r, 'link-score-only', 'i1'));
  });
}

test('對照（舊行為 kickScope.officialInviteSkip:false）：同一則會送兩個模型，兩個都判詐騙（只是 0 分沒發通知）——這就是要排除的原因', async () => {
  const r = await go([inChat('cA', 'i3', INVITE_LINK)], { ...BOTH_SCAM, config: { kickScope: { officialInviteSkip: false } }, done: (s) => hasLog(s, 'none', 'i3') });
  quiet(r, 'cA');
  assert.ok(!hasLog(r, 'official-invite-skip', 'i3'));
  const none = logOf(r, 'none', 'i3');
  assert.equal(none.verdict, 'SCAM');
  assert.ok(r.asked.first > 0 && r.asked.review > 0);
});

test('邀請碼文字夾了 LINE 群組邀請 → 不排除：照原本規則處理（踢人群會刪／踢）', async () => {
  const r = await go([inChat('cA', 'i4', `${INVITE} https://line.me/ti/g2/FakeTicket0001`)], { ...BOTH_SCAM, done: (s) => s.removes.length > 0 || s.deletes.length > 0 || sendsIn(s, 'cA').length > 0 });
  assert.ok(!hasLog(r, 'official-invite-skip', 'i4'));
  assert.ok(r.removes.length + r.deletes.length + sendsIn(r, 'cA').length > 0, '有照原本規則處理');
});

test('只學習＋判斷通知的群：Muse 邀請碼分享不判、不記成稽核案例、不發通知', async () => {
  const cfg = { groupPolicies: { cA: { kickMode: 'kick' }, cS: { learnOnly: true, scanNotify: true } }, notify: { enabled: true, chats: ['cA', 'cB', 'cH', 'cS'], admins: {}, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 } };
  const r = await go([inChat('cS', 'i5', INVITE_LINK)], { ...BOTH_SCAM, config: cfg, done: (s) => hasLog(s, 'official-invite-skip', 'i5') });
  quiet(r, 'cS');
  assert.equal(logOf(r, 'official-invite-skip', 'i5').scanNotify, true);
  assert.equal(r.asked.first, 0); assert.equal(r.asked.review, 0);
  assert.ok(!hasLog(r, 'learn-ext-audit', 'i5'));
});

// ── 維護者 12/5「我把line過濾拿掉了 現在礦工群會有大量廣告與詐騙」：假搬家文自己寫「冒充管理員」「詐騙」當理由，再附短網址 ──
// 線上 12/5 04:00 礦工群：同一個人分兩則貼（公告文、帶短網址的那則），兩則都刪了但人沒踢。
const MOVE_A = lines('緊急通知⚠️⚠️⚠️⚠️', '', '因為本群組現在混入太多機器人在潛伏', '甚 至 是 冒 充 管 理 員 在 群 內 亂 發 不 明 信 息⤵️⤵️⤵️', '----＞經 我 們 討 論 決 定 建 一 個 新 群，大 家 看 到 後 即時 加 入 這 個 ', '新群');
const MOVE_B = lines('1.請原成員移至新群，滿了之後就會鎖起來🔒 就不會一直有廣告 詐騙進入。', '3.後續將以邀請的方式進入.所以請各位移至新群.6小時後將關閉申請入口', '', '還請各位見諒謝謝🙏', '', '新群組杜絕廣告、詐騙，打造綠色社群。');
const MOVE_LINK = 'tiny.cc/cuoe101';
const MOVE_FULL = `${MOVE_A}\n\n${MOVE_B}\n${MOVE_LINK}`;
const REAL_WARNINGS = [
  '⚠️提醒大家：剛剛有人冒充管理員貼「本群要搬到新群 tiny.cc/cuoe101」，這是詐騙，不要加入！',
  '有人貼說要大家移至新群 tiny.cc/cuoe101 這是詐騙嗎？',
  '注意！詐騙：請各位移至新群 tiny.cc/cuoe101',
  '提醒大家 本群搬家 https://line.me/ti/g2/FakeNewGroup20261205 是詐騙',
  '這個叫大家移至新群的連結是假的 tiny.cc/cuoe101',
  '有人說本群要換群，別信 https://line.me/ti/g2/FakeNewGroup20261205',
];
const from = (senderId, id, text, extra = {}) => msg(id, { channelId: 'cA', senderId, senderName: '路人新帳號', text, ...extra });
// 高活躍成員的活躍度檔（守衛既有的 followup-kick-activity.json 格式）。
const ACTIVE = (dir, config) => {
  const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  writeFileSync(join(config.logDir, 'followup-kick-activity.json'), JSON.stringify({ version: 1, users: { 'cA\npActive': { total: 60, days: { [today]: 5 } } } }));
};

test('假搬家文（規則層）：自己寫「冒充管理員」不再被當成提醒扣分；「決定建一個新群」「加入這個新群」認得；真的在提醒或詢問的照舊', () => {
  const full = score({}, MOVE_FULL);
  assert.ok(full.score >= 16, JSON.stringify(full));
  assert.ok(full.names.includes('假群組公告') && full.names.includes('假群組連結') && full.names.includes('短網址'));
  assert.ok(!full.names.includes('提醒／詢問詐騙'), JSON.stringify(full));
  const a = score({}, MOVE_A);
  assert.ok(a.names.includes('假群組公告') && a.names.includes('假群組連結') && !a.names.includes('提醒／詢問詐騙'), JSON.stringify(a));
  assert.ok(a.score >= 6);
  for (const text of REAL_WARNINGS.slice(0, 2)) assert.ok(score({}, text).names.includes('提醒／詢問詐騙'), text);
  assert.ok(score({}, '有人冒充管理員，大家小心').names.includes('提醒／詢問詐騙'), '沒有搬家字眼時，提到冒充照舊算提醒');
  assert.ok(!score({}, '我想建議新群友先看記事本').names.includes('假群組公告'));
});

test('假搬家文（9 分以上類別）：只是提到「詐騙／冒充」不算提醒——帶群邀請才判換群／新群；明確提醒、詢問、沒有邀請都不判', () => {
  for (const text of [MOVE_A, MOVE_B, MOVE_FULL]) {
    assert.equal(hr9Warning(text), true, '原本整則被當成提醒');
    assert.equal(hr9ClearWarning(text), false);
    assert.equal(hr9WeakWarnedMove(text), true);
    assert.deepEqual(hr9Categories(text, {}), [], '沒有群邀請不判');
    assert.equal(hr9Categories(text, { inviteExpanded: true }).length, 1);
    assert.deepEqual(hr9Categories(text, { inviteExpanded: true, weakWarningMove: false }), [], '開關關掉回舊行為');
  }
  assert.deepEqual(hr9Categories(MOVE_FULL, { inviteExpanded: true }), ['換群']);
  for (const text of REAL_WARNINGS) {
    assert.equal(hr9ClearWarning(text), true, text);
    assert.equal(hr9WeakWarnedMove(text), false, text);
    assert.deepEqual(hr9Categories(text, { inviteExpanded: true }), [], text);
  }
  assert.equal(hr9WeakWarnedMove('最近詐騙好多，大家要小心'), false, '沒有叫人搬家');
  assert.deepEqual(hr9Categories('老師說這檔保證獲利，但我覺得像詐騙 https://line.me/ti/g2/Fake0001', { inviteExpanded: true }), [], '其他類別不因此打開');
  assert.equal(hr9Config({}).weakWarningMove, true);
});

test('礦工群：整則假搬家文＋短網址（展開是別群邀請）→ 不必等模型，照假群組踢出、刪文（12/10 起不公告；silentKick:false 時公告理由）', async () => {
  const r = await go([from('pSpam1', 'mv1', MOVE_FULL)], { ...BOTH_OK, done: (s) => s.removes.length > 0 && s.deletes.some((f) => f.messageId === 'mv1') });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.ok(hasLog(r, 'high-risk9-weak-warning-move', 'mv1'));
  const flag = logOf(r, 'high-risk9-flag', 'mv1');
  assert.deepEqual(flag.categories, ['換群']);
  assert.equal(flag.hr9Confirmed, true);
  assert.equal(sendsIn(r, 'cA').length, 0, JSON.stringify(sendsIn(r, 'cA')));
  const old = await go([from('pSpam1', 'mv1b', MOVE_FULL)], { ...BOTH_OK, config: { highRisk9: { silentKick: false } }, done: (s) => s.removes.length > 0 && sendsIn(s, 'cA').length > 0 });
  const texts = sendsIn(old, 'cA').map((f) => f.text).join('\n');
  assert.match(texts, /這是詐騙（假群組）/);
  assert.match(texts, /移出/);
  assert.doesNotMatch(texts, /tiny\.cc/);
});

test('對照（舊行為 weakWarningMove:false）：同一則因為提到「詐騙／冒充」被當成提醒，模型又判正常時完全沒處理', async () => {
  const r = await go([from('pSpam1', 'mv2', MOVE_FULL)], { ...BOTH_OK, config: { highRisk9: { weakWarningMove: false } }, done: (s) => hasLog(s, 'none', 'mv2') || sendsIn(s, 'cA').length > 0 });
  assert.equal(r.removes.length, 0);
  assert.ok(!hasLog(r, 'high-risk9-flag', 'mv2'));
});

test('礦工群：分兩則貼（先公告文、同一分鐘再貼帶短網址那則）→ 第一則刪掉並公告，第二則照常判，貼出群邀請就踢', async () => {
  const now = Date.now();
  const r = await go([from('pSpam2', 'sp1', MOVE_A, { createdAt: now - 20_000 }), from('pSpam2', 'sp2', `${MOVE_B}\n${MOVE_LINK}`, { createdAt: now - 5_000 })], { ...BOTH_SCAM, done: (s) => s.removes.length > 0 && s.deletes.some((f) => f.messageId === 'sp1') });
  assert.ok(r.deletes.some((f) => f.messageId === 'sp1'), '第一則（沒連結）只刪不踢');
  assert.ok(hasLog(r, 'kick-out-of-scope', 'sp1'));
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.equal(r.removes[0].messageId, 'sp2', '第二則帶群邀請 → 踢');
  assert.ok(!hasLog(r, 'same-minute-flag', 'sp2'), '不再只當成同一分鐘的附帶訊息刪掉');
  const texts = sendsIn(r, 'cA').map((f) => f.text).join('\n');
  assert.match(texts, /原因：/, '第一則只刪不踢，照舊講原因');
  // 12/10（維護者「有9分詐騙直接踢出不再進行標註」）：第二則是 9 分以上踢出，不再公告。
  assert.doesNotMatch(texts, /移出/);
  assert.ok(hasLog(r, 'high-risk9-removed-silent', 'sp2'));
});

test('礦工群：分兩則貼、隔超過一分鐘 → 第二則一樣會判、會踢（原本第一則處理後就不再看這個人）', async () => {
  const now = Date.now();
  const r = await go([from('pSpam3', 'gp1', MOVE_A, { createdAt: now - 200_000 }), from('pSpam3', 'gp2', `${MOVE_B}\n${MOVE_LINK}`, { createdAt: now - 5_000 })], { ...BOTH_SCAM, done: (s) => s.removes.length > 0 });
  assert.equal(r.removes.length, 1, JSON.stringify(r.removes));
  assert.equal(r.removes[0].messageId, 'gp2');
});

test('真的在提醒大家（「這是詐騙，不要加入」）→ 不踢、不刪', async () => {
  const r = await go([from('pHelper', 'wn1', REAL_WARNINGS[0])], { ...BOTH_OK, done: (s) => hasLog(s, 'none', 'wn1') || sendsIn(s, 'cA').length > 0 });
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes));
  assert.ok(!hasLog(r, 'high-risk9-flag', 'wn1'));
  assert.ok(!hasLog(r, 'high-risk9-weak-warning-move', 'wn1'));
});

test('高活躍成員轉貼同一段文字（只是提到詐騙、沒寫不要加入）→ 照舊當提醒，不走假群組踢人', async () => {
  const r = await go([msg('ac1', { channelId: 'cA', senderId: 'pActive', senderName: '老成員', text: MOVE_FULL })], { ...BOTH_OK, setup: ACTIVE, done: (s) => hasLog(s, 'high-risk9-warning-kept', 'ac1') });
  assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
  assert.equal(logOf(r, 'high-risk9-warning-kept', 'ac1').reason, 'active-member');
  assert.ok(!hasLog(r, 'high-risk9-flag', 'ac1'));
});
