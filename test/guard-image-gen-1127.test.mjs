// 維護者 11/27 11:15–11:16 原話：「加進 LINE 機器人，群友可以打指令生圖」——生圖指令（guard/image-gen.mjs）單元＋整合測試。
// 全假資料（假 ID、假暱稱、假金鑰 test-agnes-key-0000）、loopback 假 LINE／LLM、Agnes API 用 fixtures/net-mock-agnes-image-1127.mjs 模擬，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { IMAGE_GEN_DEFAULTS, ImageGenLimiter, deriveLineUploadUrl, dirtyPromptReason, downloadAllowedImage, downloadAvatarImage, generateImage, imageGenConfig, imageToDataUri, normalizeLoopbackHttpUrl, parseImageCommand, refusalReason, resolveImageMentionTargets, sniffAllowedImage, sniffAvatarImage, stripImagePromptMentions, taipeiDate, uploadBotImage } from '../guard/image-gen.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-agnes-image-1127.mjs', import.meta.url).href;
const TEST_KEY = 'test-agnes-key-0000';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'AGNES_API_KEY'));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.agnes-image-1127-'));
  const agnesLog = join(dir, 'agnes-calls.jsonl');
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
  const uploads = [];
  let uploadSeq = 0;
  const uploadServer = createServer((req, res) => {
    active++; touch();
    const end = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); active--; touch(); };
    if (req.method !== 'POST' || req.url !== '/api/media/upload') { end(404, { code: 'NOT_FOUND' }); return; }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      uploads.push({ origin: req.headers.origin ?? null, auth: req.headers.authorization ?? '', contentType: req.headers['content-type'], bytes: body.length, png: body.length >= 8 && body[0] === 0x89 && body[1] === 0x50 });
      touch();
      const mode = opts.uploadMode ?? 'ok';
      if (mode === 'http403') return end(403, { code: 'FORBIDDEN' });
      if (mode === 'http500') return end(500, { code: 'INTERNAL' });
      if (req.headers.origin !== undefined) return end(403, { code: 'FORBIDDEN' });
      if (req.headers.authorization !== 'Bearer test') return end(403, { code: 'FORBIDDEN' });
      const id = `upload-${String(++uploadSeq).padStart(32, '0')}`;
      end(200, { mediaId: id });
    });
  });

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
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: opts.history?.[f.chatId] ?? [], hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage === true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cBarrier', ...(opts.extraChannels ?? [])].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
  });
  // 守衛寫 image-gen-state.json 的瞬間讀到一半會 JSON 解析失敗：這次沿用上一份完整內容，下一輪輪詢再讀（只改測試讀檔方式）。
  let lastState;
  const readState = () => { const f = join(logDir, 'image-gen-state.json'); if (!existsSync(f)) return undefined; try { lastState = JSON.parse(readFileSync(f, 'utf8')); } catch { /* 寫到一半 */ } return lastState; };
  const snapshot = () => ({ frames, logs: logsAt(logDir), uploads, agnes: existsSync(agnesLog) ? readFileSync(agnesLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], state: readState(), deletes: frames.filter((f) => f.type === 'message:delete'), removes: frames.filter((f) => f.type === 'member:remove'), sends: frames.filter((f) => f.type === 'message:send') });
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
    if (opts.uploadMode !== 'off') {
      await new Promise((done) => uploadServer.listen(0, '127.0.0.1', done));
      config.imageGen = { ...(config.imageGen ?? {}), lineUploadUrl: `http://127.0.0.1:${uploadServer.address().port}/api/media/upload` };
    }
    const cfgText = JSON.stringify(config); const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, cfgText);
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...cleanEnv(), LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats'), AGNES_MOCK: opts.agnesMode ?? 'ok', AGNES_IMAGE_MOCK: opts.imageMode ?? 'ok', AVATAR_MOCK: opts.avatarMode ?? 'ok', AGNES_MOCK_LOG: agnesLog, AGNES_TEST_KEY_EXPECT: TEST_KEY, ...(opts.noKey ? {} : { AGNES_API_KEY: TEST_KEY }) },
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
    uploadServer.closeAllConnections();
    await Promise.all([new Promise((done) => llm.close(done)), new Promise((done) => review.close(done)), new Promise((done) => uploadServer.close(done))]);
    assert.ok(resolve(dir).startsWith(resolve(ROOT) + (process.platform === 'win32' ? '\\' : '/')));
    rmSync(dir, { recursive: true, force: true });
  }
}



