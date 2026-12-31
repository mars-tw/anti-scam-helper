// 12/4 第三輪（維護者「需要避免真實的用戶被踢，只有真正符合詐騙特徵才需要執行立即刪文踢人，踢人刪文時一定要告知理由 拉取非白名單群組 假群組 等正當理由」）
// 1. 每一種可踢類別、超高分類別、規則名稱都講得出白話理由（action-reason.mjs），而且不含 LINE 禁字。
// 2.「已移出／已刪除」通知一定帶「（原因：…）」；同分鐘整波清除沿用前一則的理由。
// 純函式＋從 guard.mjs 原始碼抽出的 buildNotice（同 guard-confirmed-wording-20261202 的做法），不連外網。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as kickScope from '../guard/kick-scope.mjs';
import { HIGH_RISK9_CATEGORIES, HR9_CONFIRMED_KICK, CAT_SHARE, CAT_MOVE, CAT_NEW, HIGH_RISK9_NAME } from '../guard/high-risk9.mjs';
import { RULES } from '../guard/rules.mjs';
import { actionReasons, actionReasonText, actionWhy, hasActionReason, hr9CategoryLabels, HR9_CATEGORY_REASONS, KICK_CATEGORY_REASONS, REASON_DUAL_MODEL, REASON_FAKE_GROUP, REASON_FALLBACK, REASON_FOREIGN_GROUP, REASON_SAME_SENDER, REASON_SHARE_TEACHER } from '../guard/action-reason.mjs';
import { noticeConfirmation, confirmedNoticeHead, unrecognizedReviewHead, SELF_CONTAINED_REVIEW_REASONS } from '../guard/notice-wording.mjs';
import { strongFeature } from '../guard/strong-gate.mjs';
import { DEFAULT_BLOCKED_WORDS, safeName, scrubNotice } from '../guard/notice.mjs';
import { noticeTips } from '../guard/notify-rules.mjs';

const KICK_LABELS = Object.entries(kickScope).filter(([name, value]) => /^KICK_[A-Z_]+$/.test(name) && typeof value === 'string').map(([, value]) => value);

test('每一種可踢類別都有白話理由（能踢人的理由就這些），不含 LINE 禁字、不帶括號', () => {
  assert.ok(KICK_LABELS.length >= 11, `可踢類別數：${KICK_LABELS.length}`);
  for (const label of KICK_LABELS) {
    const reason = KICK_CATEGORY_REASONS[label];
    assert.ok(reason, `沒有理由：${label}`);
    assert.doesNotMatch(reason, /換群|[（）()]/, reason);
    assert.equal(actionReasonText({ kickCategory: label }), reason);
  }
  assert.equal(KICK_CATEGORY_REASONS[kickScope.KICK_FAKE_GROUP], REASON_FAKE_GROUP);
  assert.match(REASON_FAKE_GROUP, /^假群組/); assert.match(REASON_FAKE_GROUP, /拉人到非白名單群組/);
});

test('每一種超高分類別都有白話理由；「非高活躍成員分享其他社群／老師」改說「拉人到非白名單群組」或「推不明的老師或帳號」', () => {
  for (const category of HIGH_RISK9_CATEGORIES) {
    const reason = HR9_CATEGORY_REASONS[category];
    assert.ok(reason, `沒有理由：${category}`);
    assert.doesNotMatch(reason, /換群|[（）()]/, reason);
  }
  assert.equal(actionReasonText({ categories: [CAT_SHARE], names: [HIGH_RISK9_NAME, CAT_SHARE] }), REASON_FOREIGN_GROUP);
  assert.equal(actionReasonText({ categories: [CAT_SHARE], shareKind: 'teacher', names: [HIGH_RISK9_NAME, CAT_SHARE] }), REASON_SHARE_TEACHER);
  assert.deepEqual(hr9CategoryLabels({ categories: [CAT_SHARE] }), [REASON_FOREIGN_GROUP]);
  assert.deepEqual(hr9CategoryLabels({ categories: [CAT_SHARE], shareKind: 'teacher' }), [REASON_SHARE_TEACHER]);
  assert.deepEqual(hr9CategoryLabels({ categories: [CAT_MOVE, CAT_NEW] }), [CAT_MOVE, CAT_NEW], '其他類別照原名（通知裡「換群」由禁字表換成「假群組」）');
  for (const c of HR9_CONFIRMED_KICK) assert.ok(hasActionReason({ categories: [c] }), c);
});

test('規則名稱（rules.mjs 會加分的每一條）都轉得出理由；單純「有網址」、分數標籤、佔位字不算理由', () => {
  for (const rule of RULES.filter((r) => r.score > 0 && r.name !== '網址')) {
    const text = actionReasonText({ names: [rule.name] });
    assert.ok(text, `沒有理由：${rule.name}`);
    assert.doesNotMatch(text, /換群/, `${rule.name} → ${text}`);
  }
  assert.equal(actionReasonText({ names: ['網址'] }), '');
  assert.equal(actionReasonText({ names: [HIGH_RISK9_NAME, '無法辨識，請人工審核', '提醒／詢問詐騙'] }), '');
  assert.equal(actionReasonText({ names: ['群組邀請連結'] }), REASON_FOREIGN_GROUP);
  assert.equal(actionReasonText({ names: ['假群組公告'] }), REASON_FAKE_GROUP);
  assert.equal(actionReasonText({ names: ['短網址導向群組邀請'] }), '用短網址藏別群邀請，拉人到非白名單群組');
  assert.equal(actionReasonText({ names: ['偽造受保護名＋群邀／短網址／QR'] }), '冒用管理員名字貼群邀請、短網址或 QR');
});

