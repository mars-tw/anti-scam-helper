// 12/2 20:08 @ 頭貼即時查（生影片）；harness 複製自 guard-video-gen-20261202（多一個假 /api/member/picture）。原註：12/2 生影片（維護者 12/2 18:15「agnes 有免費生影片 幫我改上去小幫手讓他可以產片」）：做法沿用生圖。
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
import { VIDEO_GEN_DEFAULTS, VIDEO_GEN_MODEL, VIDEO_GEN_REPLY, VIDEO_GEN_SIZE, allowedVideoUrl, createVideoTask, pollVideoTask, sniffVideoMp4, videoGenConfig, videoPrompt } from '../guard/video-gen.mjs';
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
  const pictureCalls = [];
  let uploadSeq = 0;
  const uploadServer = createServer((req, res) => {
    active++; touch();
    const end = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); active--; touch(); };
    if (req.method === 'POST' && req.url === '/api/member/picture') {
      // 12/2 20:08 @ 頭貼即時查：假 LINE 端點。opts.memberPicture(body, n) 回 { status, json, delayMs }；未給＝舊版 LINE（405）。
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* 壞 body */ }
        pictureCalls.push({ origin: req.headers.origin ?? null, auth: req.headers.authorization ?? '', contentType: req.headers['content-type'], keys: Object.keys(body).sort(), chatId: body.chatId, memberId: body.memberId, at: Date.now() });
        const answer = opts.memberPicture ? opts.memberPicture(body, pictureCalls.length) : { status: 405, json: { code: 'METHOD_NOT_ALLOWED' } };
        const reply = () => { if (!res.writableEnded && !res.destroyed) end(answer.status, answer.json ?? {}); else { active--; touch(); } };
        if (answer.delayMs) { const timer = setTimeout(() => { timers.delete(timer); reply(); }, answer.delayMs); timers.add(timer); } else reply();
      });
      return;
    }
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
  const snapshot = () => ({ pictureCalls, video: readJsonl(videoLog), vstate: readVState(), pending: (() => { try { return JSON.parse(readFileSync(join(logDir, 'video-gen-pending.json'), 'utf8')); } catch { return undefined; } })(), i2i: existsSync(i2iLog) ? readFileSync(i2iLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], frames, logs: logsAt(logDir), uploads, agnes: existsSync(agnesLog) ? readFileSync(agnesLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], state: readState(), deletes: frames.filter((f) => f.type === 'message:delete'), removes: frames.filter((f) => f.type === 'member:remove'), sends: frames.filter((f) => f.type === 'message:send') });
  const until = async (predicate, label = 'guard 完成') => {
    const deadline = Date.now() + (opts.untilMs ?? 20_000);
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
    opts.setupLogs?.(logDir);
    // 反詐 11/14：刪除節流（預設 3 秒）只在 guard-delete-pace-1114 測；既有 e2e 時序不受影響。
    config.deletePace ??= { minGapMs: 0 };
    if (opts.uploadMode !== 'off') {
      await new Promise((done) => uploadServer.listen(0, '127.0.0.1', done));
      config.imageGen = { ...(config.imageGen ?? {}), lineUploadUrl: `http://127.0.0.1:${uploadServer.address().port}/api/media/upload` };
    }
    const cfgText = JSON.stringify(config); const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, cfgText);
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...cleanEnv(), LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats'), AGNES_MOCK: opts.agnesMode ?? 'ok', AGNES_IMAGE_MOCK: opts.imageMode ?? 'ok', AVATAR_MOCK: opts.avatarMode ?? 'ok', AGNES_MOCK_LOG: agnesLog, AGNES_I2I_LOG: i2iLog, AGNES_VIDEO_LOG: videoLog, AGNES_VIDEO_MOCK: opts.videoMode ?? 'ok', AGNES_VIDEO_DL: opts.videoDl ?? 'ok', AGNES_TEST_KEY_EXPECT: TEST_KEY, ...(opts.noKey ? {} : { AGNES_API_KEY: TEST_KEY }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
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
const VG = (video = {}, image = {}) => ({ ...LB({ imageGen: image }), videoGen: { pollIntervalSeconds: 1, totalTimeoutSeconds: 8, cooldownSeconds: 0, createRetrySecondsMin: 0.2, createRetrySecondsMax: 0.4, queueMaxMinutes: 0, retryAttempts: 1, retryUntilDone: false, maxQueued: 0, ...video } });  // 12/10 重做到產出（retryUntilDone）另測，這裡關掉維持原行為  // 12/2 22:06 排隊重試另測（QV()），這裡關掉維持原行為
const creates = (r) => r.video.filter((x) => x.kind === 'create');
const pollsOf = (r) => r.video.filter((x) => x.kind === 'poll');
const vgLogs = (r, id) => r.logs.filter((x) => /^video-gen-/.test(x.action ?? '') && (id === undefined || x.messageId === id));
const VG_END = /^video-gen-(done|failed|timeout|refused|usage|too-long|busy|no-key|cooldown|daily|daily-total|dry-run|ref-failed|abandoned)$/;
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


