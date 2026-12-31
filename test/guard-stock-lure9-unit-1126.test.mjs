// 維護者 11/26：stock-lure9 純函式單元測試（全假資料）。
import assert from 'node:assert/strict';
import test from 'node:test';
import { Lure9State, hasLineAtId, lure9Features, lure9Windows, lureNickname, stripMentions, STOCK_LURE9_SCORE, STOCK_LURE9_NOTICE_SCORE } from '../guard/stock-lure9.mjs';

const MIN = 60_000, HOUR = 3_600_000;
const F = (text, opts) => lure9Features(text, opts);

test('分數常數：踢人 9 分、只通知群標注 9.9 分', () => {
  assert.equal(STOCK_LURE9_SCORE, 9); assert.equal(STOCK_LURE9_NOTICE_SCORE, '9.9');
});

test('@ID 辨識：英數 ID、lin.ee、line.me/R/ti/p/@、%40、全形＠、page.line.me', () => {
  for (const t of ['@ab12cd34', '加 @abcdef', 'line: @abcdef', 'lin.ee/AbCd123', 'https://line.me/R/ti/p/@ab12cd34', 'line.me/R/ti/p/%40ab12cd34', '＠ab12cd34', 'page.line.me/ab12cd34', '官方帳號＠shopxyz']) assert.equal(hasLineAtId(t), true, t);
});

test('@ID 不辨識：純英文名字 mention 樣式、中文名、email、查證過的交易所官方帳號', () => {
  for (const t of ['@Alice 你好', '@小明 你好', 'a@b.com', 'mail me foo@bar123.com', '@021gojrr', 'page.line.me/021gojrr', '@ab']) assert.equal(hasLineAtId(t), false, t);
});

test('mention 範圍挖掉後不算 @ID', () => {
  const text = '@ab12cd34 你說的那檔';
  assert.equal(hasLineAtId(text), true);
  const stripped = stripMentions(text, [{ start: 0, end: 9 }]);
  assert.equal(hasLineAtId(stripped), false);
  assert.equal(F(text, { mentions: [{ start: 0, end: 9 }] }).atId, false);
  // 壞掉的 mention 範圍不影響
  assert.equal(stripMentions(text, [{ start: -1, end: 99 }]), text);
});

test('語境：股（排除屁股／股份／股東）、漲停、ETF、投資；弱字需兩個', () => {
  assert.equal(F('今天台積電漲停').ctx, true);
  assert.equal(F('股份有限公司').ctx, false);
  assert.equal(F('股東會紀念品').ctx, false);
  assert.equal(F('屁股好痛').ctx, false);
  assert.equal(F('老師好').ctx, false);
  assert.equal(F('老師說免費領取').ctx, true);
  assert.equal(F('免費帶單').ctx, true);
});

test('股票推薦：語境＋推薦用語；只說漲停不算', () => {
  assert.equal(F('今天台積電漲停').recommend, false);
  assert.equal(F('今日飆股名單免費領取').recommend, true);
  assert.equal(F('老師推薦這檔股票').recommend, true);
});

test('官方 LINE：官方帳號／LINE@／@ID 算；個人「加賴／加我 LINE」不算', () => {
  assert.equal(F('加官方帳號').lineOa, true);
  assert.equal(F('加 LINE@').lineOa, true);
  assert.equal(F('加我LINE聊').lineOa, false);
  assert.equal(F('加賴 abc').lineOa, false);
});

test('拉群：寬版 vs 窄版（假新群／二群／換群）', () => {
  assert.deepEqual([F('進群').groupMove, F('進群').newGroup], [true, false]);
  assert.deepEqual([F('我們換群了').groupMove, F('我們換群了').newGroup], [true, true]);
  assert.equal(F('line.me/ti/g2/FakeInv').groupMove, true);
});

test('投資連結：非白名單連結＋語境＋（已知詐騙網域或引流字）', () => {
  assert.equal(F('台股新聞 https://x.test/a', { nonBenignLink: true }).investLink, false);
  assert.equal(F('台股新聞 https://x.test/a', { nonBenignLink: false, scamDomain: true }).investLink, true);
  assert.equal(F('股票名單 https://x.test/a 加入', { nonBenignLink: true }).investLink, false);
  assert.equal(F('飆股名單免費領取 https://x.test/a', { nonBenignLink: true }).investLink, true);
  assert.equal(F('飆股名單免費領取 https://x.test/a', { nonBenignLink: false }).investLink, false);
});

test('暱稱：加@ID／加賴＋免費領＋股／漲 才算', () => {
  assert.equal(lureNickname('加@ab12cd34免費領取漲20%股'), true);
  assert.equal(lureNickname('+賴 免費領飆股'), true);
  assert.equal(lureNickname('免費領取漲20%股'), false);
  assert.equal(lureNickname('加@ab12cd34 交朋友'), false);
  assert.equal(lureNickname('小明'), false);
});

test('提醒／詢問口氣：warning=true 且其餘特徵全關', () => {
  for (const t of ['小心這種詐騙 官方帳號 @ab12cd34 飆股', '這是詐騙嗎 @ab12cd34 飆股', '提醒大家，免費帶單都是假的', '飆股群 @ab12cd34 不要信', '有問題打165']) {
    const f = F(t); assert.equal(f.warning, true, t);
    assert.equal(f.atId || f.ctx || f.bandan || f.lineOa, false, t);
  }
});

