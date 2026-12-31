// 2026-12-04 礦工群漏刪：11/30 13:18、12/02 17:42「假群組公告」（規則 6 分、一般成員、沒有連結、第一層與覆核都判 SCAM）
// 只走通知又被出站閘擋下，訊息留在群裡。修正：踢人群（groupPolicies kickMode=kick）規則 6 分以上＋兩層都判詐騙 → 只刪不踢。
// 全假資料（假 ID、假暱稱）、loopback 假 LINE／LLM，不連外網。線上原文不在日誌（只存 textHash／字數），這裡依規則命中形狀重建。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { makeRuleScorer } from '../guard/rules.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-shorturl-lineoa-1112.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.miner-dual-scam-1204-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [], timers = new Set();
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: review ? (opts.reviewAnswer ?? 'SCAM\n測試覆核') : (opts.answer ?? 'SCAM\n測試第一層') } }] }));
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
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: [], hasMore: false });
      else if (f.type === 'message:send') sendReply({ type: 'sent', ...id, messageId: `sent${++sequence}` });
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cW', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: opts.modelName ?? 'gpt-6.1-terra', apiKeyEnv: '', timeoutSeconds: 2 };
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, baseUrl: `http://127.0.0.1:${review.address().port}/v1`, model: opts.reviewModelName ?? 'grok-4.7-build-fast' },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      groupPolicies: { cA: { kickMode: 'kick' }, cW: { warnOnly: true } },
      notify: { enabled: true, chats: ['cA', 'cB', 'cW'], cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, highRisk9: { enabled: false }, deletePace: { minGapMs: 0 }, ...opts.config,
    };
    opts.setup?.(dir, config);
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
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
    return { ...snapshot(), output };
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

// 規則只命中「假群組公告」6 分、沒有連結（同 12/02 17:42 線上紀錄的形狀）。
const FAKE_MOVE = '本群即將搬到新群，請大家重新加入';
const deletedIds = (r) => [...r.deletes.map((x) => x.messageId), ...r.removes.filter((x) => x.deleteMessage).map((x) => x.messageId)];
const noDelete = (r) => { assert.deepEqual(deletedIds(r), [], JSON.stringify(r.frames.filter((f) => f.type !== 'history:fetch'))); assert.equal(r.removes.length, 0); };

test('12/02 17:42 案：踢人群、第一層 GPT（不是 Claude）＋覆核都判 SCAM、假群組公告 6 分 → 刪文、不踢', async () => {
  const r = await runGuard({ live: [msg('m1202', { text: FAKE_MOVE })], done: (x) => x.deletes.length >= 1 });
  assert.deepEqual(r.deletes.map((x) => x.messageId), ['m1202']);
  assert.equal(r.removes.length, 0, '只刪不踢');
  const flag = r.logs.find((x) => x.action === 'kick-group-dual-scam-flag');
  // 12/4 自動切換：GPT 跟 Claude 一樣算強的第一層 → 先判踢，沒有群組連結不在可踢範圍 → 只刪不踢（out-of-scope 那條）。
  assert.equal(flag?.via, 'out-of-scope'); assert.equal(flag?.score, 6); assert.equal(flag?.model, 'gpt-6.1-terra');
  assert.ok(hasLog(r, 'kick-group-dual-scam-deleted', 'm1202'));
  assert.ok(!hasLog(r, 'suspect-flag', 'm1202'), '不再只走通知');
});

test('同一則、第一層是 Claude：判踢但不在可踢範圍（沒有群組連結）→ 一樣刪文、不踢', async () => {
  const r = await runGuard({ modelName: 'claude-haiku-5-5', live: [msg('mClaude', { text: FAKE_MOVE })], done: (x) => x.deletes.length >= 1 });
  assert.deepEqual(r.deletes.map((x) => x.messageId), ['mClaude']);
  assert.equal(r.removes.length, 0);
  assert.ok(hasLog(r, 'kick-out-of-scope'));
  assert.equal(r.logs.find((x) => x.action === 'kick-group-dual-scam-flag')?.via, 'out-of-scope');
});

