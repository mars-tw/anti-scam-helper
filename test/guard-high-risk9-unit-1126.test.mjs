// 11/26 超高詐騙評分（high-risk9.mjs）純函式單元測試。全假資料。
import assert from 'node:assert/strict';
import test from 'node:test';
import { CAT_LUXURY, CAT_MOVE, CAT_NEW, CAT_PORN, CAT_STOCK, CAT_STORE, CAT_TEACHER, CAT_TRAVEL, hr9Active, hr9Categories, hr9Config, hr9Impersonation, hr9Risk, hr9ShareKind, hr9TrustedCommunity, hr9Unrecognized, landingText } from '../guard/high-risk9.mjs';
import { makeEnforcementGate } from '../guard/enforcement-gate.mjs';

test('設定預設：開、展開、活躍門檻 40／14 天 20 則 5 天、審核下限 10、任何連結展開失敗都算（all）', () => {
  const c = hr9Config();
  assert.equal(c.enabled, true); assert.equal(c.expandLinks, true); assert.equal(c.impersonation, true);
  assert.deepEqual([c.activeSharer.lifetimeMinMessages, c.activeSharer.windowDays, c.activeSharer.minMessages, c.activeSharer.minActiveDays, c.activeSharer.reviewMinMessages], [40, 14, 20, 5, 10]);
  assert.equal(c.unrecognizedReview.onExpandFail, 'all');
  assert.equal(hr9Config({ unrecognizedReview: { onExpandFail: 'short-only' } }).unrecognizedReview.onExpandFail, 'short-only');
  assert.equal(hr9Config({ enabled: false }).enabled, false);
  assert.equal(hr9Config({ maxExpand: 99 }).maxExpand, 5);
  assert.equal(hr9Config({ unrecognizedReview: { onExpandFail: 'bogus' } }).unrecognizedReview.onExpandFail, 'all');
});
test('冒充：ID 受保護一律不判（真管理員本人）', () => {
  assert.equal(hr9Impersonation({ senderName: 'Ha\u200bo', names: ['Hao'], idProtected: true, risk: true }).hit, false);
});
test('冒充：塞零寬／符號／全形 → 不需其他訊號', () => {
  for (const n of ['Ha\u200bo', 'H.a.o', 'Ｈａｏ', 'H a o']) assert.equal(hr9Impersonation({ senderName: n, names: ['Hao'] }).hit, true, n);
});
test('冒充：一字不差或相似字（西里爾 а）→ 要同頭像或引流訊號', () => {
  for (const n of ['Hao', 'Hа o'.replace(' ', ''), 'Haoo']) {
    assert.equal(hr9Impersonation({ senderName: n, names: ['Hao'] }).hit, false, n);
    assert.equal(hr9Impersonation({ senderName: n, names: ['Hao'], risk: true }).hit, true, n);
    assert.equal(hr9Impersonation({ senderName: n, names: ['Hao'], avatarMatch: true }).hit, true, n);
  }
});
test('冒充：暱稱自稱管理員／文字自稱管理員公告要有引流訊號；提醒口氣不判', () => {
  assert.equal(hr9Impersonation({ senderName: '官方管理員', names: ['Hao'] }).hit, false);
  assert.equal(hr9Impersonation({ senderName: '官方管理員', names: ['Hao'], risk: true }).hit, true);
  assert.equal(hr9Impersonation({ senderName: '小明', text: '我是本群管理員，請大家加我', names: ['Hao'], risk: true }).hit, true);
  assert.equal(hr9Impersonation({ senderName: '小明', text: '管理員公告：週末聚餐', names: ['Hao'], risk: false }).hit, false);
  assert.equal(hr9Impersonation({ senderName: 'Ha\u200bo', text: '提醒大家，冒充管理員的是詐騙', names: ['Hao'] }).hit, false);
  assert.equal(hr9Impersonation({ senderName: '小明', names: ['Hao'], risk: true }).hit, false);
});
test('冒名引流訊號', () => {
  assert.equal(hr9Risk('大家早安'), false);
  assert.equal(hr9Risk('私訊我領取'), true);
  assert.equal(hr9Risk('看這 https://x.example.test', { nonBenignLink: true }), true);
  assert.equal(hr9Risk('https://line.me/ti/g2/abc'), true);
});
test('類別：各類成立樣本', () => {
  assert.ok(hr9Categories('本群搬家 大家移到這 https://line.me/ti/g2/a').includes(CAT_MOVE));
  assert.ok(hr9Categories('群已滿 請大家加二群 https://line.me/ti/g2/a').includes(CAT_NEW));
  assert.ok(hr9Categories('飆股推薦 加官方LINE @ab12cd34').includes(CAT_STOCK));
  assert.ok(hr9Categories('高仿 LV 1:1 包包 加賴').includes(CAT_LUXURY));
  assert.ok(hr9Categories('無碼成人影片 https://p.example.test', { nonBenignLink: true }).includes(CAT_PORN));
  assert.ok(hr9Categories('李老師帶你穩賺 月入10萬 加我line').includes(CAT_TEACHER));
  assert.ok(hr9Categories('雄獅旅行社 優惠機票群 https://line.me/ti/g2/a').includes(CAT_TRAVEL));
  assert.ok(hr9Categories('全家會員贈點群 https://line.me/ti/g2/a').includes(CAT_STORE));
});
test('類別：一般聊天不成立（含對抗）', () => {
  for (const t of ['今天大盤小漲', '我買了正品 LV 包', '1:1 教學影片 https://y.example.test', '老師上課講 Python', '新社群活動很好玩', '週末去旅行社問行程', '7-11 咖啡第二杯半價', '個資外流新聞 https://n.example.test', '寫真集很好看', '提醒大家 本群搬家 https://line.me/ti/g2/a 是詐騙', '我開了新社群 https://line.me/ti/g2/a']) {
    assert.deepEqual(hr9Categories(t, { nonBenignLink: /https/.test(t) }), [], t);
  }
});
test('落地頁文字：標題＋描述＋內文（去 script）', () => {
  const t = landingText({ url: 'https://a.example.test/x', html: '<title>標題</title><meta name="description" content="描述"><script>alert(1)</script><p>內文</p>' });
  assert.ok(t.includes('標題') && t.includes('描述') && t.includes('內文') && !t.includes('alert'));
});
test('無法辨識：CF 挑戰頁一律算；展開失敗依設定', () => {
  assert.equal(hr9Unrecognized({ url: 'https://a', kind: 'cf-challenge' }), true);
  assert.equal(hr9Unrecognized(undefined, { shortUrl: true }), true);
  assert.equal(hr9Unrecognized(undefined, { shortUrl: false }), true, '預設 all：一般網址展開失敗也算');
  assert.equal(hr9Unrecognized(undefined, { shortUrl: false, onExpandFail: 'short-only' }), false);
  assert.equal(hr9Unrecognized(undefined, { shortUrl: false, onExpandFail: 'all' }), true);
  assert.equal(hr9Unrecognized(undefined, { shortUrl: true, onExpandFail: 'none' }), false);
  assert.equal(hr9Unrecognized({ url: 'https://a', kind: 'ok' }, { shortUrl: true }), false);
  assert.equal(hr9Unrecognized({ url: 'https://a', kind: 'http-404' }, { shortUrl: true }), true);
  assert.equal(hr9Unrecognized({ url: 'https://line.me/ti/g2/a', invite: true }, { shortUrl: true }), false);
  // 11/26 Grok Bot 裁定：一般網址回 HTTP 錯誤也算展開失敗（all）；short-only／none 不算；成功、群邀、官方帳號不算。
  assert.equal(hr9Unrecognized({ url: 'https://a', kind: 'http-404' }), true);
  assert.equal(hr9Unrecognized({ url: 'https://a', kind: 'http-500' }, { shortUrl: false, onExpandFail: 'all' }), true);
  assert.equal(hr9Unrecognized({ url: 'https://a', kind: 'http-404' }, { shortUrl: false, onExpandFail: 'short-only' }), false);
  assert.equal(hr9Unrecognized({ url: 'https://a', kind: 'http-404' }, { shortUrl: true, onExpandFail: 'none' }), false);
  assert.equal(hr9Unrecognized({ url: 'https://a', kind: 'ok' }), false);
  assert.equal(hr9Unrecognized({ url: 'https://lin.ee/a', lineOa: true, kind: 'http-404' }), false);
  assert.equal(hr9Unrecognized({ url: 'https://line.me/ti/g2/a', invite: true, kind: 'http-404' }), false);
});
test('分享種類：社群邀請／老師帳號', () => {
  assert.equal(hr9ShareKind('https://line.me/ti/g2/abc'), 'community');
  assert.equal(hr9ShareKind('陳老師官方帳號 https://lin.ee/abc'), 'teacher');
  assert.equal(hr9ShareKind('老師今天講得好'), undefined);
  assert.equal(hr9ShareKind('https://x.example.test', { inviteExpanded: true }), 'community');
});
test('真 AI／行業社群：英數關鍵字整字比對、白名單網域與邀請前綴', () => {
  assert.equal(hr9TrustedCommunity('Claude Code 開發者社群'), true);
  assert.equal(hr9TrustedCommunity('寄 mail 給我'), false);
  assert.equal(hr9TrustedCommunity('好群', '', { domains: ['ai.example.test'], urls: ['https://x.ai.example.test/a'] }), true);
  assert.equal(hr9TrustedCommunity('好群', '', { invitePrefixes: ['https://line.me/ti/g2/OK'], urls: ['https://line.me/ti/g2/OK123'] }), true);
  assert.equal(hr9TrustedCommunity('好群', '', { keywords: ['特定'], urls: [] }), false);
});
test('活躍度：終身 ≥40 或 14 天 ≥20 則且 ≥5 天', () => {
  assert.equal(hr9Active({ lifetimeTotal: 40 }, hr9Config().activeSharer).active, true);
  assert.equal(hr9Active({ lifetimeTotal: 39 }, hr9Config().activeSharer).active, false);
  assert.equal(hr9Active({ lifetimeTotal: 0 }, hr9Config().activeSharer).active, false);
});
test('enforcement gate：highRisk9 hint 放行受保護名的冒充者；受保護 ID 本人照擋；沒 hint 照舊暫緩', () => {
  const gate = makeEnforcementGate({ killSwitch: () => false, kickModeOf: () => 'kick', protectedIds: new Set(['pReal']), protectedNames: ['Hao'], noAutoKickChats: new Set(), noKickState: () => ({ global: false, chats: new Set() }) });
  const kick = { type: 'member:remove', chatId: 'c', messageId: 'm1' };
  assert.equal(gate.check(kick, { senderId: 'pFake', senderName: 'Ha\u200bo' }).allow, false);
  assert.equal(gate.check(kick, { senderId: 'pFake', senderName: 'Ha\u200bo', highRisk9Kick: true }).allow, true);
  assert.equal(gate.check(kick, { senderId: 'pFake', senderName: 'Haoo', highRisk9Kick: true }).allow, true);
  assert.equal(gate.check(kick, { senderId: 'pReal', senderName: 'Hao', highRisk9Kick: true }).allow, false);
  const del = { type: 'message:delete', chatId: 'c', messageId: 'm1' };
  assert.equal(gate.check(del, { senderId: 'pFake', senderName: 'Hao', highRisk9: true }).allow, true);
  assert.equal(gate.check(del, { senderId: 'pFake', senderName: 'Hao', highRisk9Kick: true }).allow, false, '踢人 hint 不放行刪文');
  assert.equal(gate.check(del, { senderId: 'pReal', senderName: 'Hao', highRisk9: true }).allow, false);
});

