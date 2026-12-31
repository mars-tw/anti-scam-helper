// 12/31 網路模擬（僅供測試，邀請碼為假）：維護者「新的詐騙」二手母嬰社群邀請＋短網址。
// supr.link 是短網址服務：不是 3xx，而是先回一頁中間頁（標題＝社群名稱，內文有 LINE 邀請連結）；LINE 介紹頁照線上那個社群的樣子。
// MOCK_BABY=miner 換成礦工群會有的「二手礦機交流」社群。禁止真實外網，沒列到的主機一律連不上。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  if (options && options.all) return [{ address: '203.0.113.31', family: 4 }];
  return { address: '203.0.113.31', family: 4 };
};
syncBuiltinESMExports();
const miner = process.env.MOCK_BABY === 'miner';
const NAME = miner ? '二手礦機、顯卡交流' : '媽咪母嬰用品二手交流';
const DESC = miner ? '礦機出售、轉讓、維修心得，算力租賃討論' : '出售 / 轉讓自家閒置的母嬰好物（衣服、玩具、推車、床品、安全座椅、哺乳用品、孕媽裝等） ✅ 免費贈送（可標註「贈」） 群規（請大家共同遵守）： 只發布與母嬰二手機相關內容 標明品名、成色、價格、所在地（可附照片） 交易自願，公平公正，群內不負責糾紛';
const html = (body, headers = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return originalFetch(input, init);
  if (u.hostname === 'supr.link') return html(`<!DOCTYPE html><html><head><title>${NAME}</title><meta property="og:title" content="${NAME}"></head><body><p>請按此以繼續前往</p><a href="https://line.me/ti/g2/FakeBabyTicket00000000000000000000000000">${NAME}</a></body></html>`, { server: 'nginx/1.24.0 (Ubuntu)' });
  if (u.hostname === 'bit.ly') return new Response('', { status: 302, headers: { location: 'https://line.me/ti/g2/FakeBabyTicket00000000000000000000000000' } });
  if (u.hostname === 'line.me' && /^\/ti\/g2\/FakeBaby/.test(u.pathname)) return html(`<!DOCTYPE html><html><head><meta property="og:title" content="${NAME}"><meta property="og:description" content="${DESC}"></head><body></body></html>`);
  if (u.hostname === 'line.me' || u.hostname.endsWith('.line.me')) return new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
