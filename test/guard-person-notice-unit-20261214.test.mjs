// 維護者 12/14「同一人只提醒一次、同社群子群不重複標註、只發一次踢人回應」：person-notice.mjs 純函式／狀態單元測試（全假資料）。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { KICK_RESULT_KINDS, PersonNoticeState, personNoticeKey, personNoticeWindowMs } from '../guard/person-notice.mjs';

const MIN = 60_000;
const clock = (t0 = 1_000_000_000_000) => { let t = t0; const now = () => t; now.add = (ms) => { t += ms; }; return now; };

test('鍵：社群成員（p 開頭）只用成員 ID＝同社群所有子群同一個；一般群組用群＋人；沒發言者不管', () => {
  assert.equal(personNoticeKey('mMain', 'pAbc'), 'pAbc');
  assert.equal(personNoticeKey('mSub', 'pAbc'), 'pAbc');
  assert.equal(personNoticeKey('cGroup', 'uAbc'), 'cGroup uAbc');
  assert.equal(personNoticeKey('cOther', 'uAbc'), 'cOther uAbc');
  assert.equal(personNoticeKey('cGroup', undefined), undefined);
  assert.equal(personNoticeKey(undefined, 'uAbc'), undefined);
});

test('視窗：預設 60 分鐘、上限 1440、0 關閉、亂填回預設', () => {
  assert.equal(personNoticeWindowMs({}), 60 * MIN);
  assert.equal(personNoticeWindowMs({ personOnceMinutes: 15 }), 15 * MIN);
  assert.equal(personNoticeWindowMs({ personOnceMinutes: 99999 }), 1440 * MIN);
  assert.equal(personNoticeWindowMs({ personOnceMinutes: 0 }), 0);
  assert.equal(personNoticeWindowMs({ personOnceMinutes: 'x' }), 60 * MIN);
  assert.equal(personNoticeWindowMs({ personOnceMinutes: -5 }), 60 * MIN);
  assert.ok(KICK_RESULT_KINDS.has('done-removed') && KICK_RESULT_KINDS.has('high-risk-99-removed'));
});

test('一般通知只發一則；同社群別的子群也算同一則；換人、一般群組別群不受影響', () => {
  const now = clock(); const s = new PersonNoticeState({ now }); const W = 60 * MIN;
  assert.equal(s.check('mMain', 'pX', 'suspect', W).allow, true);
  s.markNotice('mMain', 'pX', 'suspect', 'm1', W);
  const again = s.check('mMain', 'pX', 'qr', W);
  assert.deepEqual([again.allow, again.reason, again.firstKind, again.firstMessageId], [false, 'already-noticed', 'suspect', 'm1']);
  assert.equal(s.check('mSub', 'pX', 'suspect', W).allow, false, '同社群子群');
  assert.equal(s.check('mMain', 'pY', 'suspect', W).allow, true, '換人');
  s.markNotice('cG1', 'uZ', 'suspect', 'g1', W);
  assert.equal(s.check('cG1', 'uZ', 'suspect', W).allow, false);
  assert.equal(s.check('cG2', 'uZ', 'suspect', W).allow, true, '一般群組各群分開');
});

test('踢人結果：發過一般通知後還能發一則；踢過之後什麼都不發', () => {
  const now = clock(); const s = new PersonNoticeState({ now }); const W = 60 * MIN;
  s.markNotice('mMain', 'pX', 'suspect', 'm1', W);
  assert.equal(s.check('mMain', 'pX', 'done-removed', W).allow, true);
  s.markNotice('mMain', 'pX', 'done-removed', 'm2', W);
  for (const kind of ['done-removed', 'suspect', 'qr', 'high-risk-99-removed', 'done-deleted-batch']) {
    const r = s.check('mSub', 'pX', kind, W);
    assert.deepEqual([r.allow, r.reason], [false, 'already-kicked'], kind);
  }
});

test('靜默踢（沒發通知）也算踢過：之後不再發任何通知', () => {
  const now = clock(); const s = new PersonNoticeState({ now }); const W = 60 * MIN;
  s.markKicked('mMain', 'pX', 'm1', W);
  assert.equal(s.check('mMain', 'pX', 'done-removed', W).allow, false);
  assert.equal(s.check('mSub', 'pX', 'suspect', W).allow, false);
});

test('過了視窗就重新算；關閉（0）一律放行', () => {
  const now = clock(); const s = new PersonNoticeState({ now }); const W = 60 * MIN;
  s.markNotice('mMain', 'pX', 'suspect', 'm1', W);
  now.add(59 * MIN); assert.equal(s.check('mMain', 'pX', 'suspect', W).allow, false);
  now.add(2 * MIN); assert.equal(s.check('mMain', 'pX', 'suspect', W).allow, true);
  s.markNotice('mMain', 'pX', 'qr', 'm3', W);
  assert.equal(s.check('mMain', 'pX', 'suspect', W).firstMessageId, 'm3', '過期後重新登記的是新的那則');
  assert.equal(s.check('mMain', 'pX', 'suspect', 0).allow, true);
});