// ── 假資料：沿用 11/27 Tao v2 測試的群設定 ──
// cA＝踢人群；cH＝Tao 型只通知群；cK＝踢人群但列在 Tao 禁踢檔；cB＝本帳號沒刪除權限；cW＝warnOnly（範例型）；cL＝learnOnly；cX＝kickScope.excludeChats。
const EXTRA = ['cH', 'cK', 'cW', 'cL', 'cX', 'cLN', 'cLB'];
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const cfg = (extra = {}) => ({
  protectedNames: ['Tao0456'],
  protectedIds: [{ name: 'Tao0456', ids: ['pTaoReal'] }],
  whitelist: ['pWhite'],
  groupPolicies: { cA: { kickMode: 'kick' }, cK: { kickMode: 'kick' }, cW: { warnOnly: true }, cL: { learnOnly: true }, cLN: { learnOnly: true }, cLB: { learnOnly: true, allowReply: true, callNames: ['小喵'] } },
  kickScope: { excludeChats: ['cX'] },
  questionRedact: { noDeleteChats: ['cB'] },
  unrecognizedLink: { enabled: true },
  highRisk9: { curlFallback: false },
  notify: { enabled: true, chats: ['cA', 'cB', 'cH', 'cK', 'cW', 'cL', 'cX'], admins: Object.fromEntries(['cA', 'cB', 'cH', 'cK', 'cW', 'cX'].map((c) => [c, ADMINS])), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
});
const ADMIN_MSGS = ['cA', 'cB', 'cH', 'cK', 'cW'].map((c) => msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
const noKickFile = (chats) => (dir) => writeFileSync(join(dir, 'no-kick-chats'), chats.map((c) => `${c}\n`).join(''));
// 12/10 起生圖預設排隊（每 5 分鐘一張，minIntervalSeconds）；這裡測同時上限等舊行為，固定 minIntervalSeconds:0。排隊另有測試（檔尾 12/10）。
const IG = (extra = {}) => ({ imageGen: { enabled: true, chats: ['cA', 'cH', 'cW', 'cL', 'cLB'], minIntervalSeconds: 0, ...extra } });
const go = (live, opts = {}) => runGuard({ extraChannels: EXTRA, setup: noKickFile(['cK']), ...opts, config: cfg(opts.config ?? {}), live: [...ADMIN_MSGS, ...live] });
const repliesTo = (r, id) => r.sends.filter((f) => f.replyTo === id);
const imageSends = (r) => r.sends.filter((f) => typeof f.mediaId === 'string');
const igLogs = (r, id) => r.logs.filter((x) => /^image-gen-/.test(x.action ?? '') && (id === undefined || x.messageId === id));
const igFinished = (s, id) => s.logs.some((x) => x.messageId === id && /^image-gen-(sent-image|failed|refused|usage|too-long|busy|no-key|cooldown|daily|dry-run)$/.test(x.action)) || s.sends.some((f) => f.replyTo === id);
const igDone = (...ids) => (s) => ids.every((id) => igFinished(s, id));
const notTouched = (r, id) => {
  assert.equal(r.deletes.filter((f) => f.messageId === id).length, 0, `不該刪 ${id}`);
  assert.equal(r.removes.filter((f) => f.messageId === id).length, 0, `不該踢 ${id}`);
};
// 指令訊息完全沒進反詐流程：除了 image-gen-* 以外，日誌沒有任何以這則為對象的紀錄。
const noModeration = (r, id) => {
  const other = r.logs.filter((x) => x.messageId === id && !/^image-gen-/.test(x.action ?? ''));
  assert.deepEqual(other.map((x) => x.action), [], JSON.stringify(other));
};
// 比較用：把送往 LINE 的 frame 去掉 requestId 與送出順序差異。
const norm = (r) => r.frames.filter((f) => ['message:send', 'message:delete', 'member:remove'].includes(f.type)).map((f) => JSON.stringify({ type: f.type, chatId: f.chatId, messageId: f.messageId, replyTo: f.replyTo, deleteMessage: f.deleteMessage, text: f.text })).sort();

// ── A. 純函式 ──
test('預設：關閉、白名單空、前綴含 /畫、生圖與製圖／產圖變體、冷卻 60 秒、每群每日 30 張、描述 200 字', () => {
  const c = imageGenConfig(undefined);
  assert.equal(c.enabled, false); assert.deepEqual(c.chats, []);
  assert.deepEqual(c.prefixes, ['/畫', '/生圖', '生圖', '/製圖', '製圖', '/產圖', '產圖']); assert.equal(c.cooldownSeconds, 60); assert.equal(c.dailyLimitPerChat, 30); assert.equal(c.maxPromptChars, 200);
  assert.equal(c.sendImage, true); assert.equal(c.maxImageBytes, 8 * 1024 * 1024);
  assert.equal(c.model, 'agnes-image-2.0-flash'); assert.equal(c.size, '1024x768'); assert.equal(c.apiKeyEnv, 'AGNES_API_KEY');
  assert.equal(c.endpoint, 'https://apihub.agnes-ai.com/v1/images/generations');
  assert.equal(imageGenConfig({ enabled: 'true' }).enabled, false, '只有布林 true 才開');
  assert.equal(imageGenConfig({ endpoint: 'http://apihub.agnes-ai.com/x' }).endpoint, IMAGE_GEN_DEFAULTS.endpoint, '非 https 端點不用');
  assert.equal(imageGenConfig({ apiKeyEnv: 'bad name' }).apiKeyEnv, 'AGNES_API_KEY');
  assert.equal(imageGenConfig({ cooldownSeconds: -5, dailyLimitPerChat: 'x' }).cooldownSeconds, 60);
  assert.deepEqual(imageGenConfig({ prefixes: ['／draw'] }).prefixes, ['/draw'], '前綴 NFKC');
});
test('指令解析：前綴後要空白／冒號／結尾；全形斜線也算；「生圖功能好用嗎」不算', () => {
  const p = IMAGE_GEN_DEFAULTS.prefixes;
  assert.deepEqual(parseImageCommand('/畫 一隻貓', p), { prefix: '/畫', prompt: '一隻貓' });
  assert.deepEqual(parseImageCommand('／畫　海邊夕陽', p), { prefix: '/畫', prompt: '海邊夕陽' });
  assert.deepEqual(parseImageCommand('  生圖：太空人', p), { prefix: '生圖', prompt: '太空人' });
  assert.deepEqual(parseImageCommand('/畫', p), { prefix: '/畫', prompt: '' });
  assert.equal(parseImageCommand('生圖功能好用嗎', p), null);
  assert.equal(parseImageCommand('/畫畫課', p), null);
  assert.equal(parseImageCommand('我想 /畫 貓', p), null, '不在開頭不算');
  assert.equal(parseImageCommand(undefined, p), null);
});
test('不乾淨的描述（連結、LINE ID、聯絡方式、長數字、金錢投資、群邀字眼）不算指令；純 @人名算乾淨', () => {
  for (const t of ['一隻貓 https://x.example.test', '加我賴 abc', 'line id: fk123', '0912345678', '老師帶單飆股', '新群邀請', '加群拿資料', 'www.fake.tld 海報', 'bit.ly/abc']) assert.ok(dirtyPromptReason(t), t);
  for (const t of ['一隻戴草帽的柴犬在海邊', 'A glass cube on a white background', '賽博龐克台北夜景 4K', '可愛的貓咪 3 隻', '群組吉祥物', '@fkstock 的頭像', '@Cookie 小丑數錢']) assert.equal(dirtyPromptReason(t), null, t);
});
test('拒絕字詞：色情、暴力、冒充、證件與截圖（12/2 起不再擋真人）；英文用單字邊界（Sussex、muskmelon 不誤擋）；額外字詞可設定', () => {
  assert.equal(refusalReason('裸 體 美女'), 'sexual');
  assert.equal(refusalReason('NSFW anime girl'), 'sexual');
  assert.equal(refusalReason('血腥 戰場'), 'violence');
  assert.equal(refusalReason('川普在跳舞'), null, '12/2 維護者：不受真人限制');
  assert.equal(refusalReason('Elon Musk portrait'), null);
  assert.equal(refusalReason('冒充 銀行客服'), 'impersonation');
  assert.equal(refusalReason('轉帳截圖 50 萬'), 'fakeDocument');
  assert.equal(refusalReason('身份證正面'), 'fakeDocument');
  assert.equal(refusalReason('Sussex 的鄉間風景'), null);
  assert.equal(refusalReason('a bowl of muskmelon'), null);
  assert.equal(refusalReason('殺價成功的開心小狗'), null, '「殺價」不是暴力');
  assert.equal(refusalReason('紅色跑車', ['跑車']), 'extra');
});
test('冷卻與每日上限：冷卻提示每期只回一次；額度提示每群每天一次；失敗退回額度；跨台北日期歸零', () => {
  let t = Date.parse('2026-11-27T03:00:00Z');
  const l = new ImageGenLimiter({ cooldownSeconds: 60, dailyLimitPerChat: 2, now: () => t });
  assert.deepEqual(l.check('c', 'u1'), { ok: true }); l.accept('c', 'u1'); l.take('c');
  t += 10_000;
  assert.deepEqual(l.check('c', 'u1'), { ok: false, reason: 'cooldown', waitSeconds: 50, notify: true });
  assert.equal(l.check('c', 'u1').notify, false);
  t += 51_000;
  assert.deepEqual(l.check('c', 'u1'), { ok: true });
  l.accept('c', 'u2'); l.take('c');
  assert.deepEqual(l.check('c', 'u3'), { ok: false, reason: 'daily', notify: true });
  assert.equal(l.check('c', 'u4').notify, false);
  l.refund('c'); assert.equal(l.used('c'), 1);
  assert.deepEqual(l.check('c', 'u4'), { ok: true });
  assert.deepEqual(l.toJSON(), { date: '2026-11-27', counts: { c: 1 } });
  t = Date.parse('2026-11-27T16:30:00Z'); // 台北 11/28 00:30
  assert.equal(l.used('c'), 0);
  assert.equal(taipeiDate(t), '2026-11-28');
  const restored = new ImageGenLimiter({ dailyLimitPerChat: 2, now: () => Date.parse('2026-11-28T01:00:00Z'), state: { date: '2026-11-28', counts: { c: 2 } } });
  assert.equal(restored.check('c', 'x').reason, 'daily', '同一天重啟後額度沿用');
  const stale = new ImageGenLimiter({ dailyLimitPerChat: 2, now: () => Date.parse('2026-11-28T01:00:00Z'), state: { date: '2026-11-27', counts: { c: 2 } } });
  assert.equal(stale.check('c', 'x').ok, true, '前一天的計數不沿用');
});
test('每日上限 0：不阻擋；設定寫 0 或 null 都正規化成 0；無效值回預設 30；冷卻仍有效', () => {
  assert.equal(imageGenConfig({ dailyLimitPerChat: 0 }).dailyLimitPerChat, 0);
  assert.equal(imageGenConfig({ dailyLimitPerChat: null }).dailyLimitPerChat, 0);
  assert.equal(imageGenConfig({ dailyLimitPerChat: 'x' }).dailyLimitPerChat, 30);
  assert.equal(imageGenConfig({}).dailyLimitPerChat, 30);
  let t = Date.parse('2026-11-27T03:00:00Z');
  const l = new ImageGenLimiter({ cooldownSeconds: 60, dailyLimitPerChat: 0, now: () => t });
  for (let i = 0; i < 40; i++) {
    const u = 'u' + i;
    assert.deepEqual(l.check('c', u), { ok: true }, '第 ' + (i + 1) + ' 張不該被每日上限擋');
    l.accept('c', u); l.take('c');
  }
  assert.equal(l.used('c'), 40);
  t += 10_000;
  assert.equal(l.check('c', 'u0').reason, 'cooldown', '不設每日上限時冷卻仍在');
  t += 51_000;
  assert.deepEqual(l.check('c', 'u0'), { ok: true });
});
test('generateImage（mock fetch）：請求格式、只呼叫一次、各種失敗碼、只接受允許主機的 https 網址', async () => {
  const cfg = imageGenConfig({});
  const calls = [];
  const mk = (fn) => async (url, init) => { calls.push({ url, init }); return fn(); };
  const okRes = () => new Response(JSON.stringify({ data: [{ url: 'https://platform-outputs.agnes-ai.space/a.png' }] }), { status: 200 });
  const r = await generateImage({ fetchImpl: mk(okRes), cfg, apiKey: 'k', prompt: '貓' });
  assert.equal(r.ok, true); assert.equal(r.host, 'platform-outputs.agnes-ai.space');
  assert.equal(calls.length, 1); assert.equal(calls[0].url, cfg.endpoint);
  assert.equal(calls[0].init.method, 'POST'); assert.equal(calls[0].init.headers.Authorization, 'Bearer k'); assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), { model: 'agnes-image-2.0-flash', prompt: '貓', size: '1024x768', extra_body: { response_format: 'url' } });
  calls.length = 0;
  assert.deepEqual(await generateImage({ fetchImpl: mk(okRes), cfg, apiKey: '', prompt: '貓' }), { ok: false, code: 'NO_KEY' }); assert.equal(calls.length, 0);
  assert.deepEqual(await generateImage({ fetchImpl: mk(() => new Response('x', { status: 500 })), cfg, apiKey: 'k', prompt: '貓' }), { ok: false, code: 'HTTP', status: 500 });
  assert.equal(calls.length, 1, '失敗不重試');
  assert.equal((await generateImage({ fetchImpl: async () => { throw new DOMException('t', 'TimeoutError'); }, cfg, apiKey: 'k', prompt: '貓' })).code, 'TIMEOUT');
  assert.equal((await generateImage({ fetchImpl: async () => { throw new TypeError('fetch failed'); }, cfg, apiKey: 'k', prompt: '貓' })).code, 'NETWORK');
  assert.equal((await generateImage({ fetchImpl: async () => new Response('not json', { status: 200 }), cfg, apiKey: 'k', prompt: '貓' })).code, 'BAD_JSON');
  assert.equal((await generateImage({ fetchImpl: async () => new Response('{"data":[{"b64_json":"x"}]}', { status: 200 }), cfg, apiKey: 'k', prompt: '貓' })).code, 'NO_URL');
  assert.equal((await generateImage({ fetchImpl: async () => new Response('{"data":[{"url":"http://platform-outputs.agnes-ai.space/a.png"}]}', { status: 200 }), cfg, apiKey: 'k', prompt: '貓' })).code, 'HOST_NOT_ALLOWED');
  assert.equal((await generateImage({ fetchImpl: async () => new Response('{"data":[{"url":"https://evil.example.test/a.png"}]}', { status: 200 }), cfg, apiKey: 'k', prompt: '貓' })).code, 'HOST_NOT_ALLOWED');
  assert.equal((await generateImage({ fetchImpl: async () => new Response('{"data":[{"url":"https://platform-outputs.agnes-ai.space.evil.tld/a.png"}]}', { status: 200 }), cfg, apiKey: 'k', prompt: '貓' })).code, 'HOST_NOT_ALLOWED');
});
test('deriveLineUploadUrl／normalizeLoopbackHttpUrl：只接受 loopback；sniffAllowedImage 認 PNG/JPEG/GIF', () => {
  assert.equal(deriveLineUploadUrl('ws://127.0.0.1:3789/api/ws'), 'http://127.0.0.1:3789/api/media/upload');
  assert.equal(deriveLineUploadUrl('wss://localhost/api/ws'), 'https://localhost/api/media/upload');
  assert.equal(deriveLineUploadUrl('ws://example.com/api/ws'), undefined);
  assert.equal(normalizeLoopbackHttpUrl('http://127.0.0.1:9/api/media/upload'), 'http://127.0.0.1:9/api/media/upload');
  assert.equal(normalizeLoopbackHttpUrl('http://evil.example/api/media/upload'), undefined);
  assert.equal(sniffAllowedImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(sniffAllowedImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffAllowedImage(Buffer.from('GIF89a', 'latin1')), 'image/gif');
  assert.equal(sniffAllowedImage(Buffer.from('xxxx')), undefined);
});
test('downloadAllowedImage：拒絕非 https、非允許主機、過大、非圖片；成功回 bytes 與 mime', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8, 1)]);
  const hosts = ['platform-outputs.agnes-ai.space'];
  const ok = await downloadAllowedImage({ fetchImpl: async () => new Response(png, { status: 200 }), url: 'https://platform-outputs.agnes-ai.space/a.png', allowedHosts: hosts, maxBytes: 1000, timeoutSeconds: 2 });
  assert.equal(ok.ok, true); assert.equal(ok.mime, 'image/png'); assert.equal(ok.bytes.length, png.length);
  assert.equal((await downloadAllowedImage({ fetchImpl: async () => new Response(png), url: 'http://platform-outputs.agnes-ai.space/a.png', allowedHosts: hosts, maxBytes: 1000, timeoutSeconds: 2 })).code, 'HOST_NOT_ALLOWED');
  assert.equal((await downloadAllowedImage({ fetchImpl: async () => new Response(png), url: 'https://evil.example.test/a.png', allowedHosts: hosts, maxBytes: 1000, timeoutSeconds: 2 })).code, 'HOST_NOT_ALLOWED');
  assert.equal((await downloadAllowedImage({ fetchImpl: async () => new Response(png, { headers: { 'content-length': '9999' } }), url: 'https://platform-outputs.agnes-ai.space/a.png', allowedHosts: hosts, maxBytes: 10, timeoutSeconds: 2 })).code, 'TOO_LARGE');
  assert.equal((await downloadAllowedImage({ fetchImpl: async () => new Response(Buffer.from('hello'), { status: 200 }), url: 'https://platform-outputs.agnes-ai.space/a.png', allowedHosts: hosts, maxBytes: 1000, timeoutSeconds: 2 })).code, 'INVALID_MEDIA');
});
test('uploadBotImage：帶 Bearer、不帶 Origin、只接受 upload-＋32 hex 的 mediaId', async () => {
  const calls = [];
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const ok = await uploadBotImage({ fetchImpl: async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ mediaId: 'upload-' + 'ab'.repeat(16) }), { status: 200 }); }, endpoint: 'http://127.0.0.1:9/api/media/upload', token: 'tok', bytes: png, mime: 'image/png', timeoutSeconds: 2 });
  assert.equal(ok.ok, true); assert.equal(ok.mediaId, 'upload-' + 'ab'.repeat(16));
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok');
  assert.equal(calls[0].init.headers.Origin, undefined);
  assert.equal((await uploadBotImage({ fetchImpl: async () => new Response('{}', { status: 403 }), endpoint: 'http://127.0.0.1:9/x', token: 'tok', bytes: png, mime: 'image/png', timeoutSeconds: 2 })).code, 'HTTP');
  assert.equal((await uploadBotImage({ fetchImpl: async () => new Response(JSON.stringify({ mediaId: 'nope' }), { status: 200 }), endpoint: 'http://127.0.0.1:9/x', token: 'tok', bytes: png, mime: 'image/png', timeoutSeconds: 2 })).code, 'BAD_MEDIA_ID');
  assert.equal((await uploadBotImage({ fetchImpl: async () => new Response('{}'), endpoint: 'http://127.0.0.1:9/x', token: '', bytes: png, mime: 'image/png', timeoutSeconds: 2 })).code, 'NO_UPLOAD');
});


