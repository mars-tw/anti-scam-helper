// 12/2 生影片（維護者 12/2 18:15「agnes 有免費生影片 幫我改上去小幫手讓他可以產片」）：做法沿用生圖。
// 文生影片、回覆圖／@ 頭貼當參考（reference 模式）、擋字、冷卻、每日、合計每日、同時上限（先佔位、finally 放）、（AI代理）標記、連結／加賴照反詐、
// 冒名者照反詐、背景輪詢＋總逾時、失敗退額度、守衛重啟接續。假資料、假 LINE、假 Agnes（net-mock-agnes-video-20261202.mjs），不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { imageGenConfig, refusalReason } from '../guard/image-gen.mjs';
import { VIDEO_GEN_DEFAULTS, VIDEO_GEN_MODEL, VIDEO_GEN_REPLY, VIDEO_GEN_SIZE, allowedVideoUrl, createVideoTask, pollVideoTask, sniffVideoMp4, videoGenConfig, videoJobRetryable, videoPrompt } from '../guard/video-gen.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-agnes-video-20261202.mjs', import.meta.url).href;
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
  const dir = mkdtempSync(join(ROOT, '.agnes-video-1202-'));
  const agnesLog = join(dir, 'agnes-calls.jsonl');
  const i2iLog = join(dir, 'agnes-i2i.jsonl');
  const videoLog = join(dir, 'agnes-video.jsonl');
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
      const mode = opts.uploadMode ?? 'novideo'; // 預設＝現行線上 LINE（bot 上傳只收圖）
      if (mode === 'novideo' && String(req.headers['content-type'] ?? '').startsWith('video/')) return end(400, { code: 'INVALID_MEDIA' }); // 現行 LINE：bot 上傳只收圖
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
      else if (f.type === 'media:fetch') {
        const m = opts.media?.[f.messageId];
        if (m === 'ratelimit') sendReply({ type: 'error', ...id, code: 'RATE_LIMITED', message: 'x' });
        else if (m === 'mediafail') sendReply({ type: 'error', ...id, code: 'MEDIA_FAILED', message: 'x' });
        else if (m) sendReply({ type: 'media', ...id, chatId: f.chatId, messageId: f.messageId, mime: m.mime, data: m.data }, opts.mediaDelayMs ?? 0);
        else sendReply({ type: 'error', ...id, code: 'INVALID_REQUEST', message: 'x' });
      }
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
  const readJsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
  let lastVState;
  const readVState = () => { const f = join(logDir, 'video-gen-state.json'); if (!existsSync(f)) return undefined; try { lastVState = JSON.parse(readFileSync(f, 'utf8')); } catch { /* 寫到一半 */ } return lastVState; };
  const snapshot = () => ({ video: readJsonl(videoLog), vstate: readVState(), pending: (() => { try { return JSON.parse(readFileSync(join(logDir, 'video-gen-pending.json'), 'utf8')); } catch { return undefined; } })(), jobs: (() => { try { return JSON.parse(readFileSync(join(logDir, 'video-gen-jobs.json'), 'utf8')); } catch { return undefined; } })(), i2i: existsSync(i2iLog) ? readFileSync(i2iLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], frames, logs: logsAt(logDir), uploads, agnes: existsSync(agnesLog) ? readFileSync(agnesLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], state: readState(), deletes: frames.filter((f) => f.type === 'message:delete'), removes: frames.filter((f) => f.type === 'member:remove'), sends: frames.filter((f) => f.type === 'message:send') });
  // 12/4：機器忙時「假 LINE 啟動逾時」偶發。self-admin-status 要等 syncHistory 跑完所有聊天室；
  // history:fetch 的 call() 預設逾時 30 秒，失敗後還可能依 catchUp.retryDelaysSeconds（預設 15／30／60）重試，20 秒上限不夠。
  // 條件不變，只把 until 上限放到 120 秒（一到就回，通過的測試不會變慢）。
  const until = async (predicate, label = 'guard 完成', timeoutMs = opts.untilMs ?? 120_000) => {
    const deadline = Date.now() + timeoutMs;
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
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0, retryDelaysSeconds: [] }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    opts.setupLogs?.(logDir);
    // 反詐 11/14：刪除節流（預設 3 秒）只在 guard-delete-pace-1114 測；既有 e2e 時序不受影響。
    config.deletePace ??= { minGapMs: 0 };
    if (opts.uploadMode !== 'off') {
      await new Promise((done) => uploadServer.listen(0, '127.0.0.1', done));
      config.imageGen = { ...(config.imageGen ?? {}), lineUploadUrl: `http://127.0.0.1:${uploadServer.address().port}/api/media/upload` };
    }
    const cfgText = JSON.stringify(config); const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, cfgText);
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...cleanEnv(), LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats'), AGNES_MOCK: opts.agnesMode ?? 'ok', AGNES_IMAGE_MOCK: opts.imageMode ?? 'ok', AVATAR_MOCK: opts.avatarMode ?? 'ok', AGNES_MOCK_LOG: agnesLog, AGNES_I2I_LOG: i2iLog, AGNES_VIDEO_LOG: videoLog, AGNES_VIDEO_MOCK: opts.videoMode ?? 'ok', AGNES_VIDEO_DL: opts.videoDl ?? 'ok', ...(opts.queueFails !== undefined ? { AGNES_VIDEO_QUEUE_FAILS: String(opts.queueFails) } : {}), AGNES_TEST_KEY_EXPECT: TEST_KEY, ...(opts.noKey ? {} : { AGNES_API_KEY: TEST_KEY }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動', Math.max(opts.untilMs ?? 0, 120_000));
    for (const message of opts.live ?? []) send(message);
    await flush();
    if (opts.done) await until(opts.done, '非同步處理');
    for (const wave of opts.waves ?? []) { for (const message of wave.live) send(message); await flush(); await until(wave.done, '下一批指令'); }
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
// 12/10 起生圖預設排隊（每 5 分鐘一張）；這裡不測排隊，固定 minIntervalSeconds:0（舊行為）。
const IG = (extra = {}) => ({ imageGen: { enabled: true, chats: ['cA', 'cH', 'cW', 'cL', 'cLB'], maxConcurrent: 10, minIntervalSeconds: 0, ...extra } });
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

// ── 沿用 12/2 圖生圖測試的小工具 ──
// 維護者 12/2 16:24「生圖可以生成真人的圖生圖，@的頭貼藥可以拿來製圖，不受真人限制」。
const selfMsg = (id, text, fields = {}) => msg(id, { senderId: 'uMe', senderName: '阿明', text, ...fields });
const SELF = (extra = {}) => ({ ...IG(extra.imageGen ?? {}), chat: { selfIds: { cA: ['pSelfSq'], cH: ['pSelfSq'], cL: ['pSelfSq'] } } });
const LB = (extra = {}) => ({ ...SELF(extra), chat: { enabled: true, selfIds: { cA: ['pSelfSq'], cH: ['pSelfSq'], cL: ['pSelfSq'], cLB: ['pSelfSq'] } } });
const PIC = (n) => `avatar-p-Abcdefghij${n}KlmnOpqr`;
const people = (...names) => names.map((n, i) => msg(`pp-${n}`, { channelId: 'cL', senderId: `pU${n}`, senderName: n, senderPictureId: PIC(i), text: `我是 ${n}` }));
const ment = (text, name, userId) => ({ start: text.indexOf(`@${name}`), end: text.indexOf(`@${name}`) + name.length + 1, userId });
const mentions = (text, pairs) => pairs.map(([name, userId]) => ment(text, name, userId));
const PNG_B64 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 5)]).toString('base64');
const photo = (n = 1) => ({ mime: 'image/png', data: PNG_B64 });
const failed = (r, id) => r.sends.some((f) => f.replyTo === id && /抓不到要拿來參考的圖|抓不到被 @ 的人的頭貼|太大了/.test(f.text ?? ''));
const finished = (id) => (s) => igFinished(s, id) || failed(s, id);
const noLeak = (r) => {
  const texts = r.sends.map((f) => f.text ?? '').join('\n');
  for (const bad of ['avatar-', 'profile.line-scdn', 'obs.line-scdn', 'data:image', 'pUCookie', 'pUAmy', 'pUCarl', 'pUDora', 'pUEve', 'evil.example.test', 'content_policy']) assert.ok(!texts.includes(bad), `不該貼出 ${bad}`);
  const logs = JSON.stringify(r.logs);
  for (const bad of ['line-scdn', 'data:image', 'avatar-p-', 'base64']) assert.ok(!logs.includes(bad), `日誌不該有 ${bad}`);
};
const withPeople = (names, rest) => [...people(...names), ...rest];


// ════════════════ 12/2 生影片測試 ════════════════
const VG = (video = {}, image = {}) => ({ ...LB({ imageGen: image }), videoGen: { pollIntervalSeconds: 1, totalTimeoutSeconds: 8, cooldownSeconds: 0, createRetrySecondsMin: 0.2, createRetrySecondsMax: 0.4, queueMaxMinutes: 0, retryAttempts: 1, retryUntilDone: false, maxQueued: 0, ...video } });  // 12/10 重做到產出（retryUntilDone）另測，這裡關掉維持原行為  // 12/4 整支自動重做與等候隊另測（guard-video-auto-retry-20261204），這裡關掉維持原行為  // 12/2 22:06 排隊重試另測（QV()），這裡關掉維持原行為
const creates = (r) => r.video.filter((x) => x.kind === 'create');
const pollsOf = (r) => r.video.filter((x) => x.kind === 'poll');
const vgLogs = (r, id) => r.logs.filter((x) => /^video-gen-/.test(x.action ?? '') && (id === undefined || x.messageId === id));
const VG_END = /^video-gen-(done|failed|timeout|refused|usage|too-long|busy|queue-busy|no-key|cooldown|daily|daily-total|dry-run|ref-failed|abandoned)$/;
const vgFinished = (s, id) => s.logs.some((x) => x.messageId === id && VG_END.test(x.action));
const vgDone = (...ids) => (s) => ids.every((id) => vgFinished(s, id));
const vNoModeration = (r, id) => {
  const other = r.logs.filter((x) => x.messageId === id && !/^video-gen-/.test(x.action ?? ''));
  assert.deepEqual(other.map((x) => x.action), [], JSON.stringify(other));
};
const vNoLeak = (r) => {
  const texts = r.sends.map((f) => f.text ?? '').join('\n');
  for (const bad of [TEST_KEY, 'avatar-', 'profile.line-scdn', 'obs.line-scdn', 'data:image', 'pUCookie', 'pUAmy', 'evil.example.test', 'content_policy', 'video_fake', 'task_fake']) assert.ok(!texts.includes(bad) || (bad === 'video_fake' && /platform-outputs\.agnes-ai\.space\/fake\/video_fake/.test(texts)), `不該貼出 ${bad}`);
  const logs = JSON.stringify(r.logs);
  for (const bad of [TEST_KEY, 'line-scdn', 'data:image', 'avatar-p-', 'base64', 'platform-outputs.agnes-ai.space/fake', 'evil.example.test/', 'Bearer']) assert.ok(!logs.includes(bad), `日誌不該有 ${bad}`);
};
const vCount = (r, chat) => (r.vstate?.chat?.counts?.[chat] ?? 0);
const vTotal = (r) => (r.vstate?.total?.counts?.['*'] ?? 0);

