// 士軒 12/2 16:21（本人點卡，Grok Bot 轉）：「已確認的改成直接寫是詐騙，沒權限的群才 @管理員」。
// 只改通知用語與 @ 規則；判斷、刪文、踢人、評分、出站閘不動。全假資料（假 ID、假網域、假暱稱）、loopback 假 LINE／LLM，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { noticeConfirmation, confirmedNoticeHead, unrecognizedReviewHead, CONFIRMABLE_KINDS, NEVER_CONFIRMED_KINDS, KNOWN_SCAM_DOMAIN, SELF_CONTAINED_REVIEW_REASONS } from '../guard/notice-wording.mjs';
import { effectiveScore, strongFeature, STRONG_FOREIGN_INVITE, STRONG_IMPERSONATION_NOTICE, STRONG_SAME_MINUTE, STRONG_SHORT_INVITE } from '../guard/strong-gate.mjs';
import { KNOWN_SCAM_INVITE } from '../guard/known-scam-invite.mjs';
import { HR9_CONFIRMED_KICK } from '../guard/high-risk9.mjs';
import { DEFAULT_BLOCKED_WORDS, safeName, scrubNotice, withAgentLabel, noticeFrames, safeMentionTargets } from '../guard/notice.mjs';
import { actionWhy, hr9CategoryLabels, REASON_SAME_SENDER } from '../guard/action-reason.mjs';
import { noticeTips } from '../guard/notify-rules.mjs';
import { mentionExcludeIds, mentionTargets } from '../guard/policy.mjs';
// 12/14（士軒「同一人…只需進行一次提醒」「只需要發布一次踢人回應」「最好是連詐騙的id 也使用@標注」）：同一人只發一次（notify.personOnceMinutes）、
// @ 發文帳號（notify.mentionSender）、踢人前不發「處理中」（notify.kickPreview）、同一人有詐騙紀錄或第二次貼邀請就不放行（highRisk9.senderSignalMinutes）預設開。
// 這支舊測試照 12/10 的慣例固定舊設定，繼續測原本的流程；新行為見 guard-sender-signal-20261214、guard-person-notice-unit-20261214。
const legacyNotice1214 = (c) => ({ ...c, notify: { personOnceMinutes: 0, mentionSender: false, kickPreview: true, ...(c?.notify ?? {}) }, highRisk9: { senderSignalMinutes: 0, ...(c?.highRisk9 ?? {}) } });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-shorturl-lineoa-1112.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
// 「是詐騙」只准以「可能是詐騙」出現（link-score 原文）；斷言用：沒確認的通知不可有肯定句。
const SAYS_SCAM = /這是詐騙|(?<!可能)是詐騙/;
const URL_RE = /https?:\/\/|line\.me|www\./i;

async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.confirmed-wording-20261202-'));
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
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: true });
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
      // 11/26 highRisk9（超高分類別，踢→回報→刪）排在 stockLure9 之前會先接走；本檔只驗 stockLure9 本身（highRisk9 關閉時的備援），新規則在 guard-high-risk9-1126 測。
      kickCleanup: { enabled: false }, highRisk9: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    // 反詐 11/14：刪除節流（預設 3 秒）只在 guard-delete-pace-1114 測；既有 e2e 時序不受影響。
    config.deletePace ??= { minGapMs: 0 };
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


