// 維護者 11/13：stockLureSignals 單元測試（全假資料、純函式）：今天兩案、簡體、變體、弱語境（review）、誤判、url.kr、出站總閘。
import assert from 'node:assert/strict';
import test from 'node:test';
import { STOCK_LURE_NAME, stockLureSignals } from '../guard/stock-lure.mjs';
import { SHORTENERS } from '../guard/rules.mjs';
import { KICK_STOCK_LURE, kickScopeDecision } from '../guard/kick-scope.mjs';
import { outboundGate, strongFeature, STRONG_SHORT_LINE_OA, STRONG_STOCK_LURE } from '../guard/strong-gate.mjs';

const CASE = '黃仁勳卸任輝達 CEO，你手上的 AI 股還安全嗎？⚠️ 剛看到這顆震撼彈…《後黃仁勳時代：台股 AI 汰弱留強名單》…加賴： url.kr/Zx9Fk2 傳訊【777】';
const CASE_SC = '黄仁勋卸任辉达 CEO，你手上的 AI 股还安全吗？⚠️ 刚看到这颗震撼弹…《后黄仁勋时代：台股 AI 汰弱留强名单》…加赖： url.kr/Zx9Fk2 传讯【777】';
const none = (s) => { assert.equal(s.strong, false); assert.equal(s.soft, false); };

test('url.kr 在 SHORTENERS（已知短網址清單）', () => assert.ok(SHORTENERS.includes('url.kr')));
test('名稱常數', () => assert.equal(STOCK_LURE_NAME, '股票／名人新聞引流＋加賴暗號'));

test('案二：黃仁勳卸任＋url.kr 假碼＋傳訊【777】→ strong', () => {
  const s = stockLureSignals(CASE);
  assert.equal(s.celeb, true); assert.equal(s.topic, true); assert.equal(s.contact, true);
  assert.equal(s.link, true); assert.equal(s.code, true); assert.equal(s.warning, false);
  assert.equal(s.strong, true); assert.equal(s.soft, false); assert.equal(s.review, false);
});

test('案一：無連結「+@111fakex 領每週 20% 飆股」→ strong', () => {
  const s = stockLureSignals('小資族群組不收費，+@111fakex 領每週 20% 飆股');
  assert.equal(s.lineAtId, true); assert.equal(s.link, false); assert.equal(s.code, false);
  assert.equal(s.strong, true); assert.equal(s.context, 'stock');
});

test('簡體原文（不先轉繁）：案一、案二 → strong', () => {
  const a = stockLureSignals('+@111fakex 领每周 20%⬆️飙股');
  assert.equal(a.lineAtId, true); assert.equal(a.strong, true); assert.equal(a.context, 'stock');
  assert.equal(stockLureSignals('小资族群组不收费，+@111fakex 领每周 20% 飙股').strong, true);
  const b = stockLureSignals(CASE_SC);
  assert.equal(b.celeb, true); assert.equal(b.contact, true); assert.equal(b.link, true); assert.equal(b.code, true);
  assert.equal(b.strong, true);
});

test('簡體：股票相关＋私讯＋暗号、台积电卸任', () => {
  assert.equal(stockLureSignals('股票相关讨论，加赖 abc123 暗号：开心').strong, true);
  assert.equal(stockLureSignals('台积电张忠谋卸任，加赖 abc123 传【777】').strong, true);
});

test('空字串／undefined／null：全 false', () => {
  for (const v of ['', undefined, null]) assert.deepEqual(Object.values(stockLureSignals(v)).filter(Boolean), []);
});

test('股票＋@帳號但沒有強帶單承諾、沒暗號 → 不 strong', () => {
  none(stockLureSignals('台股今天收紅，加 @abc12345 聊聊'));
});

test('股票＋加賴＋短網址，沒暗號 → soft（不 strong）', () => {
  const s = stockLureSignals('台股飆股名單整理好了，加賴 url.kr/FkOa1');
  assert.equal(s.link, true); assert.equal(s.code, false);
  assert.equal(s.soft, true); assert.equal(s.strong, false);
});