test('理由整理：同一件事不講兩次、最多三條、不放網址／成員 ID／模型長句；沒有具體理由時才用「兩個 AI 都判定」或最後說法', () => {
  // 假群組那條已經寫了「拉人到非白名單群組」，不再另外列一條。
  assert.deepEqual(actionReasons({ kickCategory: kickScope.KICK_FAKE_GROUP, names: ['群組邀請連結', '假群組公告', 'LINE 邀請／加好友'] }), [REASON_FAKE_GROUP, '叫人加 LINE 或貼加好友連結']);
  assert.deepEqual(actionReasons({ names: ['群組邀請連結', '假群組連結'] }), [REASON_FAKE_GROUP], '比較完整的那條取代');
  assert.equal(actionReasons({ names: ['投資帶單', '假紅包', '兼職刷單', '私下聯繫', '貸款博弈'] }).length, 3);
  assert.equal(actionReasonText({ names: ['https://evil.example.test/a', 'p0123456789abcdef', '這是一段很長很長的模型判斷理由文字不應該出現在群組通知裡面因為太長了啦'] }), '');
  assert.equal(actionReasonText({ names: ['網址'], verdict: 'SCAM', review: 'SCAM' }), REASON_DUAL_MODEL);
  assert.equal(actionWhy({ names: [] }), `（原因：${REASON_FALLBACK}）`);
  assert.equal(actionWhy({ names: ['冒用「管理員小美」', '假群組公告'] }), `（原因：冒用「管理員小美」；${REASON_FAKE_GROUP}）`);
  assert.equal(hasActionReason({ names: ['網址'] }), false);
  assert.equal(hasActionReason({ kickCategory: kickScope.KICK_SCAM_GROUP }), true);
});

