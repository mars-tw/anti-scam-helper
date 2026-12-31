// 12/2 20:08 @ 頭貼即時查（維護者「要，改成 @ 誰都能馬上抓到頭貼，改好可以重啟 LINE」）；harness 複製自 guard-img2img-20261202（多一個假 /api/member/picture）。
// 原註：12/2 圖生圖（維護者 16:24「生圖可以生成真人的圖生圖，@的頭貼藥可以拿來製圖，不受真人限制」）：回覆圖片當來源圖、@ 人用頭貼、拿掉真人字詞限制；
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
  const snapshot = () => ({ pictureCalls, i2i: existsSync(i2iLog) ? readFileSync(i2iLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], frames, logs: logsAt(logDir), uploads, agnes: existsSync(agnesLog) ? readFileSync(agnesLog, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : [], state: readState(), deletes: frames.filter((f) => f.type === 'message:delete'), removes: frames.filter((f) => f.type === 'member:remove'), sends: frames.filter((f) => f.type === 'message:send') });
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
const lastI2i = (r) => r.i2i.at(-1);

// ════════════════ 12/2 20:08 @ 頭貼即時查（生圖） ════════════════
const GHOST = `p${'1a2b3c4d'.repeat(4)}`;
const GHOST2 = `p${'5e6f7a8b'.repeat(4)}`;
const GPIC = 'avatar-o-0hGhostPicture1234';
const atGhost = (id, sender, who = GHOST, name = 'Ghost') => { const text = `/畫 @${name} 穿西裝的人像`; return msg(id, { channelId: 'cL', senderId: sender, text, mentions: [{ start: 3, end: 4 + name.length, userId: who }] }); };
const found = (pictureId = GPIC) => () => ({ status: 200, json: { pictureId } });
const NEW_TEXT = /抓不到被 @ 的人的頭貼，這次沒有生圖。請對方先在群裡講一句話再試。/;
const lookupLogs = (r, id) => r.logs.filter((x) => x.action === 'image-gen-avatar-lookup' && (id === undefined || x.messageId === id));
const LINE_TYPES = new Set(['message:send', 'media:fetch', 'history:fetch']);
const noIdLeak = (r) => {
  const logs = JSON.stringify(r.logs);
  for (const id of [GHOST, GHOST2]) assert.ok(!logs.includes(id), '日誌不該有完整成員 id');
  assert.ok(!logs.includes(GPIC) && !logs.includes('0hGhost'), '日誌不該有 pictureId');
  assert.ok(!r.sends.some((f) => (f.text ?? '').includes(GHOST) || (f.text ?? '').includes('avatar-')), '群裡不該出現 id');
};

test('@ 沒講過話的人：向 LINE 即時查到 pictureId → 用頭貼生圖；只查一次（第二次直接用快取＋成員簿）；請求是 loopback POST、Bearer、無 Origin、只帶 chatId／memberId', async () => {
  const r = await go([atGhost('g1', 'pS1')], {
    config: LB(), memberPicture: found(), done: igDone('g1'),
    waves: [{ live: [atGhost('g2', 'pS2')], done: igDone('g2') }],
  });
  assert.equal(r.pictureCalls.length, 1, '第二次不再查');
  const call = r.pictureCalls[0];
  assert.equal(call.origin, null); assert.equal(call.auth, 'Bearer test'); assert.match(call.contentType, /^application\/json/);
  assert.deepEqual(call.keys, ['chatId', 'memberId']); assert.equal(call.chatId, 'cL'); assert.equal(call.memberId, GHOST);
  assert.equal(r.i2i.length, 2); assert.equal(lastI2i(r).n, 1, '兩次都帶 1 張頭貼');
  assert.equal(imageSends(r).length, 2);
  const logs = lookupLogs(r);
  assert.equal(logs.length, 1); assert.equal(logs[0].result, 'found'); assert.equal(logs[0].target, `${GHOST.slice(0, 5)}…`);
  for (const id of ['g1', 'g2']) notTouched(r, id);
  assert.ok([...new Set(r.frames.map((f) => f.type))].every((t) => LINE_TYPES.has(t)), `沒有新的 LINE 指令種類：${[...new Set(r.frames.map((f) => f.type))]}`);
  noIdLeak(r);
});

test('LINE 說查無此人（404 MEMBER_NOT_FOUND）或沒頭貼（200 {}）：回「請對方先在群裡講一句話再試」、不呼叫 Agnes、額度退回；10 分鐘內同一人不再查', async () => {
  const r = await go([atGhost('n1', 'pS1'), atGhost('n3', 'pS3', GHOST2, 'Ghosty')], {
    config: LB(), memberPicture: (body) => body.memberId === GHOST ? { status: 404, json: { code: 'MEMBER_NOT_FOUND' } } : { status: 200, json: {} },
    done: (s) => finished('n1')(s) && finished('n3')(s),
    waves: [{ live: [atGhost('n2', 'pS2')], done: finished('n2') }],
  });
  for (const id of ['n1', 'n2', 'n3']) { assert.match(repliesTo(r, id)[0]?.text ?? '', NEW_TEXT, id); assert.ok(hasLog(r, 'image-gen-ref-failed', id)); notTouched(r, id); }
  assert.equal(r.i2i.length, 0); assert.equal(r.agnes.length, 0);
  assert.equal(r.pictureCalls.filter((c) => c.memberId === GHOST).length, 1, '負快取：n2 不再查');
  assert.equal(r.pictureCalls.filter((c) => c.memberId === GHOST2).length, 1);
  assert.deepEqual(r.state.counts ?? {}, {}, '失敗都退額度');
  assert.deepEqual(lookupLogs(r).map((x) => x.result).sort(), ['none', 'none']);
  noIdLeak(r);
});

test('LINE 還沒裝新端點（舊版回 405）：退回原行為（回失敗、不丟例外），之後 10 分鐘不再打（換別人也不打）', async () => {
  const r = await go([atGhost('o1', 'pS1')], {
    config: LB(), done: finished('o1'),
    waves: [{ live: [atGhost('o2', 'pS2', GHOST2, 'Ghosty')], done: finished('o2') }, { live: [atGhost('o3', 'pS3')], done: finished('o3') }],
  });
  assert.equal(r.pictureCalls.length, 1, '只打第一次');
  for (const id of ['o1', 'o2', 'o3']) { assert.ok(failed(r, id), id); notTouched(r, id); }
  assert.equal(r.agnes.length, 0);
  assert.equal(lookupLogs(r).length, 1); assert.equal(lookupLogs(r)[0].result, 'down'); assert.equal(lookupLogs(r)[0].status, 405);
  assert.ok(!/(TypeError|ReferenceError|Unhandled)/.test(r.output), r.output.slice(-400));
  noIdLeak(r);
});

test('端點 404 但不是 MEMBER_NOT_FOUND（路徑不存在）也當「還沒上線」；連不到（埠沒開）也一樣，不丟例外、不狂打', async () => {
  const a = await go([atGhost('d1', 'pS1')], { config: LB(), memberPicture: () => ({ status: 404, json: { code: 'NOT_FOUND' } }), done: finished('d1'), waves: [{ live: [atGhost('d2', 'pS2', GHOST2, 'Ghosty')], done: finished('d2') }] });
  assert.equal(a.pictureCalls.length, 1); assert.equal(lookupLogs(a)[0].result, 'down');
  const closed = await new Promise((done) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => done(port)); }); });
  const b = await go([atGhost('e1', 'pS1')], { config: LB({ imageGen: { lineMemberPictureUrl: `http://127.0.0.1:${closed}/api/member/picture` } }), memberPicture: found(), done: finished('e1'), waves: [{ live: [atGhost('e2', 'pS2', GHOST2, 'Ghosty')], done: finished('e2') }] });
  assert.equal(b.pictureCalls.length, 0, '指到關掉的埠');
  for (const id of ['e1', 'e2']) assert.ok(failed(b, id), id);
  assert.equal(lookupLogs(b).length, 1, '連不到只記一次，之後退避'); assert.equal(lookupLogs(b)[0].result, 'down'); assert.equal(lookupLogs(b)[0].code, 'UNAVAILABLE');
  assert.ok(!/(TypeError|ReferenceError|Unhandled)/.test(a.output + b.output));
});