test('已知短網址（bit.ly）也算 link', () => {
  const s = stockLureSignals('美股飆股名單 加LINE bit.ly/abc123 傳【777】');
  assert.equal(s.link, true); assert.equal(s.strong, true);
});

// 強語境：暗號即可；弱語境（旅行社／團購／點數）：要再加承諾字。
const VARIANTS = [
  ['LINE@', '飆股名單 LINE@abc123 傳【777】', 'stock'],
  ['＋@id', '旅行社特價機票穩賺 ＋@abc123 傳【777】', 'travel'],
  ['加@id', '台股名單 加@abc123 傳【777】', 'stock'],
  ['ＩＤ：＠abc', '團購特價保證獲利 ＩＤ：＠abc 傳【777】', 'shopping'],
  ['加 賴：', '飆股名單 加 賴： abc123 傳【777】', 'stock'],
  ['加_L_I_N_E', '旅遊團報名 保證獲利 加_L_I_N_E 傳【777】', 'travel'],
  ['Ｌ Ｉ Ｎ Ｅ：', '台股飆股 Ｌ Ｉ Ｎ Ｅ： abc123 傳【777】', 'stock'],
  ['加❤賴', '超商點數免費領 月賺 加❤賴 傳【777】', 'points'],
  ['加賴 + 傳★【777】', '飆股名單 加賴 abc123 傳★【777】', 'stock'],
  ['傳【7】7 7】', '飆股名單 加賴 abc123 傳【7】7 7】', 'stock'],
  ['私訊＋【777】', '團購特價穩賺，私訊＋【777】', 'shopping'],
  ['旅行社', '旅行社包團優惠 翻倍 加賴 abc123 回覆「666」', 'travel'],
  ['團購', '團購代購限時搶購 保證獲利 加LINE 輸入【我要】', 'shopping'],
  ['超商點數', '超商點數集點 每週20% 加賴 abc123 傳【777】', 'points'],
  ['贈點', '贈點活動 穩賺 加賴 abc123 傳訊【777】', 'points'],
  ['暗號字樣', '禮券免費領 保證獲利 加賴 abc123 暗號：開心', 'points'],
];
for (const [label, text, context] of VARIANTS) {
  test(`變體 ${label}：無連結也 strong，context=${context}`, () => {
    const s = stockLureSignals(text);
    assert.equal(s.link, false);
    assert.equal(s.strong, true, JSON.stringify(s));
    assert.equal(s.context, context);
  });
}

test('變體：同樣文字加短網址仍 strong（旅行社要有承諾字）', () => {
  assert.equal(stockLureSignals('旅行社包團 穩賺 加賴 url.kr/FkOa1 傳【777】').strong, true);
});

test('團購＋加賴＋短網址＋【777】，沒有承諾字 → review（不直接 strong）；加承諾字 → strong', () => {
  const s = stockLureSignals('本週團購水果禮盒開跑！加賴 url.kr/FkOa1 傳【777】領優惠');
  assert.equal(s.context, 'shopping'); assert.equal(s.strong, false); assert.equal(s.review, true);
  assert.equal(stockLureSignals('本週團購水果禮盒開跑！穩賺 加賴 url.kr/FkOa1 傳【777】').strong, true);
});

// ── 需求 2：弱語境降誤判 ──
test('機票團「加我 LINE，傳【日期】」→ 不 strong，review', () => {
  const s = stockLureSignals('機票團報名中，加我 LINE 傳【0615】');
  assert.equal(s.context, 'travel'); assert.equal(s.strong, false); assert.equal(s.review, true);
});

test('團購代購「加我 LINE，傳【品名】」→ 不 strong，review', () => {
  const s = stockLureSignals('團購代購水果禮盒，加我 LINE 傳【芒果】');
  assert.equal(s.strong, false); assert.equal(s.review, true);
});

test('單獨「免費領」＋加賴＋暗號 → 不 strong、不 review（不算語境）', () => {
  const s = stockLureSignals('免費領 加賴 abc123 傳【777】');
  assert.equal(s.topic, false); assert.equal(s.strong, false); assert.equal(s.review, false);
});

