// 日誌標籤守門（只讀、不改行為）：record({ action: X, ...物件 }) 若 spread 的物件帶舊 action，會蓋掉 X。
// 靜態掃描 guard.mjs 每個「action 在前」的 record 呼叫（可跨行），只看物件層 spread（最內層括號是 {）：
// 陣列 [...x]、函式引數 f(...args) 不算；字串內容跳過。來源必須在「已追蹤、確定不帶 action」清單內。
// 清單只放已追蹤過資料流的來源，不用來掩蓋誤報；新增來源請先確認它不帶 action（會帶就像 remove() 那樣改存 sourceAction、明確 action 放最後）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const source = readFileSync(fileURLToPath(new URL('../guard/guard.mjs', import.meta.url)), 'utf8');
const NO_ACTION_SOURCES = new Set([
  'entry', // 各函式自建；remove() 內已去掉 action（改存 sourceAction）
  'flagged', 'base', 'le', 'ne', 'stats', 'result.stats', 'counts', 'contentRef',
]);

// 從 code[start]（record 的 "("）掃到對應的 ")"，回傳其中物件層 spread 的來源名稱。
// 形如 ...(cond ? { a } : {}) 的 spread 後面是字面物件，不是識別字，不會帶出 action，不列入。
export function objectSpreads(code, start = 0) {
  const stack = [];
  const found = [];
  for (let i = start; i < code.length; i++) {
    const c = code[i];
    if (c === '"' || c === "'" || c === '`') { let j = i + 1; while (j < code.length && code[j] !== c) { if (code[j] === '\\') j++; j++; } i = j; continue; }
    if ('{[('.includes(c)) stack.push(c);
    else if ('}])'.includes(c)) { stack.pop(); if (stack.length === 0 && i > start) break; }
    else if (code.startsWith('...', i)) {
      const m = /^\.\.\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/.exec(code.slice(i, i + 80));
      if (m && stack.at(-1) === '{') found.push(m[1]);
      i += 2;
    }
  }
  return found;
}
function sites(code) {
  const out = [];
  const re = /record\(\{\s*action:/g;
  let m;
  while ((m = re.exec(code))) {
    const open = m.index + 'record'.length;
    const line = code.slice(0, m.index).split('\n').length;
    out.push({ line, spreads: objectSpreads(code, open) });
  }
  return out;
}
const all = sites(source);

test('1 action 在前的 record：物件層 spread 來源都在已追蹤、不帶 action 的清單內', () => {
  const withSpread = all.filter((s) => s.spreads.length);
  assert.ok(all.length >= 100, `record 站點數異常：${all.length}`);
  assert.ok(withSpread.length >= 40, `帶 spread 的站點數異常：${withSpread.length}`);
  const unknown = withSpread.flatMap((s) => s.spreads.filter((n) => !NO_ACTION_SOURCES.has(n)).map((n) => `${s.line}: ...${n}`));
  assert.deepEqual(unknown, [], '出現未追蹤的 spread 來源：請先確認它會不會帶 action');
});

test('1b objectSpreads：陣列／呼叫引數的 spread 不算，物件層照抓，字串內容不干擾，可跨行', () => {
  const s = (t) => objectSpreads(t, t.indexOf('('));
  assert.deepEqual(s('record({ action: "x", names: [a, ...entry.names], ...entry })'), ['entry']);
  assert.deepEqual(s('record({ action: "x", names: [...a.names] })'), []);
  assert.deepEqual(s('record({ action: "x", note: "a ...b [", ...evil })'), ['evil']);
  assert.deepEqual(s('record({ action: "x", n: f(...args), ...evil })'), ['evil']);
  assert.deepEqual(s('record({\n action: "x",\n ...evil,\n})\nfoo({ ...other })'), ['evil']);
  assert.deepEqual(sites('record({ action: "x", ...evil });\nrecord({ ...e, action: "y" });').map((x) => x.spreads), [['evil']]);
});

test('2 remove()／member:removed／error 維持：舊 action 存 sourceAction，明確 action 放最後', () => {
  assert.ok(source.includes('const { action: sourceAction, ...entryRest } = sourceEntry ?? {};'));
  assert.ok(source.includes('record({ ...entry, action: "removed", messageDeleted: frame.messageDeleted });'));
  assert.ok(source.includes('record({ ...entry, action: "failed", code: frame.code });'));
});
