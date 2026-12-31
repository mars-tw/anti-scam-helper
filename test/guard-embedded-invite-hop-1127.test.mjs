// 維護者 11/27 12:14「正常網站裡面有 line 連結也要主動展開去看是不是白名單」回歸＋對抗（先寫測試再改程式）。
// 全假資料（假 ID、假邀請碼）、loopback 假 LINE／LLM、mock 展開，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { hr9Config, hr9EmbeddedHopUnread, hr9ExtractEmbeddedLineLinks, hr9LineLinkKind, HR9_CONFIRMED_KICK } from '../guard/high-risk9.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-embedded-invite-hop-1127.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.embedded-hop-1127-'));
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
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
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

const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
const CHATS = ['cA', 'cN', 'cH'];
const cfg = (extra = {}) => ({
  kickMode: 'notify', impersonation: { kick: false, kickWithInvite: false },
  shortUrlGroupInvite: { kickChats: ['cA'] }, scamLink: { deleteOnConfirmed: true }, unrecognizedLink: { enabled: true },
  protectedNames: ['Tao0456'], protectedIds: [{ name: 'Tao0456', ids: ['pTaoReal'] }],
  groupPolicies: { cA: { kickMode: 'kick' } },
  notify: { enabled: true, chats: CHATS, admins: Object.fromEntries(CHATS.map((c) => [c, ADMINS])), cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
  ...extra,
  highRisk9: { curlFallback: false, ...(extra.highRisk9 ?? {}) },
});
const ADMIN_MSGS = CHATS.map((c) => msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
const SELF = CHATS.map((c) => ({ messageId: `self-${c}`, channelId: c, senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }));
const setup = (dir) => writeFileSync(join(dir, 'no-kick-chats'), 'cH\n');
const go = (live, opts = {}) => runGuard({ extraChannels: CHATS.filter((c) => c !== 'cA' && c !== 'cB'), setup, history: SELF, ...opts, config: cfg(opts.config ?? {}), live: [...ADMIN_MSGS, ...live] });
const who = (id) => ({ senderId: `p-${id}`, senderName: `路人${id}` });
const say = (id, text, extra = {}) => msg(id, { channelId: 'cA', ...who(id), text, ...extra });
const deletedIds = (r) => new Set([...r.deletes.map((f) => f.messageId), ...r.removes.filter((f) => f.deleteMessage === true).map((f) => f.messageId)]);
const kickedIds = (r) => new Set(r.removes.map((f) => f.messageId));
const acts = (r, id) => r.logs.filter((x) => x.messageId === id).map((x) => x.action + (x.reason ? `(${x.reason})` : ''));
function noKickNoDelete(r, id) {
  assert.ok(!kickedIds(r).has(id), `不准踢 ${id}\n${acts(r, id)}`);
  assert.ok(!deletedIds(r).has(id), `不准刪 ${id}\n${acts(r, id)}`);
}
function kickAndDelete(r, id) {
  assert.ok(kickedIds(r).has(id), `要踢 ${id}\n${acts(r, id)}`);
  assert.ok(deletedIds(r).has(id), `要刪 ${id}\n${acts(r, id)}`);
}
const hopDone = (...ids) => (s) => ids.every((id) => s.logs.some((x) => x.messageId === id && /high-risk9-embedded-invite-hop|high-risk9-embedded-invite-unread|high-risk9-nonscam-invite$/.test(x.action)));
const reviewOrHop = (...ids) => (s) => ids.every((id) => s.logs.some((x) => x.messageId === id && /high-risk9-embedded-invite-hop|high-risk9-embedded-invite-unread|unrecognized-review/.test(x.action)));

// ── 單元 ──
test('設定預設：embeddedInviteHop 開、最多 3、逾時跟 expandTimeoutMs（預設 5000），上限封頂 5', () => {
  const c = hr9Config();
  assert.equal(c.embeddedInviteHop, true);
  assert.equal(c.embeddedInviteMax, 3);
  assert.equal(c.embeddedInviteTimeoutMs, 5000);
  assert.equal(hr9Config({ embeddedInviteHop: false }).embeddedInviteHop, false);
  assert.equal(hr9Config({ embeddedInviteMax: 99 }).embeddedInviteMax, 5);
  assert.equal(hr9Config({ expandTimeoutMs: 2000 }).embeddedInviteTimeoutMs, 2000);
  assert.equal(hr9Config({ expandTimeoutMs: 2000, embeddedInviteTimeoutMs: 80 }).embeddedInviteTimeoutMs, 80);
});
test('單元：從網頁抽出群邀請、社群、lin.ee、官方帳號；重複與 already 不算；超過上限只記 extra', () => {
  const html = `<p>看 <a href="https://line.me/ti/g2/FkReadGrp1127?utm_source=invitation">群</a>
    還有 https://openchat.line.me/tw/cover/FkCover1127 跟 https://lin.ee/FkOaNorm1127
    以及 line.me/R/ti/p/@fkOaNorm1127 與 https://page.line.me/fkpage1127
    再貼一次 https://line.me/ti/g2/FkReadGrp1127</p>`;
  const v = hr9ExtractEmbeddedLineLinks(html, { max: 3 });
  assert.equal(v.invites.length, 2);
  assert.equal(v.oa.length, 1);
  assert.equal(v.extra, 2);
  assert.equal(hr9LineLinkKind(v.invites[0]), 'invite');
  assert.equal(hr9LineLinkKind('https://lin.ee/FkOaNorm1127'), 'oa');
  const rest = hr9ExtractEmbeddedLineLinks(html, { already: v.all, max: 3 });
  assert.equal(rest.all.length, 2);
  assert.equal(rest.extra, 0);
  const none = hr9ExtractEmbeddedLineLinks(html, { already: [...v.all, ...rest.all], max: 3 });
  assert.deepEqual(none.all, []);
});
test('單元：HTML 跳脫與不是 LINE 的網址不抽；深度只看傳入字串（不遞迴）', () => {
  const html = '<p>見 https://applealmond.com/x?u=https://line.me/ti/g2/FkReadGrp1127&amp;x=1 以及 https://evil.example.test/a</p>';
  const v = hr9ExtractEmbeddedLineLinks(html, { max: 3 });
  assert.equal(v.invites.length, 1);
  assert.ok(v.invites[0].includes('line.me/ti/g2/FkReadGrp1127'));
  assert.equal(v.oa.length, 0);
  assert.equal(hr9ExtractEmbeddedLineLinks('https://applealmond.com/normal', { max: 3 }).all.length, 0);
});
test('單元：讀不到／超過上限且沒確認五類 → hold＋通知；有五類就不 hold', () => {
  assert.deepEqual(hr9EmbeddedHopUnread({ enabled: true, tried: true, unread: 1 }), { hold: true, notify: true, reason: 'unread', confirmed: [] });
  assert.deepEqual(hr9EmbeddedHopUnread({ enabled: true, tried: true, skipped: 5 }), { hold: true, notify: true, reason: 'limit', confirmed: [] });
  const lux = hr9EmbeddedHopUnread({ enabled: true, tried: true, unread: 1, confirmed: ['假精品'] });
  assert.equal(lux.hold, false);
  assert.deepEqual(lux.confirmed, ['假精品']);
  assert.ok(HR9_CONFIRMED_KICK.includes('假精品'));
  assert.equal(hr9EmbeddedHopUnread({ enabled: false, tried: true, unread: 1 }).hold, false);
});

// ── 整合／對抗 ──
test('applealmond 頁內正常群邀請 → 展開一跳後不踢不刪', async () => {
  const r = await go([say('a1', '這篇寫得不錯 https://applealmond.com/normal-group')], { done: hopDone('a1') });
  noKickNoDelete(r, 'a1');
  assert.ok(hasLog(r, 'high-risk9-embedded-invite-hop', 'a1'), acts(r, 'a1').join(','));
  assert.ok(!hasLog(r, 'high-risk9-flag', 'a1'));
});
test('mobileai 頁內正常群邀請 → 展開一跳後不踢不刪', async () => {
  const r = await go([say('a2', '攝影專欄 https://mobileai.net/archives/1')], { done: hopDone('a2') });
  noKickNoDelete(r, 'a2');
  assert.ok(hasLog(r, 'high-risk9-embedded-invite-hop', 'a2'));
});
test('www.applealmond.com 頁內正常群邀請 → 一樣不踢不刪', async () => {
  const r = await go([say('a3', '看 https://www.applealmond.com/normal-group')], { done: hopDone('a3') });
  noKickNoDelete(r, 'a3');
});
test('對抗：一般網站頁內是假精品群邀請 → 照五類刪文＋踢人', async () => {
  const r = await go([say('b1', '開箱 https://blog.example.test/lux')], { done: (s) => kickedIds(s).has('b1') && deletedIds(s).has('b1') });
  kickAndDelete(r, 'b1');
  const flag = r.logs.find((x) => x.action === 'high-risk9-flag' && x.messageId === 'b1');
  assert.ok(flag?.categories?.includes('假精品'), JSON.stringify(flag));
});
test('對抗：一般網站頁內是投資群邀請 → 照五類刪文＋踢人', async () => {
  const r = await go([say('b2', '筆記 https://blog.example.test/stock')], { done: (s) => kickedIds(s).has('b2') && deletedIds(s).has('b2') });
  kickAndDelete(r, 'b2');
  const flag = r.logs.find((x) => x.action === 'high-risk9-flag' && x.messageId === 'b2');
  assert.ok(flag?.categories?.includes('股票推薦群') || flag?.categories?.includes('高獲利老師'), JSON.stringify(flag));
});
test('對抗：applealmond 頁內是假精品群邀請 → 一樣照五類刪踢（白名單站不放行五類）', async () => {
  const r = await go([say('b3', '這篇 https://applealmond.com/lux-group')], { done: (s) => kickedIds(s).has('b3') && deletedIds(s).has('b3') });
  kickAndDelete(r, 'b3');
});
test('讀不到頁內邀請（404）→ 只通知，不刪不踢', async () => {
  const r = await go([say('c1', '看 https://applealmond.com/dead-group')], { done: reviewOrHop('c1') });
  noKickNoDelete(r, 'c1');
  assert.ok(hasLog(r, 'high-risk9-embedded-invite-unread', 'c1') || hasLog(r, 'unrecognized-review', 'c1'), acts(r, 'c1').join(','));
});
test('展開一跳逾時 → 只通知，不刪不踢，而且很快結束', async () => {
  const started = Date.now();
  const r = await go([say('c2', '看 https://applealmond.com/hang-group')], { config: { highRisk9: { embeddedInviteTimeoutMs: 80 } }, done: reviewOrHop('c2') });
  noKickNoDelete(r, 'c2');
  assert.ok(Date.now() - started < 8_000, `逾時處置太慢 ${Date.now() - started}ms`);
});
test('超過上限（一頁 8 個邀請只讀 3 個）→ 不爆、不刪不踢，最多通知', async () => {
  const r = await go([say('d1', '活動 https://applealmond.com/many-groups')], { done: reviewOrHop('d1') });
  noKickNoDelete(r, 'd1');
  const hop = r.logs.find((x) => x.messageId === 'd1' && x.action === 'high-risk9-embedded-invite-hop');
  const unread = r.logs.find((x) => x.messageId === 'd1' && x.action === 'high-risk9-embedded-invite-unread');
  assert.ok((hop?.skipped ?? unread?.skipped ?? 0) >= 5, JSON.stringify({ hop, unread, acts: acts(r, 'd1') }));
});
test('頁內官方帳號（lin.ee）讀到正常帳號頁 → 不踢不刪', async () => {
  const r = await go([say('e1', '活動 https://applealmond.com/oa-normal')], { done: hopDone('e1') });
  noKickNoDelete(r, 'e1');
  assert.ok(hasLog(r, 'high-risk9-embedded-invite-hop', 'e1'));
});
test('對抗：短網址跳到一般站，頁內是假精品群 → 照五類刪踢', async () => {
  const r = await go([say('f1', '看 https://url.kr/HopLux')], { done: (s) => kickedIds(s).has('f1') && deletedIds(s).has('f1') });
  kickAndDelete(r, 'f1');
});
test('對抗：自架轉址到一般站，頁內是假精品群 → 照五類刪踢', async () => {
  const r = await go([say('f2', '看 https://redir.example.test/lux')], { done: (s) => kickedIds(s).has('f2') && deletedIds(s).has('f2') });
  kickAndDelete(r, 'f2');
});
test('對抗：開關 embeddedInviteHop:false → 不展開白名單站頁內邀請（239d766：applealmond 內的五類群也不會讀到）', async () => {
  const r = await go([say('g1', '這篇 https://applealmond.com/lux-group')], { config: { highRisk9: { embeddedInviteHop: false } }, done: (s) => hasLog(s, 'message-handled', 'g1') || hasLog(s, 'high-risk9-expanded', 'g1') || s.logs.some((x) => x.messageId === 'g1') });
  noKickNoDelete(r, 'g1');
  assert.ok(!hasLog(r, 'high-risk9-embedded-invite-hop', 'g1'));
  assert.ok(!kickedIds(r).has('g1'));
});