// ── B. 整合（真的跑 guard.mjs） ──
test('白名單踢人群：/畫 → 呼叫 Agnes 一次（格式正確、帶 Bearer）→ 下載圖並經 bot 上傳路徑傳圖；指令訊息不刪不踢、不進反詐流程', async () => {
  const r = await go([msg('g1', { text: '/畫 一隻戴草帽的柴犬在海邊' })], { config: IG(), done: igDone('g1') });
  assert.equal(r.agnes.length, 1);
  const a = r.agnes[0];
  assert.equal(a.method, 'POST'); assert.equal(a.path, '/v1/images/generations'); assert.equal(a.bearer, true); assert.equal(a.keyIsTestKey, true);
  assert.equal(a.contentType, 'application/json'); assert.equal(a.model, 'agnes-image-2.0-flash'); assert.equal(a.size, '1024x768'); assert.equal(a.responseFormat, 'url');
  assert.equal(a.prompt, '一隻戴草帽的柴犬在海邊');
  assert.equal(imageSends(r).length, 1); assert.equal(imageSends(r)[0].chatId, 'cA');
  assert.match(imageSends(r)[0].mediaId, /^upload-[a-f0-9]{32}$/);
  assert.equal(repliesTo(r, 'g1').length, 0, '成功傳圖就不再回連結文字');
  assert.equal(r.uploads.length, 1); assert.equal(r.uploads[0].auth, 'Bearer test'); assert.equal(r.uploads[0].origin, null); assert.equal(r.uploads[0].png, true);
  assert.ok(hasLog(r, 'image-gen-done', 'g1')); assert.ok(hasLog(r, 'image-gen-sent-image', 'g1'));
  notTouched(r, 'g1'); noModeration(r, 'g1');
  assert.ok(!r.output.includes(TEST_KEY), '金鑰不出現在主控台');
  assert.ok(!JSON.stringify(r.logs).includes(TEST_KEY), '金鑰不出現在日誌');
  assert.deepEqual(r.state.counts, { cA: 1 });
});
test('Tao 型只通知群與 warnOnly 群（範例型）在白名單時也能生圖；生圖指令不刪不踢', async () => {
  const r = await go([msg('h1', { channelId: 'cH', senderId: 'pH1', text: '/畫 太空貓' }), msg('w1', { channelId: 'cW', senderId: 'pW1', text: '生圖 雨天的台北 101' })], { config: IG(), done: igDone('h1', 'w1') });
  assert.equal(r.agnes.length, 2); assert.equal(imageSends(r).length, 2);
  for (const id of ['h1', 'w1']) { assert.equal(repliesTo(r, id).length, 0); notTouched(r, id); noModeration(r, id); }
});
test('白名單外的群：指令不回、不呼叫 Agnes，照一般流程', async () => {
  const r = await go([msg('n1', { channelId: 'cB', text: '/畫 一隻貓' }), msg('n2', { channelId: 'cK', text: '/畫 一隻狗' })], { config: IG() });
  assert.equal(r.agnes.length, 0); assert.equal(igLogs(r).length, 0);
  assert.equal(repliesTo(r, 'n1').length + repliesTo(r, 'n2').length, 0);
});
test('learnOnly 群有列在白名單：群友的乾淨指令也生圖（11/27 15:39 改）；回覆與圖片都送得出去', async () => {
  const r = await go([msg('l1', { channelId: 'cL', text: '/畫 一隻貓' })], { config: IG(), done: igDone('l1') });
  assert.equal(r.agnes.length, 1); assert.equal(r.agnes[0].prompt, '一隻貓');
  assert.ok(hasLog(r, 'image-gen-done', 'l1')); assert.equal(imageSends(r).filter((f) => f.chatId === 'cL').length, 1);
  assert.ok(!r.logs.some((x) => x.action === 'learn-only-blocked'));
  assert.ok(r.sends.every((f) => f.imageGen === undefined)); // 內部標記不送往 LINE 服務
});
test('關閉（enabled:false）或沒有 imageGen 設定：不回、不呼叫 Agnes', async () => {
  const off = await go([msg('o1', { text: '/畫 一隻貓' })], { config: IG({ enabled: false }) });
  const none = await go([msg('o1', { text: '/畫 一隻貓' })], { config: {} });
  for (const r of [off, none]) { assert.equal(r.agnes.length, 0); assert.equal(igLogs(r).length, 0); assert.equal(repliesTo(r, 'o1').length, 0); }
  assert.deepEqual(norm(off), norm(none));
});
test('每人冷卻：同人 60 秒內第二次 → 只回一次「等一下」，第三次安靜；別人不受影響', async () => {
  const r = await go([
    msg('c1', { senderId: 'pC', text: '/畫 第一張' }), msg('c2', { senderId: 'pC', text: '/畫 第二張' }), msg('c3', { senderId: 'pC', text: '/畫 第三張' }), msg('c4', { senderId: 'pD', text: '/畫 別人的' }),
  ], { config: IG(), done: (s) => igDone('c1', 'c2', 'c4')(s) && hasLog(s, 'image-gen-cooldown', 'c3') });
  assert.equal(r.agnes.length, 2);
  assert.deepEqual(r.agnes.map((a) => a.prompt).sort(), ['別人的', '第一張'].sort());
  assert.match(repliesTo(r, 'c2')[0].text, /秒後再試/);
  assert.equal(repliesTo(r, 'c3').length, 0);
  assert.ok(r.logs.some((x) => x.action === 'image-gen-cooldown' && x.messageId === 'c3' && x.notified === false));
  for (const id of ['c1', 'c2', 'c3', 'c4']) notTouched(r, id);
});
test('每群每日上限（設 2）：第三人回一次「額度用完」，第四人安靜；計數存檔（600）只存台北日期與次數', async () => {
  const r = await go([
    msg('d1', { senderId: 'pD1', text: '/畫 一' }), msg('d2', { senderId: 'pD2', text: '/畫 二' }), msg('d3', { senderId: 'pD3', text: '/畫 三' }), msg('d4', { senderId: 'pD4', text: '/畫 四' }),
  ], { config: IG({ dailyLimitPerChat: 2 }), done: (s) => igDone('d1', 'd2', 'd3')(s) && hasLog(s, 'image-gen-daily', 'd4') });
  assert.equal(r.agnes.length, 2);
  assert.match(repliesTo(r, 'd3')[0].text, /額度（2 張）用完/);
  assert.equal(repliesTo(r, 'd4').length, 0);
  assert.deepEqual(r.state, { date: taipeiDate(), counts: { cA: 2 } });
});
test('每日上限 0：第三人、第四人也生圖，不回額度用完；冷卻仍有效', async () => {
  const r = await go([
    msg('n1', { senderId: 'pN1', text: '/畫 一' }), msg('n2', { senderId: 'pN2', text: '/畫 二' }), msg('n3', { senderId: 'pN3', text: '/畫 三' }), msg('n4', { senderId: 'pN4', text: '/畫 四' }),
  ], { config: IG({ dailyLimitPerChat: 0, maxConcurrent: 4 }), done: igDone('n1', 'n2', 'n3', 'n4') });
  assert.equal(r.agnes.length, 4);
  assert.equal(r.logs.filter((x) => x.action === 'image-gen-daily').length, 0);
  assert.equal(repliesTo(r, 'n3').filter((x) => /額度/.test(x.text ?? '')).length, 0);
  assert.deepEqual(r.state, { date: taipeiDate(), counts: { cA: 4 } });
  for (const id of ['n1', 'n2', 'n3', 'n4']) notTouched(r, id);
  const cool = await go([
    msg('k1', { senderId: 'pK', text: '/畫 第一張' }), msg('k2', { senderId: 'pK', text: '/畫 第二張' }),
  ], { config: IG({ dailyLimitPerChat: 0 }), done: (s) => igDone('k1')(s) && hasLog(s, 'image-gen-cooldown', 'k2') });
  assert.equal(cool.agnes.length, 1);
  assert.match(repliesTo(cool, 'k2')[0].text, /秒後再試/);
});
test('拒絕字詞：色情／暴力／冒充／假證件 → 回一句拒絕，不呼叫 Agnes、不刪不踢', async () => {
  const r = await go([
    msg('x1', { senderId: 'pX1', text: '/畫 裸體美女' }), msg('x2', { senderId: 'pX2', text: '/畫 血腥戰場' }), msg('x3', { senderId: 'pX3', text: '/畫 冒充銀行客服' }), msg('x4', { senderId: 'pX4', text: '/畫 身分證正面' }),
  ], { config: IG(), done: igDone('x1', 'x2', 'x3', 'x4') });
  assert.equal(r.agnes.length, 0);
  for (const id of ['x1', 'x2', 'x3', 'x4']) { assert.match(repliesTo(r, id)[0].text, /不能生圖/); notTouched(r, id); }
  assert.deepEqual(r.logs.filter((x) => x.action === 'image-gen-refused').map((x) => x.category).sort(), ['fakeDocument', 'impersonation', 'sexual', 'violence']);
});
for (const [mode, code] of [['http500', 'HTTP'], ['timeout', 'TIMEOUT'], ['badhost', 'HOST_NOT_ALLOWED'], ['nourl', 'NO_URL']]) {
  test(`API 失敗（${mode}）：只呼叫一次、回一句「生圖失敗」、不貼奇怪網址、額度退回`, async () => {
    const r = await go([msg('f1', { text: '/畫 一隻貓' })], { config: IG(), agnesMode: mode, done: igDone('f1') });
    assert.equal(r.agnes.length, 1, '不重試');
    const rep = repliesTo(r, 'f1'); assert.equal(rep.length, 1); assert.match(rep[0].text, /生圖失敗了/);
    assert.ok(!rep[0].text.includes('evil.example.test'));
    assert.ok(r.logs.some((x) => x.action === 'image-gen-failed' && x.code === code));
    assert.deepEqual(r.state.counts, {});
    notTouched(r, 'f1');
  });
}
test('主機沒設 AGNES_API_KEY：回「暫時無法使用」，不呼叫 Agnes', async () => {
  const r = await go([msg('k1', { text: '/畫 一隻貓' })], { config: IG(), noKey: true, done: igDone('k1') });
  assert.equal(r.agnes.length, 0); assert.match(repliesTo(r, 'k1')[0].text, /暫時無法使用/); assert.ok(hasLog(r, 'image-gen-no-key', 'k1'));
});
test('只打前綴回用法；描述超過上限回「太長」；都不呼叫 Agnes', async () => {
  const r = await go([msg('u1', { senderId: 'pU1', text: '/畫' }), msg('u2', { senderId: 'pU2', text: `/畫 ${'貓'.repeat(21)}` })], { config: IG({ maxPromptChars: 20 }), done: igDone('u1', 'u2') });
  assert.equal(r.agnes.length, 0);
  assert.match(repliesTo(r, 'u1')[0].text, /生圖用法/); assert.match(repliesTo(r, 'u2')[0].text, /20 字以內/);
});
test('同時生圖上限（設 1）：慢回應期間第二人回「人比較多」', async () => {
  const r = await go([msg('s1', { senderId: 'pS1', text: '/畫 慢慢畫' }), msg('s2', { senderId: 'pS2', text: '/畫 第二人' })], { config: IG({ maxConcurrent: 1 }), agnesMode: 'slow', done: igDone('s1', 's2') });
  assert.equal(r.agnes.length, 1); assert.match(repliesTo(r, 's2')[0].text, /人比較多/); assert.equal(imageSends(r).length, 1); assert.ok(hasLog(r, 'image-gen-sent-image', 's1'));
});
test('dryRun：不呼叫 Agnes、不發訊，只記錄', async () => {
  const r = await go([msg('y1', { text: '/畫 一隻貓' })], { config: { ...IG(), dryRun: true }, done: (s) => hasLog(s, 'image-gen-dry-run', 'y1') });
  assert.equal(r.agnes.length, 0); assert.equal(repliesTo(r, 'y1').length, 0);
});