test('弱語境＋承諾字 → strong；百分比／月賺／翻倍／保證獲利', () => {
  for (const p of ['保證獲利', '穩賺', '月賺', '翻倍', '每週20%', '獲利 30%']) {
    const s = stockLureSignals(`旅行社包團 ${p} 加賴 abc123 傳【777】`);
    assert.equal(s.strong, true, p); assert.equal(s.review, false, p);
  }
});

test('弱語境的一般折扣百分比（8 折、折20%）不當承諾', () => {
  const s = stockLureSignals('團購水果禮盒限時折20% 加我 LINE 傳【芒果】');
  assert.equal(s.strong, false); assert.equal(s.review, true);
});

test('簡體弱語境：机票团 → review；旅行社＋保证获利 → strong', () => {
  const a = stockLureSignals('机票团报名中，加我 LINE 传【0615】');
  assert.equal(a.strong, false); assert.equal(a.review, true);
  const b = stockLureSignals('旅行社包团 保证获利 加赖 abc123 传【777】');
  assert.equal(b.strong, true);
});

test('強語境（股票）不受影響：暗號即 strong，不是 review', () => {
  const s = stockLureSignals('飆股名單 加賴 abc123 傳【777】');
  assert.equal(s.strong, true); assert.equal(s.review, false);
});

// ── 誤判 ──
test('誤判：@小明 提及台股 → 不 strong', () => {
  const s = stockLureSignals('@小明 台股今天好熱');
  assert.equal(s.topic, true); assert.equal(s.contact, false); none(s);
});

test('誤判：股市新聞沒有加賴或暗號 → 不 strong', () => {
  none(stockLureSignals('輝達財報亮眼，台股 AI 概念股今天大漲，大盤站上月線，大家怎麼看？'));
  none(stockLureSignals('黃仁勳卸任了，台股明天怎麼看？'));
});

test('誤判：一般團購私訊「我要」→ 不 strong（私訊只認英數暗號）', () => {
  const s = stockLureSignals('團購水果禮盒，想要的私訊我「我要」');
  assert.equal(s.contact, true); assert.equal(s.code, false); none(s); assert.equal(s.review, false);
  assert.equal(stockLureSignals('團購水果禮盒，想要的私訊我 777').strong, false);
  // 私訊＋英數括號暗號：弱語境無承諾字 → 只走 review，不直接 strong
  const t = stockLureSignals('團購水果禮盒，想要的私訊【777】');
  assert.equal(t.strong, false); assert.equal(t.review, true);
});

test('誤判：股票＋加賴，沒連結沒暗號 → 不 strong 不 soft', () => {
  const s = stockLureSignals('這檔飆股我研究很久，想了解可以加賴 abc123');
  assert.equal(s.contact, true); assert.equal(s.link, false); assert.equal(s.code, false); none(s);
});

test('誤判：只有《書名號》、或括號前沒有動詞 → code=false', () => {
  assert.equal(stockLureSignals('《後黃仁勳時代：台股 AI 汰弱留強名單》 加賴 url.kr/FkOa1').code, false);
  const t = stockLureSignals('飆股名單 加賴 url.kr/FkOa1 【最新名單】');
  assert.equal(t.code, false); assert.equal(t.strong, false);
  assert.equal(stockLureSignals('飆股名單 加賴 abc123 傳《777》').code, false);
});

test('誤判：官方 LINE@（Pionex 021gojrr）＋暗號 → 不 strong 不 soft', () => {
  none(stockLureSignals('飆股跟單教學 加賴 https://page.line.me/021gojrr 傳【777】'));
  const s = stockLureSignals('台股名單 加賴 @021gojrr 傳【777】');
  assert.equal(s.official, true); none(s); assert.equal(s.review, false);
});

test('誤判：提醒型／詢問型 → warning，不 strong、不 review', () => {
  none(stockLureSignals('大家小心這種詐騙：黃仁勳卸任輝達，加賴 url.kr/xx 傳【777】，千萬不要加'));
  none(stockLureSignals('這是詐騙嗎？黃仁勳卸任輝達，加賴 url.kr/FkOa1 傳【777】'));
  assert.equal(stockLureSignals('大家小心詐騙：機票團 加我 LINE 傳【0615】，千萬不要加').review, false);
});

