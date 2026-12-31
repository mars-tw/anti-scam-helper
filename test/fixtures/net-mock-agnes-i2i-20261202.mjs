// 網路模擬（僅供測試，資料全為假）：12/2 圖生圖。沿用 11/27 Agnes 生圖 mock，再包一層：
// - 每次打 Agnes 在 AGNES_I2I_LOG 記一行 JSON：來源圖張數、各張 Data URI 長度與 mime、body 頂層／extra_body 欄位、prompt（不記金鑰、不記圖內容）。
// - AGNES_MOCK 多 3 種供應商拒絕：refuse400（內容安全）、refuse403、refuse422；回應內文含「安全」字樣與假網址，用來測守衛不把它貼進群、不重試。
// - AVATAR_MOCK 多 2 種：big（600x600 平滑漸層 JPEG，大於 10KB 但壓得下去）、huge（雜訊 JPEG，壓不進 10KB）。
import { appendFileSync } from 'node:fs';
import { makeJpeg } from './i2i-jpeg-20261202.mjs';
import './net-mock-agnes-image-1127.mjs';
const inner = globalThis.fetch;
globalThis.fetch = async function mockFetchI2I(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if ((u.hostname === 'profile.line-scdn.net' || u.hostname === 'obs.line-scdn.net') && ['big', 'huge'].includes(process.env.AVATAR_MOCK ?? '')) {
    const bytes = makeJpeg(process.env.AVATAR_MOCK === 'huge' ? 'noise' : 'smooth');
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': String(bytes.length) } });
  }
  if (u.hostname === 'apihub.agnes-ai.com') {
    let body = {};
    try { body = JSON.parse(String(init?.body ?? '{}')); } catch { body = {}; }
    const imgs = Array.isArray(body.extra_body?.image) ? body.extra_body.image : [];
    if (process.env.AGNES_I2I_LOG) appendFileSync(process.env.AGNES_I2I_LOG, `${JSON.stringify({ n: imgs.length, lens: imgs.map((x) => String(x).length), mimes: imgs.map((x) => /^data:([^;]+);base64,/.exec(String(x))?.[1] ?? 'other'), topKeys: Object.keys(body).sort(), extraKeys: Object.keys(body.extra_body ?? {}).sort(), prompt: body.prompt })}\n`);
    const mode = process.env.AGNES_MOCK ?? 'ok';
    const refuse = { refuse400: 400, refuse403: 403, refuse422: 422 }[mode];
    if (refuse) return new Response(JSON.stringify({ error: { code: 'content_policy_violation', message: 'blocked by safety system https://evil.example.test/why' } }), { status: refuse, headers: { 'content-type': 'application/json' } });
  }
  return inner(input, init);
};
