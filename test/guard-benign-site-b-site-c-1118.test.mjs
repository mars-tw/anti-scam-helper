// 11/18 site-b.example、dev.site-c.example 放行（只加完整主機名）。全假資料，不連網。
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_BENIGN_DOMAINS, benignUrlPattern, makeRuleScorer } from '../guard/rules.mjs';

const MARK = '［一般網站］';
const URLISH = ['網址', '短網址', '疑似短網址', '子網域短網址', '已知詐騙網域'];
const HOST_LIST = ['ptt.cc', 'site-b.example', 'dev.site-c.example'];

const CONFIGS = [
  { label: '預設清單', score: makeRuleScorer(), list: undefined },
  { label: '主機 benignDomains 設定', score: makeRuleScorer(HOST_LIST), list: HOST_LIST },
];

const hit = (text, list) => (text.match(benignUrlPattern(list)) ?? []).length > 0;
const strip = (text, list) => text.replace(benignUrlPattern(list), MARK);
const hasUrlRule = (score, text) => score({}, `看這篇 ${text}`).names.includes('網址');

const GOOD_URLS = [
  'https://site-b.example/xxx',
  'https://site-b.example/a/b-c_d',
  'https://site-b.example/notes/2024/abc?x=1#top',
  'https://dev.site-c.example/xxx',
  'https://dev.site-c.example/a/b-c_d',
  'https://dev.site-c.example/notes/2024/abc?x=1#top',
];

// 同網域其他主機：照一般網址算，不放行。
const OTHER_HOSTS = [
  'https://site-c.example/x',
  'https://s.site-c.example/x',
  'https://api.site-c.example/x',
  'https://www.site-c.example/x',
  'https://devx.site-c.example/x',
  'https://dev2.site-c.example/x',
  'https://site.example/x',
  'https://b.example/x',
];

// 對抗：全部必須不被放行、不被吃掉任何一段，且仍有「網址」。
const ADVERSARIAL = {
  '加前綴／黏字': [
    'https://fakesite-b.example/x',
    'https://site-b-example.com/x',
    'https://my-site-b.example/x',
    'https://dev-site-c.example/x',
    'https://xdev.site-c.example/x',
  ],
  '加後綴': [
    'https://site-b.example.evil.com/x',
    'site-b.example.evil.com/x',
    'https://dev.site-c.example.evil.tld/x',
    'https://site-b.examplex.com/x',
  ],
  '相似字': [
    'https://s1te-b.example/x',
    'https://sit-b.example/x',
    'https://site-bs.example/x',
    'https://site-b.examp1e/x',
    'https://dev.s1te-c.example/x',
    'https://dev.sitec.example/x',
    'https://dev.site-c.examples/x',
  ],
  '別的頂級網域': [
    'https://site-b.com/x',
    'https://site-b.example.tw/x',
    'https://site-b.tw/x',
    'https://dev.site-c.com/x',
    'https://dev.site-c.example.tw/x',
  ],
  '路徑偽裝': [
    'https://evil.example/site-b.example/x',
    'https://evil.example/?u=dev.site-c.example',
  ],
  '全形點': [
    'site-b。example.evil.com/x',
    'site-b．example．evil．com/x',
    'https://site-b。example.evil.com/x',
    'https://site-b．example．evil．com/x',
  ],
};

test('DEFAULT_BENIGN_DOMAINS：只多了兩個精確主機名，沒有上層網域或萬用字元', () => {
  assert.equal(DEFAULT_BENIGN_DOMAINS.filter((d) => d === 'site-b.example').length, 1);
  assert.equal(DEFAULT_BENIGN_DOMAINS.filter((d) => d === 'dev.site-c.example').length, 1);
  assert.deepEqual(DEFAULT_BENIGN_DOMAINS.filter((d) => d.includes('site-b')), ['site-b.example']);
  assert.deepEqual(DEFAULT_BENIGN_DOMAINS.filter((d) => d.includes('site-c')), ['dev.site-c.example']);
  for (const d of ['site-c.example', 's.site-c.example', 'www.site-c.example', 'example', 'b']) {
    assert.ok(!DEFAULT_BENIGN_DOMAINS.includes(d), d);
  }
  assert.ok(!DEFAULT_BENIGN_DOMAINS.some((d) => d.includes('*')));
});

