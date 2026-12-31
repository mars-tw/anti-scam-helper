// 網路模擬（僅供測試）：guard-e2e 用的假邀請碼（ExtGroup999、FakeGroup0001…）在真的 LINE 都是 404；
// 這裡直接回 404，不靠外網，免得沙箱沒網路／網路慢時，讀邀請頁拖長處理時間（固定等待的 e2e 在高負載下會等不到動作）。其他網址照舊。
const inner = globalThis.fetch;
globalThis.fetch = async function mockFetchE2eLineInvite(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let u; try { u = new URL(raw); } catch { return inner(input, init); }
  if ((u.hostname === 'line.me' || u.hostname === 'www.line.me') && /^\/ti\/g2\//.test(u.pathname)) return new Response('', { status: 404 });
  return inner(input, init);
};