// ───────── A. 「已確認」判定（純函式）─────────
const DUAL = { verdict: 'SCAM', review: 'SCAM', names: ['規則甲'] };
test('A1. 五種確認來源各自成立', () => {
  assert.deepEqual(noticeConfirmation(DUAL, { kind: 'suspect' }), { confirmed: true, by: 'dual-scam' });
  assert.equal(noticeConfirmation({ verdict: 'QR_LINE_INVITE', review: 'SCAM' }, { kind: 'qr' }).by, 'qr-review');
  for (const f of [{ hr9Confirmed: true }, { fiveCatKick: true }, { fiveCatConfirmed: true }]) assert.equal(noticeConfirmation({ verdict: 'IMPERSONATION', ...f }, { kind: 'removed' }).by, 'five-category', JSON.stringify(f));
  assert.equal(noticeConfirmation({ verdict: 'X', names: [KNOWN_SCAM_INVITE] }, { kind: 'suspect' }).by, 'known-scam');
  assert.equal(noticeConfirmation({ verdict: 'X', names: [KNOWN_SCAM_DOMAIN] }, { kind: 'suspect' }).by, 'known-scam');
  assert.equal(noticeConfirmation({ verdict: 'STOCK_LURE', names: ['x'] }, { kind: 'suspect', feature: STRONG_SHORT_INVITE }).by, 'strong-feature');
});
test('A2. 對抗：任一層 UNSURE → 一律不算確認（就算有已知詐騙邀請碼、強特徵、五類旗標）', () => {
  for (const u of [{ verdict: 'UNSURE', review: 'SCAM' }, { verdict: 'SCAM', review: 'UNSURE' }, { verdict: 'UNSURE', review: 'UNSURE' }]) {
    const e = { ...u, names: [KNOWN_SCAM_INVITE, KNOWN_SCAM_DOMAIN], hr9Confirmed: true, fiveCatKick: true };
    for (const kind of CONFIRMABLE_KINDS) assert.deepEqual(noticeConfirmation(e, { kind, feature: STRONG_SHORT_INVITE }), { confirmed: false, reason: 'unsure' }, `${kind} ${JSON.stringify(u)}`);
  }
});
test('A3. 對抗：只評分（link-score）、人工審核（unrecognized-review）、測試模式、9.9 類、別群邀請文字 → 不改寫', () => {
  for (const kind of [...NEVER_CONFIRMED_KINDS, 'high-risk-99', 'high-risk-99-removed', 'stock-lure-99', 'foreign-invite-link', 'shop', 'shop-suspect', 'note']) {
    assert.equal(noticeConfirmation({ ...DUAL, names: [KNOWN_SCAM_INVITE], hr9Confirmed: true }, { kind, feature: STRONG_SHORT_INVITE }).confirmed, false, kind);
    assert.equal(confirmedNoticeHead(kind, { senderName: '小明' }, ''), undefined, kind);
  }
  assert.ok(NEVER_CONFIRMED_KINDS.includes('link-score') && NEVER_CONFIRMED_KINDS.includes('unrecognized-review'));
});
test('A4. 對抗：讀過確認是一般群的邀請（11/27 09:01）→ 不算確認，即使雙模型 SCAM', () => {
  assert.deepEqual(noticeConfirmation(DUAL, { kind: 'suspect', nonScamInvite: true }), { confirmed: false, reason: 'nonscam-invite' });
});
test('A5. 強特徵：只通知冒名、同分鐘連帶、未覆核別群邀請不算內容確認；任一層判 OK 時不採用強特徵', () => {
  for (const feature of [STRONG_IMPERSONATION_NOTICE, STRONG_SAME_MINUTE, STRONG_FOREIGN_INVITE]) assert.equal(noticeConfirmation({ verdict: 'X' }, { kind: 'suspect', feature }).confirmed, false, feature);
  assert.deepEqual(noticeConfirmation({ verdict: 'OK', review: 'SCAM' }, { kind: 'suspect', feature: STRONG_SHORT_INVITE }), { confirmed: false, reason: 'model-ok' });
  assert.deepEqual(noticeConfirmation({ verdict: 'SCAM', review: 'OK' }, { kind: 'suspect', feature: STRONG_SHORT_INVITE }), { confirmed: false, reason: 'model-ok' });
  // 判 OK 但命中已知詐騙邀請碼（名單是人工確認的）仍算
  assert.equal(noticeConfirmation({ verdict: 'OK', names: [KNOWN_SCAM_INVITE] }, { kind: 'suspect' }).by, 'known-scam');
  assert.deepEqual(noticeConfirmation({ verdict: 'SCAM', review: 'UNAVAILABLE', names: ['規則甲'] }, { kind: 'suspect' }), { confirmed: false, reason: 'unconfirmed' });
  assert.deepEqual(noticeConfirmation(undefined), { confirmed: false, reason: 'unconfirmed' });
  assert.deepEqual(noticeConfirmation(null, { kind: 'suspect' }), { confirmed: false, reason: 'no-entry' });
});
test('A6. 已確認開頭：每類都寫「這是詐騙」，不寫疑似／請管理員確認，不帶連結', () => {
  for (const kind of CONFIRMABLE_KINDS) {
    const h = confirmedNoticeHead(kind, { senderName: '小明', lureCategory: '新群', kickWarned: true, messageDeleted: true }, '（規則甲）');
    assert.match(h, /這是詐騙/, kind);
    assert.doesNotMatch(h, /疑似|可能|請管理員確認/, kind);
    assert.doesNotMatch(h, URL_RE, kind);
  }
});