// ── guard.mjs 的 buildNotice／buildHr9Notice（vm 抽出實際程式） ──
const source = readFileSync(new URL('../guard/guard.mjs', import.meta.url), 'utf8');
const fnBody = (name) => {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} 必須存在`);
  const end = source.indexOf('\n}\n', start);
  return source.slice(start, end + 2);
};
function makeBuild({ announced = '' } = {}) {
  const ctx = vm.createContext({
    newcomerNotice: () => false, // 12/31 規則 2 的中性說法，另有測試
    HR9_KINDS: new Set(['high-risk-99', 'high-risk-99-removed', 'unrecognized-review']),
    DONE_KINDS: new Set(['done-removed', 'done-deleted', 'done-deleted-batch', 'lure-warn']),
    STOCK_LURE9_NOTICE_SCORE: '9.9', HIGH_RISK9_NOTICE_SCORE: '9.9', HR9_CONFIRMED_KICK, blockedWords: DEFAULT_BLOCKED_WORDS,
    scrubNotice, safeName, noticeTips, noticeConfirmation, confirmedNoticeHead, unrecognizedReviewHead, strongFeature, SELF_CONTAINED_REVIEW_REASONS,
    actionWhy, hr9CategoryLabels, REASON_SAME_SENDER, announcedReasonOf: () => announced,
    contentFor: () => ({}), nonScamInviteHeld: () => false,
  });
  vm.runInContext(['hr9NoticeFiveCat', 'buildNotice', 'buildHr9Notice', 'noticeConfirmedFor', 'noticeReason'].map(fnBody).join('\n') + '\nglobalThis.fn = buildNotice;', ctx);
  return ctx.fn;
}
const WHO = { chatId: 'cT', messageId: 'mT', senderId: 'pT', senderName: '小明', messageDeleted: true };

test('已移出：一定寫原因（可踢類別的白話理由），確認與未確認兩種用語都帶；不帶連結', () => {
  const build = makeBuild();
  const unsure = build({ ...WHO, verdict: 'SCAM', review: 'UNSURE', kickCategory: kickScope.KICK_FAKE_GROUP, names: ['群組邀請連結', '假群組公告'] }, 'done-removed', []);
  assert.equal(unsure.text, `⚠️ 反詐小幫手：已將「小明」移出社群，並刪除那則疑似詐騙訊息（原因：${REASON_FAKE_GROUP}）。`);
  const confirmed = build({ ...WHO, verdict: 'SCAM', review: 'SCAM', kickCategory: kickScope.KICK_SCAM_GROUP, names: ['群組邀請連結'] }, 'done-removed', []);
  assert.equal(confirmed.text, '⚠️ 反詐小幫手：這是詐騙，已將「小明」移出社群，並刪除那則訊息（原因：拉人到非白名單群組，而且確認是詐騙群組）。');
  const lure = build({ ...WHO, kickCategory: kickScope.KICK_VISION_QR_LURE, names: ['看圖：當沖跟單引流'] }, 'done-removed', []);
  assert.match(lure.text, /（原因：圖片 QR 引流：跟單、算力租賃或進群；看圖：當沖跟單引流）。$/);
  for (const r of [unsure, confirmed, lure]) { assert.doesNotMatch(r.text, /https?:|line\.me/); assert.equal(r.mentions.length, 0); }
});

test('已刪除：一定寫原因；冒名刪文、只刪不踢（兩個 AI 判定）都講得出來；真的沒有規則名稱才用最後說法', () => {
  const build = makeBuild();
  assert.equal(build({ ...WHO, verdict: 'SCAM', review: 'RULE', names: ['偽造受保護名＋群邀／短網址／QR'], forgedNameDelete: true }, 'done-deleted', []).text,
    '⚠️ 反詐小幫手：已刪除「小明」的疑似詐騙訊息（原因：冒用管理員名字貼群邀請、短網址或 QR）。');
  assert.equal(build({ ...WHO, verdict: 'SCAM', review: 'SCAM', names: ['假群組公告'] }, 'done-deleted', []).text,
    `⚠️ 反詐小幫手：這是詐騙，已刪除「小明」的訊息（原因：${REASON_FAKE_GROUP}）。`);
  assert.equal(build({ ...WHO, verdict: 'SCAM', review: 'SCAM', names: ['網址'] }, 'done-deleted', []).text,
    `⚠️ 反詐小幫手：這是詐騙，已刪除「小明」的訊息（原因：${REASON_DUAL_MODEL}）。`);
  assert.equal(build({ ...WHO, names: [] }, 'done-deleted', []).text, `⚠️ 反詐小幫手：已刪除「小明」的疑似詐騙訊息（原因：${REASON_FALLBACK}）。`);
  // 已確認時不列「疑似…」開頭的規則名稱（避免「這是詐騙…原因：疑似假群組」自相矛盾）。
  assert.doesNotMatch(build({ ...WHO, verdict: 'SCAM', review: 'SCAM', names: ['疑似假群組', '群組邀請連結'] }, 'done-deleted', []).text, /疑似/);
});

test('同分鐘整波清除：沿用這個人前一則公告過的理由；沒有前一則就說是同一人連續貼的', () => {
  const batch = { ...WHO, names: ['同一人同一分鐘已有訊息被刪'], count: 3 };
  assert.equal(makeBuild({ announced: REASON_FOREIGN_GROUP })(batch, 'done-deleted-batch', []).text,
    `⚠️ 反詐小幫手：已一併刪除「小明」同一分鐘內的另外 3 則訊息（原因同前一則：${REASON_FOREIGN_GROUP}）。`);
  assert.equal(makeBuild()(batch, 'done-deleted-batch', []).text,
    `⚠️ 反詐小幫手：已一併刪除「小明」同一分鐘內的另外 3 則訊息（原因：${REASON_SAME_SENDER}）。`);
});

test('程式保證：已執行的刪踢完成通知不看強特徵（gateSend）、冒名後續的「已刪除」不再靜音、踢人不受「同人只通知一次」限制', () => {
  const gate = fnBody('gateSend');
  assert.match(gate, /if \(DONE_KINDS\.has\(kind\)\) \{[\s\S]*?return true;\s*\}/, '完成通知先放行');
  assert.ok(gate.indexOf('DONE_KINDS.has(kind)') < gate.indexOf('outboundGate('), '放行要在強特徵閘之前');
  const notifyStart = source.indexOf('async function notifyAdmins(');
  const notify = source.slice(notifyStart, source.indexOf('\n}\n', notifyStart));
  assert.doesNotMatch(notify.match(/entry\.quietDelete === true && \(([^)]*)\)/)?.[1] ?? 'missing', /"done-deleted"\s*(\|\||$)/, 'quietDelete 不擋 done-deleted');
  assert.match(notify, /const firstActionNotice = kind === "done-removed" \|\| \(kind === "done-deleted" && !announcedReasonOf\(entry\.chatId, entry\.senderId\)\);/);
  // 12/14 第三則：沒權限的補發（escalate）也不受同群 notifyOnce 擋；踢人公告照舊不受限。
  assert.match(notify, /if \(applies && !firstActionNotice( && !escalate)?\) \{/);
  assert.match(notify, /rememberAnnouncedReason\(entry, kind\)/);
  // 記事本：已刪除的公告不過發話閘、理由用白話。
  const noteStart = source.indexOf('async function notifyNote(');
  const note = source.slice(noteStart, source.indexOf('\n}\n', noteStart));
  assert.match(note, /if \(deleted\) \{[\s\S]*?\} else if \(!gateSend\(entry, "note"/);
  assert.match(note, /reason: deleted \? actionWhy\(entry\) : noticeReason\(entry\)/);
  // remove()：可踢類別帶進通知。
  assert.match(fnBody('remove'), /entry\.kickCategory = scope\.category;/);
});