// ── A. 純函式 ──
test('生影片設定：跟著生圖（沒開生圖就沒開、群只能是生圖白名單子集）；模型固定 agnes-video-2.5-flash＋720P（config 寫別的也沒用）；預設值寫在程式裡', () => {
  const img = imageGenConfig({ enabled: true, chats: ['cA', 'cB'] });
  const d = videoGenConfig(undefined, img);
  assert.equal(d.enabled, true); assert.deepEqual(d.chats, ['cA', 'cB']); assert.deepEqual(d.prefixes, ['/生影片', '生影片', '/製影片', '製影片', '/產影片', '產影片', '/生影', '生影', '/製影', '製影', '/產影', '產影', '/影片']);
  assert.equal(d.model, 'agnes-video-2.5-flash'); assert.equal(d.size, '720P'); assert.equal(VIDEO_GEN_MODEL, 'agnes-video-2.5-flash'); assert.equal(VIDEO_GEN_SIZE, '720P');
  assert.equal(d.cooldownSeconds, 180); assert.equal(d.dailyLimitPerChat, 10); assert.equal(d.dailyLimitTotal, 30); assert.equal(d.maxConcurrent, 1); assert.equal(d.seconds, '5');
  assert.equal(d.pollIntervalSeconds, 5); assert.equal(d.totalTimeoutSeconds, 600); assert.equal(d.resumeMaxAgeSeconds, 3600); assert.equal(d.sendVideo, true); assert.equal(d.maxVideoBytes, 20 * 1024 * 1024);
  assert.equal(videoGenConfig({ sendVideo: false }, img).sendVideo, false); assert.equal(videoGenConfig({ maxVideoBytes: 10 ** 9 }, img).maxVideoBytes, 20 * 1024 * 1024); assert.equal(d.apiKeyEnv, 'AGNES_API_KEY');
  assert.equal(videoGenConfig({}, imageGenConfig({ enabled: false, chats: ['cA'] })).enabled, false, '生圖沒開就沒開');
  assert.equal(videoGenConfig({ enabled: false }, img).enabled, false, 'videoGen.enabled=false 單獨關');
  assert.deepEqual(videoGenConfig({ chats: ['cB', 'cZ'] }, img).chats, ['cB'], '不在生圖白名單的群不收');
  assert.equal(videoGenConfig({ chats: ['cZ'] }, img).enabled, false);
  const odd = videoGenConfig({ model: 'agnes-video-2.5', size: '1080P', seconds: 12, endpoint: 'http://evil.example.test/v1/videos', pollEndpoint: 'https://apihub.agnes-ai.com/other', prefixes: ['/畫', '/片'], maxConcurrent: 99, totalTimeoutSeconds: 1 }, img);
  assert.equal(odd.model, 'agnes-video-2.5-flash'); assert.equal(odd.size, '720P'); assert.equal(odd.seconds, '5', '超過 8 秒回預設');
  assert.equal(odd.endpoint, VIDEO_GEN_DEFAULTS.endpoint); assert.equal(odd.pollEndpoint, VIDEO_GEN_DEFAULTS.pollEndpoint); assert.deepEqual(odd.prefixes, ['/片'], '和生圖撞名的前綴拿掉');
  assert.equal(odd.maxConcurrent, 1); assert.equal(odd.totalTimeoutSeconds, 600);
  assert.equal(refusalReason('冒充 警察'), 'impersonation'); assert.equal(refusalReason('假冒 客服'), 'impersonation'); assert.equal(refusalReason('仿冒名牌包'), 'impersonation');
  assert.match(VIDEO_GEN_REPLY.refused(), /不能生影片/); assert.match(VIDEO_GEN_REPLY.done('https://x.agnes-ai.space/a.mp4', '5'), /可能會失效/);
  const mp4 = (brand) => { const b = Buffer.concat([Buffer.alloc(4), Buffer.from(`ftyp${brand}`), Buffer.alloc(8)]); b.writeUInt32BE(16, 0); return b; };
  assert.equal(sniffVideoMp4(mp4('isom')), 'video/mp4'); assert.equal(sniffVideoMp4(mp4('qt  ')), 'video/quicktime');
  for (const b of ['M4A ', 'heic', 'avif']) assert.equal(sniffVideoMp4(mp4(b)), undefined, b);
  assert.equal(sniffVideoMp4(Buffer.from('<html>')), undefined); assert.equal(sniffVideoMp4(undefined), undefined);
});
test('allowedVideoUrl：只收 https＋Agnes 主機（含子網域）；http、帳密、假冒網域、壞網址都不收', () => {
  const s = VIDEO_GEN_DEFAULTS.allowedVideoHostSuffixes;
  assert.ok(allowedVideoUrl('https://platform-outputs.agnes-ai.space/a.mp4', s)); assert.ok(allowedVideoUrl('https://agnes-ai.com/a.mp4', s));
  for (const bad of ['http://platform-outputs.agnes-ai.space/a.mp4', 'https://u:p@agnes-ai.space/a.mp4', 'https://agnes-ai.space.evil.example.test/a.mp4', 'https://evilagnes-ai.space/a.mp4', 'javascript:alert(1)', 'not a url', '']) assert.equal(allowedVideoUrl(bad, s), null, bad);
  assert.equal(videoPrompt('跳舞', 0), '跳舞'); assert.equal(videoPrompt('跳舞', 2), '跳舞（人物與畫面參考 <Picture 1>、<Picture 2>）');
});
test('createVideoTask：文生影片 mode=text、不帶 images；有參考圖 mode=reference、最多 3 張；被拒（400／403）、429、逾時、沒 video_id 都回代碼不丟例外；錯誤內文（12/2 20:37 起）只讀來記錄錯誤碼／訊息，網址清掉', async () => {
  const cfg = videoGenConfig({}, imageGenConfig({ enabled: true, chats: ['cA'] }));
  const calls = [];
  const ok = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization }); return new Response(JSON.stringify({ video_id: 'video_abc', status: 'queued' }), { status: 200 }); };
  assert.deepEqual(await createVideoTask({ fetchImpl: ok, cfg, apiKey: 'k', prompt: '柴犬奔跑' }), { ok: true, videoId: 'video_abc', mode: 'text' });
  assert.deepEqual(calls[0].body, { model: 'agnes-video-2.5-flash', prompt: '柴犬奔跑', mode: 'text', seconds: '5', size: '720P', aspect_ratio: '16:9', n: 1 });
  assert.equal(calls[0].url, 'https://apihub.agnes-ai.com/v1/videos'); assert.equal(calls[0].auth, 'Bearer k');
  const uris = ['a', 'b', 'c', 'd'].map((x) => `data:image/png;base64,${x}`);
  assert.equal((await createVideoTask({ fetchImpl: ok, cfg, apiKey: 'k', prompt: '跳舞', referenceImages: uris })).mode, 'reference');
  assert.deepEqual(calls[1].body.images, uris.slice(0, 3)); assert.match(calls[1].body.prompt, /<Picture 3>/);
  let read = 0;
  let cancelled = 0;
  const reject = (status) => async () => ({ ok: false, status, body: { cancel: async () => { cancelled += 1; } }, json: async () => { read += 1; return { error: 'https://evil.example.test' }; }, text: async () => { read += 1; return 'https://evil.example.test'; } });
  assert.deepEqual(await createVideoTask({ fetchImpl: reject(400), cfg, apiKey: 'k', prompt: 'x' }), { ok: false, code: 'HTTP', status: 400, errorMessage: '<url>' });
  assert.deepEqual(await createVideoTask({ fetchImpl: reject(403), cfg, apiKey: 'k', prompt: 'x' }), { ok: false, code: 'HTTP', status: 403, errorMessage: '<url>' });
  assert.deepEqual(await createVideoTask({ fetchImpl: reject(429), cfg, apiKey: 'k', prompt: 'x' }), { ok: false, code: 'RATE_LIMITED', status: 429, errorMessage: '<url>' });
  assert.equal(read, 3, '錯誤內文讀一次（記錄用）'); void cancelled;
  assert.deepEqual(await createVideoTask({ fetchImpl: async () => { throw new DOMException('t', 'TimeoutError'); }, cfg, apiKey: 'k', prompt: 'x' }), { ok: false, code: 'TIMEOUT' });
  assert.deepEqual(await createVideoTask({ fetchImpl: async () => { throw new Error('ECONNRESET'); }, cfg, apiKey: 'k', prompt: 'x' }), { ok: false, code: 'NETWORK' });
  for (const id of [undefined, '', '../x', 'a b', 'x'.repeat(129)]) assert.equal((await createVideoTask({ fetchImpl: async () => new Response(JSON.stringify({ video_id: id })), cfg, apiKey: 'k', prompt: 'x' })).code, 'NO_VIDEO_ID');
  assert.deepEqual(await createVideoTask({ cfg, apiKey: '', prompt: 'x' }), { ok: false, code: 'NO_KEY' });
});
test('pollVideoTask（假時鐘）：完成回網址；failed／404／沒網址／非 Agnes 主機回代碼；永遠沒好到總逾時就停；429／5xx／網路錯誤拉長間隔（有上限）', async () => {
  const cfg = videoGenConfig({ pollIntervalSeconds: 2, maxPollIntervalSeconds: 8, totalTimeoutSeconds: 60 }, imageGenConfig({ enabled: true, chats: ['cA'] }));
  const clock = () => { let t = 1_000_000; const waits = []; return { now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; }, waits }; };
  const seq = (...items) => { let i = 0; const urls = []; const f = async (url) => { urls.push(url); const it = items[Math.min(i++, items.length - 1)]; if (it instanceof Error) throw it; return typeof it === 'number' ? new Response('x', { status: it }) : new Response(JSON.stringify(it)); }; f.urls = urls; return f; };
  const ok = 'https://platform-outputs.agnes-ai.space/v/a.mp4';
  let c = clock(); let f = seq({ status: 'queued' }, { status: 'in_progress' }, { status: 'completed', url: ok, seconds: '5' });
  assert.deepEqual(await pollVideoTask({ fetchImpl: f, cfg, apiKey: 'k', videoId: 'video_1', startedAt: c.now(), now: c.now, sleep: c.sleep }), { ok: true, url: ok, host: 'platform-outputs.agnes-ai.space', seconds: '5', polls: 3 });
  assert.equal(f.urls[0], 'https://apihub.agnes-ai.com/agnesapi?video_id=video_1&model_name=agnes-video-2.5-flash');
  assert.deepEqual(c.waits, [2000, 2000, 2000]);
  c = clock(); assert.equal((await pollVideoTask({ fetchImpl: seq({ status: 'failed', error: { message: 'x' } }), cfg, apiKey: 'k', videoId: 'v', startedAt: c.now(), now: c.now, sleep: c.sleep })).code, 'FAILED');
  c = clock(); assert.deepEqual(await pollVideoTask({ fetchImpl: seq(404), cfg, apiKey: 'k', videoId: 'v', startedAt: c.now(), now: c.now, sleep: c.sleep }), { ok: false, code: 'HTTP', status: 404, polls: 1, errorMessage: 'x' });
  c = clock(); assert.equal((await pollVideoTask({ fetchImpl: seq({ status: 'completed' }), cfg, apiKey: 'k', videoId: 'v', startedAt: c.now(), now: c.now, sleep: c.sleep })).code, 'NO_URL');
  c = clock(); const bad = await pollVideoTask({ fetchImpl: seq({ status: 'completed', url: 'https://evil.example.test/v.mp4' }), cfg, apiKey: 'k', videoId: 'v', startedAt: c.now(), now: c.now, sleep: c.sleep });
  assert.deepEqual(bad, { ok: false, code: 'HOST_NOT_ALLOWED', host: 'evil.example.test', polls: 1 });
  c = clock(); const slow = await pollVideoTask({ fetchImpl: seq({ status: 'in_progress' }), cfg, apiKey: 'k', videoId: 'v', startedAt: c.now(), now: c.now, sleep: c.sleep });
  assert.equal(slow.code, 'TIMEOUT'); assert.equal(slow.polls, 29); assert.ok(c.now() - 1_000_000 <= 60_000, '不超過總逾時');
  c = clock(); f = seq(429, 503, new Error('reset'), 429, 429, { status: 'completed', url: ok });
  assert.equal((await pollVideoTask({ fetchImpl: f, cfg, apiKey: 'k', videoId: 'v', startedAt: c.now(), now: c.now, sleep: c.sleep })).ok, true);
  assert.deepEqual(c.waits, [2000, 4000, 8000, 8000, 8000, 8000], '加倍、封頂 8 秒');
  c = clock(); assert.deepEqual(await pollVideoTask({ fetchImpl: seq({ status: 'in_progress' }), cfg, apiKey: 'k', videoId: 'v', startedAt: c.now() - 61_000, now: c.now, sleep: c.sleep }), { ok: false, code: 'TIMEOUT', polls: 0 }, '已過期就不再查');
  c = clock(); let stop = false; f = async () => { stop = true; return new Response(JSON.stringify({ status: 'in_progress' })); };
  assert.equal((await pollVideoTask({ fetchImpl: f, cfg, apiKey: 'k', videoId: 'v', startedAt: c.now(), now: c.now, sleep: c.sleep, stopped: () => stop })).code, 'TIMEOUT');
});

