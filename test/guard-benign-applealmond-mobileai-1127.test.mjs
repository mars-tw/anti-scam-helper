// 維護者 11/27 07:25（審查者 轉）「applealmond.com 和 mobileai.net 列為安全網站」：只放完整主機名。審查者 11/27 08:03 裁定另加 www.applealmond.com、www.mobileai.net。全假資料，不連網。
import assert from 'node:assert/strict';
import test from 'node:test';
import { BENIGN_EXACT_HOSTS, DEFAULT_BENIGN_DOMAINS, benignUrlPattern, makeRuleScorer } from '../guard/rules.mjs';

const HOST_LIST = ['github.com', 'site-a.member.example', 'site-b.example'];
const LISTS = [['預設清單', undefined], ['主機 config 自訂 benignDomains（不含這兩站）', HOST_LIST]];
const hit = (text, list) => { const re = benignUrlPattern(list); re.lastIndex = 0; return re.test(text); };
const hasUrlRule = (list, text) => makeRuleScorer(list)({}, `看這篇 ${text}`).names.includes('網址');

test('只加四個完整主機名（含明確加上的 www.），而且沒有進預設萬用清單（不會連其他子網域一起放）', () => {
  assert.deepEqual([...BENIGN_EXACT_HOSTS], ['applealmond.com', 'mobileai.net', 'www.applealmond.com', 'www.mobileai.net']);
  assert.ok(Object.isFrozen(BENIGN_EXACT_HOSTS));
  for (const h of BENIGN_EXACT_HOSTS) assert.ok(!DEFAULT_BENIGN_DOMAINS.includes(h), h);
});

const GOOD = [
  'https://applealmond.com/', 'https://applealmond.com/2026/11/26/x?a=1#t', 'http://applealmond.com', 'applealmond.com/x', 'HTTPS://APPLEALMOND.COM/X',
  'https://mobileai.net/', 'https://mobileai.net/archives/1', 'mobileai.net', 'https://applealmond.com:443/x',
  // 審查者 11/27 08:03：兩個 www. 完整主機名也放行
  'https://www.applealmond.com/', 'https://www.applealmond.com/2026/11/26/x?a=1#t', 'http://www.applealmond.com', 'www.applealmond.com/x', 'HTTPS://WWW.APPLEALMOND.COM/X',
  'https://www.mobileai.net/', 'https://www.mobileai.net/archives/1', 'www.mobileai.net', 'https://www.applealmond.com:443/x',
];
const BAD = [
  'https://sub.applealmond.com/x', 'https://a.b.applealmond.com/x', 'sub.applealmond.com/x',
  'https://m.mobileai.net/x', 'https://m.applealmond.com/x', 'https://ww.applealmond.com/x', 'https://www2.applealmond.com/x',
  'https://notwww.applealmond.com/x', 'https://www.www.applealmond.com/x', 'https://www.applealmond.com.evil.tld/x', 'www.applealmond.com.evil.tld/x',
  'https://www.mobileai.net.evil.tld/x', 'https://www.mobileai.net.tw/x',
  'https://applealmond.com.evil.tld/x', 'applealmond.com.evil.tld/x', 'https://mobileai.net.evil.tld/x', 'https://applealmond.comx.tld/x',
  'https://notapplealmond.com/x', 'https://apple-almond.com/x', 'https://applealmond-com.evil/x', 'https://xmobileai.net/x', 'https://mobile-ai.net/x',
  'https://applealmond.co/x', 'https://applealmond.com.tw/x', 'https://mobileai.com/x', 'https://mobileai.net.tw/x', 'https://app1ealmond.com/x',
  'https://applealmond.com@evil.tld/x', 'https://user@applealmond.com.evil.tld/', 'https://evil.example/applealmond.com', 'https://evil.example/?u=mobileai.net',
  'https://www.applealmond.com@evil.tld/x', 'https://evil.example/www.applealmond.com',
  'applealmond。com.evil.tld/x', 'applealmond．com．evil．tld/x',
  'www。applealmond。com.evil.tld/x', 'www．applealmond．com．evil．tld/x', 'www.applealmond。com.evil.tld/x',
];

for (const [label, list] of LISTS) {
  test(`${label}：完整主機名放行，網址分數拿掉`, () => {
    for (const u of GOOD) { assert.ok(hit(u, list), u); assert.ok(!hasUrlRule(list, u), u); }
  });
  test(`${label}：對抗——其他子網域、www. 加後綴、相似字、userinfo、路徑偽裝、全形點都不放行`, () => {
    for (const u of BAD) { assert.ok(!hit(u, list), u); assert.ok(hasUrlRule(list, u), `仍要算網址：${u}`); }
  });
  test(`${label}：只吃掉放行那一段，混在一起的其他網址照算`, () => {
    const text = '看 https://applealmond.com/a 跟 https://evil.example.test/b';
    const stripped = text.replace(benignUrlPattern(list), '［一般網站］');
    assert.ok(stripped.includes('https://evil.example.test/b') && !stripped.includes('applealmond'), stripped);
    assert.ok(hasUrlRule(list, text));
    const text2 = '看 https://www.applealmond.com/a 跟 https://m.mobileai.net/b';
    const stripped2 = text2.replace(benignUrlPattern(list), '［一般網站］');
    assert.ok(stripped2.includes('https://m.mobileai.net/b') && !stripped2.includes('www.applealmond'), stripped2);
    assert.ok(hasUrlRule(list, text2));
  });
}
test('既有萬用清單行為不變（github.com 子網域照舊放行、仿冒照舊不放）', () => {
  assert.ok(hit('https://gist.github.com/x'));
  assert.ok(!hit('https://github.com.evil.tld/x'));
  assert.ok(hit('https://site-a.member.example/x', HOST_LIST));
  assert.ok(!hit('https://member.example/x', HOST_LIST));
});
test('明確傳空的 exactHosts → 回到舊行為（四個主機都不放行）', () => {
  const re = benignUrlPattern(undefined, []);
  for (const u of ['https://applealmond.com/x', 'https://www.applealmond.com/x', 'https://mobileai.net/x', 'https://www.mobileai.net/x']) {
    re.lastIndex = 0; assert.ok(!re.test(u), u);
  }
});