const GHOST = `p${'1a2b3c4d'.repeat(4)}`;
const GPIC = 'avatar-o-0hGhostPicture1234';
const atGhostV = (id, sender) => { const text = '/影片 @Ghost 在跳舞'; return msg(id, { channelId: 'cL', senderId: sender, text, mentions: [{ start: 4, end: 10, userId: GHOST }] }); };
const vLookup = (r, id) => r.logs.filter((x) => x.action === 'video-gen-avatar-lookup' && (id === undefined || x.messageId === id));
const noIdLeak = (r) => { const logs = JSON.stringify(r.logs); assert.ok(!logs.includes(GHOST)); assert.ok(!logs.includes('0hGhost')); };

test('生影片 @ 沒講過話的人：即時查到頭貼 → reference 模式交件；日誌只記前綴', async () => {
  const r = await go([atGhostV('v1', 'pV1')], { config: VG(), memberPicture: () => ({ status: 200, json: { pictureId: GPIC } }), done: vgDone('v1') });
  assert.equal(r.pictureCalls.length, 1); assert.equal(r.pictureCalls[0].auth, 'Bearer test'); assert.equal(r.pictureCalls[0].origin, null);
  assert.equal(creates(r).length, 1); assert.equal(creates(r)[0].mode, 'reference'); assert.match(creates(r)[0].prompt, /^在跳舞（/);
  assert.equal(vLookup(r, 'v1')[0]?.result, 'found'); assert.equal(vLookup(r, 'v1')[0]?.target, `${GHOST.slice(0, 5)}…`);
  vNoLeak(r); noIdLeak(r);
});

test('生影片：LINE 查無 → 「請對方先在群裡講一句話再試」、不交件、額度退回；舊版 LINE（405）→ 退回原行為、不丟例外、只打一次', async () => {
  const a = await go([atGhostV('w1', 'pW1')], { config: VG(), memberPicture: () => ({ status: 404, json: { code: 'MEMBER_NOT_FOUND' } }), done: vgDone('w1') });
  assert.match(repliesTo(a, 'w1')[0]?.text ?? '', /抓不到被 @ 的人的頭貼，這次沒有生影片。請對方先在群裡講一句話再試。/);
  assert.equal(creates(a).length, 0); assert.equal(vCount(a, 'cL'), 0); assert.equal(vTotal(a), 0);
  const b = await go([atGhostV('x1', 'pX1')], { config: VG(), done: vgDone('x1'), waves: [{ live: [atGhostV('x2', 'pX2')], done: vgDone('x2') }] });
  assert.equal(b.pictureCalls.length, 1, '退避：第二次不打'); assert.equal(creates(b).length, 0);
  for (const id of ['x1', 'x2']) assert.ok(failed(b, id), id);
  assert.ok(!/Unhandled|TypeError|ReferenceError/.test(a.output + b.output)); noIdLeak(a); noIdLeak(b);
});

test('生影片：查詢期間佔著同時上限（maxConcurrent=1）；逾時後放掉，下一支照常', async () => {
  const r = await go([atGhostV('s1', 'pS1')], {
    config: VG({ maxConcurrent: 1 }, { avatarLookupTimeoutSeconds: 1 }), memberPicture: () => ({ status: 200, json: { pictureId: GPIC }, delayMs: 3000 }),
    done: (s) => s.pictureCalls.length >= 1,
    waves: [
      { live: [msg('s2', { channelId: 'cL', senderId: 'pS2', text: '/影片 海浪' })], done: (s) => hasLog(s, 'video-gen-busy', 's2') || vgFinished(s, 's2') },
      { live: [], done: vgDone('s1') },
      { live: [msg('s3', { channelId: 'cL', senderId: 'pS3', text: '/影片 星空' })], done: vgDone('s3') },
    ],
  });
  assert.ok(hasLog(r, 'video-gen-busy', 's2')); assert.ok(failed(r, 's1')); assert.equal(vLookup(r, 's1')[0]?.result, 'busy');
  assert.equal(creates(r).length, 1); assert.equal(creates(r)[0].mode, 'text');
  noIdLeak(r);
});
