// 12/4（維護者「檢查一下確認詐騙邏輯，遇到人機驗證的怎麼辦，正常一頁式 或是正常新聞或購物站怎麼辦？」）
// 1. 一般網頁（不是 LINE 邀請頁／官方帳號頁、頁面裡也沒有 LINE 群組邀請）內文命中超高分類別關鍵字，不再單獨「確認」（確認＝有權限的群直接踢）；
//    交兩個模型看「訊息＋頁面摘要」：都判 SCAM（不同模型、強第一層或別家覆核）才確認；有人判 OK、沒人判 SCAM＝放行；其他＝不刪不踢、交人工看。
// 2. 人機驗證：Cloudflare 以外的驗證牆（Turnstile／reCAPTCHA／hCaptcha 擋在前面、DataDome、PerimeterX、AWS WAF、DDoS-Guard、Vercel、滑塊…，回 200 也算）
//    ＝讀不到網站內容 → @管理員人工看（不刪不踢），不再當「讀到正常網頁」拿掉網址分數；假人機驗證（Win＋R 貼上指令）另外警告。
// 全假資料（假 ID、假網域 .example.test）、loopback 假 LINE／LLM、mock 網路，不連外網。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from '../guard/node_modules/ws/wrapper.mjs';
import { captchaWallKind, classifyFetch, isChallengeKind, unrecognizedLinkAction } from '../guard/kick-scope.mjs';
import { hr9Categories, hr9PageExcerpt, hr9PlainWebPage, hr9Unrecognized, landingText } from '../guard/high-risk9.mjs';
import { pageCategoriesVerdict } from '../guard/policy.mjs';
import { CAPTCHA_REVIEW_HEAD, FAKE_CAPTCHA_REVIEW_HEAD, PAGE_UNVERIFIED_REVIEW_HEAD, unrecognizedReviewHead } from '../guard/notice-wording.mjs';
import { expandUrlSafe } from '../guard/shop.mjs';

const doc = (head, body) => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const long = (s, times) => Array.from({ length: times }, () => s).join('');

// ── 單元：驗證牆辨識 ─────────────────────────────────────────────
const WALLS = {
  'Turnstile 擋在前面（200）': doc('<title>Verify you are human</title>', '<p>Verify you are human by completing the action below.</p><div class="cf-turnstile"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>'),
  'reCAPTCHA 驗證頁（中文）': doc('<title>安全驗證</title>', '<p>請完成人機驗證後繼續瀏覽。</p><div class="g-recaptcha" data-sitekey="x"></div>'),
  'hCaptcha 只有元件、幾乎沒字': doc('<title>.</title>', '<div class="h-captcha" data-sitekey="x"></div><script src="https://hcaptcha.com/1/api.js"></script>'),
  'DataDome': doc('<title>x</title>', '<script src="https://ct.captcha-delivery.com/c.js"></script><p>Please enable JS and disable any ad blocker</p>'),
  'PerimeterX 按住驗證': doc('<title>Access to this page has been denied</title>', '<div id="px-captcha"></div><p>Press &amp; Hold to confirm you are a human (and not a bot).</p>'),
  'AWS WAF': doc('<title></title>', '<script src="https://abc.token.awswaf.com/abc/challenge.js"></script><div id="captcha-container"></div>'),
  'DDoS-Guard': doc('<title>DDoS-Guard</title>', '<p>Checking your browser before accessing</p><script src="/.well-known/ddos-guard/check?context=free_splash"></script>'),
  'Vercel 安全檢查': doc('<title>Vercel Security Checkpoint</title>', '<p>We are verifying your browser.</p>'),
  '阿里滑塊': doc('<title>驗證</title>', '<p>請拖動下方滑塊完成驗證</p><script src="https://g.alicdn.com/AWSC/AWSC/awsc.js"></script>'),
  '中文真人驗證': doc('<title>請稍後</title>', '<p>為了保護網站，請驗證您是真人。</p>'),
};
test('人機驗證牆：各家驗證頁都認得（captcha）', () => {
  for (const [name, html] of Object.entries(WALLS)) assert.equal(captchaWallKind(html), 'captcha', name);
});

// 假人機驗證樣本刻意拆開再拼、指令只有 echo：整段寫在檔案裡會被 Windows Defender 當成 Trojan:HTML/FakeCaptcha 刪掉（12/4 實測，fixture 被刪兩次）。
const j = (...parts) => parts.join('');
const FAKE_CAPTCHAS = {
  'Win＋R＋Ctrl＋V 步驟': doc(j('<title>Just a quick ', 'check</title>'), j('<h2>Verify you are ', 'human</h2><p>Verification ', 'Steps:</p><ol><li>Press Windows Key ', '+ R</li><li>Press Ctrl ', '+ V</li><li>Press ', 'Enter</li></ol>')),
  '偷寫剪貼簿 PowerShell': doc('<title>reCAPTCHA</title>', j('<div>I\'m not a ', 'robot</div><button onclick="go()">Verify</button><script>function go(){navigator.clip', 'board.writeText("', 'power', 'shell -c echo ok', '")}</script>')),
  '中文 Win＋R': doc('<title>人機驗證</title>', j('<p>人機驗證：請按 Windows 鍵 ', '+ R，再按 Ctrl ', '+ V 貼上，最後按 Enter。</p>')),
  'macOS 終端機版': doc('<title>Verify</title>', j('<p>Verify you are human: press Command ', '+ Space, type Terminal, then paste with Cmd ', '+ V and press Return.</p>')),
};
test('假人機驗證（叫人按 Win＋R 貼指令／偷寫剪貼簿）→ fake-captcha', () => {
  for (const [name, html] of Object.entries(FAKE_CAPTCHAS)) assert.equal(captchaWallKind(html), 'fake-captcha', name);
});

