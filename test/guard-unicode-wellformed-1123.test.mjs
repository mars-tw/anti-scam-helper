// 11/23 自動反思提案 2（Grok Bot 准離線寫，未部署）：送模型前把文字整理成合法 Unicode。
// 截斷不切半個代理對／emoji 組合；移除落單代理字元；送出的 JSON 本文不含落單的 \uD8xx 跳脫。全部假資料，不連外網。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wellFormedText, truncateText } from "../guard/unicode-safe.mjs";
import { complete, resetLlmCooldown } from "../guard/llm.mjs";
import { chatComplete } from "../guard/ai-summary.mjs";

const HI = "\uD83D"; // 落單高位代理（😀 的前半）
const LO = "\uDE00"; // 落單低位代理（😀 的後半）
const wf = (s) => s.isWellFormed();
const LONE_ESCAPE = /\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])|(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i;

test("wellFormedText：移除落單高位／低位代理，合法字元（含 emoji、中文、全形）一字不動", () => {
  assert.equal(wellFormedText(`ab${HI}`), "ab");
  assert.equal(wellFormedText(`${LO}ab`), "ab");
  assert.equal(wellFormedText(`a${HI}b${LO}c`), "abc");
  assert.equal(wellFormedText(`${LO}${HI}`), "", "順序顛倒的一對也是兩個落單");
  const ok = "詐騙提醒😀👨‍👩‍👧🇹🇼1️⃣👍🏽ＡＢＣ　全形";
  assert.equal(wellFormedText(ok), ok);
  assert.ok(wf(wellFormedText(`x${HI}${HI}😀${LO}${LO}y`)));
  assert.equal(wellFormedText(`x${HI}${HI}😀${LO}${LO}y`), "x😀y");
});

test("wellFormedText：非字串原樣回傳，空字串不變", () => {
  assert.equal(wellFormedText(undefined), undefined);
  assert.equal(wellFormedText(null), null);
  assert.equal(wellFormedText(42), 42);
  assert.equal(wellFormedText(""), "");
});

test("truncateText：上限和 slice 一樣，但不切半個代理對", () => {
  const s = "ab😀cd"; // 😀 佔 2 個 code unit（index 2、3）
  assert.equal(s.slice(0, 3).isWellFormed(), false, "舊寫法會留下半個 emoji");
  assert.equal(truncateText(s, 3), "ab");
  assert.equal(truncateText(s, 4), "ab😀");
  assert.equal(truncateText(s, 100), s);
  assert.equal(truncateText(s, 0), "");
  for (let n = 0; n <= s.length; n++) {
    const t = truncateText(s, n);
    assert.ok(wf(t), `n=${n}`);
    assert.ok(t.length <= n, `n=${n}`);
    assert.ok(s.startsWith(t), `n=${n}`);
  }
});

test("truncateText：不切開 emoji 組合（ZWJ 家庭、國旗、膚色、keycap、VS16）", () => {
  const combos = ["👨‍👩‍👧", "🇹🇼", "👍🏽", "1️⃣", "❤️"];
  for (const e of combos) {
    const s = `前${e}後`;
    for (let n = 0; n <= s.length; n++) {
      const t = truncateText(s, n);
      assert.ok(wf(t), `${e} n=${n}`);
      assert.ok(t.length <= n, `${e} n=${n}`);
      assert.ok(t === "" || t === "前" || t === `前${e}` || t === s, `${e} n=${n} → ${JSON.stringify(t)}`);
    }
  }
});

test("truncateText：輸入本身有落單代理時先清掉；中文與全形照字數截", () => {
  assert.equal(truncateText(`${HI}詐騙${LO}群組`, 3), "詐騙群");
  assert.equal(truncateText("１２３４５", 3), "１２３");
  assert.equal(truncateText(undefined, 5), "");
});

test("1500 字截斷（判斷／覆核用的長度）結果一定合法、不超過 1500", () => {
  const s = `${"x".repeat(1499)}😀尾巴`;
  assert.equal(s.slice(0, 1500).isWellFormed(), false);
  const t = truncateText(s, 1500);
  assert.equal(t.length, 1499);
  assert.ok(wf(t));
  assert.equal(JSON.parse(JSON.stringify({ t })).t, t);
});

test("guard.mjs 判斷與覆核的 1500 字截斷改用 truncateText（不再直接 slice）", () => {
  const src = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
  assert.ok(src.includes('import { truncateText } from "./unicode-safe.mjs";'));
  assert.ok(src.includes("訊息：「${truncateText(modelText, 1500)}」"));
  assert.ok(src.includes("訊息：「${truncateText(scamModelText(text), 1500)}」"));
  assert.equal(/modelText\.slice\(0, 1500\)|scamModelText\(text\)\.slice\(0, 1500\)/.test(src), false);
});

async function captureBody(run) {
  const orig = globalThis.fetch; const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(String(init?.body ?? ""));
    if (String(url).includes("/messages")) return new Response(JSON.stringify({ content: [{ type: "text", text: "OK" }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 });
    if (String(url).includes("/responses")) return new Response(JSON.stringify({ output_text: "OK" }), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 });
  };
  try { return { out: await run(), bodies }; } finally { globalThis.fetch = orig; }
}

test("complete()：anthropic／openai／responses 送出的 JSON 本文沒有落單代理跳脫，對方能解析", async () => {
  resetLlmCooldown?.();
  process.env.TEST_WF_KEY = "k";
  const sys = `系統${HI}`;
  const user = `訊息：「${"x".repeat(5)}${HI}」${LO}尾😀`;
  for (const node of [
    { backend: "anthropic", model: "fake-claude", apiKeyEnv: "TEST_WF_KEY", workspaceIdEnv: "TEST_WF_NOWS", timeoutMs: 5000 },
    { backend: "openai", baseUrl: "http://127.0.0.1:1/v1", model: "fake-oa", apiKeyEnv: "TEST_WF_KEY", timeoutMs: 5000 },
    { backend: "responses", baseUrl: "http://127.0.0.1:1/v1", model: "fake-resp", apiKeyEnv: "TEST_WF_KEY", timeoutMs: 5000 },
  ]) {
    const { out, bodies } = await captureBody(() => complete(node, sys, user, 20));
    assert.equal(out, "OK", node.backend);
    assert.equal(bodies.length, 1, node.backend);
    assert.equal(LONE_ESCAPE.test(bodies[0]), false, `${node.backend}: ${bodies[0].slice(0, 120)}`);
    const parsed = JSON.parse(bodies[0]);
    const flat = JSON.stringify(parsed);
    assert.ok(flat.includes("尾😀"), node.backend);
    assert.ok(wf(flat), node.backend);
  }
});

test("對照：沒整理時 JSON.stringify 會留下落單的 \\uD83D 跳脫（就是對方拒收的那種）", () => {
  assert.ok(LONE_ESCAPE.test(JSON.stringify({ u: `x${HI}` })));
  assert.equal(LONE_ESCAPE.test(JSON.stringify({ u: wellFormedText(`x${HI}`) })), false);
  assert.equal(LONE_ESCAPE.test(JSON.stringify({ u: "x😀" })), false, "完整 emoji 不會被誤判");
});

test("ai 整理 chatComplete（anthropic）也先整理再送", async () => {
  process.env.TEST_WF_KEY = "k";
  let body;
  const fetchImpl = async (_url, init) => { body = String(init.body); return new Response(JSON.stringify({ content: [{ type: "text", text: "整理" }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 }); };
  const r = await chatComplete({ backend: "anthropic", model: "fake-claude", apiKeyEnv: "TEST_WF_KEY", workspaceIdEnv: "TEST_WF_NOWS" }, `s${HI}`, `聊天${LO}紀錄👍🏽`, 50, { fetchImpl });
  assert.equal(r.text, "整理");
  assert.equal(LONE_ESCAPE.test(body), false, body.slice(0, 160));
  assert.ok(JSON.parse(body).messages[0].content.endsWith("紀錄👍🏽"));
  assert.equal(JSON.parse(body).system, "s");
});