for (const { label, score, list } of CONFIGS) {
  test(`${label}：site-b.example、dev.site-c.example 放行，不加網址類分數，分數與去掉網址的同句相同`, () => {
    const without = score({}, '看這篇');
    for (const url of GOOD_URLS) {
      const withUrl = score({}, `看這篇 ${url}`);
      assert.equal(withUrl.score, without.score, url);
      for (const n of URLISH) assert.ok(!withUrl.names.includes(n), `${url} ${n}`);
      assert.equal(hit(url, list), true, url);
      assert.equal(strip(url, list), MARK, url);
    }
  });

  test(`${label}：同網域其他主機照一般網址算（不放行）`, () => {
    for (const url of OTHER_HOSTS) {
      assert.ok(hasUrlRule(score, url), url);
      assert.equal(hit(url, list), false, url);
      assert.equal(strip(url, list), url, url);
    }
  });

  for (const [group, urls] of Object.entries(ADVERSARIAL)) {
    test(`${label}：對抗（${group}）不放行，仍有「網址」`, () => {
      for (const url of urls) {
        assert.ok(hasUrlRule(score, url), url);
        assert.equal(hit(url, list), false, url);
        const stripped = strip(url, list);
        assert.ok(!stripped.includes(MARK), url);
        assert.equal(stripped, url, url);
      }
    });
  }

  test(`${label}：對抗（@ 混淆）@ 兩條不命中，三條都仍有「網址」`, () => {
    for (const url of ['https://site-b.example@evil.example/x', 'https://dev.site-c.example:x@evil.example/x']) {
      assert.equal(hit(url, list), false, url);
      assert.ok(!strip(url, list).includes(MARK), url);
      assert.ok(hasUrlRule(score, url), url);
    }
    // %40 這條 benignUrlPattern 命中與否不強求，只要求整句仍有「網址」。
    assert.ok(hasUrlRule(score, 'https://site-b.example%40evil.example/x'));
  });

  test(`${label}：同一句有放行網站和可疑網站，仍有「網址」`, () => {
    const text = 'https://site-b.example/a https://evil.example/b';
    const stripped = strip(text, list);
    assert.ok(stripped.startsWith(MARK), stripped);
    assert.ok(stripped.includes('evil.example'), stripped);
    assert.ok(hasUrlRule(score, text));

    const text2 = 'https://dev.site-c.example/a https://evil.example/b';
    assert.ok(strip(text2, list).includes('evil.example'));
    assert.ok(hasUrlRule(score, text2));
  });
}

test('主機設定清單：ptt.cc 同樣只放行精確主機名，仿冒不放行', () => {
  const score = makeRuleScorer(HOST_LIST);
  assert.equal(hit('https://ptt.cc/bbs/x', HOST_LIST), true);
  for (const url of ['https://ptt.cc.evil.com/x', 'https://fakeptt.cc/x', 'https://ptt.cc@evil.example/x', 'https://evil.example/ptt.cc/x']) {
    assert.ok(hasUrlRule(score, url), url);
    assert.equal(hit(url, HOST_LIST), false, url);
  }
});

test('不改既有行為：site-a.member.example、techorange.com 仍放行', () => {
  const score = makeRuleScorer();
  const without = score({}, '看這篇');
  for (const url of ['https://site-a.member.example/xxx', 'https://techorange.com/xxx']) {
    const withUrl = score({}, `看這篇 ${url}`);
    assert.equal(withUrl.score, without.score, url);
    for (const n of URLISH) assert.ok(!withUrl.names.includes(n), `${url} ${n}`);
    assert.equal(hit(url), true, url);
  }
});

test('不改既有行為：member.example 其他主機仍不放行', () => {
  const score = makeRuleScorer();
  for (const url of ['https://foo.member.example/xxx', 'https://member.example/xxx']) {
    assert.ok(hasUrlRule(score, url), url);
    assert.equal(hit(url), false, url);
  }
});

test('既有機制，這次不改：前綴子網域一律放行（x.site-b.example、x.dev.site-c.example 目前會被當放行）', () => {
  assert.equal(hit('https://x.site-b.example/x'), true);
  assert.equal(hit('https://x.dev.site-c.example/x'), true);
});