// ───────── B. guard.mjs 的 buildNotice（vm 抽出實際程式，替身只給常數與已測過的工具）─────────
const source = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
const fnBody = (name, isAsync = false) => {
  const start = source.indexOf(`${isAsync ? 'async ' : ''}function ${name}(`);
  assert.notEqual(start, -1, `${name} 必須存在`);
  const end = source.indexOf('\n}\n', start);
  assert.notEqual(end, -1);
  return source.slice(start, end + 2);
};
function makeBuild({ nonScam = false, content = {} } = {}) {
  const ctx = vm.createContext({
    newcomerNotice: () => false, // 12/31 規則 2 的中性說法，另有測試
    HR9_KINDS: new Set(['high-risk-99', 'high-risk-99-removed', 'unrecognized-review']),
    DONE_KINDS: new Set(['done-removed', 'done-deleted', 'done-deleted-batch', 'lure-warn']),
    STOCK_LURE9_NOTICE_SCORE: '9.9', HIGH_RISK9_NOTICE_SCORE: '9.9', HR9_CONFIRMED_KICK, blockedWords: DEFAULT_BLOCKED_WORDS,
    scrubNotice, safeName, noticeTips, noticeConfirmation, confirmedNoticeHead, unrecognizedReviewHead, strongFeature, SELF_CONTAINED_REVIEW_REASONS, actionWhy, hr9CategoryLabels, REASON_SAME_SENDER, announcedReasonOf: () => '',
    contentFor: () => content, nonScamInviteHeld: () => nonScam,
    // 12/5：通知上的分數用有效分數（noticeScore）。
    effectiveScore, KNOWN_SCAM_DOMAIN, KNOWN_SCAM_INVITE,
  });
  vm.runInContext(['hr9NoticeFiveCat', 'buildNotice', 'buildHr9Notice', 'noticeConfirmedFor', 'noticeReason', 'noticeScore'].map((n) => fnBody(n)).join('\n') + '\nglobalThis.fn = buildNotice; globalThis.hr9 = buildHr9Notice;', ctx);
  return ctx.fn;
}
const WHO = { chatId: 'cT', messageId: 'mT', senderId: 'pT', senderName: '小明', names: ['規則甲'], lureCategory: '新群', kickWarned: true, messageDeleted: true, score: 7 };
// 81a9ee1 的原文（沒確認時必須一字不差）；12/4 起「已刪除／已移出」一定帶「（原因：…）」（士軒「踢人刪文時一定要告知理由」）。
const OLD = {
  suspect: '⚠️ 反詐小幫手：「小明」的訊息疑似詐騙（規則甲），請管理員確認。',
  qr: '⚠️ 反詐小幫手：「小明」貼的截圖含外部 LINE 群組／好友 QR code，疑似引流，請管理員確認。',
  image: '⚠️ 反詐小幫手：「小明」貼的圖片疑似詐騙（規則甲），請管理員確認。',
  removed: '⚠️ 反詐小幫手：這則是疑似詐騙（規則甲），處理中。',
  'done-deleted': '⚠️ 反詐小幫手：已刪除「小明」的疑似詐騙訊息（原因：規則甲）。',
  'done-removed': '⚠️ 反詐小幫手：已將「小明」移出社群，並刪除那則疑似詐騙訊息（原因：規則甲）。',
  failed: '⚠️ 反詐小幫手：偵測到「小明」疑似詐騙（規則甲），但本帳號無法移除，請管理員處理。',
  repeat: '⚠️ 反詐小幫手：「小明」先前已被提醒過，仍重複張貼外部 LINE 群組／好友資訊，疑似詐騙，處理中。',
  'lure-warn': '⚠️ 反詐小幫手：已刪除「小明」張貼的疑似假冒（新群）拉人入群訊息。再次發文會被踢。',
  'link-delete': '⚠️ 反詐小幫手：這則是疑似詐騙（規則甲），含可疑連結，處理中。',
  'link-delete-failed': '⚠️ 反詐小幫手：「小明」的訊息疑似詐騙（規則甲），但本帳號無法刪除，請管理員處理。',
  'link-score': '⚠️ 反詐小幫手：「小明」貼的連結可能是詐騙（規則甲）（詐騙評分 7 分），請不要點擊、不要下單或輸入資料，請管理員確認。',
};
const headOf = (text) => text.split('\n')[0];
const ADM = [['pAdm', { name: '管理大大', role: 'coAdmin' }]];
test('B1. 已確認（雙模型 SCAM）：要求的九類＋刪文預告兩類都改成「這是詐騙」，記 confirmedBy', () => {
  const build = makeBuild();
  for (const kind of ['suspect', 'qr', 'image', 'removed', 'done-deleted', 'done-removed', 'failed', 'repeat', 'lure-warn', 'link-delete', 'link-delete-failed']) {
    const r = build({ ...WHO, ...DUAL }, kind, ADM);
    assert.equal(r.confirmedBy, 'dual-scam', kind);
    assert.match(headOf(r.text), /這是詐騙/, kind);
    assert.doesNotMatch(r.text, /疑似|請管理員確認/, `${kind}: ${r.text}`);
    assert.doesNotMatch(r.text, URL_RE, kind);
    assert.ok(withAgentLabel(r.text).endsWith('（AI代理）'), kind);
  }
  const failedDel = build({ ...WHO, ...DUAL }, 'link-delete-failed', ADM);
  assert.match(failedDel.text, /請管理員處理/);
  assert.doesNotMatch(failedDel.text, /請發文者自行收回/);
  assert.doesNotMatch(headOf(failedDel.text), /@/);
});
test('B2. 對抗：UNSURE（任一層）→ 原文一字不差，不可寫「是詐騙」', () => {
  const build = makeBuild();
  for (const u of [{ verdict: 'UNSURE', review: 'SCAM' }, { verdict: 'SCAM', review: 'UNSURE' }]) {
    for (const [kind, old] of Object.entries(OLD)) {
      const r = build({ ...WHO, ...u, names: ['規則甲'] }, kind, ADM);
      assert.equal(headOf(r.text), old, `${kind} ${JSON.stringify(u)}`);
      assert.doesNotMatch(r.text, SAYS_SCAM, `${kind}: ${r.text}`);
      assert.equal(r.confirmedBy, undefined);
    }
  }
});
test('B3. 對抗：只評分 link-score（即使雙模型 SCAM＋已知網域）維持「可能」；unrecognized-review 維持人工審核', () => {
  const build = makeBuild();
  const r = build({ ...WHO, ...DUAL }, 'link-score', ADM);
  assert.equal(headOf(r.text), OLD['link-score']);
  assert.doesNotMatch(r.text, SAYS_SCAM);
  const u = build({ ...WHO, ...DUAL, highRisk9: true }, 'unrecognized-review', ADM);
  assert.match(u.text, /AI 無法辨識，請管理員人工審核/);
  assert.doesNotMatch(u.text, SAYS_SCAM);
});
test('B3b. 12/5 只評分通知上的分數：確認的強特徵、已知詐騙網域至少 6 分；沒有強特徵照規則分數；用語照舊是「可能」', () => {
  const luxury = makeBuild({ content: { text: '頂級1:1複刻產品 https://dead.example.test/x' } });
  const a = luxury({ ...WHO, ...DUAL, score: 3, names: ['仿冒精品連結'] }, 'link-score', ADM);
  assert.match(headOf(a.text), /可能是詐騙（仿冒精品連結）（詐騙評分 6 分）/);
  assert.doesNotMatch(a.text, SAYS_SCAM);
  const build = makeBuild();
  assert.match(headOf(build({ ...WHO, ...DUAL, score: 4, names: ['網址', KNOWN_SCAM_DOMAIN] }, 'link-score', ADM).text), /詐騙評分 6 分/);
  assert.match(headOf(build({ ...WHO, ...DUAL, score: 12, names: ['網址', KNOWN_SCAM_DOMAIN] }, 'link-score', ADM).text), /詐騙評分 12 分/, '本來就高的不動');
  assert.match(headOf(build({ ...WHO, verdict: 'UNSURE', review: 'SCAM', score: 2, names: ['規則甲'] }, 'link-score', ADM).text), /詐騙評分 2 分/, '沒有強特徵照規則分數');
});
test('B4. 同一類兩種來源依實際判定分支：qr（覆核 SCAM 的邀請 QR vs. 只評分的 QR 網址）、suspect（覆核 SCAM vs. 只有規則）', () => {
  const build = makeBuild();
  assert.match(build({ ...WHO, verdict: 'QR_LINE_INVITE', review: 'SCAM', names: ['外部 LINE 群組／好友 QR code'] }, 'qr', ADM).text, /這是詐騙引流/);
  assert.equal(headOf(build({ ...WHO, verdict: 'QR_URL_SCORED', names: ['QR 解出網址評分達通知門檻', '規則甲'] }, 'qr', ADM).text), OLD.qr);
  assert.equal(headOf(build({ ...WHO, verdict: 'QR_LINE_INVITE', review: 'UNAVAILABLE', names: ['規則甲'] }, 'qr', ADM).text), OLD.qr);
  assert.equal(headOf(build({ ...WHO, verdict: 'SCAM', review: 'UNAVAILABLE', names: ['規則甲'] }, 'suspect', ADM).text), OLD.suspect);
  assert.equal(headOf(build({ ...WHO, verdict: 'OK', review: 'OK', names: ['規則甲'] }, 'suspect', ADM).text), OLD.suspect);
  // 已知詐騙邀請碼（規則命中）＝確認
  assert.match(build({ ...WHO, verdict: 'X', names: [KNOWN_SCAM_INVITE] }, 'suspect', ADM).text, /這是詐騙/);
  // 出站閘強特徵：換群文＋群組邀請（content 由 contentFor 給）
  const withInvite = makeBuild({ content: { text: '大家好，我們換群了，請加入新群 https://line.me/ti/g2/FAKECODE' } });
  const s = withInvite({ ...WHO, verdict: 'MODEL_UNAVAILABLE', review: 'UNAVAILABLE', names: ['規則甲'] }, 'suspect', ADM);
  assert.equal(s.confirmedBy, 'strong-feature'); assert.doesNotMatch(s.text, URL_RE);
  // 同樣內容但讀過確認是一般群 → 原文
  assert.equal(headOf(makeBuild({ nonScam: true, content: { text: '大家好，我們換群了，請加入新群 https://line.me/ti/g2/FAKECODE' } })({ ...WHO, ...DUAL }, 'suspect', ADM).text), OLD.suspect);
});
test('B5. @ 段落與禁字、9.9 類、done 類不 @ 照舊', () => {
  const build = makeBuild();
  const r = build({ ...WHO, ...DUAL }, 'suspect', ADM);
  assert.equal(r.mentions.length, 1); assert.equal(r.text.slice(r.mentions[0].start, r.mentions[0].end), '@管理大大');
  assert.match(r.text, /請管理員留意$/);
  assert.equal(build({ ...WHO, ...DUAL }, 'suspect', []).mentions.length, 0);
  assert.equal(build({ ...WHO, ...DUAL }, 'done-removed', ADM).mentions.length, 0);
  // 類別屬五類（新群）的 9.9 改寫「這是詐騙」；沒有管理員時不帶「請管理員處理」、不 @
  const h = build({ ...WHO, ...DUAL, categories: ['新群'] }, 'high-risk-99', []);
  assert.match(h.text, /這是詐騙（新群）/); assert.doesNotMatch(h.text, /AI 辨識為/); assert.equal(h.mentions.length, 0); assert.doesNotMatch(h.text, /請管理員處理/);
  const s = build({ ...WHO }, 'stock-lure-99', []);
  assert.match(s.text, /AI 辨識這是詐騙連結/); assert.equal(s.mentions.length, 0);
  // 暱稱裡的網址／ID 照舊被清掉
  // 已確認的理由不列「疑似…」規則名稱；沒確認的理由照舊
  assert.equal(headOf(build({ ...WHO, ...DUAL, names: ['疑似假群組', '群組邀請連結'] }, 'suspect', []).text), '⚠️ 反詐小幫手：「小明」的訊息，這是詐騙（群組邀請連結）。');
  assert.equal(headOf(build({ ...WHO, ...DUAL, names: ['疑似假群組'] }, 'suspect', []).text), '⚠️ 反詐小幫手：「小明」的訊息，這是詐騙。');
  assert.equal(headOf(build({ ...WHO, verdict: 'UNSURE', names: ['疑似假群組', '群組邀請連結'] }, 'suspect', []).text), '⚠️ 反詐小幫手：「小明」的訊息疑似詐騙（疑似假群組、群組邀請連結），請管理員確認。');
  const n = build({ ...WHO, ...DUAL, senderName: '加我 https://scam-test.example/x' }, 'suspect', []);
  assert.doesNotMatch(n.text, URL_RE);
});

