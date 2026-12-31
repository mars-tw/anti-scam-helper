// 12/2 22:06 生影片交件排隊自動重試（維護者「請自動重試」；整天交件都回 503「video queue is full, please retry later」）：純函式測試，假時鐘＋假 fetch，不連 Agnes。
import assert from 'node:assert/strict';
import test from 'node:test';
import { imageGenConfig } from '../guard/image-gen.mjs';
import { VIDEO_GEN_DEFAULTS, VIDEO_GEN_REPLY, createVideoTaskQueued, isQueueRetryable, videoGenConfig } from '../guard/video-gen.mjs';

const KEY = 'agnes-test-key-QQQ111';
const IMG = imageGenConfig({ enabled: true, chats: ['cA'] });
// 12/10 起排隊重試預設 300 秒；下面的排隊時間軸測試沿用 12/2 的 120 秒（測的是排隊機制，不是間隔）。
const cfg = videoGenConfig({ queueRetryIntervalSeconds: 120 }, IMG);
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const full = () => json({ error: { code: 'queue_full', message: 'video queue is full, please retry later' } }, 503);
const quota = () => json({ error: { code: 'quota_exceeded', message: 'Daily quota exhausted' } }, 503);
const ok = (n = 1) => () => json({ video_id: `video_ok${n}`, status: 'queued' });
/** 假時鐘：sleep 只推進時間。 */
const clock = () => { let t = 5_000_000; const waits = []; return { now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; }, waits, get t() { return t; } }; };
/** 依序回應的假 fetch（最後一個重複）；記下每次呼叫的時間與 body。 */
const seq = (c, ...items) => { let i = 0; const calls = []; const f = async (url, init) => { calls.push({ at: c.now(), body: init?.body }); const it = items[Math.min(i++, items.length - 1)]; if (it instanceof Error) throw it; return it(); }; f.calls = calls; return f; };
const run = (c, f, extra = {}) => createVideoTaskQueued({ fetchImpl: f, cfg, apiKey: KEY, prompt: '柴犬奔跑', sleep: c.sleep, now: c.now, random: () => 0, ...extra });

test('設定：排隊每 300 秒重試（12/10 起，原本 120 秒）、最多 30 分鐘（預設）；config 可調，0＝關閉排隊；超出範圍用預設', () => {
  // 12/10（維護者「生影每五分鐘重試」）：排隊重試間隔 120 → 300 秒。
  assert.equal(VIDEO_GEN_DEFAULTS.queueRetryIntervalSeconds, 300); assert.equal(VIDEO_GEN_DEFAULTS.queueMaxMinutes, 30);
  { const d = videoGenConfig({}, IMG); assert.equal(d.queueRetryIntervalSeconds, 300); assert.equal(d.queueMaxMinutes, 30); }
  const c2 = videoGenConfig({ queueRetryIntervalSeconds: 0.5, queueMaxMinutes: 0.1 }, IMG); assert.equal(c2.queueRetryIntervalSeconds, 0.5); assert.equal(c2.queueMaxMinutes, 0.1);
  assert.equal(videoGenConfig({ queueMaxMinutes: 0 }, IMG).queueMaxMinutes, 0);
  const bad = videoGenConfig({ queueRetryIntervalSeconds: -1, queueMaxMinutes: 999 }, IMG); assert.equal(bad.queueRetryIntervalSeconds, 300); assert.equal(bad.queueMaxMinutes, 30);
  assert.equal(videoGenConfig({ queueRetryIntervalSeconds: '60' }, IMG).queueRetryIntervalSeconds, 300);
});

test('回覆字句', () => {
  assert.equal(VIDEO_GEN_REPLY.queued(), '影片排隊中，會自動重試，做好會貼上來。');
  assert.equal(VIDEO_GEN_REPLY.queueBusy(), '前一支還在排隊，等一下。');
  assert.equal(VIDEO_GEN_REPLY.queueGaveUp(), '今天 Agnes 排隊太擠，生影片做不出來，等一下再試。');
});

