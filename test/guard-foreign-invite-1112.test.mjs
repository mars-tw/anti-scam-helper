// 士軒 11/12 11:16 補充：保留 ed4a8a5 既有踢人；別群直連只補刪文標注，同人窗口不連鎖。
// 全部使用假 ID／假邀請碼、程式產生的空白 PNG、loopback 假 LINE／LLM；不連外網。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import test from 'node:test';
import QRCode from 'qrcode';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { outboundGate, strongFeature, STRONG_FOREIGN_INVITE, STRONG_REVIEWED_FOREIGN_INVITE, STRONG_SAME_MINUTE } from '../guard/strong-gate.mjs';
import { kickCategory } from '../guard/kick-scope.mjs';
// 12/14（士軒「同一人…只需進行一次提醒」「只需要發布一次踢人回應」「最好是連詐騙的id 也使用@標注」）：同一人只發一次（notify.personOnceMinutes）、
// @ 發文帳號（notify.mentionSender）、踢人前不發「處理中」（notify.kickPreview）、同一人有詐騙紀錄或第二次貼邀請就不放行（highRisk9.senderSignalMinutes）預設開。
// 這支舊測試照 12/10 的慣例固定舊設定，繼續測原本的流程；新行為見 guard-sender-signal-20261214、guard-person-notice-unit-20261214。
const legacyNotice1214 = (c) => ({ ...c, notify: { personOnceMinutes: 0, mentionSender: false, kickPreview: true, ...(c?.notify ?? {}) }, highRisk9: { senderSignalMinutes: 0, ...(c?.highRisk9 ?? {}) } });

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-text-invite-1110.mjs', import.meta.url).href;
const INVITE = 'https://line.me/ti/g2/FAKEINVITECODE?utm_source=invitation';
// cases.json 的 text_fake，直接保留於測試以便在沒有父目錄工作單的環境執行。
const TEXT_FAKE = `無限收購您賣不掉的 想換現金的裝飾品 想賣的包 衣服 項鏈 請點選以下連結加入社群！ ${INVITE}`;
const FAKE_MOVE = 'SCAM\n本群混入詐騙，已建立新群重新審核，公告請原成員轉移到新群';
const OTHER = { lookup: { FAKEINVITECODE: 's-other' } };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const notified = (r, id) => r.logs.filter((x) => x.action === 'notified' && x.messageId === id);
const kickComplete = (r, id) => r.removes.some((x) => x.messageId === id)
  && r.logs.some((x) => x.messageId === id && x.kind === 'done-removed' && ['notified', 'outbound-gated', 'notify-failed'].includes(x.action));
const deletedIds = (r) => r.deletes.map((x) => x.messageId).sort();
const noKick = (r) => assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
const noActions = (r) => { assert.equal(r.deletes.length, 0); noKick(r); assert.equal(r.sends.length, 0); };

