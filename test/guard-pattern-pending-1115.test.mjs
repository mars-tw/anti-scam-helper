// 自動學習分流測試：只有網址類規則的 SCAM 覆核結果進待審清單，不直接當 few-shot 範例。
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ScamPatterns, learnTarget, URL_ONLY_RULES } from "../guard/scam-patterns.mjs";
import { formatPending } from "../guard/pending-patterns.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => mkdtempSync(join(tmpdir(), "pending-"));

const TEXT_A = "週末社區淨灘活動報名開跑，歡迎帶家人一起參加 ［連結：news.example.org］";
const TEXT_B = "科技部落格分享新版框架升級心得與效能比較 ［連結：blog.example.dev］";
const TEXT_C = "連署網站分享：請大家支持保護老街的公民提案 ［連結：petition.example.net］";

test("learnTarget：只有網址類規則且分數 ≤1 才進 pending", () => {
  assert.ok(URL_ONLY_RULES.has("網址") && URL_ONLY_RULES.has("子網域短網址"));
  assert.equal(learnTarget({ score: 1, names: ["網址"] }), "pending");
  assert.equal(learnTarget({ score: 0, names: ["子網域短網址"] }), "pending");
  assert.equal(learnTarget({ score: 1, names: ["網址", "子網域短網址"] }), "pending");
  assert.equal(learnTarget({ score: 2, names: ["網址", "私下聯繫"] }), "confirmed");
  assert.equal(learnTarget({ score: 1, names: [] }), "confirmed");
  assert.equal(learnTarget({ score: 3, names: ["短網址"] }), "confirmed");
  assert.equal(learnTarget({ score: 1, names: ["網址", "LINE 官方帳號連結"] }), "confirmed");
});

test("addPending 寫入 pending-review.jsonl（600），不碰 confirmed.jsonl，也不進 load()/examples()", () => {
  const dir = tmp();
  const p = new ScamPatterns(dir);
  assert.equal(p.addPending(TEXT_A, "網址", { score: 1 }), true);
  const path = join(dir, "pending-review.jsonl");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(existsSync(join(dir, "confirmed.jsonl")), false);
  const entry = JSON.parse(readFileSync(path, "utf8").trim());
  assert.equal(entry.status, "pending");
  assert.equal(entry.label, "");
  assert.equal(entry.category, "網址");
  assert.equal(entry.score, 1);
  p.cache.at = 0;
  assert.equal(p.load().some((item) => item.text === TEXT_A), false);
  assert.equal(p.examples(TEXT_A, 5, 5).some((e) => e.text === TEXT_A.slice(0, 90)), false);
});

test("addPending：太短、只有連結、重複 pending、已在 confirmed 的都跳過", () => {
  const dir = tmp();
  const p = new ScamPatterns(dir);
  assert.equal(p.addPending("短", "網址"), false);
  assert.equal(p.addPending("［連結：only.example.org］", "網址"), false);
  assert.equal(p.addPending(TEXT_A, "網址"), true);
  assert.equal(p.addPending(TEXT_A, "網址"), false);
  assert.equal(readFileSync(join(dir, "pending-review.jsonl"), "utf8").trim().split("\n").length, 1);
  assert.equal(p.addConfirmed(TEXT_B, "網址"), true);
  assert.equal(p.addPending(TEXT_B, "網址"), false);
});

test("addPending：已標 bad 的相似訊息不進 pending", () => {
  const dir = tmp();
  writeFileSync(join(dir, "confirmed.jsonl"), `${JSON.stringify({ at: "2025-11-01T00:00:00Z", label: "bad", category: "網址", text: TEXT_C })}\n`);
  const p = new ScamPatterns(dir);
  assert.equal(p.addPending(TEXT_C, "網址"), false);
});

test("addPending：pending-review.jsonl 已有 500 筆就不再寫入", () => {
  const dir = tmp();
  const lines = [];
  for (let i = 0; i < 500; i++) lines.push(JSON.stringify({ at: `2025-11-01T00:00:${i}Z`, status: "pending", category: "網址", text: `假資料第${i}筆 xq${i * 7919}` }));
  writeFileSync(join(dir, "pending-review.jsonl"), `${lines.join("\n")}\n`, { mode: 0o600 });
  const p = new ScamPatterns(dir);
  assert.equal(p.addPending(TEXT_A, "網址"), false);
  assert.equal(readFileSync(join(dir, "pending-review.jsonl"), "utf8").split("\n").filter((l) => l.trim()).length, 500);
});

