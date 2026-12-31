// 11/26 20:32「不要亂標註連結」：link-read.mjs 純函式與 fetch 包裝的單元測試（全假資料、不連外網；假 spawn）。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createCurlFetch, needsFallback, parseCurlOutput, readInvitePage, withCurlFallback } from '../guard/link-read.mjs';
import { expandUrlSafe } from '../guard/shop.mjs';

const res = (status, headers = {}, body = '') => new Response(body || null, { status, headers });
const cfRes = () => res(403, { server: 'cloudflare', 'cf-mitigated': 'challenge', 'content-type': 'text/html' }, '<title>Just a moment...</title>');
const okHtml = (title) => res(200, { 'content-type': 'text/html' }, `<html><head><title>${title}</title></head><body>x</body></html>`);
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
function fakeSpawn(output, calls = []) {
  return (cmd, args) => {
    calls.push([cmd, ...args]);
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.kill = () => {};
    setImmediate(() => { child.stdout.end(Buffer.from(output)); setImmediate(() => child.emit('close', 0)); });
    return child;
  };
}

test('parseCurlOutput：取最後一段標頭（跳過 100 Continue），body 原樣', () => {
  const p = parseCurlOutput('HTTP/1.1 100 Continue\r\n\r\nHTTP/2 200\r\ncontent-type: text/html\r\nserver: cloudflare\r\n\r\n<title>好</title>');
  assert.equal(p.status, 200);
  assert.deepEqual(p.headers[0], ['content-type', 'text/html']);
  assert.equal(p.body.toString(), '<title>好</title>');
  assert.equal(parseCurlOutput('garbage'), undefined);
});
test('needsFallback：Cloudflare 挑戰／403／≥400／例外要重試；200、3xx 不用', () => {
  assert.equal(needsFallback(undefined), true);
  assert.equal(needsFallback(cfRes()), true);
  assert.equal(needsFallback(res(503, { 'cf-ray': 'x' })), true);
  assert.equal(needsFallback(res(404)), true);
  assert.equal(needsFallback(okHtml('a')), false);
  assert.equal(needsFallback(res(302, { location: 'https://x.example.test/' })), false);
});
test('withCurlFallback：Node 被擋 → 用 curl 的 200；curl 也擋 → 回 Node 原回應；Node 正常 → 不叫 curl', async () => {
  const log = [];
  let curlCalls = 0;
  const f1 = withCurlFallback(async () => cfRes(), async () => { curlCalls++; return okHtml('正常'); }, { onFallback: (x) => log.push(x) });
  const r1 = await f1('https://a.example.test/');
  assert.equal(r1.status, 200); assert.equal(log[0].used, 'curl');
  const f2 = withCurlFallback(async () => cfRes(), async () => cfRes());
  assert.equal((await f2('https://a.example.test/')).status, 403);
  const f3 = withCurlFallback(async () => okHtml('ok'), async () => { curlCalls++; return okHtml('x'); });
  await f3('https://a.example.test/');
  assert.equal(curlCalls, 1);
  const f4 = withCurlFallback(async () => { throw new TypeError('reset'); }, async () => okHtml('救回'));
  assert.equal((await f4('https://a.example.test/')).status, 200);
  const f5 = withCurlFallback(async () => { throw new TypeError('reset'); }, async () => { throw new TypeError('curl fail'); });
  await assert.rejects(f5('https://a.example.test/'), /reset/);
});
test('createCurlFetch：擋內網、擋保留網域與文件 IP；釘 IP（--resolve）、不跟轉址、只 http(s)', async () => {
  const calls = [];
  const cf = createCurlFetch({ resolve: publicDns, spawnImpl: fakeSpawn('HTTP/2 200\r\ncontent-type: text/html\r\n\r\n<title>t</title>', calls) });
  const r = await cf(new URL('https://real-site.tw/p?q=1'));
  assert.equal(r.status, 200); assert.equal(await r.text(), '<title>t</title>');
  const args = calls[0];
  assert.ok(args.includes('--resolve') && args[args.indexOf('--resolve') + 1] === 'real-site.tw:443:93.184.216.34');
  assert.ok(args.includes('--max-redirs') && args[args.indexOf('--max-redirs') + 1] === '0');
  assert.equal(args[args.length - 1], 'https://real-site.tw/p?q=1'); assert.equal(args[args.length - 2], '--');
  await assert.rejects(createCurlFetch({ resolve: async () => [{ address: '10.0.0.5' }], spawnImpl: fakeSpawn('') })('https://intranet.tw/'), /blocked/);
  await assert.rejects(createCurlFetch({ resolve: publicDns, spawnImpl: fakeSpawn('') })('https://x.example.test/'), /reserved/);
  await assert.rejects(createCurlFetch({ resolve: async () => [{ address: '203.0.113.10' }], spawnImpl: fakeSpawn('') })('https://url.kr/x'), /blocked/);
  await assert.rejects(createCurlFetch({ resolve: publicDns, spawnImpl: fakeSpawn('') })('file:///etc/passwd'), /unsupported/);
  await assert.rejects(createCurlFetch({ resolve: publicDns, spawnImpl: fakeSpawn('') })('https://u:p@real-site.tw/'), /unsupported/);
});
test('expandUrlSafe＋fallback：Node 拿到 Cloudflare 挑戰頁、curl 拿到正常頁 → kind=ok、html 有標題', async () => {
  const fetchImpl = withCurlFallback(async () => cfRes(), async () => okHtml('果仁科技媒體'));
  const e = await expandUrlSafe('https://real-site.tw/posts/1', { fetchImpl, resolve: publicDns });
  assert.equal(e.kind, 'ok'); assert.match(e.html, /果仁科技媒體/);
  const e2 = await expandUrlSafe('https://real-site.tw/posts/1', { fetchImpl: async () => cfRes(), resolve: publicDns });
  assert.equal(e2.kind, 'cf-challenge');
});
test('readInvitePage：讀 og:title／og:description；LINE 通用標題或 404 算讀不到；不離開 line.me', async () => {
  const og = (t, d) => res(200, { 'content-type': 'text/html' }, `<meta property="og:title" content="${t}"><meta property="og:description" content="${d}">`);
  const a = await readInvitePage('https://line.me/ti/g2/FkA', { fetchImpl: async () => og('飆股報牌群', '每日明牌') });
  assert.deepEqual([a.ok, a.title, a.description], [true, '飆股報牌群', '每日明牌']);
  const b = await readInvitePage('https://line.me/ti/g2/FkB', { fetchImpl: async () => og('LINE OPENCHAT', '') });
  assert.equal(b.ok, false);
  const c = await readInvitePage('https://line.me/ti/g2/FkC', { fetchImpl: async () => res(404, { 'content-type': 'text/html' }, 'x') });
  assert.equal(c.ok, false);
  const d = await readInvitePage('https://line.me/ti/g2/FkD', { fetchImpl: async () => res(302, { location: 'https://evil.example.test/' }) });
  assert.equal(d.reason, 'left-line');
  assert.equal((await readInvitePage('https://news.example.test/a')).reason, 'not-invite');
});