test('一般守護群（不是踢人群）：同一則照舊不刪', async () => {
  const r = await runGuard({ live: [msg('mB', { channelId: 'cB', text: FAKE_MOVE })] });
  noDelete(r);
  assert.ok(!hasLog(r, 'kick-group-dual-scam-flag'));
});

test('覆核判 OK：不刪', async () => {
  const r = await runGuard({ reviewAnswer: 'OK\n測試正常', live: [msg('mOk', { text: FAKE_MOVE })] });
  noDelete(r);
});

test('第一層判 UNSURE：不刪', async () => {
  const r = await runGuard({ answer: 'UNSURE\n測試不確定', live: [msg('mUnsure', { text: FAKE_MOVE })] });
  noDelete(r);
});

test('規則不到 6 分（投資帶單＋私下聯繫 4 分）兩層 SCAM：不刪', async () => {
  const r = await runGuard({ live: [msg('mLow', { text: '老師帶單穩賺，想跟的私訊我' })] });
  noDelete(r);
});

test('提醒大家的轉述：不刪', async () => {
  const r = await runGuard({ live: [msg('mWarn', { text: '提醒大家小心，有人發假公告說本群要移至新群，那是詐騙不要相信' })] });
  noDelete(r);
});

test('管理員發的：不刪', async () => {
  const r = await runGuard({ live: [msg('mAdm', { senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: FAKE_MOVE })] });
  noDelete(r);
});

test('按群停踢旗標（GUARD_NO_KICK_CHATS 含這群）：緊急煞車照舊，不刪', async () => {
  const r = await runGuard({ setup: (dir) => writeFileSync(join(dir, 'no-kick-chats'), 'cA\n'), live: [msg('mNoKick', { text: FAKE_MOVE })] });
  noDelete(r);
});

test('只警告群（warnOnly）：不刪', async () => {
  const r = await runGuard({ live: [msg('mW', { channelId: 'cW', text: FAKE_MOVE })] });
  noDelete(r);
});

// 12/04 02:08 假管理員帳號在礦工三群貼的遷移公告（線上原文，沒有連結、沒有個資）。舊規則 0 分（用「移駕新社群」「本社群停用」
// 「新社群已經開好」避開了「移到新群」「舊群停用」「新 N 群」這些寫法），兩層模型都判 SCAM 也只記錄。
const MIGRATE_1204 = '🚨🚨🚨\n重要提醒公告！\n\n1.新社群已經開好，請各位撥空移駕新社群，轉移期入群題目比較簡單，之後會提升一點難度，請大家把握時間\n\n2.麻煩大家先進新社群，12/4起，本社群停用，轉移期過後，我就不會再管理本社群，大家可以選擇退出，謝謝大家協助轉告！🙏';
const score = makeRuleScorer([], { scamDomains: [], scamInviteTickets: [] });
const rule = (text) => score({ senderName: '一般成員' }, text);

test('規則：12/04 遷移公告與拆開的寫法都算「假群組公告」6 分', () => {
  for (const t of [MIGRATE_1204, '新社群已經開好，請大家移駕', '12/4起，本社群停用', '請各位撥空移駕新社群', '新群開好了，快來']) {
    const r = rule(t);
    assert.ok(r.names.includes('假群組公告'), `${t} → ${JSON.stringify(r.names)}`);
    assert.equal(r.score, 6, t);
  }
});

test('規則：一般聊天不因新寫法加分', () => {
  for (const t of ['我昨天加入了一個新社群，大家可以聊股票', '這個社群好熱鬧', '本群規定：禁止廣告與私訊推銷', '原來這群組這麼多人',
    '新群組成立大會在下週', '移駕到餐廳吃飯', '下週一起，本群改成每天早上發早報', '從今天開始，本群禁止貼連結', '新社群活動很好玩']) {
    const r = rule(t);
    assert.ok(!r.names.includes('假群組公告'), `${t} → ${JSON.stringify(r.names)}`);
  }
});

