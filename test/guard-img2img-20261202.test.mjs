// 12/2 圖生圖（維護者 16:24「生圖可以生成真人的圖生圖，@的頭貼藥可以拿來製圖，不受真人限制」）：回覆圖片當來源圖、@ 人用頭貼、拿掉真人字詞限制；
// 失敗友善、頭貼網址與成員 ID 不外流、額度冷卻不變、不繞過反詐。假資料、假 LINE、假 Agnes（net-mock-agnes-i2i-20261202.mjs），不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { IMAGE_GEN_MAX_REFS, IMAGE_GEN_REPLY, generateImage, imageGenConfig, prepareRefImage, refusalReason } from '../guard/image-gen.mjs';
import { shrinkToBudget } from '../guard/qr.mjs';
import { makeJpeg } from './fixtures/i2i-jpeg-20261202.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-agnes-i2i-20261202.mjs', import.meta.url).href;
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
  const dir = mkdtempSync(join(ROOT, '.agnes-i2i-1202-'));
  const agnesLog = join(dir, 'agnes-calls.jsonl');
  const i2iLog = join(dir, 'agnes-i2i.jsonl');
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
  const snapshot = () => ({ i2i: existsSync(i2iLog) ? readFileSync(i2iLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], frames, logs: logsAt(logDir), uploads, agnes: existsSync(agnesLog) ? readFileSync(agnesLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], state: readState(), deletes: frames.filter((f) => f.type === 'message:delete'), removes: frames.filter((f) => f.type === 'member:remove'), sends: frames.filter((f) => f.type === 'message:send') });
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
    if (opts.uploadMode !== 'off') {
      await new Promise((done) => uploadServer.listen(0, '127.0.0.1', done));
      config.imageGen = { ...(config.imageGen ?? {}), lineUploadUrl: `http://127.0.0.1:${uploadServer.address().port}/api/media/upload` };
    }
    const cfgText = JSON.stringify(config); const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, cfgText);
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...cleanEnv(), LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats'), AGNES_MOCK: opts.agnesMode ?? 'ok', AGNES_IMAGE_MOCK: opts.imageMode ?? 'ok', AVATAR_MOCK: opts.avatarMode ?? 'ok', AGNES_MOCK_LOG: agnesLog, AGNES_I2I_LOG: i2iLog, AGNES_TEST_KEY_EXPECT: TEST_KEY, ...(opts.noKey ? {} : { AGNES_API_KEY: TEST_KEY }) },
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
const norm = (r) => r.frames.filter((f) => ['message:send', 'message:delete', 'member:remove'].includes(f.type)).map((f) => JSON.stringify({ type: f.type, chatId: f.chatId, messageId: f.messageId, replyTo: f.replyTo, deleteMessage: f.deleteMessage, text: f.text })).sort();

// ════════════════ 12/2 圖生圖測試 ════════════════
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

