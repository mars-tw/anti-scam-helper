// 網路模擬（僅供測試，資料全假）：bit.ly/doc1 → 假文件頁；reurl.cc/inv1 → 假 LINE 群邀請；不連外網。
import dns from 'node:dns/promises';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';

const originalLookup = dns.lookup;
dns.lookup = async function mockLookup(host, options) {
  if (host === 'localhost' || net.isIP(host)) return originalLookup.call(dns, host, options);
  if (options && options.all) return [{ address: '203.0.113.10', family: 4 }];
  return { address: '203.0.113.10', family: 4 };
};
syncBuiltinESMExports();

const to = (location) => new Response(null, { status: 302, headers: { location } });
const page = (title, body = '') => new Response(`<html><head><title>${title}</title></head><body>${body}</body></html>`, { status: 200, headers: { 'content-type': 'text/html' } });
const originalFetch = globalThis.fetch;
globalThis.fetch = async function mockFetch(input, init) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(raw);
  if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return originalFetch(input, init);
  if (u.hostname === 'bit.ly' && u.pathname === '/doc1') return to('https://docs.example.test/guide/intro?ref=fake');
  if (u.hostname === 'reurl.cc' && u.pathname === '/inv1') return to('https://line.me/ti/g2/FakeInviteToken0001XYZ?utm_source=fake');
  if (u.hostname === 'docs.example.test') return page('Node.js 入門教學 &amp; 文件指南', '這是一般教學文件，說明如何安裝與使用。');
  if (u.hostname === 'line.me' || u.hostname.endsWith('.line.me')) return page('假投資交流群｜LINE 社群', '加入社群');
  throw new TypeError('fetch failed (offline mock)');
};