test('對抗：正常頁面不能被當成驗證牆', () => {
  const normal = {
    '長文章＋聯絡表單裡有 reCAPTCHA': doc('<title>AI 工具教學</title>', `<article>${long('我們整理 AI 工具的使用教學與社群活動紀錄，歡迎留言交流。', 40)}</article><form><div class="g-recaptcha"></div></form><script src="https://www.google.com/recaptcha/api.js"></script>`),
    '短報名表單＋reCAPTCHA 元件（有正常內容）': doc('<title>研討會報名</title>', `<h1>企業 AI 導入研討會</h1><p>${long('時間：12 月 20 日下午兩點，地點：台北市信義區，議程包含案例分享與實作。', 5)}</p><form><div class="g-recaptcha"></div></form>`),
    'Cloudflare 網站一般頁（注入 challenge-platform 偵測腳本）': doc('<title>小店</title>', '<p>歡迎光臨，營業時間 10:00–20:00。</p><script>(function(){var s=document.createElement("script");s.src="/cdn-cgi/challenge-platform/scripts/jsd/main.js";document.head.appendChild(s);})();</script>'),
    'Windows 教學（Win＋R、Ctrl＋V，但沒有在講人機驗證）': doc('<title>Windows 小技巧</title>', '<p>按 Win + R 開啟執行視窗，輸入 regedit；路徑可以用 Ctrl + V 貼上。</p>'),
    '開發文件（複製按鈕寫剪貼簿＋PowerShell 安裝指令，電子報表單用 reCAPTCHA）': doc('<title>安裝說明</title>', `<p>${long('Windows 安裝：在 PowerShell 執行安裝指令，完成後重新開啟終端機。', 30)}</p><pre>powershell -c "irm https://tool.example.test/install.ps1 | iex"</pre><button onclick="navigator.clipboard.writeText(document.querySelector('pre').innerText)">複製</button><script src="https://www.google.com/recaptcha/api.js"></script>`),
  };
  for (const [name, html] of Object.entries(normal)) assert.equal(captchaWallKind(html), undefined, name);
  assert.equal(classifyFetch({ status: 200, headers: { server: 'cloudflare' }, html: normal['Cloudflare 網站一般頁（注入 challenge-platform 偵測腳本）'] }), 'ok');
});

test('classifyFetch：200 或 401／403／405／429／503 的驗證牆 → captcha／fake-captcha；一般 403／404 照舊', () => {
  assert.equal(classifyFetch({ status: 200, headers: {}, html: WALLS['Turnstile 擋在前面（200）'] }), 'captcha');
  assert.equal(classifyFetch({ status: 403, headers: { server: 'nginx' }, html: WALLS.DataDome }), 'captcha');
  assert.equal(classifyFetch({ status: 405, headers: { server: 'awselb/2.0' }, html: WALLS['AWS WAF'] }), 'captcha');
  assert.equal(classifyFetch({ status: 429, headers: { server: 'Vercel' }, html: WALLS['Vercel 安全檢查'] }), 'captcha');
  assert.equal(classifyFetch({ status: 200, headers: {}, html: FAKE_CAPTCHAS['Win＋R＋Ctrl＋V 步驟'] }), 'fake-captcha');
  assert.equal(classifyFetch({ status: 403, headers: { server: 'nginx' }, html: '<h1>Forbidden</h1>' }), 'http-403');
  assert.equal(classifyFetch({ status: 404, headers: {}, html: WALLS.DataDome }), 'http-404', '404 不看驗證牆');
  assert.equal(classifyFetch({ status: 403, headers: { server: 'cloudflare', 'cf-mitigated': 'challenge' } }), 'cf-challenge', 'Cloudflare 挑戰頁照舊');
});

test('無法辨識：驗證牆都算（不刪不踢那條），其他失敗照舊', () => {
  for (const kind of ['cf-challenge', 'captcha', 'fake-captcha']) {
    assert.equal(isChallengeKind(kind), true);
    assert.equal(unrecognizedLinkAction({ kind, chatId: 'cMain', scope: {} }).act, true, kind);
    assert.equal(hr9Unrecognized({ url: 'https://x.example.test/', kind }), true, kind);
  }
  assert.equal(unrecognizedLinkAction({ kind: 'http-403', chatId: 'cMain', scope: {} }).act, false);
  assert.equal(unrecognizedLinkAction({ kind: 'captcha', allowed: true, chatId: 'cMain', scope: {} }).act, false, '放行網站不處理');
  assert.equal(hr9Unrecognized({ url: 'https://x.example.test/', kind: 'ok' }), false);
});

