// 網路模擬（僅供測試，資料全為假）：11/27 Hao v2＋安全網站。沿用 11/26 超高分 mock，另外讓下列主機回 Cloudflare 挑戰頁（模擬 11/26 20:30 那型）。
// 只用來驗證放行清單是否「只放完整主機名」；不連外網。
import './net-mock-high-risk9-1126.mjs';
const CF_HOSTS = new Set([
  'applealmond.com', 'mobileai.net', 'www.applealmond.com', 'www.mobileai.net',
  'sub.applealmond.com', 'm.mobileai.net', 'www2.applealmond.com',
  'applealmond.com.evil.tld', 'mobileai.net.evil.tld', 'www.applealmond.com.evil.tld', 'www.mobileai.net.evil.tld',
  'notapplealmond.com', 'applealmond.co', 'mobileai.com',
]);
const inner = globalThis.fetch;
globalThis.fetch = async function mockFetchHaoV2(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(raw).hostname.toLowerCase();
  if (CF_HOSTS.has(host)) return new Response('<html><title>Just a moment...</title></html>', { status: 403, headers: { 'content-type': 'text/html', server: 'cloudflare', 'cf-ray': 'x', 'cf-mitigated': 'challenge' } });
  return inner(input, init);
};
