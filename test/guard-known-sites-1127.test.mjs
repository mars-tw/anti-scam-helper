// 維護者 11/27 22:20「高知名度的不檔」整合測試：share.google 等轉址依落地判斷；鉅亨網等知名站不擋；頁內 LINE 邀請仍檢查。
// 全假資料、loopback 假 LINE／LLM、mock 展開，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-known-sites-1127.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
const noKick = (r) => assert.equal(r.removes.length, 0, JSON.stringify(r.removes));
const noKickNoDelete = (r) => { assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes)); noKick(r); };

function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.known-sites-1127-'));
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
      else if (f.type === 'member:remove' && opts.kickError) sendReply({ type: 'error', ...id, code: opts.kickError, message: 'x' });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage === true });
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
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, ...(opts.reviewModelName ? { model: opts.reviewModelName } : {}), baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      notify: { enabled: true, chats: ['cA', 'cB'], cooldownSeconds: 30, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, ...opts.config,
    };
    opts.setup?.(dir, config);
    config.deletePace ??= { minGapMs: 0 };
    const cfgText = JSON.stringify(config); const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, cfgText);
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

const EXTRA = ['cW', 'cL', 'cX', 'cM'];
const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const cfg = (extra = {}) => ({
  shortUrlLineOa: { kickChats: ['cA'] },
  protectedNames: ['Tao'],
  protectedIds: [{ name: 'Tao', ids: ['pTaoReal'] }],
  groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true }, cL: { learnOnly: true }, cM: { mention: false } },
  kickScope: { excludeChats: ['cX'] },
  questionRedact: { noDeleteChats: ['cB', 'cM'] },
  unrecognizedLink: { enabled: true },
  notify: { enabled: true, chats: ['cA', 'cB', 'cW', 'cL', 'cX', 'cM'], admins: { cA: ADMINS, cB: ADMINS, cW: ADMINS, cM: ADMINS, cX: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
});
const hr9 = (extra = {}) => cfg({ highRisk9: { enabled: true, ...extra } });
const ACT = (dir, config) => {
  writeFileSync(join(dir, 'no-kick'), '');
  const chat = config.chat ?? (config.chat = {});
  const chats = new Set(chat.chats ?? ['cA', 'cB', 'cBarrier', ...EXTRA, 'cH']);
  chat.chats = [...chats];
};
const SELF_ADMIN_H = [{ messageId: 'hSelf', channelId: 'cH', senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }];
const noKickH = (dir, config) => { ACT(dir, config); writeFileSync(join(dir, 'no-kick-chats'), 'cH\n'); };
const goH = (live, opts = {}) => runGuard({ extraChannels: [...EXTRA, 'cH'], setup: noKickH, history: SELF_ADMIN_H, ...opts,
  config: { ...cfg(opts.config ?? {}), notify: { ...cfg().notify, chats: [...cfg().notify.chats, 'cH'], admins: { ...cfg().notify.admins, cH: ADMINS } } }, live });
const H = (id, text, extra = {}) => msg(id, { channelId: 'cH', senderId: `pH${id}`, senderName: `路人${id}`, text, ...extra });
const kickedH = (id) => (s) => s.deletes.some((f) => f.chatId === 'cH' && f.messageId === id);
function assertKickDeleteH(r, id, cat) {
  assert.ok(r.removes.some((f) => f.chatId === 'cH' && f.messageId === id), JSON.stringify(r.removes));
  assert.ok(r.deletes.some((f) => f.chatId === 'cH' && f.messageId === id), JSON.stringify(r.deletes));
  const flag = r.logs.find((x) => x.action === 'high-risk9-flag' && x.messageId === id);
  assert.ok(flag, JSON.stringify(r.logs.filter((x) => x.messageId === id)));
  assert.ok((flag.categories ?? []).includes(cat) || (flag.confirmedCategories ?? []).includes(cat), JSON.stringify(flag));
}
const noHr9 = (r, id) => {
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-flag' && x.messageId === id), JSON.stringify(r.logs.filter((x) => x.messageId === id)));
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-notice-flag' && x.messageId === id));
  assert.equal(r.sends.filter((f) => f.chatId === 'cH').length, 0, JSON.stringify(r.sends));
};

test('share.google 展開到鉅亨網（頁面內文與股票引流相同）→ 不刪、不踢、不標 9.9、記 link-read-normal', async () => {
  const r = await goH([H('ks1', '國際期指即時報價|期貨|鉅亨網 https://share.google/vpCnyes1127')], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'link-read-normal' && x.messageId === 'ks1') });
  noKickNoDelete(r); noHr9(r, 'ks1');
  const ex = r.logs.find((x) => x.action === 'high-risk9-expanded' && x.messageId === 'ks1');
  assert.equal(ex?.reads?.[0]?.domain, 'share.google');
  assert.equal(ex?.reads?.[0]?.final, 'www.cnyes.com');
});

// 12/4：落地頁是一般網頁（頁面裡沒有 LINE 群組邀請）時，內文關鍵字要兩個不同模型都判 SCAM 才算確認；這些「未知股票引流站」讓兩個模型都看出來
// （第一層 fake、覆核 muse-spark-test，不同家族）。模型放行／意見不一見 guard-page-check-captcha-20261204.test.mjs。
const PAGE_SCAM = { pageAnswer: 'SCAM\n測試：頁面是詐騙引流', reviewModelName: 'muse-spark-test' };

