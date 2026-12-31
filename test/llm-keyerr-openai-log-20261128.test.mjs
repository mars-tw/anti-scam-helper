import test from "node:test";
import assert from "node:assert/strict";
import { complete, onModelError, openaiOutputText, resetLlmCooldown, setLlmCooldownNow } from "../guard/llm.mjs";
import {
  flattenChain,
  isKeyAuthError,
  isQuotaExhausted,
  nodeCooldownState,
} from "../guard/llm-cooldown.mjs";

test.beforeEach(() => {
  resetLlmCooldown();
  onModelError(() => {});
});
test.afterEach(() => {
  resetLlmCooldown();
  onModelError(() => {});
  setLlmCooldownNow(() => Date.now());
  for (const k of Object.keys(process.env).filter((k) => k.startsWith("TEST_KE_"))) delete process.env[k];
});

const SECRET = "sk-ant-testSECRETKEYVALUE99";

function official(env, extra = {}) {
  process.env[env] = extra._key ?? `test-${env}`;
  const { _key, ...rest } = extra;
  return {
    backend: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-6.1-terra",
    apiKeyEnv: env,
    timeoutMs: rest.timeoutMs ?? 5000,
    cooldownFailures: 3,
    cooldownMs: rest.cooldownMs ?? 10 * 60 * 1000,
    ...rest,
  };
}

function anth(env, extra = {}) {
  process.env[env] = extra._key ?? `test-${env}`;
  const { _key, ...rest } = extra;
  return { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: env, timeoutMs: 5000, cooldownFailures: 3, cooldownMs: 10 * 60 * 1000, ...rest };
}