test("listPending：最新在前、受 limit 限制、截斷 120 字、略過壞行", () => {
  const dir = tmp();
  const p = new ScamPatterns(dir);
  p.addPending(TEXT_A, "網址", { score: 1 });
  p.addPending(TEXT_B, "網址", { score: 0 });
  appendFileSync(join(dir, "pending-review.jsonl"), "這不是 JSON\n");
  p.addPending(TEXT_C, "子網域短網址", { score: 1 });
  const list = p.listPending({ limit: 2 });
  assert.equal(list.length, 2);
  assert.equal(list[0].text, TEXT_C);
  assert.equal(list[1].text, TEXT_B);
  assert.equal(list[0].category, "子網域短網址");
  assert.equal(list[1].score, 0);
  assert.equal(p.listPending().length, 3);
  appendFileSync(join(dir, "pending-review.jsonl"), `${JSON.stringify({ at: "x", category: "網址", score: 1, text: "長".repeat(300) })}\n`);
  assert.equal(p.listPending({ limit: 1 })[0].text.length, 120);
  assert.deepEqual(new ScamPatterns(tmp()).listPending(), []);
});

test("formatPending：第一行是筆數", () => {
  const out = formatPending([{ at: "2025-11-15T00:00:00Z", score: 1, category: "網址", text: "假文字" }]);
  const lines = out.split("\n");
  assert.equal(lines[0], "待審自動學習範例：1 筆（data/scam-patterns/pending-review.jsonl）");
  assert.equal(lines[1], "2025-11-15T00:00:00Z\t1\t網址\t假文字");
});

test("CLI：印出筆數與清單、exit 0；目錄或檔案不存在也是 0 筆且不建立", () => {
  const dir = tmp();
  const p = new ScamPatterns(dir);
  p.addPending(TEXT_A, "網址", { score: 1 });
  const result = spawnSync(process.execPath, ["guard/pending-patterns.mjs", "--dir", dir], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /待審自動學習範例：1 筆（data\/scam-patterns\/pending-review\.jsonl）/);
  assert.ok(result.stdout.includes("網址"));
  const json = spawnSync(process.execPath, ["guard/pending-patterns.mjs", "--dir", dir, "--json"], { cwd: root, encoding: "utf8" });
  assert.equal(json.status, 0);
  assert.equal(JSON.parse(json.stdout).length, 1);
  const emptyDir = tmp();
  const empty = spawnSync(process.execPath, ["guard/pending-patterns.mjs", "--dir", emptyDir], { cwd: root, encoding: "utf8" });
  assert.equal(empty.status, 0);
  assert.match(empty.stdout, /待審自動學習範例：0 筆/);
  const missing = join(tmp(), "nope");
  const none = spawnSync(process.execPath, ["guard/pending-patterns.mjs", "--dir", missing], { cwd: root, encoding: "utf8" });
  assert.equal(none.status, 0);
  assert.match(none.stdout, /待審自動學習範例：0 筆/);
  assert.equal(existsSync(missing), false);
});

test("guard.mjs 先用 learnTarget 分流，再呼叫 addConfirmed，並記 pattern-pending", () => {
  const source = readFileSync(join(root, "guard/guard.mjs"), "utf8");
  assert.match(source, /import \{[^}]*learnTarget[^}]*\} from "\.\/scam-patterns\.mjs"/);
  const target = source.indexOf("learnTarget({ score, names })");
  const confirmed = source.indexOf("patterns.addConfirmed(");
  assert.ok(target > 0 && confirmed > target);
  assert.ok(source.includes("patterns.addPending("));
  assert.ok(source.includes('action: "pattern-pending"'));
});

test("addConfirmed 行為不變：真的詐騙話術 + 網址類別仍直接收進 confirmed", () => {
  const dir = tmp();
  const p = new ScamPatterns(dir);
  assert.equal(p.addConfirmed("分享朋友的遊戲，先儲值 500 送點數，再加 LINE 進新群領獎金，名額有限 ［連結：game.example.dev］", "網址"), true);
  assert.equal(existsSync(join(dir, "confirmed.jsonl")), true);
  assert.equal(existsSync(join(dir, "pending-review.jsonl")), false);
});
