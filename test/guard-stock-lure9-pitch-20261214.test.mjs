// 維護者 12/14「沒有踢人」：整則不寫「股」字的盤勢引流文（礦工群 lure01）要算 9 分股票引流；正常聊盤勢、聊社團不能誤中。純函式，全假資料。
import assert from 'node:assert/strict';
import test from 'node:test';
import { Lure9State, lure9Features, lure9MeetsSingle, lure9Windows } from '../guard/stock-lure9.mjs';

const F = (text, opts) => lure9Features(text, opts);
const MIN = 60_000;
// 12/14 礦工群實際話術（無個資）。
const PITCH = '新的一週又要開始啦～📈週一早盤還沒想好要怎麼操作的朋友，可以進社團一起交流看看喔！上週跟著社團一起研究盤勢、分享操作方向，連續五天都有不錯的收穫，真的很開心！大家一起加油，希望這週也能有好的表現～😊\n\n';

test('lure01 那則：盤勢語境＋假見證＋進社團 → 單則成立', () => {
  const f = F(PITCH);
  assert.deepEqual([f.ctx, f.recommend, f.groupMove, f.warning], [true, true, true, false]);
  assert.equal(lure9MeetsSingle(f), true);
  const s = new Lure9State();
  assert.deepEqual(s.observe('c', 'p', { messageId: 'm1', at: 1_000_000_000_000, f }, lure9Windows({})), { hit: true, rule: 'single', parts: ['m1'] });
});

test('換句話說也認得：盤前／尾盤／進出場、跟著老師布局、連續三個交易日獲利、加入我們的社團', () => {
  for (const t of [
    '盤前還沒想好怎麼做的，跟著老師一起布局，連續三個交易日都有獲利，歡迎加入我們的社團',
    '尾盤進出場看不懂？我們每天分享操作方向，想學的來社團',
    '跟著團隊做單，盤中照著進出場，連續5天都紅，有興趣進群',
  ]) assert.equal(lure9MeetsSingle(F(t)), true, t);
});

test('盤勢語境：新字只算語境，單獨不觸發', () => {
  for (const t of ['今天早盤跌好多，大家操作小心', '盤勢不太好，先觀望', '尾盤拉了一下', '盤中震盪很大']) {
    const f = F(t);
    assert.equal(f.ctx, true, t);
    assert.equal(lure9MeetsSingle(f), false, t);
  }
});

test('不能誤中：有見證沒拉人、提社團沒聊盤勢、聊盤勢＋進群但沒推薦、提醒口氣', () => {
  for (const t of [
    '上週跟著老師研究盤勢，收穫很多',
    '上週跟著社團一起研究AI，連續五天都有收穫，歡迎進社團',
    '社團今天有活動，歡迎進社團看看',
    'BTC 盤勢不錯，有興趣進群聊',
    '提醒大家：叫你進社團跟著操作、連續五天收穫的都是詐騙',
    '我們社團下週辦聚餐，想來的進社團報名',
    '跟著大家一起研究了三天的程式，連續五天加班好累',
  ]) assert.equal(lure9MeetsSingle(F(t)), false, t);
});

test('分段貼：見證文（沒拉人）＋10 分鐘內「進社團」→ 成立；超過 10 分鐘不算', () => {
  const s = new Lure9State(); const t0 = 1_000_000_000_000; const W = lure9Windows({});
  assert.equal(s.observe('c', 'p', { messageId: 'a1', at: t0, f: F('上週跟著社團一起研究盤勢，連續五天都有收穫') }, W).hit, false);
  const hit = s.observe('c', 'p', { messageId: 'a2', at: t0 + 9 * MIN, f: F('想一起的進社團') }, W);
  assert.equal(hit.rule, 'segment'); assert.deepEqual(hit.parts, ['a1', 'a2']);
  assert.equal(s.observe('c', 'q', { messageId: 'b1', at: t0, f: F('上週跟著社團一起研究盤勢，連續五天都有收穫') }, W).hit, false);
  assert.equal(s.observe('c', 'q', { messageId: 'b2', at: t0 + 10 * MIN + 1, f: F('想一起的進社團') }, W).hit, false);
});
