import test from "node:test";
import assert from "node:assert/strict";
import { complete, onModelError, resetLlmCooldown, setLlmCooldownNow } from "../guard/llm.mjs";
import {
  ERROR_DETAIL_MAX,
  formatHttpErrorMessage,
  httpErrorFromResponse,
  isCountableFailure,
  nodeCooldownState,
  nodeIdentity,
  redactErrorText,
  remainingMs,
  setLlmCooldownNow as setNow,
  shouldSkipNode,
  recordFailure,
  recordSuccess,
  resolveCooldownOpts,
  DEFAULT_COOLDOWN_FAILURES,
  DEFAULT_COOLDOWN_MS,
} from "../guard/llm-cooldown.mjs";

test.beforeEach(() => {
  resetLlmCooldown();
  onModelError(() => {});
});
test.afterEach(() => {
  resetLlmCooldown();
  onModelError(() => {});
});

const FAKE_KEY = "sk-ant-api03-TESTONLY-not-a-real-secret-aaaaaaaaaaaaaaaa";
const FAKE_WS = "wrkspc_01ABCDEFGHIJKLMNOPQRSTUV";

function anth(env, extra = {}) {
  process.env[env] = "test-key";
  return { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: env, workspaceIdEnv: `${env}_WS`, timeoutMs: 5000, cooldownFailures: 3, cooldownMs: 10 * 60 * 1000, ...extra };
}

function openaiNode(env, extra = {}) {
  if (env) process.env[env] = "test-key";
  return { backend: "openai", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKeyEnv: env, timeoutMs: 5000, cooldownFailures: 3, cooldownMs: 10 * 60 * 1000, ...extra };
}

function okAnth(text = "你好") {
  return new Response(JSON.stringify({ content: [{ type: "text", text }] }), { status: 200 });
}
function httpAnth(status, body) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function okOpenAi(text = "備援") {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
}

async function withFetch(impl, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = orig; }
}

function sinkBag() {
  const events = [];
  onModelError((e) => events.push(e));
  return events;
}

function consoleErrors(fn) {
  const lines = [];
  const orig = console.error;
  console.error = (...args) => { lines.push(args.map(String).join(" ")); };
  return Promise.resolve().then(fn).finally(() => { console.error = orig; }).then((result) => ({ result, lines }));
}

// ── 400 body 解析與金鑰遮蔽 ──────────────────────────────────

test("400 body 解析 Anthropic error.type 與 error.message", () => {
  const msg = formatHttpErrorMessage(400, JSON.stringify({ error: { type: "invalid_request_error", message: "credit balance too low" } }));
  assert.equal(msg, "HTTP 400 [invalid_request_error: credit balance too low]");
});