// ed4a8a5 原始檔案的 Git blob。固定內容物件，避免日後提交候選版後把候選版誤當基準。
// 只讀本機 Git 物件；原檔暫存於每次測試的倉庫內目錄，只改 import 的位置，不改行為。
const ORIGINAL_BLOBS = {
  'guard.mjs': 'bc1610bba462f62ede39bb1b432aee260f55ee48',
  'strong-gate.mjs': 'b94e554dfd7df6dc561c571415feef7924f8d624',
};
const GOLDEN = JSON.parse(readFileSync(new URL('./fixtures/guard-kick-ed4a8a5-1116.json', import.meta.url), 'utf8'));
assert.deepEqual(GOLDEN.sourceBlobs, ORIGINAL_BLOBS);
assert.equal(Object.keys(GOLDEN.cases).length, 9);
const originalSources = new Map();
let originalsAvailable;
function haveOriginalSources() {
  if (originalsAvailable !== undefined) return originalsAvailable;
  try {
    for (const [name, blob] of Object.entries(ORIGINAL_BLOBS)) originalSources.set(name, execFileSync('git', ['cat-file', 'blob', blob], { cwd: ROOT, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
    originalsAvailable = true;
  } catch {
    // shallow checkout／沒有 .git／沒有 Git 時照樣執行九個候選版比較；只有額外重跑原始程式省略。
    originalSources.clear();
    originalsAvailable = false;
  }
  return originalsAvailable;
}
function baselineEntry(dir) {
  const gateFile = join(dir, 'strong-gate.baseline.mjs');
  const guardFile = join(dir, 'guard.baseline.mjs');
  assert.equal(haveOriginalSources(), true);
  const source = (name) => originalSources.get(name);
  const relocate = (text, gateOverride) => text.replace(/from\s+(["'])(\.\/[^"']+)\1/g, (_, _quote, relative) => {
    const target = gateOverride && relative === './strong-gate.mjs' ? gateOverride : join(ROOT, 'guard', relative);
    return `from ${JSON.stringify(pathToFileURL(target).href)}`;
  }).replace('from "ws"', `from ${JSON.stringify(pathToFileURL(join(ROOT, 'guard', 'node_modules', 'ws', 'wrapper.mjs')).href)}`);
  writeFileSync(gateFile, relocate(source('strong-gate.mjs')));
  writeFileSync(guardFile, relocate(source('guard.mjs'), gateFile));
  return guardFile;
}

const normalize = (object, omitted) => Object.fromEntries(Object.entries(object).filter(([key]) => !omitted.has(key)).sort(([a], [b]) => a.localeCompare(b)));
function normalizeLog(entry) {
  const omitted = new Set(['at', 'modelMs', 'reviewMs', 'requestId']);
  // VISION_* 的 seconds 是模型實際耗時；QR 寬限的 seconds 是設定，必須保留比對。
  if (String(entry.verdict ?? '').startsWith('VISION_')) omitted.add('seconds');
  return normalize(entry, omitted);
}
// 11/13 刻意修正日誌標籤：remove() 不再讓上游 entry.action 蓋掉 flagged／removed 等，原值改放 sourceAction；只對「候選版」換回舊形狀再比對（frames 仍嚴格比對）。
const RESTORED_ACTIONS = new Set(['flagged', 'removed', 'failed', 'dry-run', 'kick-suppressed']);
const restoreLabel = (x) => { if (x.sourceAction === undefined || !RESTORED_ACTIONS.has(x.action)) return x; const { sourceAction, ...rest } = x; return { ...rest, action: sourceAction }; };
// 12/2 士軒 16:21「已確認的改成直接寫是詐騙」：只改通知用語（notified 多記 confirmedBy）；候選版換回 ed4a8a5 用語再比對，
// 踢人、刪文、@、引用、其他紀錄仍逐欄嚴格比對（換回只認這四種固定開頭，其餘文字不動）。
const restoreWording = (f) => {
  if (f.type !== 'message:send' || typeof f.text !== 'string' || !f.text.includes('這是詐騙')) return f;
  assert.ok(!f.mentions?.length, `改寫用語的通知帶 @ 時位置會位移，需另行比對：${f.text}`);
  const text = f.text
    .replace(/^⚠️ 反詐小幫手：這是詐騙，已將「(.*?)」移出社群，並刪除那則訊息。/, '⚠️ 反詐小幫手：已將「$1」移出社群，並刪除那則疑似詐騙訊息。')
    .replace(/^⚠️ 反詐小幫手：這是詐騙，已將「(.*?)」移出社群。/, '⚠️ 反詐小幫手：已將「$1」移出社群。')
    .replace(/^⚠️ 反詐小幫手：這是詐騙，已刪除「(.*?)」的訊息。/, '⚠️ 反詐小幫手：已刪除「$1」的疑似詐騙訊息。')
    .replace(/^⚠️ 反詐小幫手：這是詐騙(（[^）]*）)?，處理中。/, '⚠️ 反詐小幫手：這則是疑似詐騙$1，處理中。');
  return { ...f, text };
};
const restoreConfirmedBy = (x) => { if (x.confirmedBy === undefined) return x; const { confirmedBy, ...rest } = x; return rest; };
// 12/4 第三輪 士軒「踢人刪文時一定要告知理由」：已移出／已刪除通知多了「（原因：…）」、判定紀錄多了 kickCategory（可踢類別，通知的理由來源）。
// 候選版把這兩樣拿掉再比對；踢人、刪文、@、引用、其他文字與紀錄仍逐欄嚴格比對。理由本身在 guard-action-reason-20261204 測。
const stripWhy = (f) => (f.type === 'message:send' && typeof f.text === 'string' ? { ...f, text: f.text.replace(/（原因(?:同前一則)?：[^\n]*?）。/, '。') } : f);
const restoreKickCategory = (x) => { if (x.kickCategory === undefined) return x; const { kickCategory, ...rest } = x; return rest; };
function moderationTrace(r, restore = false) {
  return {
    // 唯一移除 requestId；實際送出的文字、mentions、replyTo、刪文與踢人負載皆須相同。
    frames: r.frames.map((f) => (restore ? restoreWording(stripWhy(f)) : f)).map((f) => normalize(f, new Set(['requestId']))),
    // 與排程／模型耗時無關的記錄逐筆比較，排序只消除獨立 callback 的先後差異。
    logs: r.logs.filter((x) => !x.messageId?.startsWith('barrier')).map((x) => (restore ? restoreKickCategory(restoreConfirmedBy(restoreLabel(x))) : x)).map(normalizeLog).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  };
}
async function unchangedKick(caseId, opts, target) {
  const expected = GOLDEN.cases[caseId];
  assert.ok(expected, `缺少基準案例 ${caseId}`);
  assert.ok(expected.frames.some((x) => x.type === 'member:remove' && x.messageId === target), `ed4a8a5 必須真的踢 ${target}，不能用不會踢的對照案例`);
  // 11/26：本函式只驗 ed4a8a5 基準等價；highRisk9（新規則，會改處置順序）關掉，新行為在 guard-high-risk9-1126 與 F12b 測。
  opts = { ...opts, config: { ...opts.config, highRisk9: { enabled: false } } };
  const candidate = await runGuard(opts);
  assert.ok(candidate.logs.some((x) => x.action === 'removed' && x.messageId === target), `${caseId} 候選版必須記 action removed`);
  const trace = moderationTrace(candidate, true);
  // 12/4 第三輪 士軒「踢人刪文時一定要告知理由」：ed4a8a5 有些案例踢了人，「已移出」通知卻被發話閘擋掉（悄悄踢）。
  // 現在一定公告並附理由：先確認真的發了一則帶原因的「已移出」，再把它換回基準的「被擋下」紀錄，其餘仍逐欄嚴格比對。
  const gatedDone = expected.logs.find((x) => x.action === 'outbound-gated' && x.kind === 'done-removed' && x.messageId === target);
  if (gatedDone) {
    const isDone = (f) => f.type === 'message:send' && /已將「.*?」移出社群/.test(f.text ?? '');
    const announced = candidate.sends.filter(isDone);
    assert.equal(announced.length, 1, `${caseId} 踢人後要公告一則「已移出」：${JSON.stringify(candidate.sends)}`);
    assert.match(announced[0].text, /（原因：[^）\n]+/, `${caseId} 公告要帶原因`);
    trace.frames = trace.frames.filter((f) => !isDone(f));
    trace.logs = trace.logs.map((x) => (x.action === 'notified' && x.kind === 'done-removed' && x.messageId === target ? gatedDone : x)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  assert.deepEqual(trace, expected, `${caseId} 候選版與原始基準不同`);
  assert.equal(candidate.logs.some((x) => x.messageId === target && ['foreign-invite-flag', 'same-minute-flag'].includes(x.action)), false);
  if (haveOriginalSources()) {
    const baseline = await runGuard({ ...opts, baseline: true });
    assert.ok(baseline.removes.some((x) => x.messageId === target));
    assert.deepEqual(moderationTrace(baseline), expected, `${caseId} 原始程式重跑與固定基準不同`);
  }
}

function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}

// 合成空白 PNG，沒有邀請、QR 或任何真實圖片內容。
function blankPng() {
  const crc32 = (data) => {
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const name = Buffer.from(type), size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([size, name, data, crc]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(64, 0); header.writeUInt32BE(64, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(64 * 193, 255);
  for (let y = 0; y < 64; y++) rows[y * 193] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

async function runGuard(opts = {}) {
  // 新測試的設定／日誌只放在本倉庫，不寫系統暫存或真實 guard 設定。
  const dir = mkdtempSync(join(ROOT, '.foreign-invite-test-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [], timers = new Set(), heldVision = [];
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, visionCalls = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const image = body.includes('image_url'); if (image) visionCalls++;
      const imageAnswer = opts.visionAnswers?.[visionCalls - 1] ?? opts.visionAnswer ?? FAKE_MOVE;
      const finish = () => {
        res.setHeader('content-type', 'application/json');
        if (opts.unavailable) { res.statusCode = 503; res.end('{}'); }
        else res.end(JSON.stringify({ choices: [{ message: { content: image ? imageAnswer : review ? (opts.reviewAnswer ?? 'SCAM\n測試覆核') : (opts.answer ?? 'OK\n測試正常') } }] }));
        active--; touch();
      };
      if (image && opts.holdVision) heldVision.push(finish); else finish();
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
      else if (f.type === 'message:send') sendReply(opts.failReplyTo?.includes(f.replyTo) ? { type: 'error', ...id, code: 'SEND_FAILED' } : { type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage !== false });
      else if (f.type === 'message:delete') sendReply(opts.failDelete?.includes(f.messageId) ? { type: 'error', ...id, code: opts.failDeleteCode ?? 'TEST_DELETE_FAILED' } : { type: 'message:deleted', ...id }, opts.deleteDelay?.[f.messageId] ?? 0);
      else if (f.type === 'media:fetch') sendReply({ type: 'media', ...id, mime: 'image/png', data: opts.media?.[f.messageId] ?? blankPng() });
      else if (f.type === 'invite:own') sendReply(opts.invites?.failOwn ? { type: 'error', ...id, code: 'TEST_OWN_LOOKUP_FAILED' } : { type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: opts.invites?.own ?? [] });
      else if (f.type === 'invite:lookup') sendReply(opts.invites?.failLookup ? { type: 'error', ...id, code: 'TEST_LOOKUP_FAILED' } : { type: 'invite:lookup', ...id, chatId: f.chatId, found: Boolean(opts.invites?.lookup?.[f.ticket]), squareMid: opts.invites?.lookup?.[f.ticket] });
      else if (f.type === 'notes:list') sendReply({ type: 'notes', ...id, chatId: f.chatId, notes: (opts.notes ?? []).filter((n) => (n.channelId ?? 'cA') === f.chatId) });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
  });
  const snapshot = () => ({ frames, logs: logsAt(logDir), deletes: frames.filter((f) => f.type === 'message:delete'), removes: frames.filter((f) => f.type === 'member:remove'), sends: frames.filter((f) => f.type === 'message:send'), visionCalls });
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
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: Boolean(opts.notes) },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    if (opts.image) { config.qr = { ...config.qr, enabled: true }; config.vision = { enabled: true, action: 'report', llm: model, ...config.vision }; }
    let preload = NET_MOCK;
    if (opts.cloudVision) {
      // 只模擬既有雲端判定分支：此假主機由測試 preload 精確轉回 loopback，沒有 DNS 或對外請求。
      config.vision.llm = { ...model, baseUrl: 'http://fake-vision.invalid/v1' };
      const preloadFile = join(dir, 'fake-cloud-loopback.mjs');
      writeFileSync(preloadFile, `await import(${JSON.stringify(NET_MOCK)});\nconst offlineFetch = globalThis.fetch;\nglobalThis.fetch = (input, init) => {\n  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;\n  const url = new URL(raw);\n  if (url.hostname === 'fake-vision.invalid') { url.host = ${JSON.stringify(`127.0.0.1:${llm.address().port}`)}; return offlineFetch(url, init); }\n  return offlineFetch(input, init);\n};\n`);
      preload = pathToFileURL(preloadFile).href;
    }
    if (opts.notes) writeFileSync(join(logDir, 'notes-seen.json'), JSON.stringify({ baseline: Date.now() - 3_600_000, keys: {} }));
    opts.setup?.(dir, config);
    // 反詐 11/14：刪除節流（預設 3 秒）只在 guard-delete-pace-1114 測；既有 e2e 時序不受影響。
    config.deletePace ??= { minGapMs: 0 };
  config.highRisk9 = { impersonationNarrowScope: false, silentKick: false, purgeSender: false, ...(config.highRisk9 ?? {}) }; // 12/10 起 9 分詐騙踢後不公告、刪光該人訊息（silentKick／purgeSender 預設開）；本檔驗舊行為，關掉。 // 12:07 收窄版預設開；本檔驗的是 9e3b292 舊冒名規則，所以測試設定關掉收窄（新規則見 guard-impinvite-5cat-1127.test.mjs）
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(legacyNotice1214(config)));
    child = spawn(process.execPath, ['--import', preload, opts.baseline ? baselineEntry(dir) : 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const message of opts.live ?? []) send(message);
    await opts.scenario?.({ send, until, flush, snapshot, unsend: (messageId, chatId = 'cA') => sendReply({ type: 'message:unsend', chatId, messageId }), releaseVision: () => heldVision.splice(0).forEach((finish) => finish()) });
    await flush();
    if (opts.done) await until(opts.done, '非同步處理');
    await until(() => !active && !timers.size && Date.now() - lastActivity >= 120, '通知回讀');
    return snapshot();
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

test('F13 出站閘只認 foreignInvite＋review SCAM，踢人分類不變', () => {
  const entry = { score: 7, verdict: 'OK', names: ['群組邀請連結'], foreignInvite: true, review: 'SCAM' };
  assert.equal(strongFeature(entry, { text: TEXT_FAKE }), STRONG_REVIEWED_FOREIGN_INVITE);
  assert.equal(outboundGate(entry, { text: TEXT_FAKE }).send, true);
  for (const review of ['OK', 'UNSURE', 'UNAVAILABLE', undefined]) assert.equal(outboundGate({ ...entry, review }, { text: TEXT_FAKE }).send, false);
  assert.equal(outboundGate({ ...entry, foreignInvite: false }, { text: TEXT_FAKE }).send, false);
  assert.equal(kickCategory({ ...entry, text: TEXT_FAKE }), undefined);
  for (const name of [STRONG_FOREIGN_INVITE, STRONG_SAME_MINUTE]) assert.equal(outboundGate({ names: [name], verdict: 'OK', review: 'OK' }).send, true);
});

for (const [label, options, expectedReview] of [
  ['F1 dtyg 第一層 OK、覆核 SCAM', {}, 'SCAM'],
  ['F2 第一層 OK、覆核 OK', { reviewAnswer: 'OK\n正常' }, 'OK'],
  ['F3 第一層與覆核 HTTP 503 不可用', { unavailable: true }, 'UNAVAILABLE'],
]) test(`${label}：別群直連刪文標注一次、不踢`, async () => {
  const r = await runGuard({ ...options, invites: OTHER, live: [msg('direct', { text: TEXT_FAKE })] });
  assert.deepEqual(deletedIds(r), ['direct']); noKick(r);
  assert.ok(hasLog(r, 'foreign-invite-flag', 'direct'));
  assert.ok(hasLog(r, 'foreign-invite-deleted', 'direct'));
  assert.ok(notified(r, 'direct').length >= 1);
  assert.ok(r.logs.some((x) => x.action === 'foreign-invite-flag' && x.review === expectedReview));
});

test('F4 同人同群 createdAt 前後 60 秒含邊界；不同人／不同群／超過一毫秒及不連鎖', async () => {
  const t = Date.now() - 180_000;
  // Grok Bot 11/15 08:30 裁決後預設同人只標一次；本測試保留 notifyOnce 關閉時的舊行為
  const r = await runGuard({ invites: OTHER, config: { notifyOnce: { enabled: false } }, live: [
    msg('before-out', { text: '大家早安', createdAt: t - 60_001 }),
    msg('before-edge', { text: '大家早安', createdAt: t - 60_000 }),
    msg('before', { text: '大家好', createdAt: t - 30_000 }),
    msg('other-person', { text: '大家好', senderId: 'pElse', createdAt: t - 20_000 }),
    msg('other-chat', { text: '大家好', channelId: 'cB', createdAt: t - 20_000 }),
    msg('anchor', { text: TEXT_FAKE, createdAt: t }),
    msg('after', { text: '大家好', createdAt: t + 30_000 }),
    msg('after-edge', { text: '大家好', createdAt: t + 60_000 }),
    msg('after-out', { text: '大家好', createdAt: t + 60_001 }),
    msg('no-chain', { text: '大家好', createdAt: t + 90_000 }),
  ] });
  assert.deepEqual(deletedIds(r), ['after', 'after-edge', 'anchor', 'before', 'before-edge']); noKick(r);
  // 反詐 11/14 提案（B1）：錨點端整波清理合併成一則 done-deleted-batch（掛錨點、帶 count）；單則晚到照舊逐則標。flag 仍逐則記錄。
  const batches = notified(r, 'anchor').filter((x) => x.kind === 'done-deleted-batch');
  const batched = batches.reduce((n, x) => n + x.count, 0);
  const single = ['before', 'before-edge', 'after', 'after-edge'].filter((id) => notified(r, id).length >= 1).length;
  assert.equal(batched + single, 4, `batched=${batched} single=${single}`);
  assert.ok(batches.length <= 1);
  for (const id of ['before', 'before-edge']) assert.equal(notified(r, id).length, 0, `${id} 已併入整波通知`);
  for (const id of ['before', 'before-edge', 'after', 'after-edge']) {
    assert.ok(r.logs.some((x) => x.action === 'same-minute-flag' && x.messageId === id && x.pairedWith === 'anchor'), id);
  }
});

test('F5 空白合成圖的假搬家模型結果當錨點，回刪同人文字、不碰別人', async () => {
  const t = Date.now();
  const r = await runGuard({ image: true, live: [
    msg('prior', { text: '大家好', createdAt: t - 30_000 }),
    msg('other-reply', { text: '收到', senderId: 'pOtherBot', createdAt: t - 25_000 }),
    msg('picture', { contentType: 'IMAGE', createdAt: t }),
  ], done: (r) => hasLog(r, 'fake-move-image-deleted', 'picture') && hasLog(r, 'same-minute-deleted', 'prior') });
  assert.ok(r.visionCalls > 0); assert.deepEqual(deletedIds(r), ['picture', 'prior']); noKick(r);
  assert.ok(r.logs.some((x) => x.messageId === 'prior' && x.pairedWith === 'picture'));
});

for (const [label, config, fields, history = []] of [
  ['白名單', { whitelist: ['pRegular'] }, {}],
  ['protectedIds（假 Mini）', { protectedIds: [{ note: '假 Mini', ids: ['pRegular'] }] }, {}],
  ['senderRole 管理員', {}, { senderRole: 'coAdmin' }],
  ['另一群學到的管理員', {}, {}, [msg('admin-history', { channelId: 'cB', senderRole: 'coAdmin', text: '大家好' })]],
  ['本帳號', {}, { senderId: 'uMe' }],

  ['notify.admins', { notify: { enabled: true, chats: ['cA'], admins: { cA: [{ id: 'pRegular', name: '群管' }] } } }, {}],
]) test(`F6 ${label}的直連與其他訊息不刪、不標、不踢`, async () => {
  const r = await runGuard({ config, history, invites: OTHER, live: [msg('protected', { ...fields, text: TEXT_FAKE }), msg('protected-other', { ...fields, text: '大家好' })] });
  noActions(r); assert.equal(hasLog(r, 'foreign-invite-flag'), false); assert.equal(hasLog(r, 'same-minute-flag'), false);
});

test('F6 受保護暱稱但 ID 不同（07:35）：邀請只刪不踢，純文字不動', async () => {
  const r = await runGuard({ config: { protectedNames: ['守護長老'] }, invites: OTHER, live: [msg('protected', { senderName: '守護長老', text: TEXT_FAKE }), msg('protected-other', { senderName: '守護長老', text: '大家好' })] });
  assert.ok(r.deletes.some(d => d.messageId === 'protected'));
  assert.equal(r.deletes.some(d => d.messageId === 'protected-other'), false);
  assert.equal(r.removes.length, 0);
  assert.equal(hasLog(r, 'member:remove'), false);
});

for (const [label, invites, config, text = TEXT_FAKE] of [
  ['invite:own 同邀請碼', { own: [INVITE] }, {}],
  ['lookup 同 squareMid', { lookup: { FAKEINVITECODE: 's-cA' } }, {}],
  ['qr.allow 前綴', OTHER, { qr: { enabled: false, allow: ['https://line.me/ti/g2/FAKEINVITECODE'] } }],
  ['無 scheme 的 qr.allow 前綴', OTHER, { qr: { enabled: false, allow: ['https://line.me/ti/g2/FAKEINVITECODE'] } }, INVITE.replace('https://', '')],
  ['混合網址有任一本群邀請', { own: ['https://line.me/ti/g2/FAKEOWN'] }, {}, `${TEXT_FAKE} https://line.me/ti/g2/FAKEOWN`],
]) test(`F7 ${label}不套別群規則`, async () => {
  const r = await runGuard({ invites, config, live: [msg('own', { text })] });
  noActions(r); assert.equal(hasLog(r, 'foreign-invite-flag'), false);
});

for (const [label, config] of [
  ['F8 warnOnly', { groupPolicies: { cA: { warnOnly: true } } }],
  ['F10 noDeleteChats', { questionRedact: { noDeleteChats: ['cA'] } }],
  ['deleteMessage=false', { deleteMessage: false }],
]) test(`${label}：只標一次、不產生錨點`, async () => {
  const t = Date.now();
  const r = await runGuard({ config, live: [msg('before', { text: '大家好', createdAt: t - 30_000 }), msg('direct', { text: TEXT_FAKE, createdAt: t }), msg('after', { text: '大家好', createdAt: t + 30_000 })] });
  assert.equal(r.deletes.length, 0); noKick(r); assert.equal(notified(r, 'direct').length, 1); assert.equal(hasLog(r, 'same-minute-flag'), false);
});
for (const enabled of [true, false]) test(`F11 kill switch：不刪也不標、不產生錨點（outboundGate=${enabled}）`, async () => {
  const t = Date.now();
  const r = await runGuard({ invites: OTHER, config: { enforcement: { killSwitch: true }, outboundGate: { enabled } }, live: [
    msg('before', { text: '大家好', createdAt: t - 30_000 }),
    msg('direct', { text: TEXT_FAKE, createdAt: t }),
    msg('after', { text: '大家好', createdAt: t + 30_000 }),
  ] });
  noActions(r); assert.equal(notified(r, 'direct').length, 0); assert.equal(hasLog(r, 'same-minute-flag'), false);
  assert.ok(hasLog(r, 'foreign-invite-flag', 'direct'));
});
for (const [label, config] of [
  ['excludeChats', { kickScope: { excludeChats: ['cA'] } }],
  ['learnOnly', { groupPolicies: { cA: { learnOnly: true } } }],
  ['learnOnly＋scanNotify＋notify.chats', { groupPolicies: { cA: { learnOnly: true, scanNotify: true } } }],
]) test(`F9 ${label}只記錄、不刪不標`, async () => {
  const r = await runGuard({ config, live: [msg('direct', { text: TEXT_FAKE })] }); noActions(r);
});
test('dryRun 只試跑，不產生同分鐘錨點', async () => {
  const r = await runGuard({ config: { dryRun: true }, live: [msg('direct', { text: TEXT_FAKE }), msg('after', { text: '大家好' })] });
  noActions(r); assert.ok(hasLog(r, 'foreign-invite-dry-run')); assert.equal(hasLog(r, 'same-minute-flag'), false);
});

// 11/26 13:48：踢人群（groupPolicies kickMode=kick）裡非高活躍成員分享別群邀請 → 超高分（踢→回報→刪），見下面 F12b；全域 kick 不在 highRisk9 踢人範圍，照舊。
for (const [label, config] of [
  ['全域 kick', { kickMode: 'kick' }],
  ['per-chat kick（highRisk9 關閉）', { kickMode: 'notify', groupPolicies: { cA: { kickMode: 'kick' } }, highRisk9: { enabled: false } }],
]) test(`F12 ${label}：第一層 OK、覆核 SCAM 原本不踢，新增刪文標注`, async () => {
  const r = await runGuard({ config, live: [msg('direct', { text: TEXT_FAKE })] });
  assert.deepEqual(deletedIds(r), ['direct']); noKick(r);
  assert.ok(hasLog(r, 'foreign-invite-flag', 'direct'));
});

test('F12b per-chat kick：新成員分享別群邀請（11/26 13:48）→ 踢→回報→刪', async () => {
  const r = await runGuard({ config: { kickMode: 'notify', groupPolicies: { cA: { kickMode: 'kick' } } }, live: [msg('direct', { text: TEXT_FAKE })] });
  const kick = r.frames.findIndex((f) => f.type === 'member:remove' && f.messageId === 'direct');
  assert.ok(kick >= 0);
  assert.equal(r.frames[kick].deleteMessage, false);
  const note = r.frames.findIndex((f) => f.type === 'message:send' && /9\.9/.test(f.text ?? ''));
  const del = r.frames.findIndex((f) => f.type === 'message:delete' && f.messageId === 'direct');
  assert.ok(kick < note && note < del, JSON.stringify(r.frames.map((f) => f.type)));
});

test('F14 詢問與 WARNING 提醒不套別群規則；詢問遮蔽不是錨點', async () => {
  const t = Date.now();
  const r = await runGuard({ config: { questionRedact: { enabled: true } }, live: [
    msg('ask-prior', { text: '大家好', createdAt: t - 30_000 }),
    msg('ask', { text: `這是詐騙嗎 ${INVITE}`, createdAt: t }),
    msg('ask-next', { text: '大家好', createdAt: t + 30_000 }),
    msg('warning', { senderId: 'pWarning', text: `請勿加入，小心詐騙 ${INVITE}`, createdAt: t }),
  ] });
  assert.equal(hasLog(r, 'foreign-invite-flag'), false); assert.equal(hasLog(r, 'same-minute-flag'), false); noKick(r);
  assert.ok(deletedIds(r).includes('ask')); assert.ok(r.logs.some((x) => x.action === 'asker-redact' && x.deleted > 0));
  assert.ok(!deletedIds(r).includes('ask-prior')); assert.ok(!deletedIds(r).includes('ask-next'));
});

for (const retry of [false, true]) test(`R2 詢問別群邀請覆核 SCAM：只提醒連結疑似詐騙與不要點、不指控詢問者${retry ? '（引用失敗重試）' : ''}`, async () => {
  const r = await runGuard({ invites: OTHER, failReplyTo: retry ? ['ask'] : [], live: [msg('ask', { senderName: '詢問者甲', text: `這是詐騙嗎 ${INVITE}` })] });
  assert.equal(r.deletes.length, 0); noKick(r);
  assert.ok(notified(r, 'ask').length >= 1);
  const notices = r.sends.filter((f) => f.chatId === 'cA');
  assert.ok(notices.length >= 1);
  for (const { text } of notices) {
    assert.match(text, /連結|網址/); assert.match(text, /詐騙/); assert.match(text, /不要點/);
    assert.doesNotMatch(text, /詢問者甲|發文者|詐騙者|移出|對象：/);
  }
  if (retry) { assert.ok(notices.some((f) => f.replyTo === 'ask')); assert.ok(notices.some((f) => !f.replyTo)); }
});

for (const [label, policy] of [
  ['excludeChats', { kickScope: { excludeChats: ['cA'] } }],
  ['kill switch', { enforcement: { killSwitch: true } }],
]) for (const enabled of [true, false]) test(`R2 ${label}：詢問別群邀請的覆核 SCAM 不得繞出通知（outboundGate=${enabled}）`, async () => {
  const r = await runGuard({ invites: OTHER, config: { ...policy, outboundGate: { enabled } }, live: [msg('ask', { text: `這是詐騙嗎 ${INVITE}` })] });
  noActions(r); assert.equal(notified(r, 'ask').length, 0);
});

test('F15 同 messageId 重送不重刪、不重標', async () => {
  const direct = msg('direct', { text: TEXT_FAKE });
  const r = await runGuard({ live: [direct, direct], scenario: async ({ until, send }) => {
    await until((r) => hasLog(r, 'foreign-invite-deleted', 'direct')); send(direct);
  } });
  assert.deepEqual(deletedIds(r), ['direct']); noKick(r);
  assert.equal(r.logs.filter((x) => x.action === 'foreign-invite-flag' && x.messageId === 'direct').length, 1);
  assert.equal(notified(r, 'direct').filter((x) => x.kind === 'done-deleted').length, 1);
});

for (const [label, offset, tag] of [['同分鐘', 1000, 'same-minute'], ['超出 60 秒窗口', 60_001, 'foreign-invite']]) test(`R2 同人同文收回重發：新 messageId 在${label}仍再次刪文與標注`, async () => {
  const t = Date.now() - 120_000;
  let firstNoticeCount;
  // Grok Bot 11/15 08:30 裁決後預設同人只標一次；本測試保留 notifyOnce 關閉時的舊行為
  const r = await runGuard({ invites: OTHER, config: { notifyOnce: { enabled: false } }, live: [msg('original', { text: TEXT_FAKE, createdAt: t })], scenario: async ({ send, until, unsend }) => {
    const first = await until((r) => hasLog(r, 'foreign-invite-deleted', 'original') && notified(r, 'original').length >= 1);
    firstNoticeCount = first.sends.length;
    assert.ok(firstNoticeCount >= 1);
    unsend('original');
    send(msg('reposted', { text: TEXT_FAKE, createdAt: t + offset }));
    await until((r) => hasLog(r, `${tag}-deleted`, 'reposted') && notified(r, 'reposted').length >= 1);
  } });
  assert.deepEqual(deletedIds(r), ['original', 'reposted']); noKick(r);
  assert.ok(r.sends.length > firstNoticeCount);
  // 12/3 起刪文預告（引用原訊息的「處理中」）不再發；重發那則只留「已刪除」結果通知（不引用已刪的訊息）。
  assert.ok(r.sends.slice(firstNoticeCount).some((f) => f.chatId === 'cA' && /已刪除/.test(f.text ?? '')));
  assert.ok(r.sends.every((f) => !/處理中/.test(f.text ?? '')));
  assert.ok(hasLog(r, `${tag}-flag`, 'reposted'));
});

test('R2 詢問同人同文新 messageId 再標、同一 messageId 重送不重標', async () => {
  const first = msg('ask-original', { senderName: '詢問者甲', text: `這是詐騙嗎 ${INVITE}` });
  const second = { ...first, messageId: 'ask-reposted' };
  // Grok Bot 11/15 08:30 裁決後預設同人只標一次；本測試保留 notifyOnce 關閉時的舊行為
  const r = await runGuard({ invites: OTHER, config: { notifyOnce: { enabled: false } }, live: [first], scenario: async ({ send, until, unsend }) => {
    await until((r) => notified(r, 'ask-original').length === 1);
    unsend('ask-original'); send(second);
    await until((r) => notified(r, 'ask-reposted').length === 1);
    send(second);
  } });
  assert.equal(r.deletes.length, 0); noKick(r);
  for (const id of ['ask-original', 'ask-reposted']) {
    assert.equal(notified(r, id).length, 1);
    assert.equal(r.sends.filter((f) => f.chatId === 'cA' && f.replyTo === id).length, 1);
  }
});

test('非同步圖片刪除已在途時，文字錨點不重刪同一圖片', async () => {
  const t = Date.now();
  const r = await runGuard({ image: true, deleteDelay: { picture: 500 }, scenario: async ({ send, until }) => {
    send(msg('picture', { contentType: 'IMAGE', createdAt: t - 20_000 }));
    await until((r) => r.deletes.some((f) => f.messageId === 'picture'), '圖片刪文在途');
    send(msg('direct', { text: TEXT_FAKE, createdAt: t }));
  }, done: (r) => hasLog(r, 'fake-move-image-deleted', 'picture') && hasLog(r, 'foreign-invite-deleted', 'direct') });
  assert.deepEqual(deletedIds(r), ['direct', 'picture']); noKick(r);
  for (const id of ['direct', 'picture']) assert.equal(notified(r, id).filter((x) => x.kind === 'done-deleted').length, 1);
});

test('刪文失敗仍標注失敗、不建立錨點', async () => {
  const r = await runGuard({ failDelete: ['direct'], live: [msg('prior', { text: '大家好' }), msg('direct', { text: TEXT_FAKE }), msg('next', { text: '大家好' })] });
  assert.deepEqual(deletedIds(r), ['direct']); assert.ok(hasLog(r, 'foreign-invite-delete-failed', 'direct')); assert.equal(hasLog(r, 'same-minute-flag'), false); noKick(r);
  assert.ok(notified(r, 'direct').some((x) => x.kind === 'link-delete-failed'));
});

test('成功錨點之後升任管理員、機器人自己送出的 ID、本帳號仍排除', async () => {
  const t = Date.now();
  const r = await runGuard({ live: [msg('anchor', { text: TEXT_FAKE, createdAt: t })], scenario: async ({ until, send }) => {
    await until((r) => hasLog(r, 'foreign-invite-deleted', 'anchor'));
    send(msg('sent1', { text: '大家好', createdAt: t + 1000 }));
    send(msg('promoted', { senderRole: 'coAdmin', text: '大家好', createdAt: t + 2000 }));
    send(msg('own', { senderId: 'uMe', text: '大家好', createdAt: t + 3000 }));
  } });
  assert.deepEqual(deletedIds(r), ['anchor']); noKick(r);
});

for (const [label, text, invites] of [
  ['ti/g unknown', 'https://line.me/ti/g/FAKEGROUP', {}],
  ['R/ti/g unknown', 'https://line.me/R/ti/g/FAKEGROUP', {}],
  ['openchat unknown', 'https://openchat.line.me/join/FAKEOPENCHAT', {}],
  ['lookup 失敗', INVITE, { failLookup: true }],
]) test(`${label}仍算別群直連`, async () => {
  const r = await runGuard({ invites, live: [msg('direct', { text })] }); assert.deepEqual(deletedIds(r), ['direct']); noKick(r);
});

test('ti/p、lin.ee、官方 @ 與短網址展開不重複走別群直連新路徑', async () => {
  const r = await runGuard({ live: [
    msg('friend', { senderId: 'pFriend', text: 'https://line.me/ti/p/FAKEPERSON' }),
    msg('oa', { senderId: 'pOa', text: 'https://lin.ee/FAKEOA' }),
    msg('id', { senderId: 'pId', text: '官方帳號 @FAKEOA' }),
    msg('short', { senderId: 'pShort', text: '分享 reurl.cc/FakeOther1' }),
  ] });
  assert.equal(hasLog(r, 'foreign-invite-flag'), false); assert.ok(hasLog(r, 'short-group-invite-deleted', 'short')); noKick(r);
});

test('已知詐騙碼與冒名＋邀請仍走既有處置', async () => {
  const r = await runGuard({ answer: 'SCAM\n測試', config: { kickMode: 'kick', scamInviteTickets: ['FAKEKNOWN'] }, history: [msg('admin-history', { senderId: 'pAdmin', senderName: '管理員甲', senderRole: 'coAdmin', text: '大家好' })], live: [
    msg('known', { text: 'https://line.me/ti/g2/FAKEKNOWN', senderId: 'pKnown' }),
    msg('impersonator', { senderName: '管理員甲', text: TEXT_FAKE, senderId: 'pImpersonator' }),
  ], done: (r) => r.removes.length === 2 });
  assert.equal(hasLog(r, 'foreign-invite-flag'), false); assert.deepEqual(r.removes.map((x) => x.messageId).sort(), ['impersonator', 'known']);
});

for (const [label, extra, expected] of [
  ['一般作者覆核 SCAM', {}, true],
  ['一般作者覆核 OK', { reviewAnswer: 'OK\n正常' }, false],
  ['保護作者', { config: { whitelist: ['pRegular'] } }, false],
  ['本群連結', { invites: { own: [INVITE] } }, false],
  ['qr.allow', { config: { qr: { enabled: false, allow: ['https://line.me/ti/g2/FAKEINVITECODE'] } } }, false],
]) test(`記事本 ${label}：只允許第1項標注，沒有刪文及錨點`, async () => {
  const r = await runGuard({ ...extra, notes: [{ postId: 'fake-note', authorId: 'pRegular', authorName: '一般成員', text: TEXT_FAKE, createdAt: Date.now() }], live: [msg('neighbor', { text: '大家好' })], done: (r) => r.logs.some((x) => x.action === 'notes-fetched' && x.chatId === 'cB') });
  assert.equal(r.deletes.length, 0); noKick(r); assert.equal(hasLog(r, 'note-notified'), expected); assert.equal(hasLog(r, 'same-minute-flag'), false);
});

for (const [label, policy] of [
  ['excludeChats', { kickScope: { excludeChats: ['cA'] } }],
  ['kill switch', { enforcement: { killSwitch: true } }],
]) for (const enabled of [true, false]) test(`R2 記事本 ${label}：別群邀請覆核 SCAM 不得繞出通知（outboundGate=${enabled}）`, async () => {
  const r = await runGuard({ invites: OTHER, config: { ...policy, outboundGate: { enabled } }, notes: [{ postId: 'fake-note', authorId: 'pRegular', authorName: '一般成員', text: TEXT_FAKE, createdAt: Date.now() }], done: (r) => r.logs.some((x) => x.action === 'notes-fetched' && x.chatId === 'cB') });
  noActions(r); assert.equal(hasLog(r, 'note-notified'), false);
});

test('R2 記事本詢問別群邀請覆核 SCAM：通知只談連結、不指控作者', async () => {
  const r = await runGuard({ invites: OTHER, notes: [{ postId: 'ask-note', authorId: 'pRegular', authorName: '詢問者甲', text: `這是詐騙嗎 ${INVITE}`, createdAt: Date.now() }], done: (r) => r.logs.some((x) => x.action === 'notes-fetched' && x.chatId === 'cB') });
  assert.equal(r.deletes.length, 0); noKick(r); assert.ok(hasLog(r, 'note-notified'));
  const notices = r.sends.filter((f) => f.chatId === 'cA');
  assert.ok(notices.length >= 1);
  for (const { text } of notices) {
    assert.match(text, /連結|網址/); assert.match(text, /詐騙/); assert.match(text, /不要點/);
    assert.doesNotMatch(text, /詢問者甲|發文者|詐騙者|移出|對象：/);
  }
});

for (const [label, policy] of [
  ['excludeChats', { kickScope: { excludeChats: ['cA'] } }],
  ['kill switch', { enforcement: { killSwitch: true } }],
]) test(`R2 記事本 ${label}：獨立既有假搬家強特徵仍可通知`, async () => {
  const r = await runGuard({ invites: OTHER, config: policy,
    notes: [{ postId: 'move-note', authorId: 'pRegular', authorName: '一般成員', text: `本群要搬家了，請加入新群 ${INVITE}`, createdAt: Date.now() }],
    done: (r) => r.logs.some((x) => x.action === 'notes-fetched' && x.chatId === 'cB') });
  assert.equal(r.deletes.length, 0); noKick(r);
  assert.ok(r.logs.some((x) => x.action === 'note-notified' && x.foreignInvite === true && x.review === 'SCAM'));
  assert.ok(r.sends.some((f) => f.chatId === 'cA'));
});

test('帶單 LINE@ 成功刪文也是錨點，鄰文仍只刪不踢', async () => {
  const t = Date.now();
  const r = await runGuard({ config: { bandanLineOa: { deleteMessage: true, probePage: false } }, live: [
    msg('prior', { text: '大家好', createdAt: t - 30_000 }),
    msg('bandan', { text: '老師帶單保證獲利 加官方帳號 https://line.me/R/ti/p/@FAKEOA', createdAt: t }),
    msg('next', { text: '大家好', createdAt: t + 30_000 }),
  ] });
  assert.deepEqual(deletedIds(r), ['bandan', 'next', 'prior']); noKick(r); assert.ok(hasLog(r, 'bandan-line-oa-deleted', 'bandan'));
});

test('看圖模型尚在處理的圖片不被其他錨點提前刪除；完成後只刪一次', async () => {
  const t = Date.now();
  const r = await runGuard({ image: true, holdVision: true, scenario: async ({ send, until, releaseVision }) => {
    send(msg('picture', { contentType: 'IMAGE', createdAt: t - 20_000 }));
    await until((r) => r.visionCalls > 0, '看圖模型在途');
    send(msg('direct', { text: TEXT_FAKE, createdAt: t }));
    const atAnchor = await until((r) => hasLog(r, 'foreign-invite-deleted', 'direct'));
    assert.ok(!atAnchor.deletes.some((f) => f.messageId === 'picture'), '模型仍在處理的圖片不應被回溯刪除');
    send(msg('picture', { contentType: 'IMAGE', createdAt: t - 20_000 }));
    releaseVision();
  }, done: (r) => hasLog(r, 'fake-move-image-deleted', 'picture') });
  assert.deepEqual(deletedIds(r), ['direct', 'picture']); noKick(r);
  assert.equal(notified(r, 'picture').filter((x) => x.kind === 'done-deleted').length, 1);
});

test('帶單舊文已被同分鐘規則刪過，後續 OA 不重刪、不重標、不連鎖', async () => {
  const t = Date.now() - 180_000;
  const r = await runGuard({ config: { bandanLineOa: { deleteMessage: true, probePage: false } }, live: [
    msg('lure', { text: '老師帶單保證獲利，私訊我跟單', createdAt: t }),
    msg('direct', { text: TEXT_FAKE, createdAt: t + 10_000 }),
    msg('oa', { text: 'https://line.me/R/ti/p/@FAKEOA', createdAt: t + 90_000 }),
  ] });
  assert.deepEqual(deletedIds(r), ['direct', 'lure', 'oa']); noKick(r);
  // 反詐 11/14 提案（B1）：lure 是 direct 錨點整波清掉的，改由 direct 的一則 done-deleted-batch（count 1）代表；lure 不再逐則標。
  assert.equal(notified(r, 'lure').filter((x) => x.kind === 'done-deleted').length, 0);
  assert.deepEqual(notified(r, 'direct').filter((x) => x.kind === 'done-deleted-batch').map((x) => x.count), [1]);
  assert.ok(hasLog(r, 'bandan-line-oa-deleted', 'oa'));
});

test('deleteScamLink 成功回執可建立同分鐘錨點', async () => {
  const t = Date.now();
  const r = await runGuard({ answer: 'SCAM\n測試', config: { kickScope: { ordinaryLinkScoreOnly: false }, shortUrlExpand: false }, live: [
    msg('prior', { text: '大家好', createdAt: t - 30_000 }),
    msg('link', { text: '看看 https://fraud.example/long-example-article', createdAt: t }),
    msg('next', { text: '大家好', createdAt: t + 30_000 }),
  ] });
  assert.ok(hasLog(r, 'scam-link-deleted', 'link'));
  assert.deepEqual(deletedIds(r), ['link', 'next', 'prior']); noKick(r);
});

test('已提醒再犯在 notify 模式原本不踢，仍補上別群直連刪文', async () => {
  const r = await runGuard({ config: { kickMode: 'notify', questionRedact: { enabled: true, kickRepeat: true } }, setup: (dir) => {
    writeFileSync(join(dir, 'logs', 'warned-askers.json'), JSON.stringify({ 'cA pRegular': Date.now() - 60_000 }));
  }, live: [msg('direct', { text: TEXT_FAKE })] });
  assert.deepEqual(deletedIds(r), ['direct']); noKick(r); assert.ok(hasLog(r, 'foreign-invite-flag', 'direct'));
});

for (const [label, config] of [
  ['帶單 OA 關閉踢人', { kickMode: 'kick', bandanLineOa: { kick: false, deleteMessage: false, probePage: false } }],
  ['帶單 OA 在 notify 模式', { kickMode: 'notify', bandanLineOa: { deleteMessage: false, probePage: false } }],
]) test(`${label}：舊通知路徑不阻擋新增別群刪文`, async () => {
  const r = await runGuard({ config, live: [msg('mixed', { text: `老師帶單保證獲利 https://line.me/R/ti/p/@FAKEOA ${INVITE}` })] });
  assert.deepEqual(deletedIds(r), ['mixed']); noKick(r); assert.ok(hasLog(r, 'foreign-invite-flag', 'mixed'));
});

test('allChats 在 notify 模式原本不踢，換群直連仍補上刪文', async () => {
  const r = await runGuard({ config: { kickMode: 'notify', kickScope: { allChats: true } }, live: [msg('move', { text: `本群要解散了，請加入新群 ${INVITE}` })] });
  assert.deepEqual(deletedIds(r), ['move']); noKick(r); assert.ok(hasLog(r, 'foreign-invite-flag', 'move'));
});

for (const [label, invites, via] of [
  ['invite:own 失敗', { failOwn: true }, 'no-own-info'],
  ['invite:lookup 失敗', { failLookup: true }, 'lookup-failed'],
  ['invite:lookup 查無資料', {}, 'lookup-not-found'],
]) test(`${label}：unknown 仍刪文，記本群查詢失敗並保留實際來源`, async () => {
  const r = await runGuard({ invites, live: [msg('direct', { text: INVITE })] });
  assert.deepEqual(deletedIds(r), ['direct']); noKick(r);
  const diagnostic = r.logs.find((x) => x.messageId === 'direct' && x.reason === 'own-invite-lookup-failed');
  assert.ok(diagnostic); assert.match(diagnostic.explanation, /本群查詢失敗/); assert.ok(diagnostic.via.includes(via));
});
test('一般群 ti/g 的 unknown 沒有實際查詢，不誤記查詢失敗', async () => {
  const r = await runGuard({ live: [msg('direct', { text: 'https://line.me/ti/g/FAKEGROUP' })] });
  assert.deepEqual(deletedIds(r), ['direct']); noKick(r);
  assert.equal(r.logs.some((x) => x.reason === 'own-invite-lookup-failed'), false);
});

const MOVEDIRECT = `本群要解散了，請加入新群 ${INVITE}`;
for (const [label, options] of [
  ['全域 kick＋雙模型 SCAM', { caseId: 'global-dual-scam', answer: 'SCAM\n測試', config: { kickMode: 'kick' }, text: TEXT_FAKE }],
  ['換群字眼＋allChats 的後段踢人', { caseId: 'late-allchats', config: { kickMode: 'kick', kickScope: { allChats: true } }, text: MOVEDIRECT }],
  ['per-chat kick＋Claude SCAM', { caseId: 'perchat-claude', answer: 'SCAM\n測試', modelName: 'claude-test', config: { kickMode: 'notify', groupPolicies: { cA: { kickMode: 'kick' } } }, text: TEXT_FAKE }],
  ['帶單 OA＋直連的前段踢人', { caseId: 'early-bandan', config: { kickMode: 'kick', bandanLineOa: { probePage: false } }, text: `老師帶單保證獲利 https://line.me/R/ti/p/@FAKEOA ${INVITE}` }],
  ['已提醒再犯＋換群的前段踢人', { caseId: 'warned-repeat', config: { kickMode: 'kick', questionRedact: { enabled: true, kickRepeat: true } }, text: MOVEDIRECT, setup: (dir) => writeFileSync(join(dir, 'logs', 'warned-askers.json'), JSON.stringify({ 'cA pRegular': Date.now() - 60_000 })) }],
]) test(`11:16 基準差異驗證：${label}的踢人、刪文、通知及記錄與 ed4a8a5 相同`, async () => {
  const { text, caseId, ...opts } = options;
  await unchangedKick(caseId, { ...opts, live: [msg('legacy', { text })], done: (r) => kickComplete(r, 'legacy') }, 'legacy');
});

test('11:16 基準差異驗證：同頭像觸發早段 minerKick 仍保留原處置與記錄', async () => {
  await unchangedKick('early-miner', { answer: 'SCAM\n測試', modelName: 'claude-test', config: { kickMode: 'notify', groupPolicies: { cA: { kickMode: 'kick' } } }, live: [
    msg('avatar-seed', { senderId: 'pSeed', senderName: '另一成員', senderPictureId: 'fake-shared-avatar', text: '分享今天午餐心得' }),
    msg('legacy', { senderPictureId: 'fake-shared-avatar', text: TEXT_FAKE }),
  ], done: (r) => kickComplete(r, 'legacy') }, 'legacy');
});

test('11:16 基準差異驗證：先有刪文錨點，再來的雙 SCAM 直連仍照原本踢人', async () => {
  const t = Date.now();
  await unchangedKick('anchor-text', { image: true, answer: 'SCAM\n測試', config: { kickMode: 'kick' }, scenario: async ({ send, until }) => {
    send(msg('anchor', { contentType: 'IMAGE', createdAt: t }));
    await until((r) => hasLog(r, 'fake-move-image-deleted', 'anchor'));
    send(msg('legacy', { text: TEXT_FAKE, createdAt: t + 30_000 }));
  }, done: (r) => kickComplete(r, 'legacy') }, 'legacy');
});

test('11:16 基準差異驗證：圖片錨點後的既有看圖踢人不被同分鐘規則吃掉', async () => {
  const t = Date.now();
  await unchangedKick('anchor-vision', { image: true, cloudVision: true, config: { kickMode: 'kick' }, visionAnswers: [FAKE_MOVE, `SCAM\n帶單老師請加入新群 ${INVITE}`], scenario: async ({ send, until }) => {
    send(msg('anchor', { contentType: 'IMAGE', createdAt: t }));
    await until((r) => hasLog(r, 'fake-move-image-deleted', 'anchor'));
    send(msg('legacy', { contentType: 'IMAGE', createdAt: t + 30_000 }));
  }, done: (r) => kickComplete(r, 'legacy') }, 'legacy');
});

test('11:16 基準差異驗證：QR 寬限期中的既有踢人不被同分鐘規則提前刪文', async () => {
  const t = Date.now();
  const qr = (await QRCode.toBuffer(INVITE, { width: 300 })).toString('base64');
  await unchangedKick('anchor-qr-grace', { image: true, media: { legacy: qr }, invites: OTHER, config: { kickMode: 'kick', qr: { enabled: true, kickOnConfirmed: true }, questionRedact: { enabled: true, qrGraceSeconds: 0.25 } }, scenario: async ({ send, until }) => {
    send(msg('anchor', { contentType: 'IMAGE', createdAt: t }));
    await until((r) => hasLog(r, 'fake-move-image-deleted', 'anchor'));
    send(msg('legacy', { contentType: 'IMAGE', createdAt: t + 30_000 }));
    const waiting = await until((r) => hasLog(r, 'qr-grace', 'legacy'), 'QR 寬限期');
    assert.equal(waiting.deletes.some((x) => x.messageId === 'legacy'), false);
  }, done: (r) => kickComplete(r, 'legacy') }, 'legacy');
});

// ── 反詐 11/14 提案（B1）端對端：刪除節流、守衛端推斷帳號限制 → 冷卻（假 LINE 回 MESSAGE_DELETE_FAILED，不改 LINE 服務）──
const chainLive = (t) => [
  msg('b1', { text: '大家好', createdAt: t - 40_000 }),
  msg('b2', { text: '大家早', createdAt: t - 30_000 }),
  msg('b3', { text: '哈囉', createdAt: t - 20_000 }),
  msg('b4', { text: '午安', createdAt: t - 10_000 }),
  msg('anchor', { text: TEXT_FAKE, createdAt: t }),
];

test('B1-E1 同群剛連刪成功又 MESSAGE_DELETE_FAILED → 推斷帳號限制進冷卻：不再刪下一則、不發刪除失敗、成功的合併一則', async () => {
  const t = Date.now() - 180_000;
  const r = await runGuard({ invites: OTHER, failDelete: ['b3', 'b4'], failDeleteCode: 'MESSAGE_DELETE_FAILED', live: chainLive(t) });
  const cool = r.logs.filter((x) => x.action === 'account-restricted-cooldown');
  assert.equal(cool.length, 1, JSON.stringify(cool));
  assert.equal(cool[0].basis, 'inferred'); assert.equal(cool[0].source, 'message:delete');
  assert.deepEqual(deletedIds(r), ['anchor', 'b1', 'b2', 'b3'], '冷卻後 b4 不送出'); noKick(r);
  assert.ok(r.logs.some((x) => x.action === 'same-minute-skipped' && x.reason === 'account-cooldown'));
  assert.equal(r.logs.filter((x) => x.action === 'notified' && x.kind === 'link-delete-failed').length, 0);
  assert.deepEqual(notified(r, 'anchor').filter((x) => x.kind === 'done-deleted-batch').map((x) => x.count), [2]);
  assert.ok(hasLog(r, 'foreign-invite-flag', 'anchor'), '強特徵 flag 照記');
});

test('B1-E2 對抗：沒管理權限（第一則就 MESSAGE_DELETE_FAILED、前面沒成功刪）不進冷卻，刪除失敗照舊通知', async () => {
  const r = await runGuard({ invites: OTHER, failDelete: ['direct'], failDeleteCode: 'MESSAGE_DELETE_FAILED', live: [msg('direct', { text: TEXT_FAKE })] });
  assert.equal(r.logs.filter((x) => x.action === 'account-restricted-cooldown').length, 0);
  assert.deepEqual(deletedIds(r), ['direct']); noKick(r);
  assert.ok(notified(r, 'direct').some((x) => x.kind === 'link-delete-failed'));
});

test('B1-E3 對抗：同群剛連刪成功，但失敗碼不是 MESSAGE_DELETE_FAILED（如 TEST_DELETE_FAILED）不進冷卻，後面照刪', async () => {
  const t = Date.now() - 180_000;
  const r = await runGuard({ invites: OTHER, failDelete: ['b3'], live: chainLive(t) });
  assert.equal(r.logs.filter((x) => x.action === 'account-restricted-cooldown').length, 0);
  assert.deepEqual(deletedIds(r), ['anchor', 'b1', 'b2', 'b3', 'b4']); noKick(r);
});

test('B1-E4 節流：deletePace.minGapMs=1500 時，連續兩次刪除間隔 ≥ 1.4 秒', async () => {
  const t = Date.now() - 180_000;
  const r = await runGuard({ invites: OTHER, config: { deletePace: { minGapMs: 1500 } }, live: [msg('b1', { text: '大家好', createdAt: t - 10_000 }), msg('anchor', { text: TEXT_FAKE, createdAt: t })], done: (x) => hasLog(x, 'same-minute-deleted', 'b1') });
  assert.deepEqual(deletedIds(r), ['anchor', 'b1']); noKick(r);
  const at = (action, id) => Date.parse(r.logs.find((x) => x.action === action && x.messageId === id).at);
  assert.ok(at('same-minute-deleted', 'b1') - at('foreign-invite-deleted', 'anchor') >= 1400);
});