// ── C. 不乾淨的指令、冒名者、非指令訊息：行為和沒開生圖時完全一樣 ──
const MIXED = [
  msg('m1', { senderId: 'pM1', text: '大家早安，今天天氣很好' }),
  msg('m2', { senderId: 'pM2', text: '生圖功能好用嗎' }),
  msg('m3', { senderId: 'pM3', text: '/畫 加我賴 fk77stock 領飆股 https://stock.example.test/a' }),
  msg('m4', { senderId: 'pM4', text: '老師帶你穩賺 https://teach.example.test/x' }),
  msg('m5', { channelId: 'cH', senderId: 'pFakeTaoV2', senderName: 'Tao0456c%', text: '/畫 一隻貓' }),
  msg('m6', { channelId: 'cH', senderId: 'pFakeTaoV3', senderName: 'Tao0456c%', text: '大家看這篇 https://news.example.test/n' }),
  msg('m7', { channelId: 'cW', senderId: 'pM7', text: '/畫 https://lux.example.test/bag' }),
];
const mixedDone = (s) => ['m3', 'm4', 'm5', 'm6'].every((id) => s.logs.some((x) => x.messageId === id));
// 12/4：m3 的落地頁是一般網頁（頁面裡沒有 LINE 群組邀請），股票引流內文要兩個不同模型都判 SCAM 才算確認；這裡讓兩個模型都看出來（覆核 muse-spark-test，不同家族）。
const PAGE_SCAM = { pageAnswer: 'SCAM\n測試：頁面是詐騙引流', reviewModelName: 'muse-spark-test' };
test('非指令、不乾淨指令（帶連結／加賴／飆股）、冒名者打指令：開生圖與沒開生圖時送往 LINE 的刪／踢／通知完全一樣，且都不呼叫 Agnes', async () => {
  const on = await go(MIXED, { ...PAGE_SCAM, config: IG(), done: mixedDone });
  const off = await go(MIXED, { ...PAGE_SCAM, config: {}, done: mixedDone });
  assert.equal(on.agnes.length, 0); assert.equal(igLogs(on).length, 0);
  assert.deepEqual(norm(on), norm(off));
  // 不乾淨指令 m3（加賴＋飆股連結）在踢人群照舊踢＋刪＋通知；warnOnly 群的 m7（假精品連結）照舊只通知。
  assert.ok(on.removes.some((f) => f.messageId === 'm3') && on.deletes.some((f) => f.messageId === 'm3'), '不乾淨指令照一般流程刪踢');
  assert.ok(on.sends.some((f) => f.replyTo === 'm7') && !on.deletes.some((f) => f.messageId === 'm7'), 'warnOnly 照舊只通知');
  // 冒名者在白名單群打乾淨指令也照冒名流程處理（不因為是指令就放過）。
  assert.ok(on.logs.some((x) => x.messageId === 'm5' && !/^image-gen-/.test(x.action)), '冒名者的指令要進反詐流程');
});
test('真管理員（受保護 ID）用完全同名打指令可以生圖', async () => {
  const r = await go([msg('a1', { channelId: 'cH', senderId: 'pTaoReal', senderName: 'Tao0456', senderRole: 'admin', text: '/畫 群組吉祥物' })], { config: IG(), done: igDone('a1') });
  assert.equal(r.agnes.length, 1); assert.equal(imageSends(r).length, 1); notTouched(r, 'a1');
});
test('補掃（history）到的乾淨指令：不補生圖、也不進反詐流程', async () => {
  const old = msg('hist1', { text: '/畫 補掃的舊指令', createdAt: Date.now() - 60_000 });
  const r = await runGuard({
    extraChannels: EXTRA, setup: (dir) => { noKickFile(['cK'])(dir); writeFileSync(join(dir, 'logs', 'scan-watermarks.json'), JSON.stringify({ cA: Date.now() - 120_000 })); }, config: { ...cfg(IG()), catchUp: { scanMinutes: 30, intervalMinutes: 0 } }, live: ADMIN_MSGS,
    history: { cA: [old] }, done: (s) => hasLog(s, 'image-gen-skip-moderation', 'hist1'),
  });
  assert.equal(r.agnes.length, 0); assert.equal(repliesTo(r, 'hist1').length, 0); notTouched(r, 'hist1');
});