// ───────── C. @ 規則：9.9 類也只在沒權限的群 @ ─────────
test('C1. noticeAdminsAlways 已移除；notifyAdmins 一律用 noticeAdmins（done 類不 @）', () => {
  assert.doesNotMatch(source, /function noticeAdminsAlways\(|noticeAdminsAlways\(/);
  const body = fnBody('notifyAdmins', true);
  // 12/14 第三則（沒權限一定 @ 管理員＋詐騙者）：多帶 { noPermission } 選項，done 類照樣不 @。
  assert.match(body, /const admins = done \? \[\] : noticeAdmins\(entry\.chatId, \[entry\.senderId\](, \{ noPermission: noPerm \})?\);/);
});
test('C2. noticeAdmins：能踢人的群不 @、沒權限才 @；mention=false、mentionExclude 照舊', () => {
  const code = fnBody('noticeAdmins');
  const make = (policy, canKick) => {
    const ctx = vm.createContext({ policyOf: () => policy, selfCanKick: () => canKick, adminsOf: () => [['pAdm', { name: '管理大大', role: 'admin' }], ['pMod', { name: '副管', role: 'coAdmin' }]], mentionTargets, mentionExcludeIds, safeMentionTargets });
    vm.runInContext(`${code}\nglobalThis.fn = noticeAdmins;`, ctx);
    return ctx.fn;
  };
  const ids = (list) => JSON.stringify([...list].map(([id]) => id));
  assert.equal(ids(make({}, true)('cA')), '[]');
  assert.equal(ids(make({}, false)('cA')), '["pAdm","pMod"]');
  assert.equal(ids(make({ mention: false }, false)('cA')), '[]');
  assert.equal(ids(make({ mentionExclude: ['pAdm'] }, false)('cA')), '["pMod"]');
  assert.equal(ids(make({}, false)('cA', ['pMod'])), '["pAdm"]');
});

// ───────── D. 端對端（真的啟動 guard.mjs）─────────
const ADMIN = { senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin' };
const selfAdmin = (c, now = Date.now()) => msg(`self-${c}`, { channelId: c, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', text: '嗨', createdAt: now - 60_000 });
const adminFirst = (c, now = Date.now()) => msg(`adm-${c}`, { ...ADMIN, channelId: c, text: '大家午安', createdAt: now - 60 * 60_000 });
const MOVE = (code) => `大家好，我們換群了，請加入新群 https://line.me/ti/g2/${code}`;
const notices = (r, c) => r.sends.filter((f) => f.chatId === c && /反詐小幫手/.test(f.text ?? ''));
const BASE_CFG = (extra = {}) => ({
  groupPolicies: { cA: { kickMode: 'kick' } },
  notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
});
const DUAL_LLM = { answer: 'SCAM\n測試第一層', reviewAnswer: 'SCAM\n測試覆核', modelName: 'claude-haiku-test' };
const plain = (f) => { assert.ok(f.text.endsWith('（AI代理）'), f.text); assert.doesNotMatch(f.text, URL_RE, f.text); assert.ok(!f.text.includes('FAKECODE'), f.text); };

test('D1. 能踢人的群（本帳號是管理員、kickMode kick）：雙模型 SCAM 換群邀請 → 踢 1 次；通知寫「這是詐騙」、不 @', async () => {
  const r = await runGuard({ ...DUAL_LLM, config: BASE_CFG(), history: [selfAdmin('cA')], live: [adminFirst('cA'), msg('s1', { channelId: 'cA', text: MOVE('FAKECODEA1') })], done: (x) => x.removes.length >= 1 && notices(x, 'cA').some((f) => /移出社群/.test(f.text)) });
  assert.equal(r.removes.length, 1); assert.equal(r.removes[0].messageId, 's1');
  const n = notices(r, 'cA'); assert.ok(n.length >= 1);
  for (const f of n) { assert.match(f.text, /這是詐騙/); assert.doesNotMatch(f.text, /疑似|請管理員確認/); assert.equal((f.mentions ?? []).length, 0, JSON.stringify(f)); plain(f); }
  assert.ok(n.some((f) => /這是詐騙.*處理中/.test(f.text)), '有權限的群先發「處理中」預告'); assert.ok(n.some((f) => /這是詐騙，已將「一般成員」移出社群/.test(f.text)));
  assert.ok(r.logs.some((x) => x.action === 'notified' && x.confirmedBy === 'dual-scam'));
});
test('D2. 沒權限的群（noDeleteChats）：同樣內容 → 不踢不刪；通知寫「這是詐騙」並 @管理員', async () => {
  const r = await runGuard({ ...DUAL_LLM, config: BASE_CFG({ questionRedact: { noDeleteChats: ['cB'] } }), live: [adminFirst('cB'), msg('s2', { channelId: 'cB', text: MOVE('FAKECODEB2') })], done: (x) => notices(x, 'cB').length >= 1 });
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
  const n = notices(r, 'cB'); assert.equal(n.length, 1);
  assert.match(n[0].text, /這是詐騙/); assert.doesNotMatch(n[0].text, /疑似/);
  assert.ok(n[0].mentions?.some((m) => m.userId === 'pAdm'), JSON.stringify(n[0])); plain(n[0]);
});
test('D3. 對抗：覆核 UNSURE → 通知維持「疑似」，不可寫「是詐騙」', async () => {
  const r = await runGuard({ answer: 'SCAM\n測試第一層', reviewAnswer: 'UNSURE\n測試覆核', modelName: 'claude-haiku-test', config: BASE_CFG({ questionRedact: { noDeleteChats: ['cB'] } }), live: [adminFirst('cB'), msg('s3', { channelId: 'cB', text: MOVE('FAKECODEB3') })], done: (x) => notices(x, 'cB').length >= 1 });
  const n = notices(r, 'cB'); assert.ok(n.length >= 1);
  for (const f of n) { assert.doesNotMatch(f.text, SAYS_SCAM, f.text); assert.match(f.text, /疑似/); plain(f); }
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
});
// 9.9 分股票引流標注（stock-lure-99，原本 noticeAdminsAlways）：本帳號能踢人的群不 @；沒權限的群照舊 @。
const L9 = '想領每日飆股的搜尋 ＠ab12cd34';
const sends99 = (r, c) => r.sends.filter((f) => f.chatId === c && /9\.9 分/.test(f.text ?? ''));
const L9_CFG = () => BASE_CFG({ shortUrlLineOa: { kickChats: [] }, scamDomains: ['scamfix-test.com'] });
test('D4. stock-lure-99：本帳號是管理員的群（能踢人）→ 照樣標 9.9、不 @', async () => {
  const r = await runGuard({ config: L9_CFG(), history: [selfAdmin('cB')], live: [adminFirst('cB'), msg('v1', { channelId: 'cB', senderId: 'pLure', senderName: '路人甲', text: L9 })], done: (x) => sends99(x, 'cB').length >= 1 });
  const s = sends99(r, 'cB'); assert.equal(s.length, 1);
  assert.match(s[0].text, /AI 辨識這是詐騙連結/); assert.equal((s[0].mentions ?? []).length, 0, JSON.stringify(s[0]));
  assert.doesNotMatch(s[0].text, /@管理大大|請管理員處理/); plain(s[0]);
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
});
test('D5. stock-lure-99：沒權限的群 → 照舊 @管理員', async () => {
  const r = await runGuard({ config: L9_CFG(), live: [adminFirst('cB'), msg('v2', { channelId: 'cB', senderId: 'pLure', senderName: '路人甲', text: L9 })], done: (x) => sends99(x, 'cB').length >= 1 });
  const s = sends99(r, 'cB'); assert.equal(s.length, 1);
  assert.ok(s[0].mentions?.some((m) => m.userId === 'pAdm'), JSON.stringify(s[0])); assert.match(s[0].text, /@管理大大 請管理員處理/); plain(s[0]);
  assert.equal(r.removes.length, 0); assert.equal(r.deletes.length, 0);
});
test('D6. stock-lure-99：沒權限但 policy.mention=false → 不 @；mentionExclude 排除的人不 @', async () => {
  const off = await runGuard({ config: { ...L9_CFG(), groupPolicies: { cA: { kickMode: 'kick' }, cB: { mention: false } } }, live: [adminFirst('cB'), msg('v3', { channelId: 'cB', senderId: 'pLure', senderName: '路人甲', text: L9 })], done: (x) => sends99(x, 'cB').length >= 1 });
  assert.equal((sends99(off, 'cB')[0].mentions ?? []).length, 0);
  const ex = await runGuard({ config: { ...L9_CFG(), groupPolicies: { cA: { kickMode: 'kick' }, cB: { mentionExclude: ['pAdm'] } } }, live: [adminFirst('cB'), msg('v4', { channelId: 'cB', senderId: 'pLure', senderName: '路人甲', text: L9 })], done: (x) => sends99(x, 'cB').length >= 1 });
  assert.ok(!(sends99(ex, 'cB')[0].mentions ?? []).some((m) => m.userId === 'pAdm'));
});

// ── 12/2 22:59 Grok Bot 裁：9.9 分確認五類用語＋刪文失敗「請管理員處理」──
function makeHr9() {
  const ctx = vm.createContext({
    newcomerNotice: () => false, // 12/31 規則 2 的中性說法，另有測試
    HR9_KINDS: new Set(['high-risk-99', 'high-risk-99-removed', 'unrecognized-review']),
    DONE_KINDS: new Set(['done-removed', 'done-deleted', 'done-deleted-batch', 'lure-warn']),
    STOCK_LURE9_NOTICE_SCORE: '9.9', HIGH_RISK9_NOTICE_SCORE: '9.9', HR9_CONFIRMED_KICK, blockedWords: DEFAULT_BLOCKED_WORDS,
    scrubNotice, safeName, noticeTips, noticeConfirmation, confirmedNoticeHead, unrecognizedReviewHead, strongFeature, SELF_CONTAINED_REVIEW_REASONS, actionWhy, hr9CategoryLabels, REASON_SAME_SENDER, announcedReasonOf: () => '',
    contentFor: () => ({}), nonScamInviteHeld: () => false,
  });
  vm.runInContext(['hr9NoticeFiveCat', 'buildHr9Notice', 'noticeConfirmedFor', 'noticeReason'].map((n) => fnBody(n)).join('\n') + '\nglobalThis.fn = buildHr9Notice;', ctx);
  return ctx.fn;
}
test('E1. 9.9 確認五類：通知改為「這是詐騙（類別）」；已移出那句保留；不再寫 AI 辨識為 9 分以上', () => {
  const build = makeHr9();
  const base = { chatId: 'cT', messageId: 'mT', senderId: 'pT', senderName: '路人', categories: ['新群'], hr9Confirmed: true, confirmedCategories: ['新群'] };
  const a = build(base, 'high-risk-99', []);
  assert.match(a.text, /這是詐騙（新群）/);
  assert.doesNotMatch(a.text, /AI 辨識為|9 分以上詐騙|詐騙評分/);
  assert.equal(a.mentions.length, 0);
  const b = build(base, 'high-risk-99-removed', []);
  assert.match(b.text, /這是詐騙（新群）/);
  assert.match(b.text, /已將發訊者移出群組/);
  assert.doesNotMatch(b.text, /AI 辨識為|9\.9 分詐騙/);
  assert.equal(b.mentions.length, 0);
  const c = build({ ...base, fiveCatConfirmed: true, hr9Confirmed: undefined, confirmedCategories: undefined, categories: ['假群組'] }, 'high-risk-99', []);
  assert.match(c.text, /這是詐騙（假群組）/);
});
test('E2. 9.9 確認五類的 @ 規則不變：沒傳管理員就不 @；有管理員名單才 @（能踢的群由呼叫端不傳名單）', () => {
  const build = makeHr9();
  const base = { chatId: 'cT', messageId: 'mT', senderId: 'pT', senderName: '路人', categories: ['假精品'], hr9Confirmed: true, confirmedCategories: ['假精品'] };
  const none = build(base, 'high-risk-99', []);
  assert.equal(none.mentions.length, 0);
  assert.doesNotMatch(none.text, /@/);
  const withAdm = build(base, 'high-risk-99', ADM);
  assert.equal(withAdm.mentions.length, 1);
  assert.equal(withAdm.text.slice(withAdm.mentions[0].start, withAdm.mentions[0].end), '@管理大大');
  assert.match(withAdm.text, /這是詐騙（假精品）/);
  const removed = build(base, 'high-risk-99-removed', ADM);
  assert.equal(removed.mentions.length, 1);
  assert.match(removed.text, /這是詐騙（假精品）/);
  assert.match(removed.text, /已將發訊者移出群組/);
});
test('E3. 非確認五類的 9.9（冒充管理員、無確認旗標）用語維持 AI 辨識為 9 分以上', () => {
  const build = makeHr9();
  const a = build({ categories: ['冒充管理員'] }, 'high-risk-99', ADM);
  assert.match(a.text, /AI 辨識為 9 分以上詐騙（冒充管理員）/);
  assert.doesNotMatch(a.text, /這是詐騙（冒充管理員）/);
  const b = build({ categories: ['新群'] }, 'high-risk-99-removed', []);
  assert.match(b.text, /這是詐騙（新群）/);
  assert.match(b.text, /已將發訊者移出群組/);
  assert.doesNotMatch(b.text, /AI 辨識為/);
});
test('E4. 刪文失敗用語：已確認與未確認都改「請管理員處理」，純文字不加 @，不再寫請發文者自行收回', () => {
  const build = makeBuild();
  const confirmed = build({ ...WHO, ...DUAL }, 'link-delete-failed', []);
  assert.match(confirmed.text, /這是詐騙/);
  assert.match(confirmed.text, /請管理員處理/);
  assert.doesNotMatch(confirmed.text, /請發文者自行收回/);
  assert.doesNotMatch(headOf(confirmed.text), /@/);
  assert.equal(confirmed.mentions.length, 0);
  const withAdm = build({ ...WHO, ...DUAL }, 'link-delete-failed', ADM);
  assert.ok(withAdm.mentions.some((m) => m.userId === 'pAdm'));
  assert.match(withAdm.text, /請管理員處理/);
  assert.doesNotMatch(withAdm.text, /請發文者自行收回/);
  const unsure = build({ ...WHO, verdict: 'UNSURE', review: 'SCAM' }, 'link-delete-failed', []);
  assert.equal(headOf(unsure.text), OLD['link-delete-failed']);
  assert.doesNotMatch(unsure.text, /請發文者自行收回/);
});