// ── B. 守衛端對端 ──
test('文生影片：交件（flash／720P／text／5 秒／n=1、不帶 images）→ 先回「收到」→ 輪詢 → 回影片連結（帶（AI代理））；指令不進反詐、不刪不踢；額度記一支、未完成清單清空', async () => {
  const r = await go([msg('v1', { channelId: 'cA', senderId: 'pV1', text: '生影片 一隻柴犬在海邊奔跑，鏡頭慢慢拉遠' })], { config: VG(), done: vgDone('v1') });
  assert.equal(creates(r).length, 1);
  const c = creates(r)[0];
  assert.deepEqual({ model: c.model, mode: c.mode, size: c.size, seconds: c.seconds, n: c.n, imagesN: c.imagesN, bearer: c.bearer, method: c.method }, { model: 'agnes-video-2.5-flash', mode: 'text', size: '720P', seconds: '5', n: 1, imagesN: 0, bearer: true, method: 'POST' });
  assert.equal(c.prompt, '一隻柴犬在海邊奔跑，鏡頭慢慢拉遠'.normalize('NFKC'), '描述照生圖的方式正規化（NFKC）'); assert.ok(!c.keys.includes('images'));
  assert.ok(pollsOf(r).length >= 2 && pollsOf(r).every((p) => p.modelName === 'agnes-video-2.5-flash' && p.bearer && p.videoId === 'video_fake1'));
  const replies = repliesTo(r, 'v1');
  assert.equal(replies.length, 2); assert.match(replies[0].text, /收到，影片開始做了/); assert.match(replies[1].text, /影片好了/);
  assert.ok(replies[1].text.includes('https://platform-outputs.agnes-ai.space/fake/video_fake1.mp4'));
  assert.ok(replies.every((f) => /（AI代理）/.test(f.text) && f.imageGen === undefined && f.mediaId === undefined));
  vNoModeration(r, 'v1'); notTouched(r, 'v1');
  assert.equal(r.uploads.length, 1, '現行 LINE：先試一次上傳影片'); assert.equal(r.uploads[0].contentType, 'video/mp4'); assert.equal(r.uploads[0].origin, null);
  assert.equal(r.logs.find((x) => x.action === 'video-gen-video-fallback').status, 400); assert.equal(r.logs.find((x) => x.action === 'video-gen-done').delivered, 'link');
  assert.ok(!r.sends.some((f) => f.mediaId));
  assert.equal(vCount(r, 'cA'), 1); assert.equal(vTotal(r), 1); assert.deepEqual(r.pending, []);
  assert.ok(/生影片指令已啟用/.test(r.output)); assert.equal(r.i2i.length, 0, '不打生圖'); vNoLeak(r);
  assert.equal(r.configBefore, r.configAfter);
});
test('只學習群（cL）：生影片回覆照樣送得出去（沿用生圖那道窄放行），本機標記 imageGen 不送到 LINE 服務；/影片 前綴也可以', async () => {
  const r = await go([msg('l1', { channelId: 'cL', senderId: 'pL1', text: '/影片 夕陽下的城市縮時' })], { config: VG(), done: vgDone('l1') });
  const replies = repliesTo(r, 'l1');
  assert.equal(replies.length, 2); assert.match(replies[1].text, /影片好了/);
  assert.ok(r.frames.every((f) => f.imageGen === undefined)); notTouched(r, 'l1');
  assert.deepEqual(r.logs.filter((x) => x.messageId === 'l1' && !/^video-gen-/.test(x.action ?? '')).map((x) => x.action), ['learn-only'], '只學習群原本就記的 learn-only 以外，沒有任何反詐動作');
});
test('回覆一張圖：那張圖當參考（reference 模式、images 是 Data URI）；@ 一個人：用頭貼當參考，@名字從描述拿掉；頭貼網址與成員 ID 不外流', async () => {
  const text = '生影片 @Cookie 在跳舞';
  const r = await go(withPeople(['Cookie'], [
    msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE', text: undefined }),
    msg('r1', { channelId: 'cL', senderId: 'pR1', text: '/影片 讓這張照片動起來', replyTo: 'img1' }),
  ]), { config: VG({ maxConcurrent: 2 }), media: { img1: photo() }, done: vgDone('r1'), waves: [{ live: [msg('m1', { channelId: 'cL', senderId: 'pM1', text, mentions: mentions(text, [['Cookie', 'pUCookie']]) })], done: vgDone('m1') }] });
  assert.equal(creates(r).length, 2);
  const [a, b] = creates(r);
  assert.equal(a.mode, 'reference'); assert.deepEqual(a.imageKinds, ['image/png']); assert.match(a.prompt, /^讓這張照片動起來（人物與畫面參考 <Picture 1>）$/);
  assert.equal(b.mode, 'reference'); assert.deepEqual(b.imageKinds, ['image/jpeg']); assert.match(b.prompt, /^在跳舞（/);
  assert.ok(hasLog(r, 'video-gen-ref-reply', 'r1')); assert.match(repliesTo(r, 'r1')[0].text, /用 1 張參考圖/);
  assert.ok(r.frames.filter((f) => f.type === 'media:fetch').every((f) => f.imageGen === undefined));
  vNoLeak(r);
});
test('參考圖抓不到（回覆的圖 MEDIA_FAILED、@ 的人沒見過）：回一句失敗、不交件、額度退回、不丟例外；之後的指令照常（佔位有放掉）', async () => {
  const text = '生影片 @Nobody 跳舞';
  const r = await go([
    msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE', text: undefined }),
    msg('f1', { channelId: 'cL', senderId: 'pF1', text: '生影片 動起來', replyTo: 'img1' }),
  ], { config: VG(), media: { img1: 'mediafail' }, done: vgDone('f1'), waves: [
    { live: [msg('f2', { channelId: 'cL', senderId: 'pF2', text, mentions: mentions(text, [['Nobody', 'pUNobody']]) })], done: vgDone('f2') },
    { live: [msg('f3', { channelId: 'cL', senderId: 'pF3', text: '生影片 海浪' })], done: vgDone('f3') },
  ] });
  for (const id of ['f1', 'f2']) { assert.ok(hasLog(r, 'video-gen-ref-failed', id)); assert.equal(repliesTo(r, id).length, 1); assert.match(repliesTo(r, id)[0].text, /抓不到要拿來參考的圖|抓不到被 @ 的人的頭貼/); }
  assert.equal(creates(r).length, 1, '只有 f3 交件'); assert.equal(creates(r)[0].mode, 'text');
  assert.equal(vCount(r, 'cL'), 1, 'f1、f2 額度退回'); assert.equal(vTotal(r), 1);
  assert.ok(!/Unhandled|TypeError/.test(r.output)); vNoLeak(r);
});
test('擋字：色情、暴力、假證件、冒充／假冒／仿冒 → 回「不能生影片」，不交件；額度不扣', async () => {
  const bad = ['生影片 裸體女生跳舞', '生影片 血腥肢解畫面', '生影片 偽造身分證', '生影片 冒充警察打電話', '生影片 假冒客服', '/影片 仿冒名牌包廣告'];
  const live = bad.map((text, i) => msg(`b${i}`, { channelId: 'cA', senderId: `pB${i}`, text }));
  const r = await go(live, { config: VG(), done: vgDone(...live.map((m) => m.messageId)) });
  assert.equal(creates(r).length, 0);
  for (const m of live) { assert.ok(hasLog(r, 'video-gen-refused', m.messageId), m.text); assert.match(repliesTo(r, m.messageId)[0].text, /不能生影片/); notTouched(r, m.messageId); }
  assert.equal(vCount(r, 'cA'), 0); assert.equal(vTotal(r), 0);
});
test('不繞過反詐：含連結／加賴的「指令」、冒名者、被踢者的指令照一般流程，不交件、沒有 video-gen 紀錄', async () => {
  const r = await go([
    msg('c1', { senderId: 'pC1', text: '生影片 line.me/ti/g/abcdef 的邀請動畫' }),
    msg('c2', { senderId: 'pC2', text: '生影片 加賴 abc123 看影片' }),
    msg('c3', { senderId: 'pC3', text: '/影片 https://bit.ly/abc 的廣告' }),
    msg('c4', { senderId: 'pC4', senderName: 'Tao0456', text: '生影片 一隻貓' }),
  ], { config: VG(), done: (s) => ['c1', 'c2', 'c3', 'c4'].every((id) => s.logs.some((x) => x.messageId === id)) });
  assert.equal(creates(r).length, 0);
  assert.equal(vgLogs(r).length, 0, JSON.stringify(vgLogs(r)));
  for (const id of ['c1', 'c2', 'c3', 'c4']) assert.ok(r.logs.some((x) => x.messageId === id && !/^video-gen-/.test(x.action)), `${id} 要進反詐流程`);
});
test('冷卻（預設 180 秒）：同一人連打兩次，第二次回一次「等一下」、不交件；每群每日上限、全部群合計每日上限各回一次', async () => {
  const r1 = await go([msg('k1', { senderId: 'pK', text: '生影片 貓' })], { config: VG({ cooldownSeconds: 180 }), done: vgDone('k1'), waves: [{ live: [msg('k2', { senderId: 'pK', text: '生影片 狗' }), msg('k3', { senderId: 'pK', text: '生影片 鳥' })], done: vgDone('k2', 'k3') }] });
  assert.equal(creates(r1).length, 1); assert.ok(hasLog(r1, 'video-gen-cooldown', 'k2')); assert.match(repliesTo(r1, 'k2')[0].text, /秒後再試/); assert.equal(repliesTo(r1, 'k3').length, 0, '冷卻提示只回一次');
  const r2 = await go([msg('d1', { senderId: 'pD1', text: '生影片 貓' })], { config: VG({ dailyLimitPerChat: 1 }), done: vgDone('d1'), waves: [{ live: [msg('d2', { senderId: 'pD2', text: '生影片 狗' })], done: vgDone('d2') }] });
  assert.equal(creates(r2).length, 1); assert.ok(hasLog(r2, 'video-gen-daily', 'd2')); assert.match(repliesTo(r2, 'd2')[0].text, /本群今天的生影片額度（1 支）用完了/);
  const r3 = await go([msg('t1', { senderId: 'pT1', text: '生影片 貓' })], { config: VG({ dailyLimitTotal: 1 }), done: vgDone('t1'), waves: [{ live: [msg('t2', { channelId: 'cL', senderId: 'pT2', text: '生影片 狗' })], done: vgDone('t2') }] });
  assert.equal(creates(r3).length, 1); assert.ok(hasLog(r3, 'video-gen-daily-total', 't2')); assert.match(repliesTo(r3, 't2')[0].text, /今天大家的生影片額度用完了/);
});
test('同時上限（預設 1）：抓參考圖、交件、輪詢整段都佔位——第二個人回「有人在生影片」、不交件、不扣額度；做完後佔位放掉，下一個照常', async () => {
  const r = await go([
    msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE', text: undefined }),
    msg('p1', { channelId: 'cL', senderId: 'pP1', text: '生影片 動起來', replyTo: 'img1' }),
    msg('p2', { channelId: 'cL', senderId: 'pP2', text: '生影片 海浪' }),
  ], { config: VG({ maxConcurrent: 1 }), media: { img1: photo() }, mediaDelayMs: 400, done: vgDone('p1', 'p2'), waves: [
    { live: [msg('p3', { channelId: 'cL', senderId: 'pP3', text: '生影片 山景' })], done: vgDone('p3') },
  ] });
  assert.ok(hasLog(r, 'video-gen-busy', 'p2'), '抓圖期間就佔位'); assert.match(repliesTo(r, 'p2')[0].text, /有人在生影片/);
  assert.equal(creates(r).length, 2); assert.deepEqual(creates(r).map((c) => c.mode), ['reference', 'text']);
  assert.equal(vCount(r, 'cL'), 2); assert.ok(hasLog(r, 'video-gen-done', 'p3'));
});
test('同時上限：輪詢中（還沒好）第二個指令也算忙；預設 1 時兩個同時文生影片只交件一次', async () => {
  const r = await go([msg('q1', { senderId: 'pQ1', text: '生影片 貓' }), msg('q2', { senderId: 'pQ2', text: '生影片 狗' }), msg('q3', { channelId: 'cL', senderId: 'pQ3', text: '生影片 鳥' })], { config: VG({ maxConcurrent: 1 }), done: vgDone('q1', 'q2', 'q3') });
  assert.equal(creates(r).length, 1); assert.equal(r.logs.filter((x) => x.action === 'video-gen-busy').length, 2);
  assert.equal(vTotal(r), 1);
});
test('逾時：一直沒做好 → 到總逾時就放棄，回「做太久了」、額度退回、未完成清單清空，主迴圈不卡（期間別的訊息照常處理）', async () => {
  const r = await go([msg('o1', { senderId: 'pO1', text: '生影片 慢慢來' })], { config: VG({ totalTimeoutSeconds: 5 }), videoMode: 'slow', done: (s) => hasLog(s, 'video-gen-task', 'o1'), waves: [
    { live: [msg('o2', { channelId: 'cBarrier', senderId: 'pO2', text: '分享今天午餐心得' })], done: (s) => hasLog(s, 'plain-share-skip', 'o2') && !hasLog(s, 'video-gen-timeout', 'o1') },
    { live: [], done: vgDone('o1') },
  ] });
  assert.ok(hasLog(r, 'video-gen-timeout', 'o1')); assert.match(repliesTo(r, 'o1').at(-1).text, /做太久了.*額度已退回/);
  assert.equal(vCount(r, 'cA'), 0); assert.equal(vTotal(r), 0); assert.deepEqual(r.pending, []);
  const t = r.logs.find((x) => x.action === 'video-gen-task'); const e = r.logs.find((x) => x.action === 'video-gen-timeout');
  assert.ok(pollsOf(r).length >= 2 && pollsOf(r).length <= 6, String(pollsOf(r).length)); assert.ok(t && e);
});
test('供應商拒絕／失敗：交件 400／403／500、輪詢 failed／404／沒網址／非 Agnes 網址 → 回「暫時做不出來，等一下再試」、額度退回、不冷卻；交件 429 等一下重試 1 次、還是 429 也回「暫時做不出來」；供應商內文與網址不外流', async () => {
  for (const mode of ['refuse400', 'refuse403', 'create500', 'createTimeout', 'noid', 'fail', 'poll404', 'nourl', 'badhost']) {
    const r = await go([msg('e1', { senderId: 'pE1', text: '生影片 貓咪跳舞' })], { config: VG(), videoMode: mode, done: vgDone('e1') });
    assert.ok(hasLog(r, 'video-gen-failed', 'e1'), mode);
    assert.match(repliesTo(r, 'e1').at(-1).text, /暫時做不出來，等一下再試/, mode);
    assert.equal(vCount(r, 'cA'), 0, mode); assert.equal(vTotal(r), 0, mode); assert.deepEqual(r.pending ?? [], [], mode);
    assert.ok(!r.sends.some((f) => /evil\.example|content_policy|Invalid reference/.test(f.text ?? '')), mode); vNoLeak(r);
    if (mode === 'badhost') assert.equal(r.logs.find((x) => x.action === 'video-gen-failed').host, 'evil.example.test');
  }
  const r = await go([msg('e2', { senderId: 'pE2', text: '生影片 貓咪跳舞' })], { config: VG(), videoMode: 'create429', done: vgDone('e2') });
  assert.match(repliesTo(r, 'e2').at(-1).text, /暫時做不出來，等一下再試/); assert.equal(vCount(r, 'cA'), 0);
  assert.equal(creates(r).length, 2, '429 重試 1 次'); assert.ok(hasLog(r, 'video-gen-create-retry', 'e2'));
});
test('輪詢遇 429：拉長間隔再試，最後照常回連結', async () => {
  const r = await go([msg('w1', { senderId: 'pW1', text: '生影片 雨天街景' })], { config: VG({ totalTimeoutSeconds: 30 }), videoMode: 'poll429', done: vgDone('w1'), untilMs: 30_000 });
  assert.ok(hasLog(r, 'video-gen-done', 'w1')); assert.equal(pollsOf(r).length, 3);
  assert.equal(r.logs.filter((x) => x.action === 'video-gen-resume').length, 0, '本次開機後才交件的任務不會被「重啟接續」重複輪詢'); assert.equal(repliesTo(r, 'w1').length, 2, '只回「收到」與結果各一次');
  const gaps = pollsOf(r).map((p, i, a) => (i ? p.at - a[i - 1].at : 0)).slice(1);
  assert.ok(gaps[0] >= 1800 && gaps[1] >= 3500, JSON.stringify({ gaps, polls: pollsOf(r), logs: vgLogs(r) }));
});
test('沒金鑰：回「暫時無法使用」、不交件、額度不扣；videoGen.enabled=false：「生影片」當一般訊息、沒有任何 video-gen 紀錄；生圖指令照舊走生圖', async () => {
  const r1 = await go([msg('n1', { senderId: 'pN1', text: '生影片 貓' })], { config: VG(), noKey: true, done: vgDone('n1') });
  assert.equal(creates(r1).length, 0); assert.match(repliesTo(r1, 'n1')[0].text, /暫時無法使用/); assert.equal(vCount(r1, 'cA'), 0);
  const r2 = await go([msg('n2', { senderId: 'pN2', text: '生影片 貓' }), msg('n3', { senderId: 'pN3', text: '/畫 一隻貓' })], { config: VG({ enabled: false }), done: (s) => s.logs.some((x) => x.messageId === 'n2') && s.logs.some((x) => x.messageId === 'n3' && /^image-gen-(sent-image|failed|sent-link)/.test(x.action)) });
  assert.equal(creates(r2).length, 0); assert.equal(vgLogs(r2).length, 0); assert.ok(!/生影片指令已啟用/.test(r2.output));
  assert.ok(hasLog(r2, 'image-gen-command', 'n3')); assert.equal(r2.i2i.length, 1);
  const r3 = await go([msg('n4', { senderId: 'pN4', text: '/畫 一隻貓' })], { config: VG(), done: (s) => s.logs.some((x) => x.messageId === 'n4' && /^image-gen-(sent-image|failed|sent-link)/.test(x.action)) });
  assert.equal(creates(r3).length, 0, '生圖不會變生影片'); assert.equal(vgLogs(r3).length, 0);
});
test('用法與長度：只打前綴回用法、太長回字數上限，不交件；自己帳號下的生影片指令也能用（沿用生圖 allowSelf）', async () => {
  const r = await go([msg('u1', { senderId: 'pU1', text: '生影片' }), msg('u2', { senderId: 'pU2', text: `生影片 ${'貓'.repeat(201)}` }), selfMsg('s1', '/影片 自己的影片', { channelId: 'cA' })], { config: VG(), done: vgDone('u1', 'u2', 's1') });
  assert.ok(hasLog(r, 'video-gen-usage', 'u1')); assert.ok(hasLog(r, 'video-gen-too-long', 'u2')); assert.match(repliesTo(r, 'u2')[0].text, /200 字以內/);
  assert.ok(hasLog(r, 'video-gen-self-command', 's1')); assert.ok(hasLog(r, 'video-gen-done', 's1')); assert.equal(creates(r).length, 1);
});
test('守衛重啟：未完成清單裡 1 小時內的任務接著輪詢、照常回在原指令下；超過 1 小時的不回覆只退額度；不在白名單群的也只退額度；壞資料略過', async () => {
  const now = Date.now();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
  const r = await go([], { config: VG({ totalTimeoutSeconds: 600 }), setupLogs: (logDir) => {
    writeFileSync(join(logDir, 'video-gen-pending.json'), JSON.stringify([
      { videoId: 'video_old1', chatId: 'cA', messageId: 'mOld1', senderId: 'pOld1', startedAt: now - 60_000 },
      { videoId: 'video_old2', chatId: 'cA', messageId: 'mOld2', senderId: 'pOld2', startedAt: now - 2 * 3600_000 },
      { videoId: 'video_old3', chatId: 'cZ', messageId: 'mOld3', startedAt: now - 60_000 },
      { videoId: '../etc', chatId: 'cA', messageId: 'mBad', startedAt: now },
      null,
    ]));
    writeFileSync(join(logDir, 'video-gen-state.json'), JSON.stringify({ chat: { date: today, counts: { cA: 2, cZ: 1 } }, total: { date: today, counts: { '*': 3 } } }));
  }, done: (s) => hasLog(s, 'video-gen-done', 'mOld1') });
  assert.ok(hasLog(r, 'video-gen-resume', 'mOld1')); assert.ok(pollsOf(r).every((p) => p.videoId === 'video_old1'));
  assert.equal(repliesTo(r, 'mOld1').length, 1); assert.match(repliesTo(r, 'mOld1')[0].text, /影片好了/);
  assert.equal(r.logs.find((x) => x.action === 'video-gen-abandoned' && x.messageId === 'mOld2').reason, 'too-old');
  assert.equal(r.logs.find((x) => x.action === 'video-gen-abandoned' && x.messageId === 'mOld3').reason, 'disabled');
  assert.equal(repliesTo(r, 'mOld2').length + repliesTo(r, 'mOld3').length + repliesTo(r, 'mBad').length, 0);
  assert.equal(vCount(r, 'cA'), 1, '過舊的退回一支、完成的那支保留'); assert.equal(vCount(r, 'cZ'), 0); assert.equal(vTotal(r), 1);
  assert.deepEqual(r.pending, []); assert.equal(creates(r).length, 0, '重啟不會重新交件');
});
test('守衛重啟：接續期間總逾時已過也至少再查一次；還沒好就回「做太久了」並退額度', async () => {
  const now = Date.now();
  const r = await go([], { config: VG({ totalTimeoutSeconds: 5 }), videoMode: 'slow', setupLogs: (logDir) => {
    writeFileSync(join(logDir, 'video-gen-pending.json'), JSON.stringify([{ videoId: 'video_late', chatId: 'cL', messageId: 'mLate', startedAt: now - 600_000 }]));
  }, done: (s) => hasLog(s, 'video-gen-timeout', 'mLate') });
  assert.ok(pollsOf(r).length >= 1); assert.match(repliesTo(r, 'mLate')[0].text, /做太久了/); assert.deepEqual(r.pending, []);
});
test('交件後、做好前：未完成清單有這筆（守衛此時重啟可接續），做完就移除；清單只存 video_id／群／訊息 id／時間，沒有金鑰、描述或網址', async () => {
  let seen;
  const r = await go([msg('pp1', { senderId: 'pPP1', text: '生影片 星空' })], { config: VG(), done: (s) => { if (!seen && Array.isArray(s.pending) && s.pending.length) seen = s.pending; return vgDone('pp1')(s); } });
  assert.ok(seen, '輪詢期間要寫進未完成清單');
  assert.deepEqual(Object.keys(seen[0]).sort(), ['chatId', 'messageId', 'senderId', 'startedAt', 'videoId']);
  assert.ok(!JSON.stringify(seen).includes(TEST_KEY) && !JSON.stringify(seen).includes('星空'));
  assert.deepEqual(r.pending, []);
});

