// 網路模擬（僅供測試，資料全為假）：11/27 生圖指令。沿用 11/27 Tao v2 mock（其餘外網一律離線），另外模擬 Agnes 生圖 API。
// AGNES_MOCK：ok（預設）｜http500｜timeout｜badhost｜nourl｜slow（800ms 後 ok）。每次呼叫在 AGNES_MOCK_LOG 記一行 JSON（不記金鑰，只記有沒有 Bearer）。
import { appendFileSync } from 'node:fs';
import './net-mock-tao-v2-benign-1127.mjs';
const inner = globalThis.fetch;
let seq = 0;
globalThis.fetch = async function mockFetchAgnes(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (u.hostname === 'profile.line-scdn.net' || u.hostname === 'obs.line-scdn.net') {
    const mode = process.env.AVATAR_MOCK ?? 'ok';
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(80, 3), Buffer.from([0xff, 0xd9])]);
    if (mode === 'fail') return new Response('nope', { status: 404 });
    if (mode === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    return new Response(jpeg, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': String(jpeg.length) } });
  }
  if (u.hostname === 'platform-outputs.agnes-ai.space') {
    const mode = process.env.AGNES_IMAGE_MOCK ?? 'ok';
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
    if (mode === 'fail') return new Response('nope', { status: 500 });
    if (mode === 'html') return new Response('<html>not an image</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    if (mode === 'huge') return new Response(Buffer.concat([png, Buffer.alloc(2000)]), { status: 200, headers: { 'content-type': 'image/png', 'content-length': '99999999' } });
    if (mode === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    return new Response(png, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } });
  }
  if (u.hostname !== 'apihub.agnes-ai.com') return inner(input, init);
  const mode = process.env.AGNES_MOCK ?? 'ok';
  let body = {};
  try { body = JSON.parse(String(init?.body ?? '{}')); } catch { body = { bad: true }; }
  const auth = String(init?.headers?.Authorization ?? init?.headers?.authorization ?? '');
  const images = Array.isArray(body.extra_body?.image) ? body.extra_body.image : [];
  const entry = { n: ++seq, method: init?.method, path: u.pathname, bearer: /^Bearer \S+$/.test(auth), keyIsTestKey: auth === `Bearer ${process.env.AGNES_TEST_KEY_EXPECT ?? ''}`, contentType: init?.headers?.['Content-Type'], model: body.model, size: body.size, responseFormat: body.extra_body?.response_format, prompt: body.prompt, imageCount: images.length, image0Kind: typeof images[0] === 'string' ? (images[0].startsWith('data:image/') ? images[0].slice(0, images[0].indexOf(';') + 8) : 'url') : undefined, at: Date.now() };
  if (process.env.AGNES_MOCK_LOG) appendFileSync(process.env.AGNES_MOCK_LOG, `${JSON.stringify(entry)}\n`);
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
  const ok = () => json({ data: [{ url: `https://platform-outputs.agnes-ai.space/fake/${seq}.png`, b64_json: '', revised_prompt: '' }], created: 1, task_id: `t${seq}` });
  if (mode === 'http500') return json({ error: { message: 'boom' } }, 500);
  if (mode === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  if (mode === 'badhost') return json({ data: [{ url: 'https://evil.example.test/x.png' }] });
  if (mode === 'nourl') return json({ data: [{ b64_json: 'AAAA' }] });
  if (mode === 'slow') { await new Promise((done) => setTimeout(done, 800)); return ok(); }
  return ok();
};