test('查詢算在同時上限裡（maxConcurrent=1）：LINE 慢到逾時（1 秒）期間另一個指令回「人比較多」；逾時後回失敗、佔位放掉，下一個照常生圖', async () => {
  const started = Date.now();
  const r = await go([atGhost('s1', 'pS1')], {
    config: LB({ imageGen: { maxConcurrent: 1, avatarLookupTimeoutSeconds: 1 } }), memberPicture: () => ({ status: 200, json: { pictureId: GPIC }, delayMs: 3000 }),
    done: (s) => s.pictureCalls.length >= 1,
    waves: [
      { live: [msg('s2', { channelId: 'cL', senderId: 'pS2', text: '/畫 一隻貓' })], done: (s) => hasLog(s, 'image-gen-busy', 's2') || igFinished(s, 's2') },
      { live: [], done: finished('s1') },
      { live: [msg('s3', { channelId: 'cL', senderId: 'pS3', text: '/畫 一隻狗' })], done: igDone('s3') },
    ],
  });
  assert.ok(hasLog(r, 'image-gen-busy', 's2'), '查詢期間佔著名額');
  assert.ok(failed(r, 's1'));
  assert.equal(lookupLogs(r, 's1')[0]?.result, 'busy', '逾時記 busy');
  assert.equal(r.i2i.filter((x) => x.prompt === '一隻狗').length, 1, '佔位有放掉');
  assert.ok(Date.now() - started < 14_000);
  noIdLeak(r);
});

test('imageGen.avatarLookup=false：完全不查（原行為）；成員簿已有 pictureId 的人也不查', async () => {
  const off = await go([atGhost('f1', 'pS1')], { config: LB({ imageGen: { avatarLookup: false } }), memberPicture: found(), done: finished('f1') });
  assert.equal(off.pictureCalls.length, 0); assert.ok(failed(off, 'f1')); assert.equal(lookupLogs(off).length, 0);
  const known = await go([msg('k0', { channelId: 'cL', senderId: GHOST, senderName: 'Ghost', senderPictureId: 'avatar-p-Abcdefghij0KlmnOpqr', text: '嗨' }), atGhost('k1', 'pS1')], { config: LB(), memberPicture: found(), done: igDone('k1') });
  assert.equal(known.pictureCalls.length, 0, '已知頭貼不打 LINE'); assert.equal(known.i2i.length, 1);
});

test('dryRun：不查、不打 LINE 端點', async () => {
  const r = await go([atGhost('y1', 'pS1')], { config: { ...LB(), dryRun: true }, memberPicture: found(), done: (s) => hasLog(s, 'image-gen-dry-run', 'y1') });
  assert.equal(r.pictureCalls.length, 0);
});
