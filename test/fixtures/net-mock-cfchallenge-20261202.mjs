// 12/2 cf-challenge 用語測試用網路模擬：沿用 high-risk9 假展開，另把 is.gd 回 Cloudflare 挑戰頁（對應 17:42 短網址被擋）。全假資料，不連外網。
import './net-mock-high-risk9-1126.mjs';
const prev = globalThis.fetch;
globalThis.fetch = async function mockCfChallengeFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(raw).hostname;
  if (host === 'is.gd') {
    return new Response('<html><title>Just a moment...</title></html>', { status: 403, headers: { 'content-type': 'text/html', server: 'cloudflare', 'cf-ray': 'x', 'cf-mitigated': 'challenge' } });
  }
  return prev(input, init);
};
