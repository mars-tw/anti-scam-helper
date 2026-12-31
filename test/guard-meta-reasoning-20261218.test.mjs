// 12/18（維護者「順便查一下 Meta 為什麼會回空白答案」）：Meta 的 muse 模型是推理模型，預設推理檔位高
// （wonder＝max、spark-1.3＝high），推理字數吃掉 max_output_tokens → 回應只剩 reasoning、沒有答案（status: incomplete）。
// 節點設 effort 就送 reasoning.effort；空回答記下原因；錯誤分類不再把環境變數名稱當錯誤碼。全部假資料，不連外網。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { responsesBody, responsesText } from "../guard/responses-api.mjs";
import { complete, onModelError, resetLlmCooldown } from "../guard/llm.mjs";
import { chatComplete } from "../guard/ai-summary.mjs";
import { errorCode } from "../guard/policy.mjs";

// 主機 12/18 實測的回應形狀（max_output_tokens 壓到 1000 時 wonder／spark-1.3 都這樣）。
const INCOMPLETE = { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [{ type: "reasoning", summary: [], content: [] }], usage: { input_tokens: 1122, output_tokens: 1000, output_tokens_details: { reasoning_tokens: 1000 } } };
const COMPLETED = { status: "completed", incomplete_details: null, output: [{ type: "reasoning", summary: [], content: [] }, { type: "message", content: [{ type: "output_text", text: "SCAM\n假投資引流" }] }] };

test("responsesBody：節點設 effort 才送 reasoning.effort；節點 maxTokens 優先於呼叫端", () => {
  const content = [{ type: "input_text", text: "u" }];
  const plain = responsesBody({ model: "muse-x", maxTokens: 2000 }, "s", content, 60);
  assert.equal("reasoning" in plain, false, "沒設 effort 照模型預設");
  assert.equal(plain.max_output_tokens, 2000);
  assert.deepEqual(plain.input, [{ role: "user", content }]);
  assert.equal(plain.instructions, "s");
  assert.equal(plain.stream, false);
  assert.deepEqual(responsesBody({ model: "muse-x", maxTokens: 2000, effort: "low" }, "s", content, 60).reasoning, { effort: "low" });
  assert.equal(responsesBody({ model: "m" }, "s", content, 60).max_output_tokens, 60);
  assert.equal("max_output_tokens" in responsesBody({ model: "m" }, "s", content, undefined), false);
});

test("responsesText：推理用完字數上限＝沒有答案，原因 incomplete:max_output_tokens；其他沒答案的情況也分得出來", () => {
  assert.deepEqual(responsesText(INCOMPLETE), { text: undefined, emptyReason: "incomplete:max_output_tokens" });
  assert.deepEqual(responsesText(COMPLETED), { text: "SCAM\n假投資引流", emptyReason: undefined });
  assert.equal(responsesText({ output_text: "OK" }).text, "OK");
  assert.equal(responsesText({ output_text: "  ", output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }] }).text, "OK");
  assert.equal(responsesText({ status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [] }).emptyReason, "incomplete:content_filter");
  assert.equal(responsesText({ status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] }).emptyReason, "refusal");
  assert.equal(responsesText({ status: "failed", output: [] }).emptyReason, "status:failed");
  assert.equal(responsesText({ status: "completed", output: [] }).emptyReason, "no-text");
  assert.equal(responsesText(undefined).emptyReason, "no-text");
});

async function withFetch(handler, run) {
  const orig = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    bodies.push(body);
    return new Response(JSON.stringify(handler(body)), { status: 200 });
  };
  try { return { out: await run(), bodies }; } finally { globalThis.fetch = orig; }
}

