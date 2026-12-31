import test from "node:test";
import assert from "node:assert/strict";
import { complete, onModelError, resetLlmCooldown, setLlmCooldownNow } from "../guard/llm.mjs";
import { cloudComplete, cloudLlmChain } from "../guard/ai-summary.mjs";
import {
  isPreferredQuotaNode,
  isQuotaExhausted,
  nodeCooldownState,
  orderPreferredFirst,
  reorderChainPreferredFirst,
} from "../guard/llm-cooldown.mjs";

test.beforeEach(() => {
  resetLlmCooldown();
  onModelError(() => {});
});
test.afterEach(() => {
  resetLlmCooldown();
  onModelError(() => {});
  setLlmCooldownNow(() => Date.now());
  for (const k of Object.keys(process.env).filter((k) => k.startsWith("TEST_KR_"))) delete process.env[k];
});

function anth(env, extra = {}) {
  process.env[env] = `test-${env}`;
  process.env[`${env}_WS`] = `ws-${env}`;
  return { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: env, workspaceIdEnv: `${env}_WS`, timeoutMs: 5000, cooldownFailures: 3, cooldownMs: 10 * 60 * 1000, ...extra };
}
function xaiGrok(extra = {}) {
  process.env.TEST_KR_XAI = "test-xai";
  return { backend: "openai", baseUrl: "https://api.x.ai/v1", model: "grok-4.7-build-fast", apiKeyEnv: "TEST_KR_XAI", timeoutMs: 5000, ...extra };
}
function metaNode(extra = {}) {
  process.env.TEST_KR_META = "test-meta";
  return { backend: "responses", baseUrl: "https://api.meta.ai/v1", model: "muse-spark-1.3-contributor", apiKeyEnv: "TEST_KR_META", timeoutMs: 5000, ...extra };
}
function officialOpenAi(env, extra = {}) {
  process.env[env] = `test-${env}`;
  return { backend: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini", apiKeyEnv: env, timeoutMs: 5000, cooldownFailures: 3, cooldownMs: 10 * 60 * 1000, ...extra };
}

function okAnth(text) {
  return new Response(JSON.stringify({ content: [{ type: "text", text }] }), { status: 200 });
}
function httpAnth(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function okOpenAi(text) {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
}

async function withFetch(impl, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = orig; }
}

function consoleErrors(fn) {
  const lines = [];
  const orig = console.error;
  console.error = (...args) => { lines.push(args.map(String).join(" ")); };
  return Promise.resolve().then(fn).finally(() => { console.error = orig; }).then((result) => ({ result, lines }));
}

function liveChain() {
  // 主機現行順序：B → C → Grok → Meta → A（A 被寫在 Grok 後面）
  const A = anth("TEST_KR_A");
  const meta = metaNode({ fallback: A });
  const grok = xaiGrok({ fallback: meta });
  const C = anth("TEST_KR_C", { fallback: grok });
  const B = anth("TEST_KR_B", { fallback: C });
  return { B, C, A, grok, meta };
}

test("isPreferredQuotaNode：Claude 與官方 OpenAI 為真，Grok／xAI／Meta／地端為假", () => {
  assert.equal(isPreferredQuotaNode({ backend: "anthropic", model: "claude-haiku-5-5" }), true);
  assert.equal(isPreferredQuotaNode({ backend: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" }), true);
  assert.equal(isPreferredQuotaNode({ backend: "openai", model: "gpt-4.1-mini" }), true); // 預設 api.openai.com
  assert.equal(isPreferredQuotaNode({ backend: "responses", baseUrl: "https://api.openai.com/v1", model: "gpt" }), true);
  assert.equal(isPreferredQuotaNode({ backend: "grok-cli", model: "grok-4.7-build-fast" }), false);
  assert.equal(isPreferredQuotaNode({ backend: "openai", baseUrl: "https://api.x.ai/v1", model: "grok-4.7-build-fast" }), false);
  assert.equal(isPreferredQuotaNode({ backend: "responses", baseUrl: "https://api.meta.ai/v1", model: "muse-spark-1.3-contributor" }), false);
  assert.equal(isPreferredQuotaNode({ backend: "openai", baseUrl: "http://127.0.0.1:8080/v1", model: "qwen" }), false);
});

test("orderPreferredFirst 把寫在 Grok 後面的 Claude 金鑰提前，且不改原陣列", () => {
  const nodes = [
    { backend: "anthropic", apiKeyEnv: "TEST_KR_B" },
    { backend: "anthropic", apiKeyEnv: "TEST_KR_C" },
    { backend: "grok-cli", model: "grok-4.7-build-fast" },
    { backend: "responses", baseUrl: "https://api.meta.ai/v1", apiKeyEnv: "TEST_KR_META" },
    { backend: "anthropic", apiKeyEnv: "TEST_KR_A" },
  ];
  const snapshot = nodes.map((n) => n.apiKeyEnv ?? n.model);
  const ordered = orderPreferredFirst(nodes).map((n) => n.apiKeyEnv ?? n.model);
  assert.deepEqual(ordered, ["TEST_KR_B", "TEST_KR_C", "TEST_KR_A", "grok-4.7-build-fast", "TEST_KR_META"]);
  assert.deepEqual(nodes.map((n) => n.apiKeyEnv ?? n.model), snapshot);
});

test("reorderChainPreferredFirst 不改原始 fallback 指標", () => {
  const { B, C, A, grok, meta } = liveChain();
  const reordered = reorderChainPreferredFirst(B);
  assert.equal(reordered.apiKeyEnv, "TEST_KR_B");
  assert.equal(reordered.fallback.apiKeyEnv, "TEST_KR_C");
  assert.equal(reordered.fallback.fallback.apiKeyEnv, "TEST_KR_A");
  assert.equal(reordered.fallback.fallback.fallback.model, "grok-4.7-build-fast");
  assert.equal(reordered.fallback.fallback.fallback.fallback.model, "muse-spark-1.3-contributor");
  // 原始設定仍是 B→C→Grok→Meta→A
  assert.equal(B.fallback, C);
  assert.equal(C.fallback, grok);
  assert.equal(grok.fallback, meta);
  assert.equal(meta.fallback, A);
  assert.equal(A.fallback, undefined);
});

test("isQuotaExhausted 只認餘額／配額用盡，不認 401 或一般 400／500", () => {
  assert.equal(isQuotaExhausted(new Error("HTTP 400 [invalid_request_error: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.]")), true);
  assert.equal(isQuotaExhausted(new Error("HTTP 400 [invalid_request_error: credit balance too low]")), true);
  assert.equal(isQuotaExhausted(new Error("HTTP 429 [insufficient_quota: You exceeded your current quota]")), true);
  assert.equal(isQuotaExhausted(new Error("HTTP 401 [authentication_error: invalid x-api-key]")), false);
  assert.equal(isQuotaExhausted(new Error("HTTP 400 [invalid_request_error: messages: text content cannot be empty]")), false);
  assert.equal(isQuotaExhausted(new Error("HTTP 500 [api_error: overloaded]")), false);
  assert.equal(isQuotaExhausted(new Error("EMPTY")), false);
});

test("B、C 餘額不足時會先試寫在 Grok 後的 A，且不打 Grok／Meta", async () => {
  const { B } = liveChain();
  const hit = [];
  const used = {};
  const events = [];
  onModelError((e) => events.push(e));
  const { lines } = await consoleErrors(() => withFetch(async (url, opts) => {
    const u = String(url);
    const key = opts?.headers?.["x-api-key"] ?? opts?.headers?.Authorization ?? "";
    hit.push({ u, key: String(key) });
    if (u.includes("anthropic")) {
      if (key === "test-TEST_KR_A") return okAnth("ok-from-A");
      return httpAnth(400, { error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } });
    }
    throw new Error(`unexpected fetch ${u}`);
  }, () => complete(B, "s", "u", 10, undefined, used)));
  assert.equal(used.model, "claude-haiku-5-5");
  assert.deepEqual(hit.map((h) => h.key), ["test-TEST_KR_B", "test-TEST_KR_C", "test-TEST_KR_A"]);
  assert.equal(hit.length, 3);
  assert.ok(events.every((e) => e.apiKeyEnv === "TEST_KR_B" || e.apiKeyEnv === "TEST_KR_C"));
  assert.ok(lines.some((l) => l.includes("TEST_KR_B") && l.includes("HTTP 400")));
  assert.ok(lines.some((l) => l.includes("TEST_KR_C") && l.includes("HTTP 400")));
  assert.ok(lines.every((l) => !l.includes("test-TEST_KR_")));
});

test("餘額不足第一次就冷卻，第二次不再打已用盡的金鑰", async () => {
  const { B, C } = liveChain();
  let anth = 0;
  const keys = [];
  await consoleErrors(() => withFetch(async (url, opts) => {
    const u = String(url);
    const key = String(opts?.headers?.["x-api-key"] ?? "");
    if (u.includes("anthropic")) {
      anth++;
      keys.push(key);
      if (key === "test-TEST_KR_A") return okAnth("ok-from-A");
      return httpAnth(400, { error: { type: "invalid_request_error", message: "credit balance too low" } });
    }
    throw new Error(`unexpected fetch ${u}`);
  }, async () => {
    assert.equal(await complete(B, "s", "u", 10), "ok-from-A");
    assert.ok(nodeCooldownState(B).until > Date.now());
    assert.ok(nodeCooldownState(C).until > Date.now());
    assert.equal(await complete(B, "s", "u", 10), "ok-from-A");
  }));
  assert.equal(anth, 4); // 第一次 B+C+A，第二次只打 A
  assert.deepEqual(keys, ["test-TEST_KR_B", "test-TEST_KR_C", "test-TEST_KR_A", "test-TEST_KR_A"]);
});

test("官方 OpenAI 即使寫在 Grok 後面也會先試", async () => {
  const oai = officialOpenAi("TEST_KR_OAI");
  const grok = xaiGrok({ fallback: oai });
  const hit = [];
  const used = {};
  await consoleErrors(() => withFetch(async (url) => {
    const u = String(url);
    hit.push(u);
    if (u.includes("api.openai.com")) return okOpenAi("from-openai");
    if (u.includes("api.x.ai")) throw new Error("should not call xAI first");
    throw new Error(`unexpected fetch ${u}`);
  }, () => complete(grok, "s", "u", 10, undefined, used)));
  assert.equal(used.model, "gpt-4.1-mini");
  assert.equal(hit.length, 1);
  assert.ok(hit[0].includes("api.openai.com"));
});

test("cloudLlmChain 也把寫在後面的 Claude 提前", () => {
  const chain = cloudLlmChain({
    backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_KR_B",
    fallback: {
      backend: "grok-cli", model: "grok-4.7-build-fast",
      fallback: { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_KR_A" },
    },
  });
  assert.deepEqual(chain.map((n) => n.apiKeyEnv ?? n.model), ["TEST_KR_B", "TEST_KR_A", "grok-4.7-build-fast"]);
});

test("cloudComplete 設定 Grok 在 Claude 前，B 餘額不足仍先試 A、不打 Grok", async () => {
  const used = [];
  const B = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_KR_B" };
  const G = { backend: "grok-cli", model: "grok-4.7-build-fast" };
  const A = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_KR_A" };
  const one = async (n) => {
    used.push(n.apiKeyEnv || n.model);
    if (n.apiKeyEnv === "TEST_KR_B") throw new Error("HTTP 400 [invalid_request_error: credit balance is too low]");
    if (n.backend === "grok-cli") throw new Error("should not call grok");
    return { text: "from-A" };
  };
  const out = await cloudComplete([B, G, A], "s", "u", 1, { completeOne: one });
  assert.equal(out.text, "from-A");
  assert.deepEqual(used, ["TEST_KR_B", "TEST_KR_A"]);
  used.length = 0;
  const out2 = await cloudComplete([B, G, A], "s", "u", 1, { completeOne: one });
  assert.equal(out2.text, "from-A");
  assert.deepEqual(used, ["TEST_KR_A"]); // B 已冷卻
});

// ── Grok Bot 15:34／18:27：llm 鏈加 OpenAI（OPENAI_API_KEY_2／_1／_3，gpt-6.1-terra）；順序 B → C → OpenAI 2／1／3 → Claude A → Grok → Meta ──
test("isQuotaExhausted 也認 OpenAI 的 no credits remaining（429）", () => {
  assert.equal(isQuotaExhausted(new Error("HTTP 429 [insufficient_quota: You have no credits remaining. Add credits to continue.]")), true);
  assert.equal(isQuotaExhausted(new Error("HTTP 429: You have no credits remaining. Add credits to keep using the API")), true);
  assert.equal(isQuotaExhausted(new Error("HTTP 429 [rate_limit_exceeded: Rate limit reached for requests]")), false);
});

function openAiChain() {
  // 新 config 順序（Grok Bot 18:27 改回）：B → C → O2 → O1 → O3 → A → Grok → Meta
  const meta = metaNode();
  const grok = xaiGrok({ fallback: meta });
  const A = anth("TEST_KR_A", { fallback: grok });
  const O3 = officialOpenAi("TEST_KR_OPENAI_3", { model: "gpt-6.1-terra", fallback: A });
  const O1 = officialOpenAi("TEST_KR_OPENAI_1", { model: "gpt-6.1-terra", fallback: O3 });
  const O2 = officialOpenAi("TEST_KR_OPENAI_2", { model: "gpt-6.1-terra", fallback: O1 });
  const C = anth("TEST_KR_C", { fallback: O2 });
  const B = anth("TEST_KR_B", { fallback: C });
  return { B };
}
const CREDIT = { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } };
const NO_CREDIT = { error: { message: "You have no credits remaining. Add credits to continue.", type: "insufficient_quota" } };

test("Claude 都沒額度 → 先 OpenAI（照設定順序），OpenAI 第一把就答時不打 A、Grok、Meta", async () => {
  const { B } = openAiChain();
  const hit = []; const used = {};
  await consoleErrors(() => withFetch(async (url, init) => {
    const u = String(url); const auth = String(init?.headers?.Authorization ?? init?.headers?.["x-api-key"] ?? "");
    hit.push(u.includes("anthropic") ? `anth:${init.headers["x-api-key"]}` : u.includes("openai") ? `oai:${auth.replace("Bearer ", "")}` : u);
    if (u.includes("anthropic")) return httpAnth(400, CREDIT);
    if (u.includes("api.openai.com")) return okOpenAi("from-openai");
    throw new Error(`unexpected ${u}`);
  }, () => complete(B, "s", "u", 10, undefined, used)));
  assert.deepEqual(hit, ["anth:test-TEST_KR_B", "anth:test-TEST_KR_C", "oai:test-TEST_KR_OPENAI_2"]);
  assert.equal(used.model, "gpt-6.1-terra");
});

test("OpenAI 前兩把沒額度 → 第三把；再沒有才輪到 Claude A，最後才 Grok", async () => {
  const { B } = openAiChain();
  const hit = [];
  await consoleErrors(() => withFetch(async (url, init) => {
    const u = String(url);
    if (u.includes("anthropic")) { hit.push(`anth:${init.headers["x-api-key"]}`); return httpAnth(400, CREDIT); }
    if (u.includes("api.openai.com")) { const k = String(init.headers.Authorization).replace("Bearer ", ""); hit.push(`oai:${k}`); return httpAnth(429, NO_CREDIT); }
    if (u.includes("api.x.ai")) { hit.push("grok"); return okOpenAi("from-grok"); }
    throw new Error(`unexpected ${u}`);
  }, () => complete(B, "s", "u", 10)));
  assert.deepEqual(hit, ["anth:test-TEST_KR_B", "anth:test-TEST_KR_C", "oai:test-TEST_KR_OPENAI_2", "oai:test-TEST_KR_OPENAI_1", "oai:test-TEST_KR_OPENAI_3", "anth:test-TEST_KR_A", "grok"]);
  // 沒額度的 OpenAI 金鑰第一次就冷卻：再問一次不再打 OpenAI
  hit.length = 0;
  await consoleErrors(() => withFetch(async (url, init) => {
    const u = String(url);
    if (u.includes("api.openai.com")) { hit.push("oai"); return httpAnth(429, NO_CREDIT); }
    if (u.includes("api.x.ai")) { hit.push("grok"); return okOpenAi("from-grok"); }
    if (u.includes("anthropic")) { hit.push("anth"); return httpAnth(400, CREDIT); }
    throw new Error(`unexpected ${u}`);
  }, () => complete(B, "s", "u", 10)));
  assert.ok(!hit.includes("oai"), JSON.stringify(hit));
});

test("OpenAI 變數沒設 → 直接跳過，不送請求", async () => {
  const { B } = openAiChain();
  for (const k of ["TEST_KR_OPENAI_1", "TEST_KR_OPENAI_2", "TEST_KR_OPENAI_3"]) delete process.env[k];
  const hit = [];
  await consoleErrors(() => withFetch(async (url) => {
    const u = String(url); hit.push(u.includes("openai") ? "oai" : u.includes("anthropic") ? "anth" : "grok");
    if (u.includes("anthropic")) return httpAnth(400, CREDIT);
    if (u.includes("api.x.ai")) return okOpenAi("from-grok");
    throw new Error(`unexpected ${u}`);
  }, () => complete(B, "s", "u", 10)));
  assert.ok(!hit.includes("oai"));
  assert.equal(hit.at(-1), "grok");
});