function okOpenAi(text) {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
}
function openAiArray(text) {
  return new Response(JSON.stringify({ choices: [{ message: { content: [{ type: "text", text }] } }] }), { status: 200 });
}
function openAiEmpty() {
  return new Response(JSON.stringify({ choices: [{ message: { content: null } }] }), { status: 200 });
}
function httpOpenAi(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function okAnth(text) {
  return new Response(JSON.stringify({ content: [{ type: "text", text }] }), { status: 200 });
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

function noSecret(lines, events = []) {
  const blob = [...lines, ...events.map((e) => JSON.stringify(e))].join("\n");
  assert.equal(blob.includes(SECRET), false);
  assert.equal(blob.includes("test-TEST_KE_"), false);
}

test("isKeyAuthError 認 401／403，不認餘額 400 或一般 500", () => {
  assert.equal(isKeyAuthError(new Error("HTTP 401 [authentication_error: invalid x-api-key]")), true);
  assert.equal(isKeyAuthError(new Error("HTTP 403 [permission_error: request not allowed]")), true);
  assert.equal(isKeyAuthError(new Error("HTTP 400 [invalid_request_error: Your credit balance is too low]")), false);
  assert.equal(isQuotaExhausted(new Error("HTTP 400 [invalid_request_error: Your credit balance is too low]")), true);
  assert.equal(isKeyAuthError(new Error("HTTP 500 [api_error]")), false);
  assert.equal(isKeyAuthError(new Error("逾時")), false);
});

test("對抗：第一次 401 就冷卻，且不從輪替鏈移除金鑰", async () => {
  const fallback = official("TEST_KE_OAI_2", { _key: "ok-fallback" });
  const head = official("TEST_KE_OAI_BAD", { _key: SECRET, fallback, cooldownMs: 60_000 });
  const chainBefore = flattenChain(head).map((n) => n.apiKeyEnv);
  const events = [];
  onModelError((e) => events.push(e));
  const hits = [];
  const { lines } = await consoleErrors(() => withFetch(async (url, opts) => {
    const auth = String(opts?.headers?.Authorization ?? "");
    hits.push(auth);
    if (auth.includes(SECRET)) {
      return httpOpenAi(401, { error: { type: "authentication_error", message: `invalid x-api-key ${SECRET}` } });
    }
    return okOpenAi("from-fallback");
  }, () => complete(head, "s", "u", 10)));
  assert.equal(nodeCooldownState(head).until > Date.now(), true);
  assert.ok(nodeCooldownState(head).failures >= 3);
  assert.deepEqual(flattenChain(head).map((n) => n.apiKeyEnv), chainBefore);
  assert.equal(process.env.TEST_KE_OAI_BAD, SECRET); // 環境變數仍在，沒被刪
  assert.equal(hits.length, 2); // 壞鑰一次＋備援一次
  assert.ok(lines.some((l) => l.includes("TEST_KE_OAI_BAD") && l.includes("冷卻開始")));
  assert.ok(lines.some((l) => l.includes("HTTP 401")));
  noSecret(lines, events);
});

test("對抗：403 也是第一次就冷卻", async () => {
  const fallback = official("TEST_KE_OK", { _key: "ok-fallback" });
  const head = official("TEST_KE_FORBIDDEN", { fallback, cooldownMs: 60_000 });
  await consoleErrors(() => withFetch(async (url, opts) => {
    const auth = String(opts?.headers?.Authorization ?? "");
    if (auth.includes("test-TEST_KE_FORBIDDEN")) {
      return httpOpenAi(403, { error: { type: "permission_error", message: "request not allowed" } });
    }
    return okOpenAi("ok");
  }, () => complete(head, "s", "u", 10)));
  assert.equal(nodeCooldownState(head).until > Date.now(), true);
});

test("對抗：冷卻到期後會再試同一個金鑰（不淘汰）", async () => {
  let now = 1_000_000;
  setLlmCooldownNow(() => now);
  const fallback = official("TEST_KE_OAI_2", { _key: "ok-fallback" });
  const head = official("TEST_KE_OAI_BAD", { _key: SECRET, fallback, cooldownMs: 10_000 });
  const keys = [];
  const { lines } = await consoleErrors(() => withFetch(async (url, opts) => {
    const auth = String(opts?.headers?.Authorization ?? "");
    keys.push(auth);
    if (auth.includes(SECRET)) {
      return httpOpenAi(401, { error: { type: "authentication_error", message: "invalid x-api-key" } });
    }
    return okOpenAi("from-fallback");
  }, async () => {
    assert.equal(await complete(head, "s", "u", 10), "from-fallback");
    const mid = keys.slice();
    assert.equal(await complete(head, "s", "u", 10), "from-fallback");
    assert.equal(keys.length, mid.length + 1); // 冷卻中只打備援
    assert.ok(!keys[keys.length - 1].includes(SECRET));
    // 12/4：金鑰無效（401）冷卻改成至少 6 小時（authCooldownMs，免費額度不補錢、不用每 10 秒／10 分鐘白打）；到期照樣自動再試，不淘汰。
    now += 11_000;
    const before = keys.length;
    assert.equal(await complete(head, "s", "u", 10), "from-fallback");
    assert.ok(!keys.slice(before).some((k) => k.includes(SECRET)), "6 小時內不再打無效金鑰");
    now += 6 * 3600_000;
    assert.equal(await complete(head, "s", "u", 10), "from-fallback");
    assert.ok(keys[keys.length - 2].includes(SECRET) || keys[keys.length - 1].includes(SECRET));
  }));
  assert.equal(flattenChain(head).some((n) => n.apiKeyEnv === "TEST_KE_OAI_BAD"), true);
  noSecret(lines);
});

test("對抗：錯誤日誌（含 API 錯誤本文）不混進金鑰", async () => {
  const fallback = official("TEST_KE_OK", { _key: "ok-fallback" });
  const head = official("TEST_KE_LEAK", { _key: SECRET, fallback });
  const events = [];
  onModelError((e) => events.push(e));
  const { lines } = await consoleErrors(() => withFetch(async (_url, opts) => {
    const auth = String(opts?.headers?.Authorization ?? "");
    if (auth.includes(SECRET)) {
      return httpOpenAi(401, { error: { type: "authentication_error", message: `invalid x-api-key: ${SECRET}` } });
    }
    return okOpenAi("ok");
  }, () => complete(head, "s", "u", 10)));
  noSecret(lines, events);
  assert.ok(lines.some((l) => l.includes("TEST_KE_LEAK"))); // 只准出現變數名
  assert.ok(lines.every((l) => !/Bearer\s+\S/.test(l) || !l.includes(SECRET)));
});

test("對抗：空回答有日誌（console＋errorSink），並改用備援", async () => {
  const fallback = official("TEST_KE_OK", { _key: "ok-fallback" });
  const head = official("TEST_KE_EMPTY", { fallback });
  const events = [];
  onModelError((e) => events.push(e));
  const { result, lines } = await consoleErrors(() => withFetch(async (_url, opts) => {
    const auth = String(opts?.headers?.Authorization ?? "");
    if (auth.includes("test-TEST_KE_EMPTY")) return openAiEmpty();
    return okOpenAi("from-fallback");
  }, () => complete(head, "s", "u", 10)));
  assert.equal(result, "from-fallback");
  assert.ok(lines.some((l) => l.includes("空回答") && l.includes("TEST_KE_EMPTY")));
  assert.ok(events.some((e) => String(e.error).includes("empty") && e.apiKeyEnv === "TEST_KE_EMPTY"));
  noSecret(lines, events);
});

test("對抗：逾時有日誌，並改用備援", async () => {
  const fallback = official("TEST_KE_OK", { _key: "ok-fallback" });
  const head = official("TEST_KE_SLOW", { fallback, timeoutMs: 30 });
  const events = [];
  onModelError((e) => events.push(e));
  const { result, lines } = await consoleErrors(() => withFetch(async (_url, opts) => {
    const auth = String(opts?.headers?.Authorization ?? "");
    if (auth.includes("test-TEST_KE_SLOW")) {
      const signal = opts?.signal;
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(okOpenAi("too-late")), 80);
        if (!signal) return;
        if (signal.aborted) { clearTimeout(t); reject(signal.reason ?? Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })); return; }
        signal.addEventListener("abort", () => {
          clearTimeout(t);
          reject(signal.reason ?? Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }));
        }, { once: true });
      });
    }
    return okOpenAi("from-fallback");
  }, () => complete(head, "s", "u", 10)));
  assert.equal(result, "from-fallback");
  assert.ok(lines.some((l) => l.includes("TEST_KE_SLOW") && /逾時|TIMEOUT|TimeoutError|aborted due to timeout/i.test(l)));
  noSecret(lines, events);
});