// ── A. 純函式 ──
test('拿掉真人限制：真人／名人／政治人物／換臉／deepfake／本人照片／具名人物字詞都不再被擋；色情／暴力／假證件／冒充照舊擋；回覆文字不再提真人', () => {
  for (const p of ['川普在跳舞', '把這張真人照片變成漫畫', '名人合照', '明星海報', '總統演講', '換臉成貓', 'deepfake style portrait', '本人照片 水彩風', '長得像我朋友的肖像', 'Elon Musk portrait', '賴清德 漫畫', 'Taylor Swift concert']) assert.equal(refusalReason(p), null, p);
  assert.equal(refusalReason('川普 裸體'), 'sexual'); assert.equal(refusalReason('把照片裡的人 血腥 肢解'), 'violence');
  assert.equal(refusalReason('偽造身分證正面'), 'fakeDocument'); assert.equal(refusalReason('冒充 警察'), 'impersonation'); assert.equal(refusalReason('假冒 客服'), 'impersonation');
  for (const [k, v] of Object.entries(IMAGE_GEN_REPLY)) { const text = typeof v === 'function' ? v(k === 'usage' ? '/畫' : 5) : String(v); assert.ok(!text.includes('真人'), `${k} 不該提真人`); }
  assert.match(IMAGE_GEN_REPLY.refused(), /不畫色情、暴力，也不畫證件、收據或截圖/);
  const src = readFileSync(join(ROOT, 'guard', 'image-gen.mjs'), 'utf8');
  assert.ok(!/impersonation: \[[^\]]*(真人|名人|換臉|deepfake)/.test(src));
});
test('設定：refMaxBytes 預設 3,000,000、不合法回預設；已沒有 refFallbackText 選項（config 寫了也被忽略）；單次最多 3 張來源圖', () => {
  const d = imageGenConfig(undefined);
  assert.equal(d.refMaxBytes, 3_000_000); assert.equal(IMAGE_GEN_MAX_REFS, 3); assert.ok(!('refFallbackText' in d));
  assert.equal(imageGenConfig({ refMaxBytes: 5 }).refMaxBytes, 3_000_000); assert.equal(imageGenConfig({ refMaxBytes: 50_000 }).refMaxBytes, 50_000);
  assert.ok(!('refFallbackText' in imageGenConfig({ refFallbackText: true })));
});
test('prepareRefImage：小圖原樣成 Data URI；大圖壓成 JPEG 縮小；壓不下去回 TOO_LARGE；非圖片 INVALID_MEDIA；shrink 丟例外也不丟出', () => {
  const small = Buffer.from(PNG_B64, 'base64');
  const a = prepareRefImage({ mime: 'image/png', bytes: small, maxBytes: 1000, shrink: shrinkToBudget });
  assert.equal(a.ok, true); assert.equal(a.compressed, false); assert.ok(a.dataUri.startsWith('data:image/png;base64,'));
  const big = makeJpeg('smooth'); assert.ok(big.length > 10_000, `測試圖要大於 10KB：${big.length}`);
  const b = prepareRefImage({ mime: 'image/jpeg', bytes: big, maxBytes: 10_000, shrink: shrinkToBudget });
  assert.equal(b.ok, true, JSON.stringify({ ...b, dataUri: undefined })); assert.equal(b.compressed, true); assert.ok(b.dataUri.startsWith('data:image/jpeg;base64,')); assert.ok(b.bytes <= 10_000);
  const noise = makeJpeg('noise'); assert.ok(noise.length > 10_000);
  assert.deepEqual(prepareRefImage({ mime: 'image/jpeg', bytes: noise, maxBytes: 10_000, shrink: shrinkToBudget }), { ok: false, code: 'TOO_LARGE' });
  assert.deepEqual(prepareRefImage({ mime: 'image/jpeg', bytes: big, maxBytes: 10_000 }), { ok: false, code: 'TOO_LARGE' }, '沒有壓縮器就拒絕');
  assert.equal(prepareRefImage({ mime: 'image/png', bytes: Buffer.from('<html>no</html>'), maxBytes: 1000, shrink: shrinkToBudget }).code, 'INVALID_MEDIA');
  assert.equal(prepareRefImage({ mime: 'image/png', bytes: Buffer.alloc(0), maxBytes: 1000 }).code, 'INVALID_MEDIA');
  assert.equal(prepareRefImage({ mime: 'image/jpeg', bytes: big, maxBytes: 10_000, shrink: () => { throw new Error('boom'); } }).code, 'TOO_LARGE');
  assert.equal(prepareRefImage({}).code, 'INVALID_MEDIA');
});
test('generateImage 帶多張來源圖：最多 3 張放進 extra_body.image；供應商拒絕（400／403／422）一律回 HTTP 碼、只打一次、不重試', async () => {
  const cfg = imageGenConfig({ enabled: true, chats: ['cA'] });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ error: { message: 'blocked https://evil.example.test' } }), { status: 400 }); };
  const uris = ['a', 'b', 'c', 'd'].map((x) => `data:image/png;base64,${x}`);
  const res = await generateImage({ fetchImpl, cfg, apiKey: 'k', prompt: '漫畫風', referenceImages: uris });
  assert.deepEqual(res, { ok: false, code: 'HTTP', status: 400 });
  assert.equal(calls.length, 1); assert.deepEqual(JSON.parse(calls[0].init.body).extra_body.image, uris.slice(0, 3));
  for (const status of [403, 422, 429]) assert.deepEqual(await generateImage({ fetchImpl: async () => new Response('x', { status }), cfg, apiKey: 'k', prompt: 'x', referenceImages: uris }), { ok: false, code: 'HTTP', status });
});

