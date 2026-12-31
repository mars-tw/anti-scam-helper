// 12/2 20:37 生影片失敗處理（維護者 20:35「怎麼製作影片都失敗」；20:33 video-gen-failed stage=create HTTP 503）：純函式測試，全用假 fetch，不連 Agnes。
// 1. 失敗不套冷卻、不扣次數（VideoGenLimiter.release）；2. 交件 429／5xx 等 15–30 秒重試 1 次；3. 錯誤碼與訊息清理後寫記錄、額度用完另回一句。
import assert from 'node:assert/strict';
import test from 'node:test';
import { imageGenConfig } from '../guard/image-gen.mjs';
import { VIDEO_GEN_DEFAULTS, VIDEO_GEN_REPLY, VideoGenLimiter, agnesErrorFields, createVideoTask, createVideoTaskWithRetry, isQuotaError, pollVideoTask, readErrorBody, sanitizeAgnesText, videoGenConfig } from '../guard/video-gen.mjs';

const KEY = 'agnes-test-key-ZZZ999';
const cfg = videoGenConfig({}, imageGenConfig({ enabled: true, chats: ['cA'] }));
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
/** 依序回應的假 fetch；記下每次呼叫的 body。 */
const seqFetch = (...items) => {
  let i = 0; const calls = [];
  const f = async (url, init) => { calls.push({ url, body: init?.body }); const it = items[Math.min(i++, items.length - 1)]; if (it instanceof Error) throw it; return typeof it === 'function' ? it() : it; };
  f.calls = calls; return f;
};
const okTask = () => json({ video_id: 'video_good1', status: 'queued' });
const fakeSleep = () => { const waits = []; const s = async (ms) => { waits.push(ms); }; s.waits = waits; return s; };

test('設定：交件重試等待預設 15～30 秒；config 可調（0～120 秒，min>max 時對調或夾住）', () => {
  assert.equal(VIDEO_GEN_DEFAULTS.createRetrySecondsMin, 15); assert.equal(VIDEO_GEN_DEFAULTS.createRetrySecondsMax, 30);
  assert.equal(cfg.createRetrySecondsMin, 15); assert.equal(cfg.createRetrySecondsMax, 30);
  const c2 = videoGenConfig({ createRetrySecondsMin: 0.2, createRetrySecondsMax: 0.4 }, imageGenConfig({ enabled: true, chats: ['cA'] }));
  assert.equal(c2.createRetrySecondsMin, 0.2); assert.equal(c2.createRetrySecondsMax, 0.4);
  const c3 = videoGenConfig({ createRetrySecondsMin: 999, createRetrySecondsMax: -5 }, imageGenConfig({ enabled: true, chats: ['cA'] }));
  assert.ok(c3.createRetrySecondsMin >= 0 && c3.createRetrySecondsMax <= 120 && c3.createRetrySecondsMin <= c3.createRetrySecondsMax, JSON.stringify(c3));
});

test('交件 503 → 等 15～30 秒（亂數）→ 重試 1 次成功；送出的內容兩次一樣；onRetry 收到狀態與等待毫秒', async () => {
  for (const [r, ms] of [[0, 15000], [0.5, 22500], [1, 30000]]) {
    const f = seqFetch(json({ error: { code: 'service_unavailable', message: 'busy' } }, 503), okTask);
    const sleep = fakeSleep(); const retries = [];
    const res = await createVideoTaskWithRetry({ fetchImpl: f, cfg, apiKey: KEY, prompt: '柴犬', sleep, random: () => r, onRetry: (x) => retries.push(x) });
    assert.equal(res.ok, true); assert.equal(res.videoId, 'video_good1'); assert.equal(res.retried, true); assert.equal(res.firstStatus, 503);
    assert.deepEqual(sleep.waits, [ms]); assert.equal(f.calls.length, 2); assert.equal(f.calls[0].body, f.calls[1].body);
    assert.equal(retries.length, 1); assert.equal(retries[0].status, 503); assert.equal(retries[0].waitMs, ms); assert.equal(retries[0].errorCode, 'service_unavailable');
  }
});

test('交件 429 → 重試 1 次；第二次還是 429／500 → 回第二次的失敗、不再試第三次', async () => {
  for (const second of [429, 500, 502]) {
    const f = seqFetch(json({ error: 'rate' }, 429), json({ error: { message: 'still bad' } }, second), okTask);
    const sleep = fakeSleep();
    const res = await createVideoTaskWithRetry({ fetchImpl: f, cfg, apiKey: KEY, prompt: 'x', sleep, random: () => 0 });
    assert.equal(res.ok, false); assert.equal(res.status, second); assert.equal(res.retried, true); assert.equal(res.firstStatus, 429);
    assert.equal(f.calls.length, 2, '最多交件兩次'); assert.equal(sleep.waits.length, 1); assert.equal(res.errorMessage, 'still bad');
  }
});