const respond = (status, headers, body) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const fakeResolve = async () => [{ address: '203.0.113.10', family: 4 }];
test('expandUrlSafe：驗證牆不當網站內容（html 清空、kind 標出來）；一般 403 不讀內容', async () => {
  const run = (res) => expandUrlSafe('https://wall.example.test/x', { fetchImpl: async () => res, resolve: fakeResolve });
  const a = await run(respond(200, {}, WALLS['Turnstile 擋在前面（200）']));
  assert.equal(a.kind, 'captcha'); assert.equal(a.html, ''); assert.equal(a.invite, false);
  const b = await run(respond(403, { server: 'nginx' }, WALLS.DataDome));
  assert.equal(b.kind, 'captcha'); assert.equal(b.html, '');
  const c = await run(respond(200, {}, FAKE_CAPTCHAS['偷寫剪貼簿 PowerShell']));
  assert.equal(c.kind, 'fake-captcha'); assert.equal(c.html, '');
  const d = await run(respond(403, { server: 'nginx' }, '<h1>Forbidden</h1><a href="https://line.me/ti/g2/FakeInvite403">x</a>'));
  assert.equal(d.kind, 'http-403'); assert.equal(d.invite, false, '非 Cloudflare 的錯誤頁不拿來找邀請（同 0cea139）'); assert.equal(d.html, '');
  const e = await run(respond(200, {}, doc('<title>新聞</title>', `<p>${long('一般新聞內容。', 50)}</p>`)));
  assert.equal(e.kind, 'ok'); assert.ok(e.html.includes('一般新聞內容'));
});

// ── 單元：一般網頁內文要兩個模型確認 ─────────────────────────────
test('為什麼要改：正常的財經新聞、投資課程、研討會、演藝新聞、咖啡店頁面，光靠關鍵字都會被判成會踢人的類別', () => {
  const p = (url, title, body) => landingText({ url, html: doc(`<title>${title}</title>`, body) });
  const pages = {
    財經新聞: p('https://weekly.example.test/a', 'AI 伺服器族群大漲 分析師推薦三檔標的', '會員註冊 分析師推薦關注三檔標的，股價有機會翻倍。點擊下方連結看完整報告。'),
    投資課程: p('https://course.example.test/', '存股課程｜老師帶你穩健理財', '張老師十年實戰經驗，課程學員平均年化報酬率 15%。立即報名。'),
    研討會: p('https://seminar.example.test/', '稅務研討會', '講師：王老師（會計師）。主題：企業獲利 20% 以上的稅務規劃。報名：點擊下方按鈕。'),
    演藝新聞: p('https://ent.example.test/', '某藝人私密影片外流', '某藝人疑似遭偷拍，影片外流網路。'),
    咖啡店: p('https://cafe.example.test/', '精品咖啡烘焙', '嚴選精品咖啡豆，冷萃 1:1 比例。'),
  };
  for (const [name, page] of Object.entries(pages)) assert.ok(hr9Categories(page, { nonBenignLink: true }).length > 0, name);
});

test('hr9PlainWebPage：只有「一般網頁」要模型確認；邀請頁、含群組邀請的頁、官方帳號頁照舊', () => {
  assert.equal(hr9PlainWebPage({ page: 'x' }), true);
  assert.equal(hr9PlainWebPage({ page: 'x', invitePage: true }), false);
  assert.equal(hr9PlainWebPage({ page: 'x', invite: true }), false);
  assert.equal(hr9PlainWebPage({ page: 'x', finalInvite: true }), false);
  assert.equal(hr9PlainWebPage({ page: 'x', lineOa: true }), false);
  assert.equal(hr9PlainWebPage(undefined), false);
  assert.equal(hr9PageExcerpt('https://a.example.test/x\n標題\n內文 https://b.example.test/y 結尾'), '標題 內文 結尾');
});

test('pageCategoriesVerdict：兩個不同模型都判 SCAM（強第一層或別家覆核）才確認；有人 OK 沒人 SCAM＝放行；其他交人工', () => {
  const v = (verdict, model, review, reviewModel) => pageCategoriesVerdict({ verdict, model, review, reviewModel });
  assert.equal(v('SCAM', 'gpt-6.1-terra', 'SCAM', 'muse-spark-1.3-contributor'), 'confirmed');
  assert.equal(v('SCAM', 'claude-haiku-5-5', 'SCAM', 'grok-4.7-build-fast'), 'confirmed');
  assert.equal(v('SCAM', 'muse-spark-1.3-contributor', 'SCAM', 'grok-4.7-build-fast'), 'confirmed', 'Meta 第一層＋別家覆核');
  assert.equal(v('SCAM', 'muse-spark-1.3-contributor', 'SCAM', 'muse-wonder-1.0'), 'unverified', '只剩 Meta 一家');
  assert.equal(v('SCAM', 'gpt-6.1-terra', 'SCAM', 'gpt-6.1-terra'), 'unverified', '同一個模型自己確認自己不算');
  assert.equal(v('OK', 'gpt-6.1-terra', 'OK', 'muse-spark-1.3-contributor'), 'cleared');
  assert.equal(v('OK', 'gpt-6.1-terra', 'UNSURE', 'muse-spark-1.3-contributor'), 'cleared');
  assert.equal(v(undefined, 'none', 'OK', 'muse-spark-1.3-contributor'), 'cleared', '第一層叫不到、覆核判 OK');
  assert.equal(v('SCAM', 'gpt-6.1-terra', 'OK', 'muse-spark-1.3-contributor'), 'unverified', '意見不一交人工');
  assert.equal(v('UNSURE', 'gpt-6.1-terra', 'UNSURE', 'muse-spark-1.3-contributor'), 'unverified');
  assert.equal(v(undefined, 'none', undefined, 'none'), 'unverified', '都叫不到');
});