test("OpenAI 成功也寫日誌（變數名、不含金鑰）", async () => {
  const node = official("TEST_KE_OK", { _key: SECRET });
  const { result, lines } = await consoleErrors(() => withFetch(async () => okOpenAi("hello-terra"), () => complete(node, "s", "u", 10)));
  assert.equal(result, "hello-terra");
  assert.ok(lines.some((l) => l.includes("呼叫成功") && l.includes("TEST_KE_OK")));
  noSecret(lines);
});

test("openaiOutputText 能解析字串或 content 陣列，拒絕 refusal", () => {
  assert.equal(openaiOutputText({ choices: [{ message: { content: "plain" } }] }).text, "plain");
  assert.equal(openaiOutputText({ choices: [{ message: { content: [{ type: "text", text: "part" }] } }] }).text, "part");
  assert.equal(openaiOutputText({ choices: [{ message: { content: null } }] }).text, undefined);
  assert.equal(openaiOutputText({ choices: [{ message: { refusal: "sorry", content: null } }] }).refusal, "sorry");
});

test("OpenAI 回 content 陣列時當成成功（gpt-6.1 類格式）", async () => {
  const node = official("TEST_KE_ARR");
  const { result, lines } = await consoleErrors(() => withFetch(async () => openAiArray("array-ok"), () => complete(node, "s", "u", 10)));
  assert.equal(result, "array-ok");
  assert.ok(lines.some((l) => l.includes("呼叫成功")));
});