test('sendImage:false 或上傳關閉：退回回圖片連結文字（不重啟 LINE 服務時的行為）', async () => {
  const off = await go([msg('l1', { text: '/畫 一隻貓' })], { config: IG({ sendImage: false }), done: igDone('l1') });
  assert.equal(off.uploads.length, 0); assert.equal(imageSends(off).length, 0);
  assert.match(repliesTo(off, 'l1')[0].text, /https:\/\/platform-outputs\.agnes-ai\.space\//); assert.match(repliesTo(off, 'l1')[0].text, /（AI代理）$/);
  const noUp = await go([msg('l2', { text: '/畫 一隻貓' })], { config: IG(), uploadMode: 'off', done: igDone('l2') });
  assert.equal(imageSends(noUp).length, 0);
  assert.match(repliesTo(noUp, 'l2')[0].text, /https:\/\/platform-outputs\.agnes-ai\.space\//);
  assert.ok(hasLog(noUp, 'image-gen-image-fallback', 'l2'));
});
test('下載或上傳失敗：退回回圖片連結，不重試上傳', async () => {
  const dl = await go([msg('f1', { text: '/畫 一隻貓' })], { config: IG(), imageMode: 'fail', done: igDone('f1') });
  assert.equal(dl.uploads.length, 0); assert.equal(imageSends(dl).length, 0);
  assert.match(repliesTo(dl, 'f1')[0].text, /https:\/\/platform-outputs\.agnes-ai\.space\//);
  assert.ok(dl.logs.some((x) => x.action === 'image-gen-image-fallback' && x.reason === 'download' && x.messageId === 'f1'));
  const up = await go([msg('f2', { text: '/畫 一隻貓' })], { config: IG(), uploadMode: 'http403', done: igDone('f2') });
  assert.equal(up.uploads.length, 1); assert.equal(imageSends(up).length, 0);
  assert.match(repliesTo(up, 'f2')[0].text, /https:\/\/platform-outputs\.agnes-ai\.space\//);
  assert.ok(up.logs.some((x) => x.action === 'image-gen-image-fallback' && x.reason === 'upload' && x.messageId === 'f2'));
});

// ── D. 維護者 11/27 14:43「要，我自己打也要能生圖」：本人帳號（阿明＝機器人掛的帳號，假資料 uMe）在白名單群打的乾淨生圖指令也生圖；其餘本人訊息照舊 ──
const SELF = (extra = {}) => ({ ...IG(extra.imageGen ?? {}), chat: { selfIds: { cA: ['pSelfSq'], cH: ['pSelfSq'], cL: ['pSelfSq'] } } });
const selfMsg = (id, text, fields = {}) => msg(id, { senderId: 'uMe', senderName: '阿明', text, ...fields });
const SELF_NORMAL = [
  selfMsg('s0a', '大家早安，今天天氣很好'),
  selfMsg('s0b', '生圖功能好用嗎'),
  msg('s0c', { senderId: 'pSelfSq', senderName: '阿明', text: '我來看看這篇 https://news.example.test/n' }),
];
test('本人（帳號 id）打 /畫：生圖並傳圖；指令不刪不踢、不進反詐流程；有 image-gen-self-command 紀錄', async () => {
  const r = await go([selfMsg('o1', '/畫 一隻戴草帽的柴犬')], { config: SELF(), done: igDone('o1') });
  assert.equal(r.agnes.length, 1); assert.equal(r.agnes[0].prompt, '一隻戴草帽的柴犬');
  assert.equal(imageSends(r).length, 1); assert.equal(imageSends(r)[0].chatId, 'cA');
  assert.equal(repliesTo(r, 'o1').length, 0);
  assert.ok(hasLog(r, 'image-gen-self-command', 'o1')); assert.ok(hasLog(r, 'image-gen-sent-image', 'o1'));
  notTouched(r, 'o1'); noModeration(r, 'o1');
  assert.deepEqual(r.state.counts, { cA: 1 });
});
test('本人（社群成員 id＝selfIds）打 生圖：也生圖；暱稱就算和受保護名字相同也不被當冒名', async () => {
  const r = await go([msg('o2', { senderId: 'pSelfSq', senderName: 'Tao0456', text: '生圖 雨天的台北 101' }), msg('o3', { channelId: 'cH', senderId: 'pSelfSq', senderName: '阿明', text: '/畫 太空貓' })], { config: SELF(), done: igDone('o2', 'o3') });
  assert.equal(r.agnes.length, 2); assert.equal(imageSends(r).length, 2);
  for (const id of ['o2', 'o3']) { assert.ok(hasLog(r, 'image-gen-self-command', id)); notTouched(r, id); }
});
test('本人一般文字、不乾淨指令、連結：行為完全不變（開／關 imageGen 送往 LINE 的訊息一樣、不呼叫 Agnes、不回覆）', async () => {
  const live = [...SELF_NORMAL, selfMsg('s0d', '/畫 加我賴 fk77stock 領飆股 https://stock.example.test/a'), selfMsg('s0e', '/畫 加我賴 abc123'), selfMsg('s0f', '/畫貓咪')];
  const on = await go(live, { config: SELF() });
  const off = await go(live, { config: { chat: SELF().chat } });
  assert.equal(on.agnes.length, 0); assert.equal(igLogs(on).length, 0); assert.equal(imageSends(on).length, 0);
  assert.deepEqual(norm(on), norm(off));
  for (const id of ['s0a', 's0b', 's0c', 's0d', 's0e', 's0f']) { notTouched(on, id); assert.equal(repliesTo(on, id).length, 0); }
});
test('防回圈：機器人自己送出的訊息（帶（AI代理）、純圖片、貼圖、卡片、舊訊息）就算被回傳也不觸發；自己的指令只生一次圖', async () => {
  const echoes = [
    selfMsg('e1', '/畫 一隻貓（AI代理）'), selfMsg('e2', '生圖要等一下，60 秒後再試。（AI代理）'), selfMsg('e3', '/畫 一隻貓', { contentType: 'IMAGE' }),
    selfMsg('e4', '/畫 一隻貓', { contentType: 'STICKER' }), selfMsg('e5', '/畫 一隻貓', { card: { title: 'x' } }), selfMsg('e6', '/畫 一隻貓', { createdAt: Date.now() - 3_600_000 }),
    selfMsg('e7', '⚠️ 反詐小幫手：/畫 一隻貓'), selfMsg('e8', '/畫 一隻貓（自動提醒）'),
  ];
  const r = await go([...echoes, selfMsg('dup1', '/畫 一隻貓'), selfMsg('dup1', '/畫 一隻貓'), selfMsg('dup1', '/畫 一隻貓')], { config: SELF(), done: igDone('dup1') });
  assert.equal(r.agnes.length, 1, '只有 dup1 生圖，而且重送三次也只生一次');
  assert.equal(imageSends(r).length, 1);
  assert.equal(r.logs.filter((x) => x.action === 'image-gen-self-command').length, 1);
  for (const x of echoes) { assert.ok(!hasLog(r, 'image-gen-self-command', x.messageId)); notTouched(r, x.messageId); }
});
test('本人指令也套冷卻、每群每日上限、拒絕字詞、用法提示', async () => {
  const cd = await go([selfMsg('k1', '/畫 第一張'), selfMsg('k2', '/畫 第二張'), selfMsg('k3', '/畫 第三張')], { config: SELF(), done: (s) => igDone('k1', 'k2')(s) && hasLog(s, 'image-gen-cooldown', 'k3') });
  assert.equal(cd.agnes.length, 1); assert.match(repliesTo(cd, 'k2')[0].text, /秒後再試/); assert.equal(repliesTo(cd, 'k3').length, 0);
  const day = await go([selfMsg('d1', '/畫 一'), msg('d2', { senderId: 'pOther', text: '/畫 二' }), msg('d3', { senderId: 'pOther2', text: '/畫 三' })], { config: SELF({ imageGen: { dailyLimitPerChat: 2 } }), done: (s) => igDone('d1', 'd2')(s) && hasLog(s, 'image-gen-daily', 'd3') });
  assert.equal(day.agnes.length, 2); assert.match(repliesTo(day, 'd3')[0].text, /額度（2 張）用完/);
  const ref = await go([selfMsg('x1', '/畫 裸體美女')], { config: SELF(), done: igDone('x1') });
  assert.equal(ref.agnes.length, 0); assert.match(repliesTo(ref, 'x1')[0].text, /不能生圖/);
  const use = await go([selfMsg('x2', '/畫')], { config: SELF(), done: igDone('x2') });
  assert.equal(use.agnes.length, 0); assert.match(repliesTo(use, 'x2')[0].text, /生圖用法/);
});
test('本人在白名單外的群（含沒列的 learnOnly 群）、關閉生圖、allowSelf:false：不生圖', async () => {
  const live = [selfMsg('n1', '/畫 一隻貓', { channelId: 'cLN' }), selfMsg('n2', '/畫 一隻貓', { channelId: 'cB' }), msg('n3', { channelId: 'cLN', senderId: 'pSelfSq', senderName: '阿明', text: '/畫 一隻貓' })];
  const a = await go(live, { config: SELF() });
  assert.equal(a.agnes.length, 0); assert.equal(igLogs(a).length, 0); assert.equal(a.sends.filter((f) => f.chatId === 'cLN' || f.chatId === 'cB').length, 0);
  const b = await go([selfMsg('n4', '/畫 一隻貓')], { config: { ...SELF(), imageGen: { enabled: false, chats: ['cA'] } } });
  assert.equal(b.agnes.length, 0); assert.equal(igLogs(b).length, 0);
  const c = await go([selfMsg('n5', '/畫 一隻貓'), msg('n6', { senderId: 'pOther', text: '/畫 別人' })], { config: SELF({ imageGen: { allowSelf: false } }), done: igDone('n6') });
  assert.equal(c.agnes.length, 1); assert.equal(c.agnes[0].prompt, '別人'); assert.ok(!hasLog(c, 'image-gen-self-command', 'n5'));
});

// ── 維護者 11/27 15:39「4 個只學習的群都開生圖」：learnOnly 群只在列入 imageGen.chats 時生圖；仍是 learnOnly（不判斷、不刪不踢、不通知、其餘不發送）──
const LB = (extra = {}) => ({ ...SELF(extra), chat: { enabled: true, selfIds: { cA: ['pSelfSq'], cH: ['pSelfSq'], cL: ['pSelfSq'], cLB: ['pSelfSq'] } } });
const ENFORCE = /^(removed|kick|delete|notified|notify|flagged|deleted|message-delete|.*-delete$)/;
test('learnOnly＋列入白名單：生圖，不進反詐佇列、不刪不踢不通知、不觸發 bot-camp', async () => {
  const r = await go([msg('b1', { channelId: 'cLB', text: '/畫 小喵 一隻貓' }), msg('b2', { channelId: 'cL', text: '生圖 一隻狗' })], { config: LB(), done: igDone('b1', 'b2') });
  assert.equal(r.agnes.length, 2);
  for (const id of ['b1', 'b2']) { assert.ok(hasLog(r, 'image-gen-done', id)); assert.ok(!hasLog(r, 'image-gen-skip-moderation', id)); }
  // 一則指令只回一次（只有生圖那張圖，沒有多一則 bot-camp 聊天回覆）
  assert.equal(r.sends.filter((f) => f.chatId === 'cLB').length, 1); // 只有那張圖
  assert.equal(r.sends.filter((f) => f.chatId === 'cL').length, 1);
  assert.ok(!r.logs.some((x) => ['cL', 'cLB'].includes(x.chatId) && (/^(bot-camp|removed|kick|notif|delete|high-risk9|impersonation)/.test(x.action ?? '') || ENFORCE.test(x.action ?? ''))));
  assert.equal(r.frames.filter((f) => ['cL', 'cLB'].includes(f.chatId) && ['message:delete', 'member:remove', 'scam:check', 'message:react'].includes(f.type)).length, 0);
});
test('learnOnly＋列入白名單：一般訊息仍照舊學習、不生圖；bot-camp 叫名字照舊回', async () => {
  const r = await go([msg('c1', { channelId: 'cL', text: '今天天氣不錯，大家午安' }), msg('c2', { channelId: 'cLB', text: '小喵 你好嗎' })], { config: LB(), done: (s) => s.logs.some((x) => x.chatId === 'cLB' && x.action === 'replied') });
  assert.equal(r.agnes.length, 0); assert.equal(igLogs(r).length, 0);
  assert.equal(r.sends.filter((f) => f.chatId === 'cL').length, 0);
  assert.ok(r.sends.filter((f) => f.chatId === 'cLB').length >= 1); // bot-camp 回覆照舊
});
test('learnOnly＋列入白名單：不乾淨指令拒絕、冷卻照舊', async () => {
  const r = await go([msg('d1', { channelId: 'cL', text: '/畫 裸體美女' }), msg('d2', { channelId: 'cL', senderId: 'pOther', text: '/畫 一隻貓' }), msg('d3', { channelId: 'cL', senderId: 'pOther', text: '/畫 一隻貓二' })], { config: LB(), done: (s) => igDone('d2')(s) && hasLog(s, 'image-gen-cooldown', 'd3') && igFinished(s, 'd1') });
  assert.equal(r.agnes.length, 1); assert.equal(r.agnes[0].prompt, '一隻貓'); assert.match(repliesTo(r, 'd1')[0].text, /不能生圖/);
  assert.equal(repliesTo(r, 'd3').length, 1); assert.match(repliesTo(r, 'd3')[0].text, /秒後再試/);
});
test('learnOnly 沒列入白名單（cLN）：不生圖、不回、不送任何 frame；一般訊息照舊', async () => {
  const r = await go([msg('e1', { channelId: 'cLN', text: '/畫 一隻貓' }), selfMsg('e2', '/畫 一隻貓', { channelId: 'cLN' }), msg('e3', { channelId: 'cLN', text: '生圖 一隻狗' })], { config: LB() });
  assert.equal(r.agnes.length, 0); assert.equal(igLogs(r).length, 0);
  assert.equal(r.sends.filter((f) => f.chatId === 'cLN').length, 0);
});
test('本帳號（阿明）在 learnOnly＋列入的群也能生圖；機器人自己的回覆不會再觸發', async () => {
  const r = await go([selfMsg('f1', '/畫 一隻貓', { channelId: 'cL' }), selfMsg('f2', '/畫 小喵 一隻貓', { channelId: 'cLB' })], { config: LB(), done: igDone('f1', 'f2') });
  assert.equal(r.agnes.length, 2); assert.ok(hasLog(r, 'image-gen-self-command', 'f1')); assert.ok(hasLog(r, 'image-gen-done', 'f2'));
  assert.equal(imageSends(r).length, 2); assert.equal(r.logs.filter((x) => x.action === 'image-gen-command').length, 2);
});
// ── D. 維護者 11/27 20:50「一般成員生圖也可以 @ 人」、20:51「@ 是要拿他的頭貼生圖的意思」──
test('dirtyPromptReason：所有人的 @某人 都乾淨；連結／聯絡方式／長數字／金錢字眼照擋', () => {
  assert.equal(dirtyPromptReason('@Cookie 小丑數錢'), null);
  for (const t of ['@Cookie https://x.example.test', '@Cookie 加我賴 abc', '@Cookie 0912345678', '@Cookie 老師帶單飆股']) assert.ok(dirtyPromptReason(t), t);
});
test('stripImagePromptMentions 拿掉 @名字與 mentions 片段，整理空白', () => {
  assert.equal(stripImagePromptMentions('@Cookie 這個人猥瑣的用小丑微笑在數錢 看起來很欠扁'), '這個人猥瑣的用小丑微笑在數錢 看起來很欠扁');
  assert.equal(stripImagePromptMentions('@小明 請畫他', { text: '生圖 @小明 請畫他', mentions: [{ start: 3, end: 6, userId: 'p1' }] }), '請畫他');
  assert.equal(stripImagePromptMentions('@Cookie'), '');
});
test('resolveImageMentionTargets：先用 mentions.userId，再用暱稱對到已知成員；@All 略過', () => {
  const members = [{ userId: 'pBut', name: 'Cookie', pictureId: 'avatar-p-AbCdEfGhIjKlMnOp' }, { userId: 'pCat', name: '小明', pictureId: 'avatar-o-XxYyZz0123456789' }];
  const byId = resolveImageMentionTargets({ text: '生圖 @Cookie 小丑', prompt: '@Cookie 小丑', mentions: [{ start: 3, end: 10, userId: 'pBut' }], members });
  assert.equal(byId.length, 1); assert.equal(byId[0].userId, 'pBut'); assert.equal(byId[0].pictureId, 'avatar-p-AbCdEfGhIjKlMnOp');
  const byName = resolveImageMentionTargets({ text: '生圖 @Cookie 小丑', prompt: '@Cookie 小丑', mentions: [], members });
  assert.equal(byName.length, 1); assert.equal(byName[0].userId, 'pBut');
  assert.equal(resolveImageMentionTargets({ text: '生圖 @All 大家好', prompt: '@All 大家好', mentions: [{ start: 3, end: 7 }], members }).length, 0);
});
test('generateImage 有參考圖時放進 extra_body.image；沒有時不帶 image', async () => {
  const cfg = imageGenConfig({ enabled: true, chats: ['cA'] });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ data: [{ url: 'https://platform-outputs.agnes-ai.space/a.png' }] }), { status: 200 }); };
  await generateImage({ fetchImpl, cfg, apiKey: 'k', prompt: '貓' });
  assert.deepEqual(JSON.parse(calls[0].init.body), { model: 'agnes-image-2.0-flash', prompt: '貓', size: '1024x768', extra_body: { response_format: 'url' } });
  const dataUri = imageToDataUri('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0x00]));
  await generateImage({ fetchImpl, cfg, apiKey: 'k', prompt: '小丑數錢', referenceImages: [dataUri] });
  const body = JSON.parse(calls[1].init.body);
  assert.deepEqual(body.extra_body.image, [dataUri]);
  assert.equal(body.prompt, '小丑數錢');
});
test('downloadAvatarImage 只接受 LINE 頭貼 CDN，回 Data URI；其他主機拒絕', async () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(20, 1)]);
  const ok = await downloadAvatarImage({ fetchImpl: async () => new Response(jpeg, { status: 200 }), url: 'https://profile.line-scdn.net/AbCdEfGhIjKlMnOp/preview', maxBytes: 1000, timeoutSeconds: 2 });
  assert.equal(ok.ok, true); assert.equal(ok.mime, 'image/jpeg'); assert.ok(ok.dataUri.startsWith('data:image/jpeg;base64,'));
  assert.equal((await downloadAvatarImage({ fetchImpl: async () => new Response(jpeg), url: 'https://evil.example.test/x.jpg', maxBytes: 1000, timeoutSeconds: 2 })).code, 'HOST_NOT_ALLOWED');
  assert.equal(sniffAvatarImage(jpeg), 'image/jpeg');
});
test('本人、白名單、一般成員在 learnOnly＋列入的群打「生圖 @某人 …」：都生圖；送進模型的描述去掉 @名字並帶頭貼參考圖；帶連結的仍不生圖', async () => {
  const cookie = { channelId: 'cL', senderId: 'pCookie', senderName: 'Cookie', senderPictureId: 'avatar-p-AbCdEfGhIjKlMnOpQr', text: '大家好我是 Cookie', contentType: 'NONE' };
  const cookieB = { ...cookie, channelId: 'cLB', messageId: 'b0b' };
  const mention = [{ start: 3, end: 10, userId: 'pCookie' }];
  const r = await go([
    msg('b0', cookie),
    msg('b0b', cookieB),
    selfMsg('m1', '生圖 @Cookie 這個人猥瑣的用小丑微笑在數錢 看起來很欠扁', { channelId: 'cL', mentions: mention }),
    msg('m2', { channelId: 'cLB', senderId: 'pWhite', senderName: '白名單成員', text: '生圖 @Cookie 小丑數錢', mentions: mention }),
    msg('m3', { channelId: 'cLB', senderId: 'pRegular2', senderName: '一般成員二', text: '生圖 @Cookie 小丑數錢', mentions: mention }),
    selfMsg('m4', '生圖 @Cookie https://x.example.test', { channelId: 'cLB', mentions: mention }),
  ], { config: LB({ imageGen: { maxConcurrent: 5 } }), done: igDone('m1', 'm2', 'm3') });
  assert.equal(r.agnes.length, 3);
  assert.deepEqual(r.agnes.map((a) => a.prompt).sort(), ['小丑數錢', '小丑數錢', '這個人猥瑣的用小丑微笑在數錢 看起來很欠扁'].sort());
  for (const a of r.agnes) { assert.equal(a.imageCount, 1); assert.ok(String(a.image0Kind).startsWith('data:image/jpeg;base64')); }
  assert.ok(hasLog(r, 'image-gen-self-command', 'm1')); assert.ok(hasLog(r, 'image-gen-command', 'm2')); assert.ok(hasLog(r, 'image-gen-command', 'm3'));
  assert.ok(hasLog(r, 'image-gen-ref', 'm1')); assert.ok(hasLog(r, 'image-gen-ref', 'm3'));
  assert.equal(igLogs(r, 'm4').length, 0); assert.equal(repliesTo(r, 'm4').length, 0);
  assert.equal(imageSends(r).length, 3);
});
test('有 @人 但抓不到頭貼（12/2 改）：回一句失敗、不呼叫 Agnes、額度退回（沒有文生圖備援）', async () => {
  const r = await go([
    msg('z1', { channelId: 'cL', senderId: 'pGhost', senderName: 'Ghost', text: '你好', contentType: 'NONE' }), // 沒有 senderPictureId
    msg('z2', { channelId: 'cL', senderId: 'pRegular2', senderName: '一般成員二', text: '生圖 @Ghost 穿西裝的人像', mentions: [{ start: 3, end: 9, userId: 'pGhost' }] }),
  ], { config: LB(), done: (s) => s.sends.some((f) => f.replyTo === 'z2') });
  assert.equal(r.agnes.length, 0); assert.match(repliesTo(r, 'z2')[0].text, /抓不到被 @ 的人的頭貼.*請對方先在群裡講一句話再試/);
  assert.ok(hasLog(r, 'image-gen-ref-fallback', 'z2')); assert.ok(hasLog(r, 'image-gen-ref-failed', 'z2')); assert.equal(imageSends(r).length, 0);
});
test('有頭貼但 CDN 抓圖失敗（12/2 改）：回一句失敗、不呼叫 Agnes', async () => {
  const r = await go([
    msg('y0', { channelId: 'cL', senderId: 'pBut2', senderName: 'Cookie', senderPictureId: 'avatar-p-AbCdEfGhIjKlMnOpQr', text: '我是 Cookie' }),
    msg('y1', { channelId: 'cL', senderId: 'pRegular2', senderName: '一般成員二', text: '生圖 @Cookie 小丑數錢', mentions: [{ start: 3, end: 10, userId: 'pBut2' }] }),
  ], { config: LB(), done: (s) => s.sends.some((f) => f.replyTo === 'y1'), avatarMode: 'fail' });
  assert.equal(r.agnes.length, 0); assert.match(repliesTo(r, 'y1')[0].text, /抓不到要拿來參考的圖/);
  assert.ok(hasLog(r, 'image-gen-ref-fallback', 'y1'));
});