test('enforcement gate：highRisk9Confirmed 只在呼叫端逐筆授權（excepted）時略過 GUARD_NO_KICK_CHATS 與 kickNote；kill switch、受保護 ID 照擋', async () => {
  const { makeEnforcementGate } = await import('../guard/enforcement-gate.mjs');
  const frame = { type: 'member:remove', chatId: 'cH', messageId: 'm1' };
  const mk = (extra = {}) => makeEnforcementGate({ kickModeOf: () => 'notify', noKickState: () => ({ global: false, chats: new Set(['cH']) }), noAutoKickChats: new Set(['cH']), protectedIds: new Set(['pAdm']), ...extra });
  assert.equal(mk().check(frame, { senderId: 'pBad', highRisk9Confirmed: true }).reason, 'no-kick-switch', '沒有逐筆授權不能略過');
  const g = mk({ kickExceptionOf: () => true });
  assert.equal(g.check(frame, { senderId: 'pBad' }).reason, 'no-kick-switch', '沒有 confirmed 旗標照擋');
  assert.equal(g.check(frame, { senderId: 'pBad', highRisk9Confirmed: true }).allow, true);
  assert.equal(g.check(frame, { senderId: 'pAdm', highRisk9Confirmed: true }).reason, 'protected-id');
  assert.equal(mk({ kickExceptionOf: () => true, killSwitch: () => true }).check(frame, { senderId: 'pBad', highRisk9Confirmed: true }).reason, 'kill-switch');
});
test('PORN_STRONG 福利：福利片／福利姬／宅男福利算；「範例福利社」「員工福利」不算', async () => {
  const { hr9Categories } = await import('../guard/high-risk9.mjs');
  for (const t of ['免費看福利片 加LINE', '福利姬直播 私訊我', '宅男福利 https://x.example.test/']) assert.ok(hr9Categories(t, { nonBenignLink: true }).includes('色情'), t);
  for (const t of ['🎈範例福利社—交流群 https://x.example.test/', '公司員工福利很好 https://x.example.test/', '福利社今天有新品 加我']) assert.ok(!hr9Categories(t, { nonBenignLink: true }).includes('色情'), t);
});
test('HR9_CONFIRMED_KICK 只有維護者 21:01 點名的五類（新群、假精品、色情福利、換群、投資群＝股票推薦群＋高獲利老師），不含假旅行團／假超商／假名人', async () => {
  const { HR9_CONFIRMED_KICK } = await import('../guard/high-risk9.mjs');
  assert.deepEqual([...HR9_CONFIRMED_KICK].sort(), ['新群', '假精品', '色情', '換群', '股票推薦群', '高獲利老師'].sort());
});
