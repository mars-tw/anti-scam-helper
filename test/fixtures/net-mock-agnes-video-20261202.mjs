// 網路模擬（僅供測試，資料全為假）：12/2 生影片。沿用 12/2 圖生圖 mock（其餘外網一律離線），另外模擬 Agnes 影片 API：
// POST https://apihub.agnes-ai.com/v1/videos（交件）與 GET https://apihub.agnes-ai.com/agnesapi?video_id=&model_name=（輪詢）。
// AGNES_VIDEO_MOCK：ok（第 2 次輪詢完成）｜refuse400／refuse403（交件被拒，內文含假網址）｜create500｜create429｜createTimeout｜noid｜
//   fail（輪詢回 failed，內文含假網址）｜slow（永遠 in_progress）｜poll429（前 2 次 429 再完成）｜poll404｜badhost｜nourl｜slowcreate（交件 1.5 秒）。
//   12/2 20:37 加：create503once（第 1 次交件 503、第 2 次成功）｜create503always｜create503quota｜create402｜create503leak（內文夾金鑰／Bearer／sk-／ID／網址）。
//   12/2 22:06 加：queueFull（前 AGNES_VIDEO_QUEUE_FAILS 次 503 queue full 再成功）｜queueFullAlways｜queueThen400。
// 另外模擬成品 mp4 下載（https://*.agnes-ai.space/…/*.mp4，AGNES_VIDEO_DL）。
// AGNES_VIDEO_LOG：每次呼叫記一行 JSON（交件記 model／mode／size／seconds／n／參考圖數與種類／prompt；輪詢記 video_id 與 model_name；只記有沒有 Bearer，不記金鑰）。
import { appendFileSync } from 'node:fs';
import './net-mock-agnes-i2i-20261202.mjs';
const inner = globalThis.fetch;
const polls = new Map();
let seq = 0;
let createCalls = 0;
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const log = (entry) => { if (process.env.AGNES_VIDEO_LOG) appendFileSync(process.env.AGNES_VIDEO_LOG, `${JSON.stringify({ ...entry, at: Date.now() })}\n`); };
globalThis.fetch = async function mockFetchVideo(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (u.hostname.endsWith('agnes-ai.space') && u.pathname.endsWith('.mp4')) {
    // 影片成品下載：AGNES_VIDEO_DL＝ok（小 MP4）｜big（超過 1 MB）｜notmp4（HTML）｜m4a（音訊 MP4）｜http404｜timeout
    const dl = process.env.AGNES_VIDEO_DL ?? 'ok';
    log({ kind: 'download', host: u.hostname, mode: dl });
    if (dl === 'http404') return new Response('nope', { status: 404 });
    if (dl === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    if (dl === 'notmp4') return new Response('<html>not a video</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    const brand = dl === 'm4a' ? 'M4A ' : 'isom';
    const body = Buffer.concat([Buffer.alloc(4), Buffer.from(`ftyp${brand}`), Buffer.alloc(dl === 'big' ? 1_100_000 : 4000, 7)]);
    body.writeUInt32BE(16, 0);
    return new Response(body, { status: 200, headers: { 'content-type': 'video/mp4' } });
  }
  if (u.hostname !== 'apihub.agnes-ai.com' || (u.pathname !== '/v1/videos' && u.pathname !== '/agnesapi')) return inner(input, init);
  const mode = process.env.AGNES_VIDEO_MOCK ?? 'ok';
  const auth = String(init?.headers?.Authorization ?? init?.headers?.authorization ?? '');
  if (u.pathname === '/v1/videos') {
    let body = {};
    try { body = JSON.parse(String(init?.body ?? '{}')); } catch { body = { bad: true }; }
    const images = Array.isArray(body.images) ? body.images : [];
    log({ kind: 'create', method: init?.method, bearer: /^Bearer \S+$/.test(auth), model: body.model, mode: body.mode, size: body.size, seconds: body.seconds, n: body.n, aspect: body.aspect_ratio, keys: Object.keys(body).sort(), imagesN: images.length, imageKinds: images.map((x) => (/^data:([^;]+);base64,/.exec(String(x))?.[1] ?? 'other')), prompt: body.prompt });
    if (mode === 'refuse400' || mode === 'refuse403') return json({ code: 'content_policy_violation', message: 'blocked by safety system https://evil.example.test/why' }, mode === 'refuse400' ? 400 : 403);
    createCalls += 1;
    // 12/2 20:37：交件 503 一次後成功／一直 503 帶額度訊息／402 點數不足／503 內文夾金鑰與 ID（測日誌清理）。
    if (mode === 'create503once' && createCalls === 1) return json({ error: { code: 'service_unavailable', message: 'upstream busy, try later' } }, 503);
    // 12/2 22:06：排隊滿（503「video queue is full, please retry later」）前 AGNES_VIDEO_QUEUE_FAILS 次（預設 4），之後成功；queueFullAlways 一直滿；queueThen400 滿 3 次後回 400。
    const queueFails = Number(process.env.AGNES_VIDEO_QUEUE_FAILS ?? 4);
    const queueFull = () => json({ error: { code: 'queue_full', message: 'video queue is full, please retry later' } }, 503);
    if (mode === 'queueFull' && createCalls <= queueFails) return queueFull();
    if (mode === 'queueFullAlways') return queueFull();
    if (mode === 'queueThen400') return createCalls <= 3 ? queueFull() : json({ error: { code: 'invalid_request', message: 'bad prompt' } }, 400);
    if (mode === 'create503always') return json({ error: { code: 'service_unavailable', message: 'upstream busy' } }, 503);
    if (mode === 'create503quota') return json({ error: { code: 'quota_exceeded', message: 'Daily free quota exhausted for this plan' } }, 503);
    if (mode === 'create402') return json({ error: { message: 'Insufficient credits' } }, 402);
    if (mode === 'create503leak') return json({ error: { code: 'internal', message: `boom key=${process.env.AGNES_API_KEY} Authorization: Bearer ${process.env.AGNES_API_KEY} sk-live123secret task_abc123 video_zz9 https://evil.example.test/x ${'很長'.repeat(300)}` } }, 503);
    if (mode === 'create500') return json({ error: 'boom' }, 500);
    if (mode === 'create429') return json({ error: 'rate' }, 429);
    // 12/4 整支自動重做：前 2 次交件 500（第 1 支的交件＋快速重試都失敗），第 3 次起成功。
    if (mode === 'create500twice' && createCalls <= 2) return json({ error: { code: 'internal', message: 'boom' } }, 500);
    if (mode === 'createTimeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    if (mode === 'noid') return json({ id: 'task_x', status: 'queued' });
    if (mode === 'slowcreate') await new Promise((done) => setTimeout(done, 1500));
    const id = `video_fake${++seq}`;
    polls.set(id, 0);
    return json({ id: `task_fake${seq}`, task_id: `task_fake${seq}`, video_id: id, object: 'video', model: body.model, status: 'queued', progress: 0, seconds: body.seconds, size: body.size });
  }
  const id = u.searchParams.get('video_id');
  const n = (polls.get(id) ?? 0) + 1;
  polls.set(id, n);
  log({ kind: 'poll', bearer: /^Bearer \S+$/.test(auth), videoId: id, modelName: u.searchParams.get('model_name'), n });
  const done = (url) => json({ id: 'task_x', object: 'video', status: 'completed', progress: 100, seconds: '5', size: '720P', url, error: null, expires_at: null });
  if (mode === 'poll404') return json({ error: 'not found' }, 404);
  // 12/4 整支自動重做：第 1 支做到一半供應商回 failed（暫時性，不是內容問題），之後的照常完成。
  if (mode === 'failOnce' && id === 'video_fake1' && n >= 2) return json({ id: 'task_x', status: 'failed', progress: 100, error: { message: 'render node crashed, please retry' } });
  if (mode === 'poll429' && n <= 2) return json({ error: 'rate' }, 429);
  if (mode === 'slow') return json({ id: 'task_x', status: 'in_progress', progress: 10 });
  if (mode === 'fail' && n >= 2) return json({ id: 'task_x', status: 'failed', progress: 100, error: { message: 'Invalid reference media https://evil.example.test/why' } });
  if (n < 2 && mode !== 'poll429') return json({ id: 'task_x', status: 'in_progress', progress: 40 });
  if (mode === 'badhost') return done('https://evil.example.test/v.mp4');
  if (mode === 'nourl') return json({ id: 'task_x', status: 'completed', progress: 100 });
  if (mode === 'fail') return json({ id: 'task_x', status: 'in_progress', progress: 40 });
  return done(`https://platform-outputs.agnes-ai.space/fake/${id}.mp4`);
};