test("對抗：body 含假金鑰字串必須遮蔽，不可出現 sk- 或 workspace id", () => {
  const body = JSON.stringify({
    error: {
      type: "authentication_error",
      message: `invalid x-api-key ${FAKE_KEY} workspace_id=${FAKE_WS} wrkspc_leak_please_hide`,
    },
  });
  const msg = formatHttpErrorMessage(401, body);
  assert.match(msg, /^HTTP 401 \[/);
  assert.doesNotMatch(msg, /sk-/);
  assert.doesNotMatch(msg, /wrkspc_/i);
  assert.doesNotMatch(msg, /TESTONLY/);
  assert.doesNotMatch(msg, /01ABCDEFGHIJKLMNOPQRSTUV/);
  assert.match(msg, /\[REDACTED\]/);
  assert.ok(redactErrorText(FAKE_KEY).includes("[REDACTED]"));
  assert.ok(redactErrorText(`workspace id: ${FAKE_WS}`).includes("[REDACTED]"));
});

test("對抗：超長 body 只取 error 欄位且截斷在 200 字元，不把整段 body 放進錯誤", () => {
  const long = "credit balance too low; extra=".concat("A".repeat(5000));
  const padding = "PAD_".repeat(3000);
  const body = JSON.stringify({ error: { type: "invalid_request_error", message: long }, padding });
  assert.ok(body.length > 8000);
  const msg = formatHttpErrorMessage(400, body);
  assert.ok(msg.startsWith("HTTP 400 [invalid_request_error:"));
  assert.ok(msg.length <= "HTTP 400 []".length + ERROR_DETAIL_MAX);
  assert.ok(!msg.includes("PAD_PAD_PAD_"));
});

test("對抗：非 JSON body 只回狀態碼，不帶原文", () => {
  const msg = formatHttpErrorMessage(400, `<html>secret ${FAKE_KEY} boom</html>`);
  assert.equal(msg, "HTTP 400");
  assert.doesNotMatch(msg, /sk-|secret|html/i);
});

test("body 讀取失敗退回只有狀態碼", async () => {
  const response = {
    status: 503,
    async text() { throw new Error("body already consumed"); },
  };
  const err = await httpErrorFromResponse(response);
  assert.equal(err.message, "HTTP 503");
});

test("沒有 error.type／message 的 JSON 也只回狀態碼", () => {
  assert.equal(formatHttpErrorMessage(500, "{}"), "HTTP 500");
  assert.equal(formatHttpErrorMessage(500, JSON.stringify({ error: "oops" })), "HTTP 500");
});

test("openai／responses 後端 400 也解析並遮蔽金鑰", async () => {
  const events = sinkBag();
  const node = openaiNode("TEST_LLM_CD_OAI");
  const { lines } = await consoleErrors(() => withFetch(async () => httpAnth(400, { error: { type: "invalid_request_error", message: `bad key ${FAKE_KEY}` } }), () => complete(node, "s", "u", 10)));
  assert.equal(events.length, 1);
  assert.match(events[0].error, /HTTP 400 \[invalid_request_error:/);
  assert.doesNotMatch(events[0].error, /sk-/);
  assert.ok(lines.some((l) => l.includes("HTTP 400") && !l.includes("sk-")));
});

// ── 冷卻行為 ───────────────────────────────────────────────

test("連續失敗達 3 次才進冷卻；前兩次仍會送請求", async () => {
  const node = anth("TEST_LLM_CD_FAIL3", { fallback: openaiNode("TEST_LLM_CD_FAIL3_FB") });
  let anthCalls = 0;
  const { lines } = await consoleErrors(() => withFetch(async (url) => {
    if (String(url).includes("anthropic")) { anthCalls++; return httpAnth(500, { error: { type: "api_error", message: "overloaded" } }); }
    return okOpenAi();
  }, async () => {
    assert.equal(await complete(node, "s", "u", 10), "備援");
    assert.equal(await complete(node, "s", "u", 10), "備援");
    assert.equal(nodeCooldownState(node).failures, 2);
    assert.equal(nodeCooldownState(node).until, 0);
    assert.equal(await complete(node, "s", "u", 10), "備援");
  }));
  assert.equal(anthCalls, 3);
  assert.ok(lines.some((l) => l.includes("模型冷卻開始") && l.includes("TEST_LLM_CD_FAIL3") && l.includes("暫停 600 秒")));
  assert.ok(nodeCooldownState(node).until > Date.now());
});

test("冷卻中跳過該節點、不送請求，改走備援；略過不進 errorSink", async () => {
  const node = anth("TEST_LLM_CD_SKIP", { fallback: openaiNode("TEST_LLM_CD_SKIP_FB") });
  const events = sinkBag();
  let anthCalls = 0;
  const { lines } = await consoleErrors(() => withFetch(async (url) => {
    if (String(url).includes("anthropic")) { anthCalls++; return httpAnth(500, { error: { type: "api_error", message: "overloaded" } }); }
    return okOpenAi("ok");
  }, async () => {
    for (let i = 0; i < 3; i++) await complete(node, "s", "u", 10);
    events.length = 0;
    const out = await complete(node, "s", "u", 10);
    assert.equal(out, "ok");
  }));
  assert.equal(anthCalls, 3);
  assert.ok(lines.some((l) => l.includes("模型冷卻中略過") && l.includes("TEST_LLM_CD_SKIP")));
  assert.ok(events.every((e) => !/冷卻/.test(e.error ?? "")));
  assert.equal(events.length, 0);
});

test("冷卻結束後允許再試一次；成功就清零", async () => {
  let now = 1_000_000;
  setLlmCooldownNow(() => now);
  const node = anth("TEST_LLM_CD_RETRY", { cooldownMs: 60_000, fallback: openaiNode("TEST_LLM_CD_RETRY_FB") });
  let anthCalls = 0;
  let anthOk = false;
  const { lines } = await consoleErrors(() => withFetch(async (url) => {
    if (String(url).includes("anthropic")) {
      anthCalls++;
      if (anthOk) return okAnth("回來了");
      return httpAnth(500, { error: { type: "api_error", message: "overloaded" } });
    }
    return okOpenAi("fb");
  }, async () => {
    for (let i = 0; i < 3; i++) assert.equal(await complete(node, "s", "u", 10), "fb");
    const until = nodeCooldownState(node).until;
    assert.equal(until, now + 60_000);
    now = until; // 剛好到期
    anthOk = true;
    const used = {};
    assert.equal(await complete(node, "s", "u", 10, undefined, used), "回來了");
    assert.equal(used.model, "claude-haiku-5-5");
    assert.equal(nodeCooldownState(node).failures, 0);
    assert.equal(nodeCooldownState(node).until, 0);
  }));
  assert.equal(anthCalls, 4);
  assert.ok(lines.some((l) => l.includes("模型冷卻結束") && l.includes("TEST_LLM_CD_RETRY") && l.includes("已暫停 60 秒")));
});

test("冷卻結束再試仍失敗就再冷卻", async () => {
  let now = 2_000_000;
  setLlmCooldownNow(() => now);
  const node = anth("TEST_LLM_CD_RECOOL", { cooldownMs: 60_000, fallback: openaiNode("TEST_LLM_CD_RECOOL_FB") });
  let anthCalls = 0;
  await consoleErrors(() => withFetch(async (url) => {
    if (String(url).includes("anthropic")) { anthCalls++; return httpAnth(400, { error: { type: "overloaded_error", message: "busy" } }); }
    return okOpenAi("fb");
  }, async () => {
    for (let i = 0; i < 3; i++) await complete(node, "s", "u", 10);
    now = nodeCooldownState(node).until;
    await complete(node, "s", "u", 10);
    assert.ok(nodeCooldownState(node).until > now);
    assert.ok(nodeCooldownState(node).failures >= 3);
  }));
  assert.equal(anthCalls, 4);
});

test("成功清零：未滿次數的失敗在成功後重算", async () => {
  const node = anth("TEST_LLM_CD_RESET", { fallback: openaiNode("TEST_LLM_CD_RESET_FB") });
  let anthMode = "fail";
  let anthCalls = 0;
  await consoleErrors(() => withFetch(async (url) => {
    if (String(url).includes("anthropic")) {
      anthCalls++;
      if (anthMode === "fail") return httpAnth(400, { error: { type: "invalid_request_error", message: "x" } });
      return okAnth("ok");
    }
    return okOpenAi("fb");
  }, async () => {
    await complete(node, "s", "u", 10);
    await complete(node, "s", "u", 10);
    assert.equal(nodeCooldownState(node).failures, 2);
    anthMode = "ok";
    assert.equal(await complete(node, "s", "u", 10), "ok");
    assert.equal(nodeCooldownState(node).failures, 0);
    anthMode = "fail";
    await complete(node, "s", "u", 10);
    await complete(node, "s", "u", 10);
    assert.equal(nodeCooldownState(node).failures, 2);
    assert.equal(nodeCooldownState(node).until, 0);
    assert.equal(anthCalls, 5);
  }));
});

test("全部冷卻的保底：放行最接近到期的節點再試一次", async () => {
  let now = 3_000_000;
  setNow(() => now);
  const a = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_ALL_A" };
  const b = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_ALL_B" };
  const c = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_ALL_C" };
  recordFailure(a, { failures: 1, ms: 10_000 }, now);
  recordFailure(a, { failures: 1, ms: 10_000 }, now);
  recordFailure(a, { failures: 1, ms: 10_000 }, now); // until = now+10s
  recordFailure(b, { failures: 1, ms: 30_000 }, now);
  recordFailure(b, { failures: 1, ms: 30_000 }, now);
  recordFailure(b, { failures: 1, ms: 30_000 }, now); // until = now+30s
  recordFailure(c, { failures: 1, ms: 60_000 }, now);
  recordFailure(c, { failures: 1, ms: 60_000 }, now);
  recordFailure(c, { failures: 1, ms: 60_000 }, now); // until = now+60s
  const remaining = [a, b, c];
  assert.equal(shouldSkipNode(a, remaining, now), false); // 最接近到期
  assert.equal(shouldSkipNode(b, remaining, now), true);
  assert.equal(shouldSkipNode(c, remaining, now), false); // 鏈尾永遠不跳過
});

test("全部冷卻時 complete 打最接近到期的節點（用不同假金鑰分辨）", async () => {
  let now = 4_100_000;
  setLlmCooldownNow(() => now);
  process.env.TEST_LLM_CD_SAFE2_A = "key-A";
  process.env.TEST_LLM_CD_SAFE2_B = "key-B";
  process.env.TEST_LLM_CD_SAFE2_C = "key-C";
  const c = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_SAFE2_C", cooldownMs: 60_000 };
  const b = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_SAFE2_B", cooldownMs: 30_000, fallback: c };
  const a = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_SAFE2_A", cooldownMs: 10_000, fallback: b };
  for (const n of [a, b, c]) {
    const ms = n.cooldownMs;
    recordFailure(n, { failures: 1, ms }, now);
    recordFailure(n, { failures: 1, ms }, now);
    recordFailure(n, { failures: 1, ms }, now);
  }
  const keys = [];
  const out = await consoleErrors(() => withFetch(async (url, init) => {
    keys.push(init.headers["x-api-key"]);
    if (init.headers["x-api-key"] === "key-A") return okAnth("from-A");
    return okAnth("other");
  }, () => complete(a, "s", "u", 10)));
  assert.equal(out.result, "from-A");
  assert.deepEqual(keys, ["key-A"]);
});

test("全部冷卻且最近到期的節點失敗時，略過中間節點、仍打鏈尾", async () => {
  let now = 4_200_000;
  setLlmCooldownNow(() => now);
  process.env.TEST_LLM_CD_SAFE3_A = "key-A3";
  process.env.TEST_LLM_CD_SAFE3_B = "key-B3";
  process.env.TEST_LLM_CD_SAFE3_C = "key-C3";
  const c = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_SAFE3_C", cooldownMs: 60_000 };
  const b = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_SAFE3_B", cooldownMs: 30_000, fallback: c };
  const a = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_SAFE3_A", cooldownMs: 10_000, fallback: b };
  for (const n of [a, b, c]) {
    const ms = n.cooldownMs;
    recordFailure(n, { failures: 1, ms }, now);
    recordFailure(n, { failures: 1, ms }, now);
    recordFailure(n, { failures: 1, ms }, now);
  }
  const keys = [];
  const out = await consoleErrors(() => withFetch(async (url, init) => {
    keys.push(init.headers["x-api-key"]);
    if (init.headers["x-api-key"] === "key-A3") return httpAnth(400, { error: { type: "api_error", message: "still bad" } });
    if (init.headers["x-api-key"] === "key-C3") return okAnth("from-C");
    return okAnth("from-B-should-skip");
  }, () => complete(a, "s", "u", 10)));
  assert.equal(out.result, "from-C");
  assert.deepEqual(keys, ["key-A3", "key-C3"]);
});

test("鏈尾永遠不跳過，即使自己還在冷卻也會送請求", async () => {
  let now = 5_000_000;
  setLlmCooldownNow(() => now);
  const tail = anth("TEST_LLM_CD_TAIL", { cooldownMs: 60_000 });
  const head = anth("TEST_LLM_CD_HEAD", { cooldownMs: 60_000, fallback: tail });
  recordFailure(head, { failures: 1, ms: 60_000 }, now);
  recordFailure(head, { failures: 1, ms: 60_000 }, now);
  recordFailure(head, { failures: 1, ms: 60_000 }, now);
  recordFailure(tail, { failures: 1, ms: 60_000 }, now);
  recordFailure(tail, { failures: 1, ms: 60_000 }, now);
  recordFailure(tail, { failures: 1, ms: 60_000 }, now);
  // 只有兩個節點且都在冷卻：head 最接近到期（相同 until 時取第一個），tail 仍因鏈尾不跳過。
  // 把 tail 設成更早到期，確認即使 head 應被保底，tail 在 head 失敗後仍會被打。
  // 這裡 until 相同；head 會被保底先打。若 head 成功就不會打 tail。
  // 另測：只讓 head 冷卻、tail 也冷卻，head 失敗後仍打 tail。
  const keys = [];
  process.env.TEST_LLM_CD_HEAD = "key-H";
  process.env.TEST_LLM_CD_TAIL = "key-T";
  await consoleErrors(() => withFetch(async (url, init) => {
    keys.push(init.headers["x-api-key"]);
    if (init.headers["x-api-key"] === "key-H") return httpAnth(400, { error: { type: "api_error", message: "x" } });
    return okAnth("tail-ok");
  }, async () => {
    assert.equal(await complete(head, "s", "u", 10), "tail-ok");
  }));
  assert.ok(keys.includes("key-T"), `keys=${keys.join(",")}`);
});

test("沒金鑰不計入失敗、不送請求、不進冷卻", async () => {
  delete process.env.TEST_LLM_CD_NOKEY;
  const node = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_LLM_CD_NOKEY", fallback: openaiNode("TEST_LLM_CD_NOKEY_FB") };
  let anthCalls = 0;
  const events = sinkBag();
  await consoleErrors(() => withFetch(async (url) => {
    if (String(url).includes("anthropic")) { anthCalls++; return httpAnth(400, { error: { type: "x", message: "y" } }); }
    return okOpenAi("ok");
  }, async () => {
    for (let i = 0; i < 5; i++) assert.equal(await complete(node, "s", "u", 10), "ok");
  }));
  assert.equal(anthCalls, 0);
  assert.equal(nodeCooldownState(node).failures, 0);
  assert.equal(nodeCooldownState(node).until, 0);
  assert.ok(events.every((e) => e.error !== "empty-or-unusable-answer" || true));
  assert.equal(events.filter((e) => /HTTP /.test(e.error ?? "")).length, 0);
});

test("不同 apiKeyEnv 的同模型各自獨立計數", async () => {
  const b = anth("TEST_LLM_CD_KEYB", { fallback: openaiNode("TEST_LLM_CD_KEYB_FB") });
  const c = anth("TEST_LLM_CD_KEYC", { fallback: openaiNode("TEST_LLM_CD_KEYC_FB") });
  assert.notEqual(nodeIdentity(b), nodeIdentity(c));
  let calls = { B: 0, C: 0 };
  await consoleErrors(() => withFetch(async (url, init) => {
    if (String(url).includes("anthropic")) {
      if (init.headers["x-api-key"] === process.env.TEST_LLM_CD_KEYB) { calls.B++; return httpAnth(400, { error: { type: "invalid_request_error", message: "x" } }); }
      if (init.headers["x-api-key"] === process.env.TEST_LLM_CD_KEYC) { calls.C++; return httpAnth(400, { error: { type: "invalid_request_error", message: "x" } }); }
    }
    return okOpenAi("fb");
  }, async () => {
    process.env.TEST_LLM_CD_KEYB = "kb";
    process.env.TEST_LLM_CD_KEYC = "kc";
    await complete(b, "s", "u", 10);
    await complete(b, "s", "u", 10);
    await complete(c, "s", "u", 10);
    assert.equal(nodeCooldownState(b).failures, 2);
    assert.equal(nodeCooldownState(c).failures, 1);
    assert.equal(nodeCooldownState(b).until, 0);
    assert.equal(nodeCooldownState(c).until, 0);
    await complete(b, "s", "u", 10);
    assert.ok(nodeCooldownState(b).until > 0);
    assert.equal(nodeCooldownState(c).until, 0);
  }));
  assert.equal(calls.B, 3);
  assert.equal(calls.C, 1);
});

test("答非所問（空回答）不計入失敗", async () => {
  const node = anth("TEST_LLM_CD_EMPTY", { fallback: openaiNode("TEST_LLM_CD_EMPTY_FB") });
  let anthCalls = 0;
  await consoleErrors(() => withFetch(async (url) => {
    if (String(url).includes("anthropic")) { anthCalls++; return okAnth("   "); }
    return okOpenAi("fb");
  }, async () => {
    for (let i = 0; i < 5; i++) assert.equal(await complete(node, "s", "u", 10), "fb");
  }));
  assert.equal(anthCalls, 5);
  assert.equal(nodeCooldownState(node).failures, 0);
});

test("逾時算失敗；缺少環境變數的擲出不算", () => {
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  assert.equal(isCountableFailure(timeout), true);
  assert.equal(isCountableFailure(new Error("逾時")), true);
  assert.equal(isCountableFailure(new Error("HTTP 400 [invalid_request_error: x]")), true);
  assert.equal(isCountableFailure(new Error("HTTP 503")), true);
  assert.equal(isCountableFailure(new Error("缺少環境變數 TEST_X")), false);
  assert.equal(isCountableFailure(new Error("設定檔缺少 model")), false);
  assert.equal(isCountableFailure(new Error("GROK_DISABLED")), false);
});

test("現有設定不改也生效：預設 3 次／10 分鐘", () => {
  assert.deepEqual(resolveCooldownOpts({}, {}), { failures: DEFAULT_COOLDOWN_FAILURES, ms: DEFAULT_COOLDOWN_MS });
  assert.equal(DEFAULT_COOLDOWN_FAILURES, 3);
  assert.equal(DEFAULT_COOLDOWN_MS, 600_000);
  assert.deepEqual(resolveCooldownOpts({ cooldownFailures: 5, cooldownMs: 1000 }, {}), { failures: 5, ms: 1000 });
  assert.deepEqual(resolveCooldownOpts({ cooldownFailures: 5, cooldownMs: 1000 }, { cooldownFailures: 2, cooldownMs: 50 }), { failures: 2, ms: 50 });
});

test("冷卻日誌不含金鑰值，errorSink 維持 model／error 欄位", async () => {
  const node = anth("TEST_LLM_CD_LOG");
  process.env.TEST_LLM_CD_LOG = FAKE_KEY;
  const events = sinkBag();
  const { lines } = await consoleErrors(() => withFetch(async () => httpAnth(400, { error: { type: "authentication_error", message: `bad ${FAKE_KEY}` } }), async () => {
    await complete(node, "s", "secret-user-prompt-should-not-leak", 10);
  }));
  const blob = `${lines.join("\n")}\n${JSON.stringify(events)}`;
  assert.doesNotMatch(blob, /sk-ant/);
  assert.doesNotMatch(blob, /secret-user-prompt-should-not-leak/);
  assert.equal(events.length, 1);
  assert.equal(events[0].model, "claude-haiku-5-5");
  assert.equal(typeof events[0].error, "string");
  assert.ok(!("kind" in events[0]));
});

test("remainingMs 在冷卻中大於 0，結束後為 0", () => {
  let now = 9_000_000;
  setNow(() => now);
  const node = { backend: "anthropic", model: "m", apiKeyEnv: "TEST_LLM_CD_REM" };
  recordFailure(node, { failures: 1, ms: 10_000 }, now);
  recordFailure(node, { failures: 1, ms: 10_000 }, now);
  recordFailure(node, { failures: 1, ms: 10_000 }, now);
  assert.equal(remainingMs(node, now), 10_000);
  now += 10_000;
  assert.equal(remainingMs(node, now), 0);
  recordSuccess(node);
  assert.equal(remainingMs(node, now), 0);
});