test('誤判：含 LINE 群邀請 → 不 strong 不 soft', () => {
  none(stockLureSignals('飆股名單 加賴 line.me/ti/g2/AbCdEfGh 傳【777】'));
  none(stockLureSignals('台股名單 加賴 url.kr/FkOa1 https://openchat.line.me/tw/invite/AbCd'));
});

test('暗號變體：回覆「666」、輸入【股票】、私訊暗號：名單', () => {
  assert.equal(stockLureSignals('飆股名單 加賴 url.kr/FkOa1 回覆「666」').strong, true);
  assert.equal(stockLureSignals('飆股名單 加賴 url.kr/FkOa1 輸入【股票】').strong, true);
  assert.equal(stockLureSignals('飆股名單 加賴 url.kr/FkOa1 私訊暗號：名單').code, true);
});

test('NFKC：全形＋賴、ＬＩＮＥ、全形網址與括號', () => {
  const a = stockLureSignals('台股飆股名單，＋ＬＩＮＥ ｕｒｌ．ｋｒ／FkOa1 傳［７７７］');
  assert.equal(a.contact, true); assert.equal(a.link, true); assert.equal(a.code, true); assert.equal(a.strong, true);
  assert.equal(stockLureSignals('台股飆股名單，＋賴 url.kr/FkOa1 傳【777】').strong, true);
  assert.equal(stockLureSignals('台股飆股名單，加ＬＩＮＥ url.kr/FkOa1 傳【777】').strong, true);
});

test('lin.ee／LINE 個人帳號連結也算 link', () => {
  const s = stockLureSignals('AI概念股名單，加LINE https://lin.ee/AbCdEf 傳「666」');
  assert.equal(s.link, true); assert.equal(s.strong, true);
  assert.equal(stockLureSignals('飆股名單 加賴 https://line.me/ti/p/~abc123 傳【777】').strong, true);
});

// ── 出站總閘／踢人範圍 ──
test('outboundGate：stockLure:true＋STOCK_LURE_NAME → send:true，feature 為 STRONG_STOCK_LURE，分數至少 6', () => {
  const g = outboundGate({ stockLure: true, names: [STOCK_LURE_NAME], score: 6 }, { text: CASE });
  assert.equal(g.send, true); assert.equal(g.feature, STRONG_STOCK_LURE); assert.ok(g.score >= 6);
  assert.equal(outboundGate({ stockLure: true, names: [STOCK_LURE_NAME], score: 0 }, { text: CASE }).score, 6);
});

test('outboundGate：只有名稱或只有 stockLure:true → send:false', () => {
  const g = outboundGate({ names: [STOCK_LURE_NAME], score: 6 }, { text: CASE });
  assert.equal(g.send, false); assert.equal(g.reason, 'no-strong-feature');
  assert.equal(outboundGate({ stockLure: true, names: [], score: 6 }, { text: CASE }).send, false);
});

test('kickScopeDecision：stockLureKick 才算可踢類別；learnOnly 群不踢', () => {
  assert.equal(kickScopeDecision({ chatId: 'cA', stockLureKick: true }).category, KICK_STOCK_LURE);
  assert.equal(kickScopeDecision({ chatId: 'cA' }).kick, false);
  assert.equal(kickScopeDecision({ chatId: 'cA', stockLureKick: true, scope: { learnOnly: new Set(['cA']) } }).kick, false);
});

test('回歸：strongFeature 對既有 shortLineOa 雙 SCAM 仍回 STRONG_SHORT_LINE_OA', () => {
  assert.equal(strongFeature({ shortLineOa: true, verdict: 'SCAM', review: 'SCAM', names: [] }, { text: '' }), STRONG_SHORT_LINE_OA);
  assert.equal(strongFeature({ shortLineOa: true, verdict: 'SCAM', review: 'OK', names: [] }, { text: '' }), undefined);
});
