// 維護者 12/14「@的前幾位都會是管理員 有皇冠標誌的」：皇冠名單（群主／共同管理員）與 @ 順序的單元測試。全假資料。
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeCrownBook, mergeAdmins } from '../guard/crown-admins.mjs';
import { SpeakerBook } from '../guard/notice.mjs';

const P = (c) => `p${c.repeat(32)}`;
const OWNER = P('a'), CO1 = P('b'), CO2 = P('c'), CO3 = P('d'), LEARNED = P('e'), CONF = P('f');

test('makeCrownBook：只收群主／共同管理員、p 開頭 32 碼 id，各一次；名字截 100 字、空白名字寫「管理員」', () => {
  const book = makeCrownBook();
  const kept = book.set('m1', [
    { userId: OWNER, name: '群主', role: 'admin' },
    { userId: CO1, name: '  ', role: 'coAdmin' },
    { userId: CO2, name: '長'.repeat(150), role: 'coAdmin' },
    { userId: CO1, name: '重複', role: 'coAdmin' },
    { userId: 'pShort', name: '怪 id', role: 'admin' },
    { userId: P('9'), name: '一般成員', role: 'member' },
    null,
  ]);
  assert.equal(kept, 3);
  assert.deepEqual([...book.get('m1')], [[OWNER, { name: '群主', role: 'admin' }], [CO1, { name: '管理員', role: 'coAdmin' }], [CO2, { name: '長'.repeat(100), role: 'coAdmin' }]]);
  assert.equal(book.has('m1', CO2), true);
  assert.equal(book.has('m1', P('9')), false);
  assert.equal(book.has('m2', OWNER), false, '別的群不算');
  assert.equal(book.set('m1', 'x'), 0, '格式不對不動原名單');
  assert.equal(book.size('m1'), 3);
});

test('makeCrownBook：名單是空的、或超過 ttlMs 沒更新 → 當作不知道（get 回 undefined，退回學到的管理員）', () => {
  let now = 1_000_000;
  const book = makeCrownBook({ ttlMs: 1000, now: () => now });
  book.set('m1', []);
  assert.equal(book.get('m1'), undefined);
  book.set('m1', [{ userId: OWNER, name: '群主', role: 'admin' }]);
  assert.equal(book.size('m1'), 1);
  now += 1001;
  assert.equal(book.get('m1'), undefined);
  assert.equal(book.has('m1', OWNER), false);
});

test('mergeAdmins：有皇冠名單 → 群主第一，最近講過話的共同管理員越近越前，其餘照 LINE 順序；學到但不在名單上的不 @', () => {
  const crown = new Map([[CO1, { name: '安靜一', role: 'coAdmin' }], [OWNER, { name: '群主', role: 'admin' }], [CO2, { name: '舊發言', role: 'coAdmin' }], [CO3, { name: '新發言', role: 'coAdmin' }]]);
  const seen = { [CO2]: 1000, [CO3]: 5000 };
  const out = mergeAdmins({ crown, learned: [[LEARNED, { name: '被拔掉的', role: 'coAdmin' }]], lastSeen: (id) => seen[id] });
  assert.deepEqual(out.map(([id]) => id), [OWNER, CO3, CO2, CO1]);
  assert.ok(!out.some(([id]) => id === LEARNED));
});

test('mergeAdmins：設定檔指定的照舊排前面（同為共同管理員時在皇冠名單之前）；本帳號拿掉；最多 max 位', () => {
  const crown = new Map([[OWNER, { name: '群主', role: 'admin' }], [CO1, { name: '副一', role: 'coAdmin' }], [CONF, { name: '我自己', role: 'coAdmin' }]]);
  const out = mergeAdmins({ configured: [[CO2, { name: '指定的', role: 'coAdmin' }]], crown, isSelf: (id) => id === CONF });
  assert.deepEqual(out.map(([id]) => id), [OWNER, CO2, CO1]);
  assert.deepEqual(mergeAdmins({ crown, max: 2 }).map(([id]) => id), [OWNER, CO1]);
});

test('mergeAdmins：不知道皇冠名單 → 照舊用學到的管理員（群主排前面）', () => {
  const learned = [[CO1, { name: '副一', role: 'coAdmin' }], [OWNER, { name: '群主', role: 'admin' }]];
  assert.deepEqual(mergeAdmins({ learned }).map(([id]) => id), [OWNER, CO1]);
  assert.deepEqual(mergeAdmins({ crown: new Map(), learned }).map(([id]) => id), [OWNER, CO1], '空名單也退回學到的');
});

test('SpeakerBook.lastSeen：回最後講話時間；沒看過或過期回 undefined', () => {
  let now = 10_000;
  const book = new SpeakerBook({ ttlMs: 1000, now: () => now });
  book.note('m1', 'p1', 9_500);
  book.note('m1', 'p1', 9_800);
  assert.equal(book.lastSeen('m1', 'p1'), 9_800);
  assert.equal(book.lastSeen('m1', 'p2'), undefined);
  now = 11_000;
  assert.equal(book.lastSeen('m1', 'p1'), undefined);
});