test("complete()：Meta 推理用完上限回空白 → 換下一個模型；錯誤紀錄寫出原因，分類是 MODEL_EMPTY；設了 effort 的節點送 reasoning.effort", async () => {
  resetLlmCooldown?.();
  process.env.TEST_META_KEY = "k";
  const errors = [];
  onModelError((e) => errors.push(e));
  try {
    const node = (model, extra = {}) => ({ backend: "responses", baseUrl: "http://127.0.0.1:1/v1", model, apiKeyEnv: "TEST_META_KEY", maxTokens: 2000, timeoutMs: 5000, ...extra });
    const chain = node("muse-a", { fallback: node("muse-b", { effort: "low" }) });
    const used = {};
    const { out, bodies } = await withFetch((body) => (body.model === "muse-a" ? INCOMPLETE : COMPLETED), () => complete(chain, "sys", "訊息：「x」", 60, undefined, used));
    assert.equal(out, "SCAM\n假投資引流");
    assert.equal(used.model, "muse-b");
    assert.deepEqual(bodies.map((b) => b.model), ["muse-a", "muse-b"]);
    assert.equal("reasoning" in bodies[0], false);
    assert.deepEqual(bodies[1].reasoning, { effort: "low" });
    assert.equal(bodies[1].max_output_tokens, 2000);
    const empty = errors.find((e) => e.model === "muse-a");
    assert.equal(empty.error, "empty-or-unusable-answer（incomplete:max_output_tokens）");
    assert.equal(errors.some((e) => e.model === "muse-b"), false);
    // 和 guard.mjs onModelError → recordError 的寫法一樣：「模型 / 環境變數名稱：錯誤」。
    assert.equal(errorCode("model", `${empty.model} / ${empty.apiKeyEnv}：${empty.error}`), "MODEL_EMPTY");
  } finally {
    onModelError(() => {});
  }
});

test("守衛記模型錯誤的格式沒變（errorCode 只看冒號後面就是依這個格式）", () => {
  const src = readFileSync(new URL("../guard/guard.mjs", import.meta.url), "utf8");
  assert.ok(src.includes('onModelError(({ model, error, apiKeyEnv }) => recordError("model", `${model}${apiKeyEnv ? ` / ${apiKeyEnv}` : ""}：${error}`));'));
});

test("/ai整理 chatComplete（responses）：送 effort；推理用完上限時丟 EMPTY 並附原因；有答案照常回", async () => {
  process.env.TEST_META_KEY = "k";
  let body;
  const node = { backend: "responses", baseUrl: "http://127.0.0.1:1/v1", model: "muse-a", apiKeyEnv: "TEST_META_KEY", maxTokens: 8000, effort: "medium" };
  const incomplete = async (_url, init) => { body = JSON.parse(String(init.body)); return new Response(JSON.stringify(INCOMPLETE), { status: 200 }); };
  await assert.rejects(chatComplete(node, "s", "聊天紀錄", 4000, { fetchImpl: incomplete }), { message: "EMPTY（incomplete:max_output_tokens）" });
  assert.deepEqual(body.reasoning, { effort: "medium" });
  assert.equal(body.max_output_tokens, 8000);
  const ok = async () => new Response(JSON.stringify(COMPLETED), { status: 200 });
  assert.equal((await chatComplete(node, "s", "聊天紀錄", 4000, { fetchImpl: ok })).text, "SCAM\n假投資引流");
});

test("errorCode：模型錯誤只看冒號後面，環境變數名稱（MODEL_API_KEY）不再被當成錯誤碼；「HTTP 404」也認得", () => {
  assert.equal(errorCode("model", "muse-wonder-1.0 / MODEL_API_KEY：empty-or-unusable-answer"), "MODEL_EMPTY");
  assert.equal(errorCode("model", "muse-spark-1.3-contributor / MODEL_API_KEY：HTTP 404 [invalid_request_error: The requested model was not found]"), "HTTP_404");
  assert.equal(errorCode("model", "muse-wonder-1.0 / MODEL_API_KEY：逾時（The operation was aborted due to timeout）"), "TIMEOUT");
  assert.equal(errorCode("model", "claude-haiku-5-5 / ANTHROPIC_API_KEY：HTTP 529 [overloaded_error: Overloaded]"), "HTTP_529");
  assert.equal(errorCode("model", "grok-4.7-build-fast：SANDBOX_EXIT_1"), "SANDBOX_EXIT_1");
  assert.equal(errorCode("model", "muse-wonder-1.0 / MODEL_API_KEY：缺少環境變數 MODEL_API_KEY"), "MODEL_API_KEY", "真的缺金鑰時才是它");
  assert.equal(errorCode("history", "HISTORY_FAILED（15 秒後重試）"), "HISTORY_FAILED", "其他種類照舊");
});
