// 網路模擬（僅供測試，資料全為假）：11/27 tally 表單誤踢回歸。沿用 net-mock-link-read-1126，
// 另加「一般表單網站頁面內寫死 LINE 群組邀請」的假網域（.example.test）。禁止真實外網。
import './net-mock-link-read-1126.mjs';
const before = globalThis.fetch;
const page = (title, body) => new Response(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
globalThis.fetch = async function tallyMock(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  const h = u.hostname;
  // 一般表單：宣傳電子書預購通知，頁面內附讀者交流群邀請（真實案例形狀：表單頁寫死 line.me/ti/g2）。
  if (h === 'form.example.test') return page('電子書預購通知表單', '<p>填寫信箱，出版時通知您。歡迎加入讀者交流群 https://line.me/ti/g2/FkReaders1127?utm_source=invitation</p>');
  // 同形狀的表單頁，但頁面內容是投資老師引流 → 仍是詐騙。
  if (h === 'formlure.example.test') return page('免費課程報名', '<p>王老師帶你穩賺，月入30萬，加入群組領取 https://line.me/ti/g2/FkReaders1127</p>');
  if (h === 'formlux.example.test') return page('精品特賣', '<p>高仿 LV 包包 1:1 原單 https://line.me/ti/g2/FkReaders1127</p>');
  if (h === 'formnew.example.test') return page('新群公告｜請大家統一加入新群', '<p>https://line.me/ti/g2/FkReaders1127</p>');
  if (h === 'formscam.example.test') return page('電子書預購通知表單', '<p>歡迎加入讀者交流群 https://line.me/ti/g2/FkReaders1127</p>');
  if (h === 'formonly.example.test') return page('電子書預購通知表單', '<p>填寫信箱，出版時通知您。</p>');
  // 已知短網址（url.kr）跳到一般網域、頁面內嵌邀請、標題沒有類別字：短網址跳板不算一般網站。
  if (h === 'url.kr' && u.pathname === '/HrJmp1') return new Response(null, { status: 302, headers: { location: 'https://formjump.example.test/p' } });
  if (h === 'formjump.example.test') return page('電子書預購通知表單', '<p>歡迎加入讀者交流群 https://line.me/ti/g2/FkReaders1127</p>');
  // 非短網址、跨網域 302 到內嵌邀請的頁面（自架轉址）。
  if (h === 'redir.example.test') return new Response(null, { status: 302, headers: { location: 'https://formjump.example.test/p' } });
  if (h === 'line.me' && u.pathname === '/ti/g2/FkReaders1127') return new Response('<html><head><title>LINE OPENCHAT</title><meta property="og:title" content="讀者交流群"><meta property="og:description" content="電子書讀者聊天"></head></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  return before(input, init);
};