// ── 12/2 維護者 22:41 生圖觸發詞變體（開頭／@ 守衛／句中不觸發）──
test('生圖變體：/生圖、製圖、產圖與帶斜線版在開頭與 @ 守衛時都能生圖；提示詞正確；句中出現不觸發；不誤抓守衛頭貼', async () => {
  const variants = ['/畫', '生圖', '/生圖', '製圖', '/製圖', '產圖', '/產圖', '／產圖'];
  const live = [];
  const ids = [];
  variants.forEach((p, i) => {
    const id = `tv${i}`;
    ids.push(id);
    live.push(msg(id, { senderId: `pTv${i}`, text: `${p} 變體開頭柴犬${i}` }));
  });
  const atIds = [];
  variants.forEach((p, i) => {
    const id = `ta${i}`;
    atIds.push(id);
    const label = '@假機器人';
    const text = `${label} ${p} 變體提到柴犬${i}`;
    live.push(msg(id, { senderId: `pTa${i}`, text, mentions: [{ start: 0, end: label.length, userId: 'uMe' }] }));
  });
  const mid = [
    msg('tm1', { senderId: 'pTm1', text: '我想產圖 一隻貓' }),
    msg('tm2', { senderId: 'pTm2', text: '請幫我製圖：海邊' }),
    msg('tm3', { senderId: 'pTm3', text: '先吃飯再 /生圖 貓' }),
  ];
  const r = await go([...live, ...mid], {
    config: { ...IG({ cooldownSeconds: 0, maxConcurrent: 20, dailyLimitPerChat: 0 }), videoGen: { enabled: false } },
    done: igDone(...ids, ...atIds),
  });
  const want = [];
  variants.forEach((_, i) => { want.push(`變體開頭柴犬${i}`); want.push(`變體提到柴犬${i}`); });
  assert.equal(r.agnes.length, variants.length * 2);
  assert.deepEqual(r.agnes.map((a) => a.prompt).sort(), want.sort());
  for (const id of [...ids, ...atIds]) {
    assert.ok(hasLog(r, 'image-gen-command', id), id);
    notTouched(r, id);
    assert.equal(igLogs(r, id).filter((x) => x.action === 'image-gen-ref-failed').length, 0, `不該因 @ 守衛去抓頭貼 ${id}`);
  }
  for (const id of ['tm1', 'tm2', 'tm3']) {
    assert.equal(igLogs(r, id).length, 0, `句中不該生圖 ${id}`);
    assert.equal(repliesTo(r, id).length, 0, id);
  }
});