test('isQueueRetryable：429／5xx 且不是額度才算排隊滿；額度、400、網路錯誤、逾時、成功都不算', () => {
  for (const r of [{ ok: false, status: 503, errorMessage: 'video queue is full, please retry later' }, { ok: false, status: 502 }, { ok: false, status: 500 }, { ok: false, status: 429, errorMessage: 'Rate limit exceeded' }]) assert.equal(isQueueRetryable(r), true, JSON.stringify(r));
  for (const r of [{ ok: false, status: 503, errorMessage: 'Daily quota exhausted' }, { ok: false, status: 503, errorCode: 'insufficient_balance' }, { ok: false, status: 402 }, { ok: false, status: 400 }, { ok: false, code: 'NETWORK' }, { ok: false, code: 'TIMEOUT' }, { ok: true, status: 200 }, null]) assert.equal(isQueueRetryable(r), false, JSON.stringify(r));
});

test('一直排隊滿：快速重試 15 秒 1 次（沿用 20:37）→ 回「排隊中」一次 → 每 120 秒交件 → 第一次失敗後 30 分鐘內最後一次，之後放棄（QUEUE_GAVE_UP）', async () => {
  const c = clock(); const f = seq(c, full); const queued = []; const retries = [];
  const t0 = c.t;
  const r = await run(c, f, { onQueued: (x) => queued.push(x), onRetry: (x) => retries.push(x) });
  assert.equal(r.ok, false); assert.equal(r.code, 'QUEUE_GAVE_UP'); assert.equal(r.queued, true); assert.equal(r.status, 503);
  assert.equal(queued.length, 1, '「排隊中」只回一次'); assert.equal(queued[0].status, 503);
  // 第 1 次 t0；快速重試 t0+15s；之後每 120 秒：15+120n ≤ 1800 → n=14
  assert.deepEqual(c.waits, [15_000, ...Array(14).fill(120_000)]);
  assert.equal(f.calls.length, 16); assert.equal(r.attempts, 16);
  assert.deepEqual(f.calls.map((x) => x.at - t0), [0, 15_000, ...Array.from({ length: 14 }, (_, i) => 15_000 + 120_000 * (i + 1))]);
  assert.ok(f.calls.at(-1).at - t0 <= 30 * 60_000, '最後一次交件在 30 分鐘內'); assert.ok(c.t - t0 <= 30 * 60_000, '總等待不超過 30 分鐘');
  assert.equal(retries.filter((x) => x.phase === 'quick').length, 1); assert.equal(retries.filter((x) => x.phase === 'queue').length, 14);
  assert.equal(r.errorCode, 'queue_full'); assert.match(r.errorMessage, /queue is full/);
  assert.ok(new Set(f.calls.map((x) => x.body)).size === 1, '每次交件內容一樣');
});

test('快速重試的亂數仍是 15–30 秒（random=1 → 30 秒），排隊期限從第一次失敗算', async () => {
  const c = clock(); const f = seq(c, full);
  const r = await run(c, f, { random: () => 1 });
  assert.equal(c.waits[0], 30_000); assert.equal(c.waits.length, 1 + 14); // 30+120n ≤ 1800 → n=14
  assert.equal(r.code, 'QUEUE_GAVE_UP');
});

test('排隊中第 5 次交件拿到 video_id → 立刻回成功、之後絕不再交件；排隊旗標 queued', async () => {
  const c = clock(); const f = seq(c, full, full, full, full, ok(5), ok(6)); const queued = [];
  const r = await run(c, f, { onQueued: (x) => queued.push(x) });
  assert.equal(r.ok, true); assert.equal(r.videoId, 'video_ok5'); assert.equal(r.attempts, 5); assert.equal(r.queued, true); assert.equal(r.retried, true);
  assert.equal(f.calls.length, 5, '拿到 video_id 後沒有再送'); assert.equal(queued.length, 1);
  assert.deepEqual(c.waits, [15_000, 120_000, 120_000, 120_000]);
});

test('快速重試就成功：不進排隊、不回「排隊中」（＝20:37 原行為）', async () => {
  const c = clock(); const f = seq(c, full, ok(2)); const queued = [];
  const r = await run(c, f, { onQueued: (x) => queued.push(x) });
  assert.equal(r.ok, true); assert.equal(r.queued, false); assert.equal(r.attempts, 2); assert.equal(queued.length, 0); assert.equal(f.calls.length, 2);
});