test('存檔：600、重啟讀回仍擋；壞檔、太舊、未來時間當沒有', () => {
  const dir = mkdtempSync(join(tmpdir(), 'person-notice-'));
  try {
    const file = join(dir, 'person-notice-state.json'); const W = 60 * MIN;
    const now = clock(); const a = new PersonNoticeState({ now, file });
    a.markNotice('mMain', 'pX', 'suspect', 'm1', W);
    a.markKicked('mMain', 'pK', 'k1', W);
    assert.ok(existsSync(file));
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    const raw = readFileSync(file, 'utf8');
    assert.ok(!/text|content/i.test(raw), '只存鍵、時間、種類、messageId');
    const b = new PersonNoticeState({ now, file });
    assert.equal(b.loaded, 2);
    assert.equal(b.check('mSub', 'pX', 'qr', W).allow, false);
    assert.equal(b.check('mSub', 'pK', 'done-removed', W).allow, false);
    writeFileSync(file, '{壞掉');
    assert.equal(new PersonNoticeState({ now, file }).loaded, 0);
    writeFileSync(file, JSON.stringify({ version: 1, items: [['pOld', now() - 25 * 3_600_000, null, 'suspect', 'o1'], ['pFuture', now() + 10 * MIN, null, 'suspect', 'f1'], ['pOk', now() - MIN, null, 'suspect', 'ok1'], ['bad'], ['pNull', null, null, 'x', 'y']] }));
    const c = new PersonNoticeState({ now, file });
    assert.equal(c.loaded, 1);
    assert.equal(c.check('m', 'pOk', 'suspect', W).allow, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 12/14 第三則（維護者「如果沒有權限 那就一定要@管理員 +詐騙者」）：先前那則沒 @ 管理員（能踢人的群的一般通知），
// 這次是沒權限／踢不掉要管理員處理 → 再准一則（只准一次）。
test('沒權限補發：先前一般通知沒 @ 管理員 → 沒權限的通知再准一則；發過之後照擋；踢過照樣全擋', () => {
  const now = clock();
  const s = new PersonNoticeState({ now });
  const W = 60 * MIN;
  s.markNotice('mKick', 'pE', 'qr', 'e1', W);
  assert.equal(s.escalation('mKick', 'pE', W), true);
  assert.equal(s.check('mKick', 'pE', 'suspect', W).allow, false, '一般通知照擋');
  const c = s.check('mKick', 'pE', 'failed', W, { noPermission: true });
  assert.equal(c.allow, true); assert.equal(c.escalation, true);
  s.markNotice('mKick', 'pE', 'failed', 'e2', W, { noPermission: true });
  assert.equal(s.escalation('mKick', 'pE', W), false);
  const again = s.check('mKick', 'pE', 'failed', W, { noPermission: true });
  assert.equal(again.allow, false); assert.equal(again.reason, 'already-noticed');
  // 第一則就照沒權限發（沒權限的群）→ 不會有補發
  s.markNotice('mNoPerm', 'pF', 'suspect', 'f1', W, { noPermission: true });
  assert.equal(s.escalation('mNoPerm', 'pF', W), false);
  assert.equal(s.check('mNoPerm', 'pF', 'qr', W, { noPermission: true }).allow, false);
  // 踢過 → 沒權限的通知也不發
  s.markKicked('mKick', 'pG', 'g1', W);
  assert.equal(s.escalation('mKick', 'pG', W), false);
  assert.equal(s.check('mKick', 'pG', 'failed', W, { noPermission: true }).reason, 'already-kicked');
  // 沒有紀錄 → 不算補發（照一般第一則放行）
  assert.equal(s.escalation('mKick', 'pNew', W), false);
  assert.deepEqual(s.check('mKick', 'pNew', 'failed', W, { noPermission: true }), { allow: true });
});

test('沒權限補發的紀錄有存檔：重啟後讀回仍只准一次；舊格式（5 欄）照讀', () => {
  const dir = mkdtempSync(join(tmpdir(), 'person-notice-noperm-'));
  try {
    const now = clock();
    const file = join(dir, 'person-notice-state.json');
    const W = 60 * MIN;
    const a = new PersonNoticeState({ now, file });
    a.markNotice('mKick', 'pE', 'qr', 'e1', W);
    a.markNotice('mKick', 'pE', 'failed', 'e2', W, { noPermission: true });
    a.markNotice('mKick', 'pH', 'qr', 'h1', W);
    const b = new PersonNoticeState({ now, file });
    assert.equal(b.loaded, 2);
    assert.equal(b.check('mKick', 'pE', 'failed', W, { noPermission: true }).allow, false);
    assert.equal(b.check('mKick', 'pH', 'failed', W, { noPermission: true }).escalation, true);
    writeFileSync(file, JSON.stringify({ version: 1, items: [['pOld5', now() - MIN, null, 'suspect', 'o1']] }));
    const c = new PersonNoticeState({ now, file });
    assert.equal(c.loaded, 1);
    assert.equal(c.escalation('mKick', 'pOld5', W), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