test('兩層都是同一家族模型（Claude、GPT 都沒額度、Grok 兩層都答）→ 只算一個意見，不刪', async () => {
  const r = await runGuard({ modelName: 'grok-4.7-build-fast', reviewModelName: 'grok-4.7-build-fast', live: [msg('mSame', { text: FAKE_MOVE })] });
  noDelete(r);
  assert.ok(!hasLog(r, 'kick-group-dual-scam-flag'));
});

test('12/4 自動切換：只剩 Meta 時兩個不同 Meta 模型都判 SCAM → 算兩個意見，照樣刪文（不踢）', async () => {
  const r = await runGuard({ modelName: 'muse-spark-1.3-contributor', reviewModelName: 'muse-wonder-1.0', live: [msg('mMeta', { text: FAKE_MOVE })], done: (x) => x.deletes.length >= 1 });
  assert.deepEqual(r.deletes.map((x) => x.messageId), ['mMeta']);
  assert.equal(r.removes.length, 0);
});

test('規則：學習資料裡漏掉的換群寫法（進入二群、只接受原成員、被詐騙爆破申請第二個群）補成「假群組公告」，一般提到二群不算', () => {
  for (const t of ['麻 煩 大 家 進入二 群 謝 謝 ！', '🎉🎉🎉🎉 現有群組已被詐騙長期爆破,如若大家不想被廣告襲擾,可申請進入第二個群 【注:此群只接受原成員進入】', '原成員還未進入的請盡快加入，明天統一核准']) {
    assert.ok(rule(t).names.includes('假群組公告'), t);
  }
  for (const t of ['我在二群看過這個問題', '二群的人比較多', '我加入二群了', '滿了的話可以加入二群', '原來成員這麼多', '廣告太多了，大家小心', '最近機器人洗版好煩']) {
    assert.ok(!rule(t).names.includes('假群組公告'), t);
  }
});

test('12/04 02:08 案：踢人群、第一層 GPT＋覆核都判 SCAM 的遷移公告 → 刪文、不踢', async () => {
  const r = await runGuard({ live: [msg('m1204', { senderName: '管理員ㅤ', text: MIGRATE_1204 })], done: (x) => x.deletes.length >= 1 });
  assert.deepEqual(r.deletes.map((x) => x.messageId), ['m1204']);
  assert.equal(r.removes.length, 0);
  assert.ok(hasLog(r, 'kick-group-dual-scam-deleted', 'm1204'));
});

// 12/4 第三輪（維護者「踢人刪文時一定要告知理由」）：只刪不踢也要在群裡講原因；以前這則「已刪除」通知會因為沒有強特徵被發話閘擋掉（悄悄刪）。
test('只刪不踢：刪完一定公告，而且寫出白話理由（假群組）', async () => {
  const r = await runGuard({ live: [msg('m-why', { text: FAKE_MOVE })], done: (x) => x.deletes.length >= 1 && x.sends.some((f) => f.chatId === 'cA') });
  assert.deepEqual(r.deletes.map((x) => x.messageId), ['m-why']);
  assert.equal(r.removes.length, 0);
  const notice = r.sends.filter((f) => f.chatId === 'cA');
  assert.equal(notice.length, 1, JSON.stringify(r.sends));
  assert.match(notice[0].text, /這是詐騙，已刪除「[^」]+」的訊息（原因：假群組：謊稱要搬家或另開新群，拉人到非白名單群組；兩個 AI 都判定是詐騙）。/);
  assert.doesNotMatch(notice[0].text, /https?:|line\.me/);
  assert.ok(!r.logs.some((x) => x.action === 'outbound-gated' && x.kind === 'done-deleted'), '完成通知不能被發話閘擋掉');
});
