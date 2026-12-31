// 自動學習待審清單（唯讀）：列出 data/scam-patterns/pending-review.jsonl 裡等人工覆核的範例，給每日自我檢查用。
// 用法：node guard/pending-patterns.mjs [--dir <path>] [--limit N] [--json]
// 只讀檔、不改任何檔案、不建立目錄；檔案不存在也以 0 筆結束（exit 0）。文字在寫入時已去識別化，這裡不再多印其他欄位。
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readPendingEntries } from "./scam-patterns.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIR = resolve(here, "..", "data/scam-patterns");
const DEFAULT_LIMIT = 50;

/** 把待審項目排成輸出文字：第一行是總筆數，之後每筆一行（at、score、category、text ≤120 字）。 */
export function formatPending(entries, total = entries.length) {
  const lines = [`待審自動學習範例：${total} 筆（data/scam-patterns/pending-review.jsonl）`];
  for (const entry of entries) {
    const text = String(entry.text ?? "").replace(/\s+/g, " ").slice(0, 120);
    lines.push([entry.at ?? "", entry.score ?? "", entry.category ?? "", text].join("\t"));
  }
  return lines.join("\n");
}

export function parseArgs(argv) {
  const options = { dir: DEFAULT_DIR, limit: DEFAULT_LIMIT, json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir" && argv[i + 1]) options.dir = resolve(argv[++i]);
    else if (argv[i] === "--limit" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n > 0) options.limit = n;
    } else if (argv[i] === "--json") options.json = true;
  }
  return options;
}

export function main(argv = process.argv.slice(2)) {
  const { dir, limit, json } = parseArgs(argv);
  const all = readPendingEntries(dir, { limit: Infinity });
  const shown = all.slice(0, limit);
  console.log(json ? JSON.stringify(shown, null, 2) : formatPending(shown, all.length));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
