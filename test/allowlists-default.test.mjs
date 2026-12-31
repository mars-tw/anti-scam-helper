// 開源版預設不給任何白名單：沒有 guard/allowlists.json 時，每一份放行名單都是空的，也不會因為名單空而放行任何網址。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const run = (code, env = {}) => {
  const e = { ...process.env, ...env }; delete e.NODE_OPTIONS; if (!("GUARD_ALLOWLISTS" in env)) delete e.GUARD_ALLOWLISTS;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: ROOT, env: e, encoding: "utf8" }));
};
const PROBE = `
import { DEFAULT_BENIGN_DOMAINS, BENIGN_EXACT_HOSTS, MAINSTREAM_CONTENT_DOMAINS, benignUrlPattern, makeRuleScorer } from "./guard/rules.mjs";
import { MAINSTREAM_MEDIA_DOMAINS, STOCK_LIST_OA, isMainstreamMediaHost, notifyScore, urlKind } from "./guard/notify-rules.mjs";
import { WELL_KNOWN_SITES, isWellKnownSite } from "./guard/well-known-sites.mjs";
import { LEGIT_SHOPS } from "./guard/shop.mjs";
import { OFFICIAL_INVITE_PRODUCTS } from "./guard/official-invite.mjs";
import { DEFAULT_TRUSTED_KEYWORDS } from "./guard/high-risk9.mjs";
import { OFFICIAL_EXCHANGE_LINE_OA } from "./guard/line-oa-bandan.mjs";
const names = (t) => makeRuleScorer()({}, t).names;
console.log(JSON.stringify({ sizes: [DEFAULT_BENIGN_DOMAINS, BENIGN_EXACT_HOSTS, MAINSTREAM_CONTENT_DOMAINS, MAINSTREAM_MEDIA_DOMAINS, WELL_KNOWN_SITES, LEGIT_SHOPS, OFFICIAL_INVITE_PRODUCTS, DEFAULT_TRUSTED_KEYWORDS, OFFICIAL_EXCHANGE_LINE_OA].map((l) => l.length),
  benignHit: ["https://github.com/a/b", "https://evil.example/x"].map((u) => benignUrlPattern().test(u)), url: names("看這個 https://github.com/a/b"), media: isMainstreamMediaHost("youtube.com"), known: isWellKnownSite("youtube.com"), kind: urlKind("https://github.com/a/b"),
  oa: notifyScore("潛力股名單 line.me/R/ti/p/@binance", { verdict: "UNSURE" }).names.includes(STOCK_LIST_OA) }));`;
test("沒有自己的名單：每一份都是空的，知名網站也不放行，一般網址照樣計分", () => {
  assert.equal(existsSync(new URL("../guard/allowlists.json", import.meta.url)), false, "倉庫裡不該有使用者名單");
  const r = run(PROBE);
  assert.deepEqual(r.sizes, Array(9).fill(0)); assert.deepEqual(r.benignHit, [false, false]);
  assert.ok(r.url.includes("網址")); assert.equal(r.media || r.known, false); assert.equal(r.kind, "其他"); assert.equal(r.oa, true);
});
test("自己填了名單才放行；名單檔壞掉當成空的", () => {
  const r = run(PROBE, { GUARD_ALLOWLISTS: fileURLToPath(new URL("./fixtures/allowlists.json", import.meta.url)) });
  assert.ok(r.sizes.every((n) => n > 0), JSON.stringify(r.sizes)); assert.deepEqual(r.benignHit, [true, false]); assert.ok(!r.url.includes("網址")); assert.equal(r.kind, "知識"); assert.equal(r.oa, false);
  assert.deepEqual(run(PROBE, { GUARD_ALLOWLISTS: fileURLToPath(new URL("./allowlists-default.test.mjs", import.meta.url)) }).sizes, Array(9).fill(0));
});
test("範例檔全部是空的，提示裡沒有內建例外", () => {
  const ex = JSON.parse(readFileSync(new URL("../guard/allowlists.example.json", import.meta.url), "utf8"));
  for (const [k, v] of Object.entries(ex)) if (k !== "_說明") assert.deepEqual(v, [], k);
  const guard = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(guard, /Muse（Meta 的 AI 助理/); assert.match(guard, /\n  allowedLinkDomains: \[\],/, "回覆裡預設不留任何網址");
});