test('對照：share.google 展開到未知股票引流站 → 禁踢群仍踢＋刪（股票推薦群）', async () => {
  const r = await goH([H('ks2', '參考 https://share.google/vpStock1127')], { ...PAGE_SCAM, config: hr9(), done: kickedH('ks2') });
  assertKickDeleteH(r, 'ks2', '股票推薦群');
});

test('對抗：share.google 展開到 cnyes.com.evil.xyz（仿冒後綴）→ 仍踢＋刪', async () => {
  const r = await goH([H('ks3', '參考 https://share.google/vpEvil1127')], { ...PAGE_SCAM, config: hr9(), done: kickedH('ks3') });
  assertKickDeleteH(r, 'ks3', '股票推薦群');
});

test('g.co 展開到 maps.google.com → 不刪不踢不標', async () => {
  const r = await goH([H('ks4', '地圖在這 https://g.co/maps1127')], { config: hr9(), done: (s) => s.logs.some((x) => x.action === 'link-read-normal' && x.messageId === 'ks4') });
  noKickNoDelete(r); noHr9(r, 'ks4');
  const ex = r.logs.find((x) => x.action === 'high-risk9-expanded' && x.messageId === 'ks4');
  assert.equal(ex?.reads?.[0]?.domain, 'g.co');
  assert.equal(ex?.reads?.[0]?.final, 'maps.google.com');
});

test('直接貼 moneydj.com（頁面內文是股票引流）→ 高知名度不擋', async () => {
  const r = await goH([H('ks5', '這篇 https://www.moneydj.com/x')], { config: hr9(), done: (s) => s.logs.some((x) => (x.action === 'link-read-normal' || x.action === 'high-risk9-expanded') && x.messageId === 'ks5') });
  noKickNoDelete(r); noHr9(r, 'ks5');
});

test('排除：sites.google.com 股票引流頁 → 不因 google.com 放行，仍踢＋刪', async () => {
  const r = await goH([H('ks6', '看這 https://sites.google.com/view/lure')], { ...PAGE_SCAM, config: hr9(), done: kickedH('ks6') });
  assertKickDeleteH(r, 'ks6', '股票推薦群');
});

test('排除：tally.so 股票引流頁 → 不放行，仍踢＋刪', async () => {
  const r = await goH([H('ks7', '看這 https://tally.so/r/fake')], { ...PAGE_SCAM, config: hr9(), done: kickedH('ks7') });
  assertKickDeleteH(r, 'ks7', '股票推薦群');
});

test('鉅亨網頁內嵌五類邀請（飆股報牌群）→ 仍展開邀請並踢＋刪', async () => {
  const r = await goH([H('ks8', '這篇 https://share.google/vpInvite1127')], { config: hr9(), done: kickedH('ks8') });
  assertKickDeleteH(r, 'ks8', '股票推薦群');
});

test('對抗：鉅亨網頁內嵌一般社群邀請（攝影同好會）→ 不刪不踢不標 9.9', async () => {
  const r = await goH([H('ks9', '這篇 https://share.google/vpNormalInvite1127')], { config: hr9(), done: (s) => s.logs.some((x) => x.messageId === 'ks9' && (x.action === 'high-risk9-embedded-invite-hop' || x.action === 'high-risk9-invite-read' || x.action === 'link-read-normal' || x.action === 'high-risk9-expanded')) });
  await sleep(200);
  noKickNoDelete(r);
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-flag' && x.messageId === 'ks9'), JSON.stringify(r.logs.filter((x) => x.messageId === 'ks9')));
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-notice-flag' && x.messageId === 'ks9'));
  assert.equal(r.sends.filter((f) => f.chatId === 'cH' && /9\.9/.test(f.text)).length, 0, JSON.stringify(r.sends));
});

test('對抗：share.google 展開到 benignDomains 站（techorange.com，非知名站名單）＋股票字眼 → 不刪不踢不標，並清掉落地類別', async () => {
  const r = await goH([H('ks10', '國際期指即時報價 https://share.google/vpBenign1127')], { config: hr9(), done: (s) => s.logs.some((x) => (x.action === 'link-read-normal' || x.action === 'high-risk9-benign-landing-clear' || x.action === 'high-risk9-expanded') && x.messageId === 'ks10') });
  noKickNoDelete(r); noHr9(r, 'ks10');
  const ex = r.logs.find((x) => x.action === 'high-risk9-expanded' && x.messageId === 'ks10');
  assert.equal(ex?.reads?.[0]?.domain, 'share.google');
  assert.equal(ex?.reads?.[0]?.final, 'www.techorange.com');
  assert.ok(!r.logs.some((x) => x.action === 'high-risk9-flag' && x.messageId === 'ks10'));
});

test('對抗：share.google 展開到 LINE 群組邀請（飆股報牌群）→ 仍照舊踢＋刪', async () => {
  const r = await goH([H('ks11', '參考 https://share.google/vpLine1127')], { config: hr9(), done: kickedH('ks11') });
  assertKickDeleteH(r, 'ks11', '股票推薦群');
});
