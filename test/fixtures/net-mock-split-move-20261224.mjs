// 12/24 網路模擬（僅供測試，資料全為假）：拆開貼的假換群、冒用管理員名字的同一波。
// is.gd/FakeBlk*：照線上主機那樣被 Cloudflare 擋（短網址本身和官方查詢 API 都是挑戰頁）；is.gd/Fake(New|Share|Lux)1：讀得到，轉到假的 LINE 社群邀請頁。
// 禁止真實外網，沒列到的主機一律連不上。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  if (options && options.all) return [{ address: '203.0.113.24', family: 4 }];
  return { address: '203.0.113.24', family: 4 };
};
syncBuiltinESMExports();

const challenge = () => new Response('<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><noscript>Enable JavaScript and cookies to continue</noscript></body></html>', {
  status: 403,
  headers: { 'content-type': 'text/html; charset=UTF-8', server: 'cloudflare', 'cf-mitigated': 'challenge', 'cf-ray': '0000000000000000-FRA' },
});
const invitePage = (title, desc) => new Response(`<html><head><title>LINE OPENCHAT</title><meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"></head></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const PAGES = {
  FkSplitNew1: () => invitePage('新群公告｜請大家統一加入新群', '舊群不再使用，請全員加入新群'),
  FkSplitShare1: () => invitePage('AI 工具交流', '分享 AI 工具的使用心得'),
  FkSplitLux1: () => invitePage('名牌包高仿 1:1 專櫃品質', '精品高仿、1:1 復刻，貨到付款'),
};

const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return originalFetch(input, init);
  if (u.hostname === 'is.gd') {
    const code = u.pathname === '/forward.php' ? String(u.searchParams.get('shorturl') ?? '').split('/').pop() : u.pathname.slice(1);
    const open = code.match(/^Fake((?:New|Share|Lux)1)$/)?.[1];
    if (!open) return challenge();
    const invite = `https://line.me/ti/g2/FkSplit${open}`;
    if (u.pathname === '/forward.php') return new Response(invite, { status: 200, headers: { 'content-type': 'text/plain' } });
    return new Response('', { status: 301, headers: { location: invite } });
  }
  if (u.hostname === 'line.me') return PAGES[u.pathname.split('/').pop()]?.() ?? new Response('', { status: 404 });
  throw new TypeError('fetch failed (offline mock)');
};