// ── 12/10 生圖排隊（維護者「生圖限制5分鐘一張」「依率先發出排隊」）──
test('12/10 排隊：全部群共用一條隊伍、先來先做；兩張開始做的時間至少隔 minIntervalSeconds；第二人回一次「排隊中」；同一人排第二張回「還在排隊」', async () => {
  const r = await go([
    msg('q1', { senderId: 'pQ1', text: '/畫 第一張' }),
    msg('q2', { channelId: 'cH', senderId: 'pQ2', text: '/畫 第二張' }),
    msg('q3', { channelId: 'cH', senderId: 'pQ2', text: '/畫 第三張' }),
  ], { config: IG({ minIntervalSeconds: 1, cooldownSeconds: 0, dailyLimitPerChat: 0 }), done: (s) => hasLog(s, 'image-gen-sent-image', 'q1') && hasLog(s, 'image-gen-sent-image', 'q2') && repliesTo(s, 'q3').length > 0 });
  assert.equal(r.agnes.length, 2, '同一人排的第二張沒有生');
  assert.deepEqual(r.agnes.map((a) => a.prompt), ['第一張', '第二張'], '先來先做');
  assert.match(repliesTo(r, 'q2')[0].text, /排隊中[^\n]*前面還有 1 張/);
  assert.match(repliesTo(r, 'q3')[0].text, /還在排隊/);
  assert.equal(repliesTo(r, 'q1').filter((f) => /排隊/.test(f.text ?? '')).length, 0, '第一張不用等，不回排隊');
  const at = (id) => Date.parse(r.logs.find((x) => x.action === 'image-gen-dequeued' && x.messageId === id).at);
  assert.ok(at('q2') - at('q1') >= 1000, `兩張開始做相隔 ${at('q2') - at('q1')} ms`);
  assert.equal(imageSends(r).length, 2);
});