test('額度用完（503 內文 quota）：維持現狀——快速重試 1 次後就回失敗，不排隊、不回「排隊中」', async () => {
  const c = clock(); const f = seq(c, quota); const queued = [];
  const r = await run(c, f, { onQueued: (x) => queued.push(x) });
  assert.equal(r.ok, false); assert.equal(r.queued, false); assert.equal(f.calls.length, 2); assert.equal(queued.length, 0); assert.deepEqual(c.waits, [15_000]);
  assert.equal(r.errorCode, 'quota_exceeded');
  // 先排隊滿、快速重試變額度 → 也不排隊
  const c2 = clock(); const f2 = seq(c2, full, quota); const q2 = [];
  const r2 = await run(c2, f2, { onQueued: (x) => q2.push(x) });
  assert.equal(r2.queued, false); assert.equal(f2.calls.length, 2); assert.equal(q2.length, 0);
  // 排隊中途變額度 → 立刻停
  const c3 = clock(); const f3 = seq(c3, full, full, full, quota, ok());
  const r3 = await run(c3, f3);
  assert.equal(r3.ok, false); assert.equal(r3.queued, true); assert.equal(f3.calls.length, 4); assert.equal(r3.errorCode, 'quota_exceeded');
});

test('不是暫時性錯誤就不重試：第一次 400／403／402、網路錯誤、逾時、沒 video_id → 只交 1 次', async () => {
  for (const it of [() => json({ error: { message: 'bad' } }, 400), () => json({}, 403), () => json({ error: { message: 'Insufficient credits' } }, 402), new Error('ECONNRESET'), new DOMException('t', 'TimeoutError'), () => json({ id: 'task_x' })]) {
    const c = clock(); const f = seq(c, it, ok()); const queued = [];
    const r = await run(c, f, { onQueued: (x) => queued.push(x) });
    assert.equal(r.ok, false); assert.equal(f.calls.length, 1); assert.deepEqual(c.waits, []); assert.equal(queued.length, 0);
  }
});

test('快速重試或排隊中遇到網路錯誤／逾時（任務可能已建立）→ 立刻停、不再送；排隊中遇 400 也停', async () => {
  let c = clock(); let f = seq(c, full, new Error('ECONNRESET'), ok());
  let r = await run(c, f); assert.equal(r.code, 'NETWORK'); assert.equal(f.calls.length, 2); assert.equal(r.queued, false);
  c = clock(); f = seq(c, full, full, full, new DOMException('t', 'TimeoutError'), ok());
  r = await run(c, f); assert.equal(r.code, 'TIMEOUT'); assert.equal(f.calls.length, 4); assert.equal(r.queued, true);
  c = clock(); f = seq(c, full, full, () => json({ error: { message: 'bad prompt' } }, 400), ok());
  r = await run(c, f); assert.equal(r.status, 400); assert.equal(f.calls.length, 3); assert.equal(r.queued, true);
});

test('canQueue()=false（已有別支在排隊）或 queueMaxMinutes=0 → 快速重試後就回失敗，不進排隊', async () => {
  let c = clock(); let f = seq(c, full); const queued = [];
  let r = await run(c, f, { canQueue: () => false, onQueued: (x) => queued.push(x) });
  assert.equal(r.ok, false); assert.equal(r.queued, false); assert.equal(f.calls.length, 2); assert.equal(queued.length, 0);
  c = clock(); f = seq(c, full);
  r = await createVideoTaskQueued({ fetchImpl: f, cfg: videoGenConfig({ queueMaxMinutes: 0 }, IMG), apiKey: KEY, prompt: 'x', sleep: c.sleep, now: c.now, random: () => 0 });
  assert.equal(r.queued, false); assert.equal(f.calls.length, 2); assert.equal(r.status, 503);
});

test('stopped() 為真就停（回 STOPPED、不再交件）；第一次就成功不等待', async () => {
  const c = clock(); let n = 0; const f = seq(c, full);
  const r = await run(c, f, { stopped: () => ++n > 3 });
  assert.equal(r.code, 'STOPPED'); assert.ok(f.calls.length <= 4);
  const c2 = clock(); const f2 = seq(c2, ok());
  const r2 = await run(c2, f2);
  assert.equal(r2.ok, true); assert.equal(r2.attempts, 1); assert.equal(r2.queued, false); assert.deepEqual(c2.waits, []);
});

test('onQueued 先等它完成（群裡先回「排隊中」）才開始排隊重試；onQueued／onRetry 丟例外不影響流程', async () => {
  const c = clock(); const order = []; const f = seq(c, full, full, ok(3));
  const r = await run(c, f, { onQueued: async () => { await Promise.resolve(); order.push(`queued@${f.calls.length}`); throw new Error('x'); }, onRetry: () => { throw new Error('y'); } });
  assert.equal(r.ok, true); assert.deepEqual(order, ['queued@2']); assert.equal(f.calls.length, 3);
});