test("收窄：只有暱稱寫管理員／小編且是搬家文才 hit；小幫手／客服搬家文、同名貼一般連結都不 hit", () => {
  const move = "因為詐騙太多，群組要移到新的地方，請大家盡快過來";
  const link = "看看這個 https://agnes-ai.com/zh";
  assert.equal(hr9Impersonation({ senderName: "群管理員", text: move, names: ["星語"], narrow: true }).hit, true);
  assert.equal(hr9Impersonation({ senderName: "小編", text: move, names: ["星語"], narrow: true }).hit, true);
  assert.equal(hr9Impersonation({ senderName: "小幫手", text: move, names: ["星語"], narrow: true }).hit, false);
  assert.equal(hr9Impersonation({ senderName: "客服", text: move, names: ["星語"], narrow: true }).hit, false);
  assert.equal(hr9Impersonation({ senderName: "星語", text: link, names: ["星語"], risk: true, narrow: true }).hit, false);
  assert.equal(hr9Impersonation({ senderName: "admin", text: move, names: ["星語"], narrow: true }).hit, false);
});

test('15:56 裁定 2：直貼邀請五類踢人開關 directInviteFiveCategoryKick 預設開、可關；冒名邀請開關與收窄開關預設仍開', () => {
  assert.equal(hr9Config().directInviteFiveCategoryKick, true);
  assert.equal(hr9Config({ directInviteFiveCategoryKick: false }).directInviteFiveCategoryKick, false);
  assert.equal(hr9Config({ directInviteFiveCategoryKick: 0 }).directInviteFiveCategoryKick, true);
  const c = hr9Config();
  assert.equal(c.impersonationInviteFiveCategoryKick, true); assert.equal(c.impersonationNarrowScope, true);
});