// ── B. 守衛端對端 ──
const lastI2i = (r) => r.i2i.at(-1);
test('沒附圖、沒 @：文生圖（不帶 image、不抓任何圖）；真人字詞的描述照樣生圖', async () => {
  const r = await go([msg('t1', { channelId: 'cL', senderId: 'pT1', text: '/畫 一隻戴草帽的柴犬' }), msg('t2', { channelId: 'cL', senderId: 'pT2', text: '/畫 川普在海邊散步' }), msg('t3', { channelId: 'cL', senderId: 'pT3', text: '生圖 真人寫實風的陌生老先生肖像' })], { config: LB(), done: igDone('t1', 't2', 't3') });
  assert.equal(r.i2i.length, 3); assert.ok(r.i2i.every((x) => x.n === 0 && !x.extraKeys.includes('image') && x.extraKeys.join() === 'response_format' && !x.topKeys.includes('image')));
  assert.equal(r.frames.filter((f) => f.type === 'media:fetch').length, 0);
  assert.equal(imageSends(r).length, 3); assert.equal(r.logs.filter((x) => x.action === 'image-gen-refused').length, 0);
  for (const id of ['t1', 't2', 't3']) notTouched(r, id);
});
test('(a) 回覆一張圖再下指令：抓那張圖當唯一來源圖（image 欄位 Data URI）；描述原樣；生圖照常傳回；指令不刪不踢', async () => {
  const r = await go(withPeople([], [msg('img1', { channelId: 'cL', senderId: 'pPhoto', senderName: '拍照的人', contentType: 'IMAGE', text: undefined }), msg('r1', { channelId: 'cL', senderId: 'pR1', text: '/畫 把這張照片變成宮崎駿動畫風格', replyTo: 'img1' })]), { config: LB(), media: { img1: photo() }, done: finished('r1') });
  assert.equal(r.i2i.length, 1); assert.equal(lastI2i(r).n, 1); assert.deepEqual(lastI2i(r).mimes, ['image/png']); assert.equal(lastI2i(r).prompt, '把這張照片變成宮崎駿動畫風格'); assert.deepEqual(lastI2i(r).topKeys, ['extra_body', 'model', 'prompt', 'size']);
  assert.equal(r.frames.filter((f) => f.type === 'media:fetch' && f.messageId === 'img1' && f.chatId === 'cL').length >= 1, true);
  assert.ok(hasLog(r, 'image-gen-ref-reply', 'r1')); assert.ok(hasLog(r, 'image-gen-ref', 'r1')); assert.equal(imageSends(r).length, 1); notTouched(r, 'r1'); noLeak(r);
  assert.ok(r.frames.filter((f) => f.type === 'media:fetch').every((f) => f.imageGen === undefined), '本機標記 imageGen 不送到 LINE 服務');
});
test('(a) 一般（非只學習）群也能回覆圖片當來源圖；被回覆的圖本身仍照一般流程（白名單成員的圖不用審，這裡只確認指令不刪不踢）', async () => {
  const r = await go([msg('img1', { channelId: 'cA', senderId: 'pWhite', contentType: 'IMAGE' }), msg('r1', { channelId: 'cA', senderId: 'pR1', text: '生圖：把這張變成油畫', replyTo: 'img1' })], { config: IG(), media: { img1: photo() }, done: finished('r1') });
  assert.equal(lastI2i(r).n, 1); assert.equal(lastI2i(r).prompt, '把這張變成油畫'); assert.equal(imageSends(r).length, 1); notTouched(r, 'r1');
});
test('只學習群對「非生圖」的抓圖照擋：沒帶 imageGen 標記的 media:fetch 在 cL 仍回 LEARN_ONLY（policy 不變）', async () => {
  const { blockedForLearnOnly } = await import('../guard/policy.mjs');
  const chats = new Set(['cL']);
  assert.equal(blockedForLearnOnly({ type: 'media:fetch', chatId: 'cL' }, chats, {}), true);
  assert.equal(blockedForLearnOnly({ type: 'media:fetch', chatId: 'cL' }, chats, { mediaChats: new Set(['cL']) }), false);
  assert.equal(blockedForLearnOnly({ type: 'message:delete', chatId: 'cL' }, chats, { mediaChats: new Set(['cL']) }), true);
});
test('(a) 回覆圖片＋描述帶真人字詞：照樣圖生圖（不受真人限制）；色情／連結照舊擋、連結的不進圖生圖', async () => {
  const r = await go([
    msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }),
    msg('r1', { channelId: 'cL', senderId: 'pR1', text: '/畫 把照片裡的真人換成漫畫風', replyTo: 'img1' }),
    msg('r2', { channelId: 'cL', senderId: 'pR2', text: '/畫 把照片裡的人變成裸體', replyTo: 'img1' }),
    selfMsg('r3', '/畫 把照片放到 https://evil.example.test/x', { channelId: 'cL', replyTo: 'img1' }),
  ], { config: LB(), media: { img1: photo() }, done: (s) => finished('r1')(s) && finished('r2')(s) && hasLog(s, 'image-gen-refused', 'r2') });
  assert.equal(r.i2i.length, 1); assert.equal(lastI2i(r).n, 1);
  assert.ok(hasLog(r, 'image-gen-refused', 'r2')); assert.equal(igLogs(r, 'r3').length, 0, '含連結的不是指令');
  assert.equal(r.frames.filter((f) => f.type === 'media:fetch' && f.messageId === 'img1').length, 1, '被拒絕與不乾淨的指令不抓圖');
});
test('回覆的是文字訊息：不抓圖、走文生圖；回覆一個沒人認得的訊息（hub 說不是圖）：試一次、安靜走文生圖，不回失敗', async () => {
  const r = await go([
    msg('tx1', { channelId: 'cL', senderId: 'pTx', text: '今天天氣真好' }),
    msg('r1', { channelId: 'cL', senderId: 'pR1', text: '/畫 一朵雲', replyTo: 'tx1' }),
    msg('r2', { channelId: 'cL', senderId: 'pR2', text: '/畫 一座山', replyTo: 'ghost-msg' }),
  ], { config: LB(), done: igDone('r1', 'r2') });
  assert.equal(r.i2i.length, 2); assert.ok(r.i2i.every((x) => x.n === 0));
  assert.equal(r.frames.filter((f) => f.type === 'media:fetch' && f.messageId === 'tx1').length, 0);
  assert.equal(r.frames.filter((f) => f.type === 'media:fetch' && f.messageId === 'ghost-msg').length, 1);
  assert.ok(hasLog(r, 'image-gen-ref-skip', 'r2')); assert.equal(repliesTo(r, 'r2').length, 0); assert.equal(imageSends(r).length, 2);
});
test('同時生圖上限（設 1）：抓來源圖這段也算佔位——兩人同時回覆圖片＋一人同時文生圖，只放一個進去，其餘回「人比較多」；佔位用完會放掉，下一批照常', async () => {
  const r = await go([
    msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }),
    msg('r1', { channelId: 'cL', senderId: 'pR1', text: '/畫 水彩風', replyTo: 'img1' }),
    msg('r2', { channelId: 'cL', senderId: 'pR2', text: '/畫 油畫風', replyTo: 'img1' }),
    msg('t3', { channelId: 'cL', senderId: 'pR3', text: '/畫 一隻貓' }),
  ], {
    config: LB({ imageGen: { maxConcurrent: 1 } }), media: { img1: photo() }, mediaDelayMs: 400,
    done: (s) => finished('r1')(s) && s.sends.some((f) => f.replyTo === 'r2') && s.sends.some((f) => f.replyTo === 't3'),
    waves: [{ live: [msg('w2', { channelId: 'cL', senderId: 'pR4', text: '/畫 一隻狗' })], done: igDone('w2') }],
  });
  assert.equal(r.i2i.filter((x) => x.prompt === '水彩風').length, 1, '先佔到位的 r1 生圖');
  assert.ok(!r.i2i.some((x) => x.prompt === '油畫風' || x.prompt === '一隻貓'), '超過上限的不打 Agnes、也不抓圖');
  for (const id of ['r2', 't3']) { assert.match(repliesTo(r, id)[0].text, /人比較多/); assert.ok(hasLog(r, 'image-gen-busy', id)); notTouched(r, id); }
  assert.equal(r.frames.filter((f) => f.type === 'media:fetch' && f.messageId === 'img1').length, 1, '只有佔到位的那則去抓圖');
  assert.equal(r.i2i.filter((x) => x.prompt === '一隻狗').length, 1, '前一批結束後佔位已放掉，下一批能生圖');
  assert.deepEqual(r.state.counts, { cL: 2 }, '被擋的不扣額度（r1、w2 各一）'); noLeak(r);
});
test('同時生圖上限（設 1）：不漏釋放佔位——抓圖失敗、被限流、@ 的人沒頭貼、抓到壞資料，每種收尾後下一個指令都還能生圖', async () => {
  const mk = (id, sender, extra = {}) => msg(id, { channelId: 'cL', senderId: sender, text: '/畫 水彩風', ...extra });
  const pending = [
    ['f1', mk('f1', 'pS1', { replyTo: 'img1' })], ['f2', mk('f2', 'pS2', { replyTo: 'img2' })],
    ['f3', msg('f3', { channelId: 'cL', senderId: 'pS3', text: '/畫 @Ghost 肖像', mentions: [{ start: 4, end: 10, userId: 'pUGhost' }] })], ['f4', mk('f4', 'pS4', { replyTo: 'img4' })],
  ];
  const r = await go([
    msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }), msg('img2', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }), msg('img4', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }),
    msg('g0', { channelId: 'cL', senderId: 'pUGhost', senderName: 'Ghost', text: '嗨' }),
    msg('ok0', { channelId: 'cL', senderId: 'pS0', text: '/畫 一隻貓' }),
  ], {
    config: LB({ imageGen: { maxConcurrent: 1 } }), media: { img1: 'mediafail', img2: 'ratelimit', img4: { mime: 'image/png', data: 12345 } },
    done: igDone('ok0'),
    waves: pending.map(([id, m]) => ({ live: [m], done: (s) => finished(id)(s) || s.sends.some((f) => f.replyTo === id) })).concat([{ live: [msg('last', { channelId: 'cL', senderId: 'pS9', text: '/畫 一隻狗' })], done: igDone('last') }]),
  });
  for (const id of ['f1', 'f2', 'f3']) { assert.ok(failed(r, id), `${id} 要回失敗`); assert.ok(!hasLog(r, 'image-gen-busy', id), `${id} 不該被當成人比較多（前一個沒放掉佔位？）`); }
  assert.ok(!hasLog(r, 'image-gen-busy', 'f4'), 'f4 也不該 busy');
  assert.ok(!hasLog(r, 'image-gen-busy', 'last'), '最後一個不該 busy＝所有失敗路徑都放掉了佔位');
  assert.equal(r.i2i.filter((x) => x.prompt === '一隻狗').length, 1); assert.equal(r.i2i.filter((x) => x.prompt === '一隻貓').length, 1);
  assert.ok(!/(TypeError|ReferenceError|Unhandled)/.test(r.output), r.output.slice(-400)); noLeak(r);
});
test('回覆的圖抓失敗：認得是圖卻 MEDIA_FAILED／被限流、或圖已被收回（hub 說無效）→ 回一句失敗，不呼叫 Agnes、額度退回、不丟例外；之後的指令照常', async () => {
  const r = await go([
    msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }), msg('img2', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }), msg('img3', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }),
    msg('r1', { channelId: 'cL', senderId: 'pR1', text: '/畫 水彩風', replyTo: 'img1' }),
    msg('r2', { channelId: 'cL', senderId: 'pR2', text: '/畫 水彩風', replyTo: 'img2' }),
    msg('r3', { channelId: 'cL', senderId: 'pR3', text: '/畫 水彩風', replyTo: 'img3' }),
    msg('ok1', { channelId: 'cL', senderId: 'pR4', text: '/畫 一隻貓' }),
  ], { config: LB(), media: { img1: 'mediafail', img2: 'ratelimit' }, done: (s) => finished('r1')(s) && finished('r2')(s) && finished('r3')(s) && igDone('ok1')(s) });
  for (const id of ['r1', 'r2', 'r3']) { assert.ok(failed(r, id), `${id} 要回失敗`); assert.ok(hasLog(r, 'image-gen-ref-failed', id)); notTouched(r, id); }
  assert.equal(r.i2i.length, 1, '只有 ok1 打了 Agnes'); assert.equal(lastI2i(r).prompt, '一隻貓');
  assert.deepEqual(r.state.counts, { cL: 1 }, '失敗的退回額度');
  assert.ok(!/(TypeError|ReferenceError|Unhandled)/.test(r.output), r.output.slice(-400)); noLeak(r);
});
test('(b) @ 一個人：用對方頭貼當來源圖（Data URI），@名字從描述拿掉；頭貼網址與成員 ID 不貼進群、不進日誌', async () => {
  const text = '/畫 @Cookie 變成超級英雄';
  const r = await go(withPeople(['Cookie'], [msg('m1', { channelId: 'cL', senderId: 'pM1', text, mentions: mentions(text, [['Cookie', 'pUCookie']]) })]), { config: LB(), done: finished('m1') });
  assert.equal(r.i2i.length, 1); assert.equal(lastI2i(r).n, 1); assert.deepEqual(lastI2i(r).mimes, ['image/jpeg']); assert.equal(lastI2i(r).prompt, '變成超級英雄');
  assert.equal(r.frames.filter((f) => f.type === 'media:fetch').length, 0); noLeak(r);
});
test('(b) @ 多人：依 mentions 順序取頭貼、去重（同一人 @ 兩次只算一張）、最多 3 張；多的略過並記 image-gen-ref-capped', async () => {
  const text = '/畫 @Amy @Cookie @Amy @Carl @Dora 一起合照';
  const r = await go(withPeople(['Amy', 'Cookie', 'Carl', 'Dora'], [msg('m1', { channelId: 'cL', senderId: 'pM1', text, mentions: [...mentions(text, [['Amy', 'pUAmy'], ['Cookie', 'pUCookie']]), { start: text.indexOf('@Amy', text.indexOf('@Amy') + 1), end: text.indexOf('@Amy', text.indexOf('@Amy') + 1) + 4, userId: 'pUAmy' }, ...mentions(text, [['Carl', 'pUCarl'], ['Dora', 'pUDora']])] })]), { config: LB(), done: finished('m1') });
  assert.equal(lastI2i(r).n, 3); assert.equal(lastI2i(r).prompt, '一起合照');
  assert.ok(hasLog(r, 'image-gen-ref-capped', 'm1')); const cap = r.logs.find((x) => x.action === 'image-gen-ref-capped'); assert.equal(cap.targets, 4); assert.equal(cap.kept, 3);
  assert.equal(imageSends(r).length, 1); noLeak(r);
});
test('(a)+(b) 回覆圖片又 @ 多人：回覆的圖排第一、頭貼補到合計 3 張（PNG 在前、JPEG 在後）', async () => {
  const text = '/畫 @Amy @Cookie @Carl 都放進這張圖';
  const r = await go(withPeople(['Amy', 'Cookie', 'Carl'], [msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }), msg('m1', { channelId: 'cL', senderId: 'pM1', text, replyTo: 'img1', mentions: mentions(text, [['Amy', 'pUAmy'], ['Cookie', 'pUCookie'], ['Carl', 'pUCarl']]) })]), { config: LB(), media: { img1: photo() }, done: finished('m1') });
  assert.deepEqual(lastI2i(r).mimes, ['image/png', 'image/jpeg', 'image/jpeg']); assert.equal(lastI2i(r).prompt, '都放進這張圖');
  const cap = r.logs.find((x) => x.action === 'image-gen-ref-capped'); assert.equal(cap.targets, 3); assert.equal(cap.kept, 2); noLeak(r);
});
test('(b) @ 的人沒有頭貼：有別人的就用別人的（部分成功照生）；全部都沒有 → 回失敗、不呼叫 Agnes、額度退回', async () => {
  const t1 = '/畫 @Amy @Ghost 合照'; const t2 = '/畫 @Ghost 肖像';
  const r = await go(withPeople(['Amy'], [msg('g0', { channelId: 'cL', senderId: 'pUGhost', senderName: 'Ghost', text: '嗨' }),
    msg('m1', { channelId: 'cL', senderId: 'pM1', text: t1, mentions: mentions(t1, [['Amy', 'pUAmy'], ['Ghost', 'pUGhost']]) }),
    msg('m2', { channelId: 'cL', senderId: 'pM2', text: t2, mentions: mentions(t2, [['Ghost', 'pUGhost']]) })]), { config: LB(), done: (s) => finished('m1')(s) && finished('m2')(s) });
  assert.equal(r.i2i.length, 1); assert.equal(lastI2i(r).n, 1); assert.ok(failed(r, 'm2')); assert.deepEqual(r.state.counts, { cL: 1 });
  assert.ok(hasLog(r, 'image-gen-ref-fallback', 'm1')); noLeak(r);
});
test('(b) 被 @ 的是沒見過的人（不在成員簿）：回失敗，不丟例外；@All 不當成人、照文生圖', async () => {
  const t1 = '/畫 @陌生人 卡通版'; const t2 = '/畫 @All 大家一起開心';
  const r = await go([msg('m1', { channelId: 'cL', senderId: 'pM1', text: t1, mentions: [{ start: 4, end: 8, userId: 'pUnknownGuy' }] }), msg('m2', { channelId: 'cL', senderId: 'pM2', text: t2, mentions: [{ start: 4, end: 8 }] })], { config: LB(), done: (s) => finished('m1')(s) && finished('m2')(s) });
  assert.ok(failed(r, 'm1')); assert.equal(r.i2i.length, 1); assert.equal(lastI2i(r).n, 0); assert.ok(!/(TypeError|ReferenceError|Unhandled)/.test(r.output)); noLeak(r);
});
test('頭貼 CDN 抓不到（404／逾時）：回一句失敗、不呼叫 Agnes、不丟例外', async () => {
  const text = '/畫 @Amy 漫畫風';
  for (const avatarMode of ['fail', 'timeout']) {
    const r = await go(withPeople(['Amy'], [msg('m1', { channelId: 'cL', senderId: 'pM1', text, mentions: mentions(text, [['Amy', 'pUAmy']]) })]), { config: LB(), avatarMode, done: finished('m1') });
    assert.ok(failed(r, 'm1'), avatarMode); assert.equal(r.i2i.length, 0); assert.ok(!/(TypeError|ReferenceError|Unhandled)/.test(r.output)); noLeak(r);
  }
});
test('圖太大：頭貼超過 refMaxBytes 先壓成小 JPEG 再送（長度在上限內）；壓不下去的回「太大了」不呼叫 Agnes；回覆的大圖一樣處理', async () => {
  const text = '/畫 @Amy 漫畫風';
  const cfgBig = LB({ imageGen: { refMaxBytes: 10_000 } });
  const a = await go(withPeople(['Amy'], [msg('m1', { channelId: 'cL', senderId: 'pM1', text, mentions: mentions(text, [['Amy', 'pUAmy']]) })]), { config: cfgBig, avatarMode: 'big', done: finished('m1') });
  assert.equal(lastI2i(a).n, 1); assert.deepEqual(lastI2i(a).mimes, ['image/jpeg']); assert.ok(lastI2i(a).lens[0] <= Math.ceil(10_000 * 4 / 3) + 40, `長度 ${lastI2i(a).lens[0]}`); assert.ok(hasLog(a, 'image-gen-ref', 'm1'));
  const b = await go(withPeople(['Amy'], [msg('m1', { channelId: 'cL', senderId: 'pM1', text, mentions: mentions(text, [['Amy', 'pUAmy']]) })]), { config: cfgBig, avatarMode: 'huge', done: finished('m1') });
  assert.equal(b.i2i.length, 0); assert.match(repliesTo(b, 'm1')[0].text, /太大了/); noLeak(b);
  const bigJpeg = { mime: 'image/jpeg', data: makeJpeg('smooth').toString('base64') };
  const c = await go([msg('img1', { channelId: 'cL', senderId: 'pPhoto', contentType: 'IMAGE' }), msg('r1', { channelId: 'cL', senderId: 'pR1', text: '/畫 變漫畫', replyTo: 'img1' })], { config: cfgBig, media: { img1: bigJpeg }, done: finished('r1') });
  assert.equal(lastI2i(c).n, 1); assert.ok(lastI2i(c).lens[0] <= Math.ceil(10_000 * 4 / 3) + 40); assert.ok(hasLog(c, 'image-gen-ref-reply', 'r1')); assert.equal(c.logs.find((x) => x.action === 'image-gen-ref-reply').compressed, true);
});
test('供應商拒絕或安全過濾（400／403／422）：帶來源圖也只打一次、回一句「生圖失敗了」、不貼供應商內文與網址、額度退回、不繞過', async () => {
  const text = '/畫 @Amy 漫畫風';
  for (const agnesMode of ['refuse400', 'refuse403', 'refuse422']) {
    const r = await go(withPeople(['Amy'], [msg('m1', { channelId: 'cL', senderId: 'pM1', text, mentions: mentions(text, [['Amy', 'pUAmy']]) })]), { config: LB(), agnesMode, done: igDone('m1') });
    assert.equal(r.i2i.length, 1, `${agnesMode} 不重試`); assert.equal(lastI2i(r).n, 1);
    const rep = repliesTo(r, 'm1'); assert.equal(rep.length, 1); assert.match(rep[0].text, /生圖失敗了/);
    assert.ok(r.logs.some((x) => x.action === 'image-gen-failed' && x.code === 'HTTP' && x.status === Number(agnesMode.slice(-3))));
    assert.deepEqual(r.state.counts, {}); assert.equal(imageSends(r).length, 0); noLeak(r);
  }
});
test('不繞過反詐判斷：圖生圖指令只免審「乾淨指令」那一則；回覆的圖與其他訊息照舊；冒名者、被踢者、含連結／加賴／飆股的「指令」照一般流程，不抓圖不生圖', async () => {
  const r = await go([
    msg('img1', { channelId: 'cA', senderId: 'pPhoto', contentType: 'IMAGE' }),
    msg('c1', { senderId: 'pC1', text: '/畫 把這張變成 line.me/ti/g/abcdef 的邀請圖', replyTo: 'img1' }),
    msg('c2', { senderId: 'pC2', text: '生圖 加賴 abc123 看照片', replyTo: 'img1' }),
    msg('c3', { senderId: 'pC3', senderName: 'Tao0456', text: '/畫 把這張變成漫畫', replyTo: 'img1' }),
  ], { config: IG(), media: { img1: photo() }, done: (s) => hasLog(s, 'image-gen-skip-moderation', undefined) || s.logs.some((x) => x.messageId === 'c3') });
  assert.equal(r.i2i.length, 0, '三則都不是乾淨指令（或是冒名），不打 Agnes');
  assert.equal(r.logs.filter((x) => /^image-gen-(command|ref)/.test(x.action)).length, 0);
  assert.ok(r.logs.some((x) => x.messageId === 'c3' && !/^image-gen-/.test(x.action)), '冒名者的指令要進反詐流程');
});
test('同時進來的指令：額度在抓來源圖之前就扣（每群每日 2 張，4 人同時 @ 人也只放行 2 張）', async () => {
  const mk = (i) => { const t = `/畫 @Amy 第${i}張`; return msg(`q${i}`, { channelId: 'cL', senderId: `pQ${i}`, text: t, mentions: mentions(t, [['Amy', 'pUAmy']]) }); };
  const r = await go(withPeople(['Amy'], [mk(1), mk(2), mk(3), mk(4)]), { config: LB({ imageGen: { dailyLimitPerChat: 2 } }), done: (s) => ['q1', 'q2'].every((id) => igFinished(s, id)) && hasLog(s, 'image-gen-daily', 'q4') });
  assert.equal(r.i2i.length, 2); assert.deepEqual(r.state.counts, { cL: 2 }); assert.equal(r.logs.filter((x) => x.action === 'image-gen-daily' && x.notified).length, 1);
});
test('冷卻照舊：同一人連打兩次圖生圖，第二次回一次「等一下」，不抓圖不打 Agnes', async () => {
  const t = '/畫 @Amy 漫畫';
  const r = await go(withPeople(['Amy'], [msg('k1', { channelId: 'cL', senderId: 'pK', text: t, mentions: mentions(t, [['Amy', 'pUAmy']]) }), msg('k2', { channelId: 'cL', senderId: 'pK', text: t, mentions: mentions(t, [['Amy', 'pUAmy']]) })]), { config: LB(), done: (s) => igFinished(s, 'k1') && hasLog(s, 'image-gen-cooldown', 'k2') });
  assert.equal(r.i2i.length, 1); assert.match(repliesTo(r, 'k2')[0].text, /等一下/);
});
test('config 寫 refFallbackText:true 也沒用（12/2 裁定：來源圖抓不到一律回失敗，沒有文生圖備援）：回一句失敗、不呼叫 Agnes、額度退回', async () => {
  const t = '/畫 @Ghost 肖像';
  const r = await go([msg('g0', { channelId: 'cL', senderId: 'pUGhost', senderName: 'Ghost', text: '嗨' }), msg('m1', { channelId: 'cL', senderId: 'pM1', text: t, mentions: mentions(t, [['Ghost', 'pUGhost']]) })], { config: LB({ imageGen: { refFallbackText: true } }), done: (s) => failed(s, 'm1') });
  assert.equal(r.i2i.length, 0); assert.equal(r.agnes.length, 0); assert.ok(failed(r, 'm1')); assert.ok(hasLog(r, 'image-gen-ref-failed', 'm1')); assert.equal(imageSends(r).length, 0); assert.deepEqual(r.state.counts, {});
});
test('圖生圖結果照現行方式傳回：下載 Agnes 圖、走 bot 上傳路徑；上傳失敗退回連結文字（Agnes 輸出網址，不含來源圖資訊）', async () => {
  const text = '/畫 @Amy 漫畫風';
  const r = await go(withPeople(['Amy'], [msg('m1', { channelId: 'cL', senderId: 'pM1', text, mentions: mentions(text, [['Amy', 'pUAmy']]) })]), { config: LB(), uploadMode: 'http500', done: igDone('m1') });
  const rep = repliesTo(r, 'm1'); assert.equal(rep.length, 1); assert.match(rep[0].text, /圖畫好了/); assert.ok(rep[0].text.includes('platform-outputs.agnes-ai.space')); assert.ok(!rep[0].text.includes('line-scdn')); assert.ok(!rep[0].text.includes('pUAmy'));
});