test('不重試的情況：成功（拿到 video_id 絕不重送）、400／403／402、網路錯誤、逾時、沒 video_id', async () => {
  const cases = [
    [okTask, true],
    [() => json({ error: { message: 'bad prompt' } }, 400), false],
    [() => json({ error: { message: 'forbidden' } }, 403), false],
    [() => json({ error: { message: 'Insufficient credits' } }, 402), false],
    [new Error('ECONNRESET'), false],
    [new DOMException('t', 'TimeoutError'), false],
    [() => json({ id: 'task_x' }), false],
  ];
  for (const [item, ok] of cases) {
    const f = seqFetch(item, okTask); const sleep = fakeSleep();
    const res = await createVideoTaskWithRetry({ fetchImpl: f, cfg, apiKey: KEY, prompt: 'x', sleep, random: () => 0 });
    assert.equal(res.ok, ok); assert.equal(res.retried, false); assert.equal(f.calls.length, 1, String(item)); assert.deepEqual(sleep.waits, []);
  }
});

test('重試等待用真的計時器時照 config 秒數（測試用 0.05 秒），等待中不另外交件', async () => {
  const c = videoGenConfig({ createRetrySecondsMin: 0.05, createRetrySecondsMax: 0.05 }, imageGenConfig({ enabled: true, chats: ['cA'] }));
  const f = seqFetch(json({}, 503), okTask);
  const t0 = Date.now();
  const res = await createVideoTaskWithRetry({ fetchImpl: f, cfg: c, apiKey: KEY, prompt: 'x' });
  assert.equal(res.ok, true); assert.ok(Date.now() - t0 >= 45, '有等'); assert.equal(f.calls.length, 2);
});

test('錯誤內文：交件失敗帶 errorCode／errorMessage；金鑰、Bearer、sk-、網址、Email、各種 ID 都清掉；最多 300 字', async () => {
  const leak = `quota exceeded key=${KEY} Authorization: Bearer ${KEY} sk-live123secret task_abc123 video_zz9 req_77 c${'a1'.repeat(16)} 0f8fad5b-d4cb-4ad4-a7d4-0c1a2b3c4d5e ab12CD34ef56GH78ij90 a@b.example https://evil.example.test/x ${'長'.repeat(600)}`;
  const res = await createVideoTask({ fetchImpl: async () => json({ error: { code: `plan_limit_${KEY}`, message: leak } }, 503), cfg, apiKey: KEY, prompt: 'x' });
  assert.equal(res.ok, false); assert.equal(res.status, 503);
  const all = `${res.errorCode} ${res.errorMessage}`;
  for (const bad of [KEY, 'Bearer', 'sk-live', 'task_abc', 'video_zz9', 'req_77', 'a1a1a1', '0f8fad5b', 'ab12CD34', 'a@b.example', 'evil.example.test']) assert.ok(!all.includes(bad), `不該有 ${bad}: ${all}`);
  assert.match(res.errorMessage, /^quota exceeded/); assert.ok([...res.errorMessage].length <= 300); assert.ok([...res.errorCode].length <= 80);
  assert.equal(isQuotaError(res), true);
  // 純文字內文、空內文、讀不到內文
  assert.deepEqual(agnesErrorFields('Service Unavailable', KEY), { errorMessage: 'Service Unavailable' });
  assert.deepEqual(agnesErrorFields('', KEY), {}); assert.deepEqual(agnesErrorFields(undefined, KEY), {});
  assert.deepEqual(agnesErrorFields({ code: 'E1', msg: 'nope' }, KEY), { errorCode: 'E1', errorMessage: 'nope' });
  assert.equal(await readErrorBody({ text: async () => { throw new Error('x'); } }), undefined);
  assert.equal(await readErrorBody(new Response('x'.repeat(10_000))).then((t) => t.length), 4096, '最多讀 4KB');
  assert.equal(sanitizeAgnesText(null), undefined);
  // 不是本機金鑰的 Bearer／sk- 也要清掉（只靠金鑰比對不夠）
  const other = sanitizeAgnesText('token rejected: Bearer abc.DEF-ghi_jk and sk-proj-OTHER_9 here', KEY);
  for (const bad of ['Bearer', 'abc.DEF', 'sk-proj', 'OTHER_9']) assert.ok(!other.includes(bad), `不該有 ${bad}: ${other}`);
  assert.match(other, /^token rejected: <auth> and <secret> here$/);
});

