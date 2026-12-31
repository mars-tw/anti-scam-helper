#!/usr/bin/env node
// 假 curl（僅供測試，資料全為假）：吃 curl 參數，最後一個參數是網址，輸出 `curl -i` 格式。不連網路。
// 放在 scripts/ 而不是 test/：node --test 對 test/ 目錄會跑底下所有 .mjs；本檔當 curl 執行、沒有網址時會 exit 6，會被誤判成測試失敗。
const url = new URL(process.argv[process.argv.length - 1]);
const page = (title, body, extraHead = '') => `<!doctype html><html><head><title>${title}</title>${extraHead}</head><body>${body}</body></html>`;
const out = (status, headers, body) => { process.stdout.write(`HTTP/2 ${status}\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n${body}`); };
const ok = (body) => out(200, { 'content-type': 'text/html; charset=utf-8', server: 'cloudflare' }, body);
const cf = () => out(403, { 'content-type': 'text/html', server: 'cloudflare', 'cf-mitigated': 'challenge' }, '<html><title>Just a moment...</title></html>');
const og = (title, desc) => page('LINE OPENCHAT', '', `<meta property="og:title" content="${title}"><meta property="og:description" content="${desc}">`);
const h = url.hostname, p = url.pathname;
if (h === 'techmedia.example.test') ok(page('果仁科技媒體｜iPhone 與 iOS 新聞', '<article><h1>新款手機教育優惠整理</h1><p>學生身份購買說明。</p></article>'));
else if (h === 'aigame.example.test') ok(page('無限試煉｜AI 文字模擬遊戲', '<p>多副本冒險，繁體中文。</p>'));
else if (h === 'cflure.example.test') ok(page('財經教室', '<p>王老師帶你穩賺，月入30萬，加我 LINE 領取課程</p>'));
else if (h === 'cfwall.example.test') cf();
else if (h === 'line.me' && p === '/ti/g2/FkStockGrp1126') ok(og('飆股報牌群｜每日明牌', '老師免費帶單，每日飆股推薦，加入領取'));
else if (h === 'line.me' && p === '/ti/g2/FkCfGrp1126') ok(og('當沖跟單＆飆股報牌', '老師帶單 加入領飆股'));
else if (h === 'line.me' && p === '/ti/g2/FkTechGrp1126') ok(og('手機攝影同好會', '分享手機拍照技巧'));
else if (h === 'line.me') out(404, { 'content-type': 'text/html' }, og('', ''));
else { process.stderr.write('fake-curl: unknown host\n'); process.exit(6); }