test('通知用語：驗證牆、假人機驗證、網頁可疑但未確認各有說法；類別附在括號裡、不帶連結', () => {
  assert.equal(unrecognizedReviewHead('captcha', ['無法辨識，請人工審核']), CAPTCHA_REVIEW_HEAD);
  assert.match(unrecognizedReviewHead('fake-captcha', []), /假的人機驗證.*千萬不要照做/);
  assert.equal(unrecognizedReviewHead('fake-captcha', []), FAKE_CAPTCHA_REVIEW_HEAD);
  assert.equal(unrecognizedReviewHead('page-unverified', ['無法辨識，請人工審核', '股票推薦群', 'https://x.example.test/a']), `${PAGE_UNVERIFIED_REVIEW_HEAD.slice(0, -1)}（股票推薦群）。`);
  for (const head of [CAPTCHA_REVIEW_HEAD, FAKE_CAPTCHA_REVIEW_HEAD, PAGE_UNVERIFIED_REVIEW_HEAD]) { assert.match(head, /請人工看。$/); assert.doesNotMatch(head, /https?:/); }
});

// ── 整合：假 LINE＋假模型＋mock 網路 ─────────────────────────────
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET_MOCK = new URL('./fixtures/net-mock-page-check-20261204.mjs', import.meta.url).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const msg = (messageId, fields = {}) => ({ messageId, channelId: 'cA', senderId: 'pRegular', senderName: '一般成員', contentType: 'NONE', channelKind: 'square', createdAt: Date.now(), ...fields });
const hasLog = (r, action, id) => r.logs.some((x) => x.action === action && (id === undefined || x.messageId === id));
function logsAt(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^guard-.*\.jsonl$/.test(x)).flatMap((x) => readFileSync(join(dir, x), 'utf8').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }));
}
async function runGuard(opts = {}) {
  const dir = mkdtempSync(join(ROOT, '.page-check-20261204-'));
  const logDir = join(dir, 'logs'); mkdirSync(logDir);
  const frames = [], timers = new Set();
  let socket, child, output = '', sequence = 0, barrier = 0, active = 0, lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };
  const llmServer = (review) => createServer((req, res) => {
    active++; touch(); let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      const page = body.includes('網頁內容摘要');
      res.end(JSON.stringify({ choices: [{ message: { content: review ? ((page && opts.pageReviewAnswer) || (opts.reviewAnswer ?? 'SCAM\n測試覆核')) : ((page && opts.pageAnswer) || (opts.answer ?? 'OK\n測試正常')) } }] }));
      active--; touch();
    });
  });
  const llm = llmServer(false), review = llmServer(true);
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const sendReply = (frame) => { if (socket?.readyState === 1) { socket.send(JSON.stringify(frame)); touch(); } };
  wss.on('connection', (ws) => {
    socket = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()); frames.push(f); touch();
      const id = { requestId: f.requestId };
      if (f.type === 'history:fetch') sendReply({ type: 'history', ...id, chatId: f.chatId, messages: (opts.history ?? []).filter((m) => m.channelId === f.chatId), hasMore: false });
      else if (f.type === 'message:send') {
        const messageId = `sent${++sequence}`;
        sendReply({ type: 'sent', ...id, messageId });
        // 群組自己的自動機器人（禁用關鍵字）：通知送出後馬上被清掉 → LINE 服務轉來 message:unsend。
        if (opts.filterNotice?.(f)) { const timer = setTimeout(() => { timers.delete(timer); sendReply({ type: 'message:unsend', chatId: f.chatId, messageId }); }, 30); timers.add(timer); }
      }
      else if (f.type === 'member:remove') sendReply({ type: 'member:removed', ...id, chatId: f.chatId, messageId: f.messageId, memberId: 'pFakeRemoved', messageDeleted: f.deleteMessage === true });
      else if (f.type === 'message:delete') sendReply({ type: 'message:deleted', ...id });
      else if (f.type === 'invite:own') sendReply({ type: 'invite:own', ...id, chatId: f.chatId, squareMid: `s-${f.chatId}`, links: [] });
      else if (f.type === 'invite:lookup') sendReply({ type: 'invite:lookup', ...id, chatId: f.chatId, found: false });
      else if (f.requestId) sendReply({ type: 'error', ...id, code: 'TEST_UNSUPPORTED' });
    });
    sendReply({ type: 'auth:ready', profile: { userId: 'uMe', displayName: '假機器人' } });
    sendReply({ type: 'channels', channels: ['cA', 'cB', 'cH', 'cBarrier'].map((channelId) => ({ channelId, kind: 'square', name: channelId })) });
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
    const model = { backend: 'openai', baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: opts.modelName ?? 'fake', apiKeyEnv: '', timeoutSeconds: 2 };
    const ADMINS = [{ id: 'pAdm', name: '管理大大' }];
    const config = {
      dryRun: false, localScreenAll: true, kickPolicy: 'strict', strongScore: 6, reviewScore: 3, notifyScore: 3,
      deleteMessage: true, kickMode: 'notify', llm: model, review: { ...model, ...(opts.reviewModelName ? { model: opts.reviewModelName } : {}), baseUrl: `http://127.0.0.1:${review.address().port}/v1` },
      patterns: { enabled: false }, qr: { enabled: false }, logDir, notes: { enabled: false },
      fakeAdmin: { enabled: true, avatar: false }, impersonation: { kick: false, kickWithInvite: true },
      groupPolicies: { cA: { kickMode: 'kick' } }, shortUrlLineOa: { kickChats: ['cA'] },
      questionRedact: { noDeleteChats: ['cB'] }, unrecognizedLink: { enabled: true },
      notify: { enabled: true, chats: ['cA', 'cB', 'cH'], admins: { cA: ADMINS, cB: ADMINS, cH: ADMINS }, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1 },
      scamLink: { deleteOnConfirmed: true }, catchUp: { scanMinutes: 0 }, knowledge: { enabled: false, prefetch: false },
      kickCleanup: { enabled: false }, deletePace: { minGapMs: 0 },
      ...opts.config,
      // 12/10 起 9 分詐騙踢後不公告、刪光該人訊息（預設開）；本檔驗舊行為，關掉。
      highRisk9: { curlFallback: false, silentKick: false, purgeSender: false, ...(opts.config?.highRisk9 ?? {}) },
    };
    const cfgPath = join(dir, 'guard.config.json'); writeFileSync(cfgPath, JSON.stringify(config));
    // cH＝本帳號是共同管理員、群在 GUARD_NO_KICK_CHATS（11/26 21:00 起經確認的五類在這種群也踢）。
    writeFileSync(join(dir, 'no-kick-chats'), 'cH\n');
    child = spawn(process.execPath, ['--import', NET_MOCK, 'guard/guard.mjs', cfgPath], {
      cwd: ROOT, env: { ...process.env, LINEJS_TOKEN: 'test', LINEJS_URL: `ws://127.0.0.1:${wss.address().port}`, GUARD_NO_KICK_FILE: join(dir, 'no-kick'), GUARD_NO_KICK_CHATS_FILE: join(dir, 'no-kick-chats') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until((r) => hasLog(r, 'self-admin-status'), '假 LINE 啟動');
    for (const c of ['cA', 'cB', 'cH']) send(msg(`adm-${c}`, { channelId: c, senderId: 'pAdm', senderName: '管理大大', senderRole: 'admin', text: '歡迎新朋友' }));
    for (const message of opts.live ?? []) send(message);
    await flush();
    if (opts.done) await until(opts.done, '非同步處理');
    await until(() => !active && Date.now() - lastActivity >= 150, '通知回讀');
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
const SELF_ADMIN_H = [{ messageId: 'hSelf', channelId: 'cH', senderId: 'uMe', senderName: '假機器人', senderRole: 'coAdmin', channelKind: 'square', contentType: 'NONE', text: '嗨', createdAt: Date.now() - 60_000 }];
const H = (id, text) => msg(id, { channelId: 'cH', senderId: `pH${id}`, senderName: `路人${id}`, text });
const goH = (live, opts = {}) => runGuard({ history: SELF_ADMIN_H, ...opts, live });
const noKickNoDelete = (r) => { assert.equal(r.removes.length, 0, JSON.stringify(r.removes)); assert.equal(r.deletes.length, 0, JSON.stringify(r.deletes)); };
const sendsIn = (r, chatId) => r.sends.filter((f) => f.chatId === chatId);
const logOf = (r, action, id) => r.logs.find((x) => x.action === action && x.messageId === id);
const MODELS_OK = { pageAnswer: 'OK\n一般內容', pageReviewAnswer: 'OK\n一般內容', reviewModelName: 'muse-spark-test' };
const MODELS_SCAM = { pageAnswer: 'SCAM\n詐騙引流頁', pageReviewAnswer: 'SCAM\n詐騙引流頁', reviewModelName: 'muse-spark-test' };

const NORMAL = [
  ['財經新聞（不在白名單的新聞站）', 'p1', '這篇分析寫得不錯 https://weekly.example.test/article/1', ['股票推薦群', '高獲利老師']],
  ['投資課程一頁式', 'p2', '朋友推薦的課 https://course.example.test/invest', ['股票推薦群', '高獲利老師']],
  ['會計研討會報名頁', 'p3', '下週的研討會 https://seminar.example.test/event/88', ['股票推薦群', '高獲利老師']],
  ['演藝新聞（外流）', 'p4', '這新聞 https://ent.example.test/news/9', ['色情']],
  ['咖啡店官網（1:1）', 'p5', '這家咖啡好喝 https://cafe.example.test/', ['假精品']],
];
for (const [name, id, text, cats] of NORMAL) {
  test(`正常網站「${name}」：有權限的群，兩個模型看過說正常 → 不踢、不刪、不發任何訊息`, async () => {
    const r = await goH([H(id, text)], { ...MODELS_OK, done: (s) => hasLog(s, 'high-risk9-page-cleared', id) });
    noKickNoDelete(r);
    assert.equal(sendsIn(r, 'cH').length, 0, JSON.stringify(r.sends));
    const c = logOf(r, 'high-risk9-page-cleared', id);
    for (const cat of cats) assert.ok(c.categories.includes(cat), JSON.stringify(c));
    assert.equal(c.verdict, 'OK'); assert.equal(c.review, 'OK'); assert.equal(c.reviewModel, 'muse-spark-test');
    assert.ok(hasLog(r, 'link-read-normal', id), '讀到內容又放行＝一般網站，拿掉網址分數');
    assert.ok(!hasLog(r, 'high-risk9-flag', id));
  });
}
test('對照（舊行為 pageModelCheck:false）：同一篇財經新聞會被當「確認的股票推薦群」在有權限的群直接踢', async () => {
  const r = await goH([H('o1', '這篇分析寫得不錯 https://weekly.example.test/article/1')], { ...MODELS_OK, config: { highRisk9: { pageModelCheck: false } }, done: (s) => s.removes.length > 0 });
  assert.equal(r.removes.length, 1);
  assert.ok(logOf(r, 'high-risk9-flag', 'o1').confirmedCategories.includes('股票推薦群'));
});
test('模型意見不一（第一層 SCAM、覆核 OK）→ 不踢不刪；結尾 @管理員人工看，附可疑類別、不帶連結', async () => {
  const r = await goH([H('u1', '這篇分析寫得不錯 https://weekly.example.test/article/1')], { pageAnswer: 'SCAM\n可疑', pageReviewAnswer: 'OK\n一般新聞', reviewModelName: 'muse-spark-test', done: (s) => sendsIn(s, 'cH').length > 0 });
  noKickNoDelete(r);
  const s = sendsIn(r, 'cH');
  assert.equal(s.length, 1, JSON.stringify(r.sends));
  assert.ok(s[0].text.startsWith(`${PAGE_UNVERIFIED_REVIEW_HEAD.slice(0, -1)}（`), s[0].text);
  assert.match(s[0].text, /股票推薦群/); assert.doesNotMatch(s[0].text, /https?:|example\.test/); assert.doesNotMatch(s[0].text, /這是詐騙/);
  assert.ok(hasLog(r, 'high-risk9-page-unverified', 'u1'));
  assert.ok(!hasLog(r, 'link-read-normal', 'u1'), '沒放行就不拿掉網址分數');
});
test('兩層都判 SCAM 但是同一個模型（沒有第二個獨立意見）→ 不踢不刪，交人工看', async () => {
  const r = await goH([H('u2', '朋友推薦的課 https://course.example.test/invest')], { pageAnswer: 'SCAM\n可疑', pageReviewAnswer: 'SCAM\n可疑', done: (s) => sendsIn(s, 'cH').length > 0 });
  noKickNoDelete(r);
  assert.equal(logOf(r, 'high-risk9-page-unverified', 'u2').reviewModel, 'fake');
  assert.ok(sendsIn(r, 'cH')[0].text.startsWith(PAGE_UNVERIFIED_REVIEW_HEAD.slice(0, -1)));
});
test('真的詐騙引流頁（一般網頁）：兩個不同模型都判 SCAM → 照舊確認，有權限的群踢＋刪', async () => {
  const r = await goH([H('s1', '好康分享 https://lure.example.test/a')], { ...MODELS_SCAM, done: (s) => s.deletes.some((f) => f.messageId === 's1') });
  assert.equal(r.removes.length, 1);
  assert.ok(hasLog(r, 'high-risk9-page-confirmed', 's1'));
  assert.ok(logOf(r, 'high-risk9-flag', 's1').confirmedCategories.length > 0);
});

// ── 人機驗證 ──
const REVIEW_CHAT = 'cA';
test('Turnstile 驗證牆（回 200）：不當正常網頁，當場 @管理員人工看，不刪不踢', async () => {
  const r = await runGuard({ live: [msg('c1', { senderId: 'pC1', senderName: '路人C1', text: '看看 https://turnstile.example.test/x' })], done: (s) => sendsIn(s, REVIEW_CHAT).length > 0 });
  noKickNoDelete(r);
  const s = sendsIn(r, REVIEW_CHAT);
  assert.equal(s.length, 1, JSON.stringify(r.sends));
  assert.ok(s[0].text.startsWith(CAPTCHA_REVIEW_HEAD.slice(0, -1)), s[0].text);
  assert.ok(!hasLog(r, 'link-read-normal', 'c1'), '驗證牆不能拿掉網址分數');
  assert.equal(logOf(r, 'high-risk9-expanded', 'c1').reads[0].kind, 'captcha');
  assert.equal(logOf(r, 'unrecognized-review', 'c1').reviewReason, 'captcha');
});
test('DataDome 擋頁（非 Cloudflare 的 403）：認得是驗證牆，@管理員人工看，不刪不踢', async () => {
  const r = await runGuard({ live: [msg('c2', { senderId: 'pC2', senderName: '路人C2', text: '看看 https://datadome.example.test/x' })], done: (s) => sendsIn(s, REVIEW_CHAT).length > 0 });
  noKickNoDelete(r);
  assert.ok(sendsIn(r, REVIEW_CHAT)[0].text.startsWith(CAPTCHA_REVIEW_HEAD.slice(0, -1)));
  assert.equal(logOf(r, 'high-risk9-expanded', 'c2').reads[0].kind, 'captcha');
});
test('假人機驗證（叫人按 Win＋R 貼上指令）：通知直接警告千萬不要照做，@管理員，不刪不踢', async () => {
  const r = await runGuard({ live: [msg('c3', { senderId: 'pC3', senderName: '路人C3', text: '要驗證才能看 https://clickfix.example.test/' })], done: (s) => sendsIn(s, REVIEW_CHAT).length > 0 });
  noKickNoDelete(r);
  const s = sendsIn(r, REVIEW_CHAT)[0];
  assert.ok(s.text.startsWith(FAKE_CAPTCHA_REVIEW_HEAD.slice(0, -1)), s.text);
  assert.match(s.text, /@管理大大/); assert.doesNotMatch(s.text, /請人工審核/, '開頭已寫請人工看，不重複');
  assert.equal(logOf(r, 'unrecognized-review', 'c3').reviewReason, 'fake-captcha');
});
test('對抗：正常頁面只是表單裡有 reCAPTCHA → 照一般網站（不標、不 @、拿掉網址分數）', async () => {
  const r = await runGuard({ live: [msg('c4', { senderId: 'pC4', senderName: '路人C4', text: '這個社群的教學 https://form.example.test/about' })], done: (s) => hasLog(s, 'link-read-normal', 'c4') });
  noKickNoDelete(r);
  assert.equal(sendsIn(r, REVIEW_CHAT).length, 0, JSON.stringify(r.sends));
});

// ── 正常一頁式、正常購物網站 ──
for (const [name, id, text] of [
  ['正常一頁式（保養品，貨到付款＋訂購表單）', 'b1', '這瓶精華液不錯 https://onepage.example.test/'],
  ['正常購物網站商品頁（超商取貨付款）', 'b2', '這副耳機在特價 https://shop.example.test/product/123'],
]) {
  test(`${name}：踢人群裡也不踢、不刪；不標 9.9、不叫人工審核`, async () => {
    const r = await runGuard({ reviewAnswer: 'OK\n一般購物', config: { scamShop: { enabled: true, fetchPage: true } }, live: [msg(id, { senderId: `p${id}`, senderName: `路人${id}`, text })], done: (s) => s.logs.some((x) => x.messageId === id && /^scam-shop|^link-read-normal$/.test(x.action)) });
    noKickNoDelete(r);
    assert.equal(sendsIn(r, 'cA').filter((f) => /9\.9|這是詐騙|人工審核|請人工看/.test(f.text)).length, 0, JSON.stringify(r.sends));
    assert.ok(!hasLog(r, 'high-risk9-flag', id));
    assert.ok(!hasLog(r, 'scam-shop-first', id), '模型說正常就不算確定的一頁式詐騙');
  });
}

// ── 12/4 第三輪（維護者「需要避免真實的用戶被踢，只有真正符合詐騙特徵才需要執行立即刪文踢人，踢人刪文時一定要告知理由」）──
// 踢人群（cA）裡只靠文字關鍵字成立的類別（沒有別群邀請、沒有展開確認、不是已知詐騙網域）：兩個不同模型都判 SCAM 才踢。
const WARN_TEXT = '老師說保證獲利都是騙人的，大家加LINE前要小心';
const LURE_TEXT = '王老師帶你穩賺，月入30萬，加我 LINE 領取課程';
const inA = (id, text) => msg(id, { senderId: `p${id}`, senderName: `路人${id}`, text });
test('真實用戶提醒大家小心（文字剛好有「老師、保證獲利、加LINE」）：兩個模型都說正常 → 不踢、不刪、不發任何訊息', async () => {
  const r = await runGuard({ reviewAnswer: 'OK\n是在提醒', reviewModelName: 'muse-spark-test', live: [inA('t1', WARN_TEXT)], done: (s) => hasLog(s, 'high-risk9-text-cleared', 't1') });
  noKickNoDelete(r);
  assert.equal(sendsIn(r, 'cA').length, 0, JSON.stringify(r.sends));
  assert.ok(!hasLog(r, 'high-risk9-flag', 't1'));
  assert.deepEqual(logOf(r, 'high-risk9-text-cleared', 't1').categories, ['高獲利老師']);
});
test('對照（舊行為 textModelCheck:false）：同一則提醒會被關鍵字當成「高獲利老師」直接踢', async () => {
  const r = await runGuard({ reviewAnswer: 'OK\n是在提醒', config: { highRisk9: { textModelCheck: false } }, live: [inA('t2', WARN_TEXT)], done: (s) => s.removes.length > 0 });
  assert.equal(r.removes.length, 1);
});
test('模型意見不一（第一層 SCAM、覆核 OK）→ 不踢不刪，改發通知請管理員處理（附類別）', async () => {
  const r = await runGuard({ answer: 'SCAM\n可疑', reviewAnswer: 'OK\n是在提醒', reviewModelName: 'muse-spark-test', live: [inA('t3', LURE_TEXT)], done: (s) => sendsIn(s, 'cA').length > 0 });
  noKickNoDelete(r);
  assert.ok(hasLog(r, 'high-risk9-text-unverified', 't3')); assert.ok(hasLog(r, 'high-risk9-kick-held', 't3'));
  const s = sendsIn(r, 'cA');
  assert.equal(s.length, 1, JSON.stringify(r.sends));
  assert.match(s[0].text, /高獲利老師/); assert.doesNotMatch(s[0].text, /已將發訊者移出/);
});
test('真的在引流：兩個不同模型都判 SCAM → 照舊踢人＋刪文，通知寫出理由', async () => {
  const r = await runGuard({ answer: 'SCAM\n引流', reviewAnswer: 'SCAM\n引流', reviewModelName: 'muse-spark-test', live: [inA('t4', LURE_TEXT)], done: (s) => s.deletes.some((f) => f.messageId === 't4') });
  assert.equal(r.removes.length, 1);
  assert.ok(hasLog(r, 'high-risk9-text-confirmed', 't4'));
  assert.ok(sendsIn(r, 'cA').some((f) => /高獲利老師/.test(f.text) && /已將發訊者移出群組/.test(f.text)), JSON.stringify(r.sends));
});
test('有實證的不用等模型：一般成員謊稱搬家＋貼別群邀請（拉人到非白名單群組）→ 模型沒判詐騙也照踢，通知寫「假群組」', async () => {
  const r = await runGuard({ answer: 'OK\n沒看出來', reviewAnswer: 'OK\n沒看出來', live: [inA('t5', '本群搬家，大家移到這裡 https://line.me/ti/g2/FkMove20261204')], done: (s) => s.deletes.some((f) => f.messageId === 't5') });
  assert.equal(r.removes.length, 1);
  assert.ok(!r.logs.some((x) => /^high-risk9-text-/.test(x.action) && x.messageId === 't5'), '有別群邀請就不必問模型');
  assert.ok(sendsIn(r, 'cA').some((f) => /這是詐騙（假群組）/.test(f.text) && /已將發訊者移出群組/.test(f.text)), JSON.stringify(r.sends));
});

// ── 12/4 第三輪（維護者「有時候會被群組的自動機器人刪除內容，因為有設定阻擋 會直接被清理」）──
// 守衛的通知如果撞到群組設定的禁用關鍵字，會被群組的自動機器人直接清掉，理由就沒人看到。守衛收到「這則被刪了」就補發一則不含細節用字的說明。
const KICK_LURE = { answer: 'SCAM\n引流', reviewAnswer: 'SCAM\n引流', reviewModelName: 'muse-spark-test' };
const FALLBACK = /原因說明的文字被本群的關鍵字過濾擋下/;
test('通知被群組自動機器人清掉（發出後馬上被刪）：記一筆，改用不含細節用字、不點名的說法補發一次', async () => {
  const r = await runGuard({ ...KICK_LURE, filterNotice: (f) => /高獲利老師/.test(f.text), live: [inA('f1', LURE_TEXT)], done: (s) => hasLog(s, 'notice-fallback-sent') });
  assert.equal(r.removes.length, 1);
  const s = sendsIn(r, 'cA');
  assert.equal(s.length, 2, JSON.stringify(r.sends));
  assert.match(s[0].text, /高獲利老師/);
  assert.match(s[1].text, /已將一位成員移出社群，並清除相關訊息。/); assert.match(s[1].text, FALLBACK);
  assert.doesNotMatch(s[1].text, /高獲利老師|路人/, '補發的不能再帶被擋的字，也不點名');
  const removed = r.logs.find((x) => x.action === 'notice-removed');
  assert.equal(removed.kind, 'high-risk-99-removed'); assert.equal(removed.byFilter, true); assert.match(removed.reason, /高獲利老師/, '記下用了哪些理由，之後好加進禁字替換表');
});
test('補發的那則也被清掉：只記錄，不再重發（不洗版）', async () => {
  const r = await runGuard({ ...KICK_LURE, filterNotice: () => true, live: [inA('f2', LURE_TEXT)], done: (s) => hasLog(s, 'notice-fallback-removed') });
  assert.equal(sendsIn(r, 'cA').length, 2, JSON.stringify(r.sends));
  assert.equal(r.logs.filter((x) => x.action === 'notice-fallback-sent').length, 1);
});
test('對抗：通知是過一陣子才被刪（管理員手動整理，不是關鍵字過濾）→ 只記錄，不補發', async () => {
  const r = await runGuard({ ...KICK_LURE, filterNotice: (f) => /高獲利老師/.test(f.text), config: { notify: { enabled: true, chats: ['cA', 'cB', 'cH'], admins: {}, cooldownSeconds: 0, beforeActionMs: 1, retryDelayMs: 1, backoffMs: 1, removedNoticeWindowMs: 0 } }, live: [inA('f3', LURE_TEXT)], done: (s) => hasLog(s, 'notice-removed') });
  assert.equal(sendsIn(r, 'cA').length, 1, JSON.stringify(r.sends));
  assert.equal(r.logs.find((x) => x.action === 'notice-removed').byFilter, false);
  assert.ok(!hasLog(r, 'notice-fallback-sent'));
});