test('輪詢失敗也帶錯誤碼／訊息（清理過）：status=failed 與 4xx', async () => {
  const clock = () => { let t = 1_000_000; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
  let c = clock();
  const r1 = await pollVideoTask({ fetchImpl: async () => json({ status: 'failed', error: { code: 'moderation', message: `blocked https://evil.example.test/a video_x1 ${KEY}` } }), cfg, apiKey: KEY, videoId: 'video_1', startedAt: c.now(), now: c.now, sleep: c.sleep });
  assert.equal(r1.code, 'FAILED'); assert.equal(r1.errorCode, 'moderation'); assert.equal(r1.errorMessage, 'blocked <url> <id> <key>');
  c = clock();
  const r2 = await pollVideoTask({ fetchImpl: async () => json({ error: { message: 'Insufficient balance' } }, 403), cfg, apiKey: KEY, videoId: 'video_1', startedAt: c.now(), now: c.now, sleep: c.sleep });
  assert.equal(r2.code, 'HTTP'); assert.equal(r2.status, 403); assert.equal(isQuotaError(r2), true);
});

test('isQuotaError：402、quota／credit／insufficient／balance／plan／limit／額度／餘額算額度用完；rate limit／too many requests、一般錯誤、成功不算', () => {
  for (const r of [{ ok: false, status: 402 }, { ok: false, status: 503, errorMessage: 'Quota exceeded' }, { ok: false, errorCode: 'insufficient_credits' }, { ok: false, errorMessage: 'balance too low' },
    { ok: false, errorMessage: 'your plan does not allow this' }, { ok: false, errorMessage: 'daily limit reached' }, { ok: false, errorMessage: '今日額度已用完' }, { ok: false, errorMessage: '餘額不足' }]) assert.equal(isQuotaError(r), true, JSON.stringify(r));
  for (const r of [{ ok: false, status: 429, errorMessage: 'Rate limit exceeded' }, { ok: false, status: 429, errorMessage: 'Too Many Requests' }, { ok: false, status: 503, errorMessage: 'upstream busy' },
    { ok: false, code: 'TIMEOUT' }, { ok: true, errorMessage: 'quota' }, undefined, null]) assert.equal(isQuotaError(r), false, JSON.stringify(r));
});

test('回覆字句：失敗「暫時做不出來，等一下再試」、額度「今天生影片額度用完了，明天再試」', () => {
  assert.match(VIDEO_GEN_REPLY.failed(), /暫時做不出來，等一下再試/);
  assert.match(VIDEO_GEN_REPLY.quota(), /今天生影片額度用完了，明天再試/);
});

test('VideoGenLimiter.release：撤回這次的冷卻（回到之前的值或刪掉），別的指令後來 accept 過就不動；count 由 take／refund 管', () => {
  let t = Date.parse('2026-12-02T12:00:00Z');
  const L = new VideoGenLimiter({ cooldownSeconds: 180, dailyLimitPerChat: 10, now: () => t });
  assert.equal(L.lastAccepted('cA', 'pU'), undefined);
  L.accept('cA', 'pU'); const at = L.lastAccepted('cA', 'pU'); L.take('cA');
  assert.equal(L.check('cA', 'pU').reason, 'cooldown');
  assert.equal(L.release('cA', 'pU', at, undefined), true); L.refund('cA');
  assert.deepEqual(L.check('cA', 'pU'), { ok: true }, '失敗後馬上可以再下指令'); assert.equal(L.counts.get('cA'), undefined, '次數退回');
  // 之前有一次成功的冷卻：撤回到那一次
  L.accept('cA', 'pU'); const ok1 = L.lastAccepted('cA', 'pU');
  t += 200_000; const prev = L.lastAccepted('cA', 'pU'); L.accept('cA', 'pU'); const at2 = L.lastAccepted('cA', 'pU');
  assert.equal(L.release('cA', 'pU', at2, prev), true); assert.equal(L.lastAccepted('cA', 'pU'), ok1); assert.deepEqual(L.check('cA', 'pU'), { ok: true });
  // 已被別的指令 accept 覆蓋：不動
  t += 1000; L.accept('cA', 'pU'); const at3 = L.lastAccepted('cA', 'pU'); t += 1000; L.accept('cA', 'pU');
  assert.equal(L.release('cA', 'pU', at3, ok1), false); assert.notEqual(L.lastAccepted('cA', 'pU'), ok1);
  assert.equal(L.release('cA', 'pX', undefined, undefined), false);
});
