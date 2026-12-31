// 11/13 aisns.evitina.tw 放行（只加完整主機名）＋ psce 比對不沿用 scamDomainPattern 的寬鬆寫法。全假資料，不連網。
import assert from 'node:assert/strict';
import test from 'node:test';
import { benignUrlPattern, makeRuleScorer, scamDomainPattern } from '../guard/rules.mjs';
import { expandOnlyUrl } from '../guard/expand-only-hosts.mjs';
const score = makeRuleScorer();
const hit = (text) => (text.match(benignUrlPattern()) ?? []).length > 0;
const URLISH = ['網址', '短網址', '疑似短網址', '子網域短網址', '已知詐騙網域'];
test('aisns.evitina.tw 放行：不加網址類分數，分數與不含網址的同句相同', () => {
  const withUrl = score({}, '看這篇 https://aisns.evitina.tw/xxx');
  const without = score({}, '看這篇');
  assert.equal(withUrl.score, without.score);
  for (const n of URLISH) assert.ok(!withUrl.names.includes(n), n);
  assert.equal(hit('https://aisns.evitina.tw/xxx'), true);
});
test('evitina.tw 其他主機照舊算一般網址（不放行）', () => {
  for (const t of ['https://foo.evitina.tw/xxx', 'https://evitina.tw/xxx']) {
    assert.ok(score({}, `看這篇 ${t}`).names.includes('網址'), t);
    assert.equal(hit(t), false, t);
  }
});
test('仿冒寫法不放行', () => {
  for (const t of ['https://aisns.evitina.tw.evil.com/xxx', 'aisns.evitina.tw.evil.com/x', 'https://xaisns.evitina.tw/x', 'https://aisns-evitina.tw/x']) {
    assert.ok(score({}, `看這篇 ${t}`).names.includes('網址'), t);
    assert.equal(hit(t), false, t);
  }
});
test('既有機制：x.aisns.evitina.tw 也會被當放行（benignUrlPattern 前綴對所有清單項目都一樣，這次不改）', () => {
  assert.equal(hit('https://x.aisns.evitina.tw/x'), true);
});
test('對抗：scamDomainPattern 寬鬆（既有問題，不修）；expandOnlyUrl 嚴格', () => {
  assert.equal(scamDomainPattern(['psce.pw']).test('psce.pw.example.com'), true);
  assert.equal(expandOnlyUrl('psce.pw.example.com/x'), undefined);
});