test('窗長：預設 10 分鐘／24 小時；上限 30 分鐘／24 小時；非法值回預設', () => {
  assert.deepEqual(lure9Windows({}), { segmentMs: 10 * MIN, lineAtMs: 24 * HOUR });
  assert.deepEqual(lure9Windows({ segmentMinutes: 99, lineAtHours: 99 }), { segmentMs: 30 * MIN, lineAtMs: 24 * HOUR });
  assert.deepEqual(lure9Windows({ segmentMinutes: -1, lineAtHours: 'x' }), { segmentMs: 10 * MIN, lineAtMs: 24 * HOUR });
  assert.deepEqual(lure9Windows({ segmentMinutes: 5, lineAtHours: 2 }), { segmentMs: 5 * MIN, lineAtMs: 2 * HOUR });
});

const obs = (s, chat, who, id, at, text, opts) => s.observe(chat, who, { messageId: id, at, f: F(text, opts) }, lure9Windows({}));

test('狀態：單則、暱稱、分段（窗內／窗外）', () => {
  const s = new Lure9State(); const t0 = 1_000_000_000_000;
  assert.equal(obs(s, 'c', 'p', 'a', t0, '想領每日飆股的搜尋 ＠ab12cd34').rule, 'single');
  assert.equal(obs(s, 'c', 'n', 'b', t0, '早安', { senderName: '加@ab12cd34免費領取漲20%股' }).rule, 'nickname');
  assert.equal(obs(s, 'c', 'q', 'q1', t0, '台積電今天漲停').hit, false);
  const seg = obs(s, 'c', 'q', 'q2', t0 + 9 * MIN, '我們換群了');
  assert.equal(seg.rule, 'segment'); assert.deepEqual(seg.parts, ['q1', 'q2']);
  assert.equal(obs(s, 'c', 'r', 'r1', t0, '台積電今天漲停').hit, false);
  assert.equal(obs(s, 'c', 'r', 'r2', t0 + 10 * MIN + 1, '我們換群了').hit, false);
  // 語境（非推薦）＋寬版「進群」不算；推薦＋進群才算
  assert.equal(obs(s, 'c', 'v', 'v1', t0, '台積電今天漲停').hit, false);
  assert.equal(obs(s, 'c', 'v', 'v2', t0 + MIN, '想討論的進群').hit, false);
  assert.equal(obs(s, 'c', 'u', 'u1', t0, '老師推薦的飆股名單').hit, false);
  assert.equal(obs(s, 'c', 'u', 'u2', t0 + MIN, '想要的進群').rule, 'segment');
  // 單獨的群組邀請連結＋語境不算（本群邀請由既有流程判斷）
  assert.equal(obs(s, 'c', 't', 't1', t0, '台股討論 line.me/ti/g2/FakeInv').hit, false);
});

test('狀態：24 小時（順向、反向、邊界、跨人、跨群、曾判定）', () => {
  const s = new Lure9State(); const t0 = 1_000_000_000_000;
  obs(s, 'c', 'p', 'p1', t0, '今日飆股名單免費領取');
  const a = obs(s, 'c', 'p', 'p2', t0 + 23 * HOUR, '@ab12cd34');
  assert.equal(a.rule, 'line-at-24h'); assert.deepEqual(a.parts, ['p1', 'p2']);
  obs(s, 'c', 'q', 'q1', t0, '有事找 @ab12cd34');
  assert.equal(obs(s, 'c', 'q', 'q2', t0 + 3 * HOUR, '我們搬到新群了').rule, 'line-at-24h');
  obs(s, 'c', 'r', 'r1', t0, '今日飆股名單免費領取');
  assert.equal(obs(s, 'c', 'r', 'r2', t0 + 24 * HOUR + 1, '@ab12cd34').hit, false);
  obs(s, 'c', 'x', 'x1', t0, '今日飆股名單免費領取');
  assert.equal(obs(s, 'c', 'y', 'y1', t0 + HOUR, '@ab12cd34').hit, false);
  assert.equal(obs(s, 'c2', 'x', 'x2', t0 + HOUR, '@ab12cd34').hit, false);
  s.markDetected('c', 'z', 'z1', t0);
  assert.equal(obs(s, 'c', 'z', 'z2', t0 + 5 * HOUR, '@ab12cd34').rule, 'line-at-24h');
  // 店家 @ID＋當天只聊盤勢（不是推薦）不算
  obs(s, 'c', 'w', 'w1', t0, '台股今天大跌');
  assert.equal(obs(s, 'c', 'w', 'w2', t0 + HOUR, '我們店 @shop1234').hit, false);
});

test('狀態：沒特徵的訊息不記錄；warning 不記錄也不觸發', () => {
  const s = new Lure9State(); const t0 = 1_000_000_000_000;
  assert.equal(obs(s, 'c', 'p', 'p1', t0, '午安').hit, false);
  assert.equal(s.size(), 0);
  assert.equal(obs(s, 'c', 'p', 'p2', t0, '小心詐騙 今日飆股名單免費領取').hit, false);
  assert.equal(s.size(), 0);
});

test('狀態：上限（每 key 60 則、key 數上限淘汰最舊）', () => {
  const s = new Lure9State({ maxKeys: 3, perKey: 2 }); const t0 = 1_000_000_000_000;
  for (let i = 0; i < 5; i++) obs(s, 'c', `p${i}`, `m${i}`, t0, '台積電漲停');
  assert.equal(s.size(), 3);
  for (let i = 0; i < 5; i++) obs(s, 'c', 'k', `k${i}`, t0 + i, '台積電漲停');
  assert.ok(s.list('c', 'k', t0 + 10).length <= 2);
});