// ── 直接傳影片（LINE 服務升級後）與退回連結 ──
test('LINE 收影片時：下載 Agnes mp4 → bot 上傳（video/mp4、Bearer、無 Origin）→ 用 mediaId 傳影片，不再貼連結；只學習群也送得出去（標記不外送）', async () => {
  const r = await go([msg('n1', { channelId: 'cL', senderId: 'pN1', text: '生影片 煙火' })], { config: VG(), uploadMode: 'ok', done: vgDone('n1') });
  assert.equal(r.uploads.length, 1); assert.deepEqual({ ct: r.uploads[0].contentType, auth: r.uploads[0].auth, origin: r.uploads[0].origin }, { ct: 'video/mp4', auth: 'Bearer test', origin: null });
  const media = r.sends.filter((f) => typeof f.mediaId === 'string');
  assert.equal(media.length, 1); assert.equal(media[0].chatId, 'cL'); assert.equal(media[0].imageGen, undefined);
  assert.equal(repliesTo(r, 'n1').length, 1, '只有「收到」，沒有連結文字'); assert.ok(!r.sends.some((f) => /platform-outputs/.test(f.text ?? '')));
  assert.ok(hasLog(r, 'video-gen-sent-video', 'n1')); assert.equal(r.logs.find((x) => x.action === 'video-gen-done').delivered, 'video');
  assert.deepEqual(r.video.filter((x) => x.kind === 'download').map((x) => x.host), ['platform-outputs.agnes-ai.space']); vNoLeak(r);
});
test('現行 LINE（bot 上傳不收影片、回 400）：第一支退回連結，並記住這條連線不收影片——第二支不再下載／上傳，直接回連結', async () => {
  const r = await go([msg('o1', { senderId: 'pO1', text: '生影片 貓' })], { config: VG(), done: vgDone('o1'), waves: [{ live: [msg('o2', { senderId: 'pO2', text: '生影片 狗' })], done: vgDone('o2') }] });
  assert.equal(r.uploads.length, 1); assert.equal(r.video.filter((x) => x.kind === 'download').length, 1);
  assert.equal(r.logs.find((x) => x.action === 'video-gen-link-only' && x.messageId === 'o2').reason, 'line-no-video');
  for (const id of ['o1', 'o2']) assert.match(repliesTo(r, id).at(-1).text, /影片好了[\s\S]*platform-outputs\.agnes-ai\.space\/fake\//);
});
test('成品下載失敗（太大／不是影片／音訊 MP4／404）或 sendVideo=false：不上傳、退回連結；額度照扣（影片有做出來）', async () => {
  for (const [videoDl, video] of [['big', { maxVideoBytes: 1_000_000 }], ['notmp4', {}], ['m4a', {}], ['http404', {}], ['ok', { sendVideo: false }]]) {
    const r = await go([msg('k1', { senderId: 'pK1', text: '生影片 海' })], { config: VG(video), uploadMode: 'ok', videoDl, done: vgDone('k1') });
    assert.equal(r.uploads.length, 0, videoDl); assert.ok(!r.sends.some((f) => f.mediaId), videoDl);
    assert.match(repliesTo(r, 'k1').at(-1).text, /影片好了/, videoDl); assert.equal(vCount(r, 'cA'), 1, videoDl);
    assert.ok(hasLog(r, video.sendVideo === false ? 'video-gen-link-only' : 'video-gen-video-fallback', 'k1'), videoDl);
  }
});

// ── C. 12/2 20:37 失敗處理（維護者「怎麼製作影片都失敗」）：失敗不冷卻不扣次數、交件 429／5xx 重試 1 次、錯誤碼寫記錄、額度用完另回一句 ──
test('交件 503 一次 → 等一下（測試設 0.2～0.4 秒）重試成功 → 照常回連結；只扣一支；記錄 video-gen-create-retry（狀態、等待毫秒、錯誤碼）', async () => {
  const r = await go([msg('rt1', { senderId: 'pRT1', text: '生影片 貓咪跳舞' })], { config: VG({ cooldownSeconds: 180 }), videoMode: 'create503once', done: vgDone('rt1') });
  assert.ok(hasLog(r, 'video-gen-done', 'rt1'), JSON.stringify(vgLogs(r)));
  assert.equal(creates(r).length, 2); assert.equal(vCount(r, 'cA'), 1); assert.equal(vTotal(r), 1);
  const retry = r.logs.find((x) => x.action === 'video-gen-create-retry');
  assert.equal(retry.status, 503); assert.ok(retry.waitMs >= 200 && retry.waitMs <= 400); assert.equal(retry.errorCode, 'service_unavailable');
  const order = vgLogs(r, 'rt1').map((x) => x.action);
  assert.ok(order.indexOf('video-gen-create-retry') < order.indexOf('video-gen-done'), order.join(','));
  vNoLeak(r);
});
test('失敗不套冷卻、不扣次數：交件一直 503（重試後仍失敗）／輪詢 failed，同一人馬上再下指令照樣交件，沒有冷卻提示；群與總數都是 0', async () => {
  for (const mode of ['create503always', 'fail', 'nourl']) {
    const r = await go([msg('fc1', { senderId: 'pFC', text: '生影片 貓' })], { config: VG({ cooldownSeconds: 180 }), videoMode: mode, done: vgDone('fc1'), waves: [{ live: [msg('fc2', { senderId: 'pFC', text: '生影片 狗' })], done: vgDone('fc2') }] });
    assert.ok(hasLog(r, 'video-gen-failed', 'fc1'), mode); assert.ok(hasLog(r, 'video-gen-failed', 'fc2'), mode);
    assert.ok(!hasLog(r, 'video-gen-cooldown'), `${mode} 不該冷卻`);
    assert.equal(creates(r).length, mode === 'create503always' ? 4 : 2, mode);
    assert.equal(vCount(r, 'cA'), 0, mode); assert.equal(vTotal(r), 0, mode);
    assert.match(repliesTo(r, 'fc2').at(-1).text, /暫時做不出來，等一下再試/, mode);
    vNoLeak(r);
  }
});
test('成功之後照樣冷卻（只有失敗才撤回）', async () => {
  const r = await go([msg('sc1', { senderId: 'pSC', text: '生影片 貓' })], { config: VG({ cooldownSeconds: 180 }), done: vgDone('sc1'), waves: [{ live: [msg('sc2', { senderId: 'pSC', text: '生影片 狗' })], done: vgDone('sc2') }] });
  assert.ok(hasLog(r, 'video-gen-done', 'sc1')); assert.ok(hasLog(r, 'video-gen-cooldown', 'sc2')); assert.equal(creates(r).length, 1); assert.equal(vCount(r, 'cA'), 1);
});
test('額度／方案限制：交件 402 點數不足（不重試）、503 內文 quota（重試後仍是）→ 群裡回「今天生影片額度用完了，明天再試」；記錄帶 errorCode／quota', async () => {
  for (const [mode, n] of [['create402', 1], ['create503quota', 2]]) {
    const r = await go([msg('q1', { senderId: 'pQ1', text: '生影片 貓' })], { config: VG(), videoMode: mode, done: vgDone('q1') });
    assert.match(repliesTo(r, 'q1').at(-1).text, /今天生影片額度用完了，明天再試/, mode);
    const f = r.logs.find((x) => x.action === 'video-gen-failed');
    assert.equal(f.quota, true, mode); assert.equal(f.stage, 'create'); assert.equal(creates(r).length, n, mode);
    if (mode === 'create503quota') { assert.equal(f.errorCode, 'quota_exceeded'); assert.match(f.errorMessage, /quota exhausted/); assert.equal(f.retried, true); assert.equal(f.firstStatus, 503); }
    else assert.equal(f.errorMessage, 'Insufficient credits');
    assert.equal(vCount(r, 'cA'), 0, mode); vNoLeak(r);
  }
});
test('錯誤內文夾金鑰／Bearer／sk-／ID／網址：記錄裡都清掉、最多 300 字；群裡只回白話', async () => {
  const r = await go([msg('lk1', { senderId: 'pLK', text: '生影片 貓' })], { config: VG(), videoMode: 'create503leak', done: vgDone('lk1') });
  const f = r.logs.find((x) => x.action === 'video-gen-failed');
  assert.equal(f.errorCode, 'internal'); assert.ok(f.errorMessage && [...f.errorMessage].length <= 300, f.errorMessage);
  for (const bad of ['sk-live', 'task_abc', 'video_zz9', 'evil.example']) assert.ok(!JSON.stringify(r.logs).includes(bad), bad);
  assert.match(repliesTo(r, 'lk1').at(-1).text, /暫時做不出來，等一下再試/); vNoLeak(r);
});

// ── D. 12/2 22:06 交件排隊自動重試（維護者「請自動重試」；整天 503「video queue is full, please retry later」）──
// 排隊參數縮短：快速重試 0.2～0.4 秒、排隊每 0.4 秒、最多 0.1 分鐘（6 秒）；正式預設 15～30 秒、120 秒、30 分鐘另有假時鐘單元測試。
const QV = (video = {}) => VG({ queueRetryIntervalSeconds: 0.4, queueMaxMinutes: 0.1, ...video });
test('排隊滿 6 次後排到：回「影片排隊中…」一次 → 背景重試 → 排到後照常輪詢貼片（不再回「收到」）；只扣一支；排隊期間別人／同一人再下指令回「前一支還在排隊，等一下」（每人一次）、不交件', async () => {
  const r = await go([msg('q1', { senderId: 'pQ1', text: '生影片 貓咪排隊' })], { config: QV({ cooldownSeconds: 180 }), videoMode: 'queueFull', queueFails: 6, untilMs: 30_000,
    done: (s) => hasLog(s, 'video-gen-queued', 'q1'),
    waves: [{ live: [msg('q2', { senderId: 'pQ2', text: '生影片 狗' }), msg('q3', { senderId: 'pQ1', text: '生影片 鳥' }), msg('q4', { senderId: 'pQ2', text: '生影片 魚' })], done: (s) => vgFinished(s, 'q1') && ['q2', 'q3', 'q4'].every((id) => vgFinished(s, id)) }] });
  assert.ok(hasLog(r, 'video-gen-done', 'q1'), JSON.stringify(vgLogs(r)));
  const texts = repliesTo(r, 'q1').map((f) => f.text);
  assert.equal(texts.filter((t) => /影片排隊中，會自動重試，做好會貼上來/.test(t)).length, 1, texts.join(' | '));
  assert.ok(!texts.some((t) => /收到，影片開始做了/.test(t)), '排過隊不再回「收到」');
  assert.ok(/影片好了|platform-outputs/.test(texts.at(-1)) || r.logs.some((x) => x.action === 'video-gen-sent-video' && x.messageId === 'q1'), texts.join(' | '));
  assert.equal(creates(r).length, 7, '6 次排隊滿＋1 次成功；拿到 video_id 後沒有再交件');
  assert.equal(r.logs.filter((x) => x.action === 'video-gen-create-retry').length, 1, '快速重試 1 次（沿用 20:37）');
  assert.equal(r.logs.filter((x) => x.action === 'video-gen-queue-retry').length, 5);
  const q = r.logs.find((x) => x.action === 'video-gen-queued'); assert.equal(q.status, 503); assert.equal(q.errorCode, 'queue_full');
  const order = vgLogs(r, 'q1').map((x) => x.action); assert.ok(order.indexOf('video-gen-queued') < order.indexOf('video-gen-task'), order.join(','));
  assert.equal(r.logs.find((x) => x.action === 'video-gen-task').queued, true);
  for (const id of ['q2', 'q3']) { assert.ok(hasLog(r, 'video-gen-queue-busy', id), id); assert.match(repliesTo(r, id)[0].text, /前一支還在排隊，等一下/); }
  assert.equal(repliesTo(r, 'q4').length, 0, '同一人第二次不再回'); assert.ok(!hasLog(r, 'video-gen-cooldown'), '排隊中不是回冷卻');
  assert.equal(vCount(r, 'cA'), 1); assert.equal(vTotal(r), 1); assert.deepEqual(r.pending ?? [], []);
  vNoLeak(r);
});
test('30 分鐘（測試 6 秒）都沒排到：回「今天 Agnes 排隊太擠，生影片做不出來，等一下再試」；不扣次數、不冷卻（同一人馬上再下指令照樣交件）；排隊結束後名額放掉', async () => {
  const r = await go([msg('g1', { senderId: 'pG1', text: '生影片 貓' })], { config: QV({ cooldownSeconds: 180, queueMaxMinutes: 0.03 }), videoMode: 'queueFullAlways', untilMs: 30_000, done: vgDone('g1'),
    waves: [{ live: [msg('g2', { senderId: 'pG1', text: '生影片 狗' })], done: (s) => hasLog(s, 'video-gen-queued', 'g2') }] });
  const texts = repliesTo(r, 'g1').map((f) => f.text);
  assert.match(texts[0], /影片排隊中/); assert.match(texts.at(-1), /今天 Agnes 排隊太擠，生影片做不出來，等一下再試/); assert.equal(texts.length, 2);
  const f = r.logs.find((x) => x.action === 'video-gen-failed' && x.messageId === 'g1');
  assert.equal(f.code, 'QUEUE_GAVE_UP'); assert.equal(f.queued, true); assert.ok(f.attempts >= 3, String(f.attempts)); assert.ok(f.waitedSeconds <= 2, String(f.waitedSeconds));
  assert.ok(!hasLog(r, 'video-gen-cooldown', 'g2')); assert.ok(!hasLog(r, 'video-gen-queue-busy', 'g2'), '第一支放棄後佇列已清');
  assert.equal(vCount(r, 'cA'), 0); assert.equal(vTotal(r), 0);
  vNoLeak(r);
});
test('排隊中守衛停掉（＝重啟）：沒有任何東西持久化——次數 0、未完成清單空（排隊直接放棄）', async () => {
  const r = await go([msg('s1', { senderId: 'pS1', text: '生影片 貓' })], { config: QV({ queueMaxMinutes: 1 }), videoMode: 'queueFullAlways', done: (s) => hasLog(s, 'video-gen-queued', 's1') && s.logs.some((x) => x.action === 'video-gen-queue-retry') });
  assert.ok(!hasLog(r, 'video-gen-done', 's1') && !hasLog(r, 'video-gen-failed', 's1'));
  assert.equal(vCount(r, 'cA'), 0); assert.equal(vTotal(r), 0); assert.deepEqual(r.pending ?? [], []);
});
test('額度用完（503 內文 quota）維持現狀：快速重試 1 次後回「今天生影片額度用完了」，不排隊；排隊中變成 400 → 立刻停、回「暫時做不出來」', async () => {
  const r = await go([msg('a1', { senderId: 'pA1', text: '生影片 貓' })], { config: QV(), videoMode: 'create503quota', done: vgDone('a1') });
  assert.equal(creates(r).length, 2); assert.ok(!hasLog(r, 'video-gen-queued')); assert.match(repliesTo(r, 'a1').at(-1).text, /今天生影片額度用完了/); assert.equal(repliesTo(r, 'a1').length, 1);
  const r2 = await go([msg('b1', { senderId: 'pB1', text: '生影片 貓' })], { config: QV(), videoMode: 'queueThen400', untilMs: 30_000, done: vgDone('b1') });
  assert.equal(creates(r2).length, 4); assert.ok(hasLog(r2, 'video-gen-queued', 'b1'));
  assert.match(repliesTo(r2, 'b1').at(-1).text, /暫時做不出來，等一下再試/); assert.equal(vCount(r2, 'cA'), 0);
  vNoLeak(r); vNoLeak(r2);
});
test('正式預設（不設排隊參數）：第一次 503 排隊滿 → 只做快速重試，不會在 1 秒內放棄；設定讀回 120 秒／30 分鐘', async () => {
  const r = await go([msg('d1', { senderId: 'pD1', text: '生影片 貓' })], { config: VG({ queueRetryIntervalSeconds: undefined, queueMaxMinutes: undefined }), videoMode: 'queueFull', queueFails: 1, done: vgDone('d1') });
  assert.ok(hasLog(r, 'video-gen-done', 'd1')); assert.equal(creates(r).length, 2); assert.ok(!hasLog(r, 'video-gen-queued'));
});

// ── 12/2 維護者 22:41 生影片觸發詞變體（開頭／@ 守衛／句中不觸發；長詞不吃「片」）──
// 全變體的解析與互斥由 test/guard-trigger-variants-20261202.test.mjs 覆蓋；這裡抽樣走守衛流程。
// 同時上限最多 5，一次只送 5 支，避免後面被判 busy。
test('生影片變體抽樣：長詞（生影片／產影片）提示詞不含「片」；短詞與 /影片、全形斜線、@ 守衛都能交件；句中不觸發；產圖走生圖不走生影片', async () => {
  const label = '@假機器人';
  const live = [
    msg('vv0', { senderId: 'pVv0', text: '/影片 片頭海浪0' }),
    msg('vv1', { senderId: 'pVv1', text: '生影片 片頭海浪1' }),
    msg('vv2', { senderId: 'pVv2', text: '生影 片頭海浪2' }),
    msg('vv3', { senderId: 'pVv3', text: '／產影片 片頭海浪3' }),
    msg('va0', { senderId: 'pVa0', text: `${label} 製影片 片提海浪0`, mentions: [{ start: 0, end: label.length, userId: 'uMe' }] }),
    msg('vm1', { senderId: 'pVm1', text: '有人會用製影片 做海浪嗎' }),
    msg('vm2', { senderId: 'pVm2', text: '討論一下產影片 和 生影 哪個好' }),
    msg('vm3', { senderId: 'pVm3', text: '看完再 /影片 夕陽' }),
    msg('vi1', { senderId: 'pVi1', text: '產圖 一隻貓' }),
  ];
  const ids = ['vv0', 'vv1', 'vv2', 'vv3', 'va0'];
  const r = await go(live, {
    config: VG({ maxConcurrent: 5, dailyLimitPerChat: 0, dailyLimitTotal: 30, cooldownSeconds: 0 }, { cooldownSeconds: 0, maxConcurrent: 20, dailyLimitPerChat: 0 }),
    done: (s) => vgDone(...ids)(s) && (s.logs.some((x) => x.messageId === 'vi1' && /^image-gen-/.test(x.action)) || s.sends.some((f) => f.replyTo === 'vi1')),
    untilMs: 30_000,
  });
  assert.deepEqual(creates(r).map((c) => c.prompt).sort(), ['片提海浪0', '片頭海浪0', '片頭海浪1', '片頭海浪2', '片頭海浪3'].sort());
  assert.equal(creates(r).length, 5);
  for (const id of ids) {
    assert.ok(hasLog(r, 'video-gen-done', id) || hasLog(r, 'video-gen-command', id), id);
    assert.equal(vgLogs(r, id).filter((x) => x.action === 'video-gen-ref-failed' || x.action === 'video-gen-busy').length, 0, id);
  }
  for (const id of ['vm1', 'vm2', 'vm3']) {
    assert.equal(vgLogs(r, id).length, 0, `句中不該生影片 ${id}`);
    assert.equal(repliesTo(r, id).length, 0, id);
  }
  assert.equal(creates(r).filter((c) => c.prompt === '一隻貓').length, 0, '產圖不該走生影片');
  assert.ok(hasLog(r, 'image-gen-command', 'vi1') || r.agnes.length, '產圖應走生圖');
});

// ── 12/4 整支自動重做＋等候隊（維護者「優化影片製作功能 要求製片失敗自動重試 不要讓使用者重複輸入指令」）──
const AR = (video = {}) => VG({ retryAttempts: 3, retryDelaySeconds: 0.2, maxQueued: 10, ...video });
const replyTexts = (r, id) => repliesTo(r, id).map((f) => f.text ?? '');

test('12/4 設定（12/10 改：預設每 5 分鐘重做到產出、最多 24 小時）：retryAttempts 3、隔 300 秒、最多 1440 分鐘、等候隊 10 支；可調；超出範圍用預設；retryAttempts=1＋retryUntilDone:false／maxQueued=0 回到舊行為', () => {
  const ig = imageGenConfig({ enabled: true, chats: ['cA'] });
  const d = videoGenConfig({}, ig);
  assert.deepEqual([d.retryAttempts, d.retryDelaySeconds, d.jobMaxMinutes, d.maxQueued, d.retryUntilDone], [3, 300, 1440, 10, true]);
  const c = videoGenConfig({ retryAttempts: 1, retryDelaySeconds: 0.5, jobMaxMinutes: 30, maxQueued: 0 }, ig);
  assert.deepEqual([c.retryAttempts, c.retryDelaySeconds, c.jobMaxMinutes, c.maxQueued], [1, 0.5, 30, 0]);
  const bad = videoGenConfig({ retryAttempts: 99, retryDelaySeconds: -1, jobMaxMinutes: 0, maxQueued: 999 }, ig);
  assert.deepEqual([bad.retryAttempts, bad.retryDelaySeconds, bad.jobMaxMinutes, bad.maxQueued], [3, 300, 1440, 10]);
});

test('12/4 videoJobRetryable：暫時性（排隊放棄、5xx、429、408、網路、逾時、供應商 failed、沒網址）重做；額度、其他 4xx、內容審核、非 Agnes 網址、沒金鑰、停止不重做', () => {
  for (const r of [{ ok: false, code: 'QUEUE_GAVE_UP', status: 503 }, { ok: false, code: 'HTTP', status: 500 }, { ok: false, code: 'HTTP', status: 503 }, { ok: false, code: 'RATE_LIMITED', status: 429 },
    { ok: false, code: 'HTTP', status: 408 }, { ok: false, code: 'NETWORK' }, { ok: false, code: 'TIMEOUT' }, { ok: false, code: 'FAILED', errorMessage: 'render node crashed' }, { ok: false, code: 'NO_URL' }]) {
    assert.equal(videoJobRetryable(r), true, JSON.stringify(r));
  }
  for (const r of [undefined, { ok: true }, { ok: false, code: 'HTTP', status: 402 }, { ok: false, code: 'HTTP', status: 503, errorMessage: 'Daily free quota exhausted for this plan' },
    { ok: false, code: 'HTTP', status: 400 }, { ok: false, code: 'HTTP', status: 403 }, { ok: false, code: 'HTTP', status: 404 }, { ok: false, code: 'FAILED', errorMessage: 'content policy violation' },
    { ok: false, code: 'FAILED', errorCode: 'moderation_blocked' }, { ok: false, code: 'HOST_NOT_ALLOWED' }, { ok: false, code: 'NO_KEY' }, { ok: false, code: 'STOPPED' }]) {
    assert.equal(videoJobRetryable(r), false, JSON.stringify(r));
  }
});

test('12/4 做到一半供應商回 failed → 自動重做一次就好：只回一次「會自動重做」、最後貼影片；使用者不用再打；只扣一支', async () => {
  const r = await go([msg('ar1', { senderId: 'pAR1', text: '生影片 貓咪跳舞' })], { config: AR(), videoMode: 'failOnce', done: vgDone('ar1') });
  assert.ok(hasLog(r, 'video-gen-done', 'ar1'), JSON.stringify(vgLogs(r)));
  assert.equal(creates(r).length, 2);
  const retry = r.logs.filter((x) => x.action === 'video-gen-job-retry' && x.messageId === 'ar1');
  assert.equal(retry.length, 1); assert.equal(retry[0].stage, 'poll'); assert.equal(retry[0].code, 'FAILED');
  const texts = replyTexts(r, 'ar1');
  assert.equal(texts.filter((t) => t.includes('會自動重做')).length, 1, texts.join(' | '));
  assert.ok(!texts.some((t) => t.includes('等一下再試')), texts.join(' | '));
  assert.equal(vCount(r, 'cA'), 1); assert.equal(vTotal(r), 1);
  assert.equal(r.jobs, undefined, '做完 video-gen-jobs.json 要清掉');
  vNoLeak(r);
});

test('12/4 交件失敗（500，快速重試也失敗）→ 整支自動重做，第 2 次交件成功照常貼影片', async () => {
  const r = await go([msg('ar2', { senderId: 'pAR2', text: '生影片 海邊日落' })], { config: AR(), videoMode: 'create500twice', done: vgDone('ar2') });
  assert.ok(hasLog(r, 'video-gen-done', 'ar2'), JSON.stringify(vgLogs(r)));
  assert.equal(creates(r).length, 3);
  const retry = r.logs.filter((x) => x.action === 'video-gen-job-retry' && x.messageId === 'ar2');
  assert.equal(retry.length, 1); assert.equal(retry[0].stage, 'create'); assert.equal(retry[0].status, 500);
  assert.equal(vCount(r, 'cA'), 1);
});

test('12/4 一直失敗（交件一直 503）→ 重做到上限 3 次就停：只回一次「會自動重做」＋一次「自動重做了 3 次還是做不出來」；不扣次數、不冷卻', async () => {
  const r = await go([msg('ar3', { senderId: 'pAR3', text: '生影片 森林小鹿' })], { config: AR({ cooldownSeconds: 180 }), videoMode: 'create503always', done: vgDone('ar3') });
  const fail = r.logs.find((x) => x.action === 'video-gen-failed' && x.messageId === 'ar3');
  assert.ok(fail, JSON.stringify(vgLogs(r))); assert.equal(fail.jobAttempts, 3);
  assert.equal(creates(r).length, 6, '每次＝交件＋快速重試 1 次');
  const texts = replyTexts(r, 'ar3');
  assert.equal(texts.filter((t) => t.includes('會自動重做')).length, 1, texts.join(' | '));
  assert.equal(texts.filter((t) => t.includes('自動重做了 3 次')).length, 1, texts.join(' | '));
  assert.equal(vCount(r, 'cA'), 0); assert.equal(vTotal(r), 0);
});

test('12/4 供應商明確拒絕（400 內容政策）→ 不重做，照原本回一次「暫時做不出來」', async () => {
  const r = await go([msg('ar4', { senderId: 'pAR4', text: '生影片 城市夜景' })], { config: AR(), videoMode: 'refuse400', done: vgDone('ar4') });
  assert.ok(hasLog(r, 'video-gen-failed', 'ar4'));
  assert.ok(!hasLog(r, 'video-gen-job-retry', 'ar4'));
  assert.equal(creates(r).length, 1);
  const texts = replyTexts(r, 'ar4');
  assert.ok(texts.some((t) => t.includes('暫時做不出來')), texts.join(' | '));
  assert.ok(!texts.some((t) => t.includes('會自動重做')), texts.join(' | '));
});

test('12/4 正在做的時候別人也下指令 → 排進等候隊、回一次「排好隊」，前一支做完自動開始，兩支都貼出來；先來先做', async () => {
  const r = await go([msg('aq1', { senderId: 'pAQ1', text: '生影片 貓咪跳舞' }), msg('aq2', { senderId: 'pAQ2', text: '生影片 小狗游泳' })], { config: AR(), done: vgDone('aq1', 'aq2') });
  assert.ok(hasLog(r, 'video-gen-done', 'aq1') && hasLog(r, 'video-gen-done', 'aq2'), JSON.stringify(vgLogs(r)));
  assert.equal(r.logs.find((x) => x.action === 'video-gen-waiting' && x.messageId === 'aq2')?.ahead, 1);
  assert.ok(replyTexts(r, 'aq2').some((t) => t.includes('排好隊')));
  assert.ok(!r.logs.some((x) => x.action === 'video-gen-busy'));
  assert.equal(creates(r).length, 2);
  const order = r.logs.filter((x) => /^video-gen-(task|done)$/.test(x.action)).map((x) => `${x.action}:${x.messageId}`);
  assert.deepEqual(order, ['video-gen-task:aq1', 'video-gen-done:aq1', 'video-gen-task:aq2', 'video-gen-done:aq2']);
  assert.equal(vCount(r, 'cA'), 2);
});

test('12/4 同一個人連打：第一支在做、第二支排隊，第三支回「你前一支影片還在排隊」；等候隊滿（maxQueued=1）別人回「排隊的影片太多」', async () => {
  const r = await go([msg('as1', { senderId: 'pAS', text: '生影片 一號' }), msg('as2', { senderId: 'pAS', text: '生影片 二號' }), msg('as3', { senderId: 'pAS', text: '生影片 三號' }), msg('as4', { senderId: 'pAS4', text: '生影片 四號' })],
    { config: AR({ maxQueued: 1 }), done: (s) => hasLog(s, 'video-gen-done', 'as1') && hasLog(s, 'video-gen-done', 'as2') && hasLog(s, 'video-gen-already-waiting', 'as3') && hasLog(s, 'video-gen-queue-full', 'as4') });
  assert.ok(replyTexts(r, 'as3').some((t) => t.includes('前一支影片還在排隊')));
  assert.ok(replyTexts(r, 'as4').some((t) => t.includes('排隊的影片太多')));
  assert.equal(creates(r).length, 2);
});

test('12/4 守衛重啟：排隊中、還沒交件的指令（video-gen-jobs.json）重啟後自動接著做、貼在原指令下；超過 jobMaxMinutes 的放棄不回覆；做完檔案清掉', async () => {
  const now = Date.now();
  // 12/10 起 jobMaxMinutes 預設 1440；這裡驗 12/4「超過上限放棄」，固定 120 分鐘。
  const r = await go([], { config: AR({ jobMaxMinutes: 120 }), setupLogs: (logDir) => writeFileSync(join(logDir, 'video-gen-jobs.json'), JSON.stringify([
    { chatId: 'cA', messageId: 'mJob1', senderId: 'pJob1', senderName: '一般成員', text: '生影片 柴犬奔跑', mentions: [], prefix: '生影片', prompt: '柴犬奔跑', acceptedAt: now - 60_000, attempts: 1, said: true },
    { chatId: 'cA', messageId: 'mJobOld', senderId: 'pJob2', senderName: '一般成員', text: '生影片 太舊了', mentions: [], prefix: '生影片', prompt: '太舊了', acceptedAt: now - 5 * 3600_000, attempts: 0 },
    { chatId: 'cA', messageId: 'mBadJob' },
  ])), done: (s) => hasLog(s, 'video-gen-done', 'mJob1') && hasLog(s, 'video-gen-abandoned', 'mJobOld') });
  assert.ok(hasLog(r, 'video-gen-job-resume', 'mJob1'));
  assert.equal(creates(r).length, 1);
  assert.equal(creates(r)[0].prompt.includes('柴犬奔跑'), true);
  assert.equal(repliesTo(r, 'mJobOld').length, 0);
  assert.ok(!hasLog(r, 'video-gen-job-resume', 'mBadJob'));
  assert.equal(r.jobs, undefined);
});

// ── 12/10 重做到產出（維護者「生影每五分鐘重試相同提示詞直到產出，依率先發出排隊」）──
test('12/10 重做到產出：retryAttempts 只有 1 也不放棄，用同一個描述一直重做到做出來；只回一次「會自動重做」、不回失敗', async () => {
  const r = await go([msg('ud1', { senderId: 'pUD1', text: '生影片 柴犬衝浪' })], { config: AR({ retryUntilDone: true, retryAttempts: 1, retryDelaySeconds: 0.2 }), videoMode: 'queueFull', queueFails: 7, untilMs: 30_000, done: vgDone('ud1') });
  assert.ok(hasLog(r, 'video-gen-done', 'ud1'), JSON.stringify(vgLogs(r)));
  assert.equal(creates(r).length, 8, '前 7 次交件排隊滿、第 8 次成功（每次重做＝交件＋快速重試）');
  assert.ok(creates(r).every((c) => String(c.prompt).includes('柴犬衝浪')), '每次都用同一個描述');
  assert.equal(r.logs.filter((x) => x.action === 'video-gen-job-retry' && x.messageId === 'ud1').length, 3, '做到第 4 次才成功（舊設定第 1 次就放棄）');
  const texts = replyTexts(r, 'ud1');
  assert.equal(texts.filter((t) => t.includes('會自動重做')).length, 1, texts.join(' | '));
  assert.ok(!texts.some((t) => /做不出來|等一下再試/.test(t)), texts.join(' | '));
  vNoLeak(r);
});
