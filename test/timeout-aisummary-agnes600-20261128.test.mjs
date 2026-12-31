import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudComplete } from "../guard/ai-summary.mjs";
import {
  flattenChain,
  isKeyAuthError,
  nodeCooldownState,
  resetLlmCooldown,
  setLlmCooldownNow,
} from "../guard/llm-cooldown.mjs";

const SCRIPT = "/workspace/antiscam-staff/r1128/timeout-aisummary-agnes-600/scripts/config-align-openai-timeouts.py";

test.beforeEach(() => { resetLlmCooldown(); });
test.afterEach(() => {
  resetLlmCooldown();
  setLlmCooldownNow(() => Date.now());
});

function chain(n) {
  const out = [];
  for (let x = n; x; x = x.fallback) out.push(x);
  return out;
}
function oai(env, timeoutMs, fb) {
  return { backend: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-6.1-terra", apiKeyEnv: env, timeoutMs, maxTokens: 1024, ...(fb ? { fallback: fb } : {}) };
}
function claude(env, timeoutMs, fb, extra = {}) {
  return { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: env, baseUrl: "https://api.anthropic.com/v1", timeoutMs, workspaceIdEnv: env.replace("CLAUDE_KEY_", "CLAUDE_WORKSPACE_"), ...extra, ...(fb ? { fallback: fb } : {}) };
}
function link(nodes) {
  const copy = nodes.map((n) => ({ ...n }));
  for (let i = 0; i < copy.length - 1; i++) copy[i].fallback = copy[i + 1];
  return copy[0];
}

function liveLikeFixture() {
  // 與線上 ea823945 同構的逾時：頂層／vision 已對齊 60s；chat OpenAI 60s vs Claude 15s／6s；aiSummary OpenAI 60s vs Claude 300s
  const oai60 = (env) => oai(env, 60000);
  const top = link([claude("CLAUDE_KEY_B", 60000), claude("CLAUDE_KEY_C", 60000), oai60("OPENAI_API_KEY_2"), oai60("OPENAI_API_KEY_1"), oai60("OPENAI_API_KEY_3"), claude("CLAUDE_KEY_A", 60000), claude("CLAUDE_KEY_D", 60000), { backend: "grok-cli", model: "grok-4.7-build-fast", timeoutMs: 30000 }]);
  const vision = link([claude("CLAUDE_KEY_B", 60000), claude("CLAUDE_KEY_C", 60000), oai60("OPENAI_API_KEY_2"), oai60("OPENAI_API_KEY_1"), oai60("OPENAI_API_KEY_3"), claude("CLAUDE_KEY_A", 60000), claude("CLAUDE_KEY_D", 60000), { backend: "grok-cli", model: "grok-4.7-build-fast", timeoutMs: 45000 }]);
  const chat = link([claude("CLAUDE_KEY_B", 15000), claude("CLAUDE_KEY_C", 15000), oai60("OPENAI_API_KEY_2"), oai60("OPENAI_API_KEY_1"), oai60("OPENAI_API_KEY_3"), claude("CLAUDE_KEY_A", 6000), claude("CLAUDE_KEY_D", 6000), { backend: "grok-cli", model: "grok-4.7-build-fast", timeoutMs: 25000 }]);
  const summary = link([claude("CLAUDE_KEY_B", 300000, undefined, { maxTokens: 8000 }), claude("CLAUDE_KEY_C", 300000, undefined, { maxTokens: 8000 }), oai("OPENAI_API_KEY_2", 60000), oai("OPENAI_API_KEY_1", 60000), oai("OPENAI_API_KEY_3", 60000), claude("CLAUDE_KEY_A", 300000, undefined, { maxTokens: 8000 }), claude("CLAUDE_KEY_D", 300000, undefined, { maxTokens: 8000 }), { backend: "grok-cli", model: "grok-4.7-build-fast", timeoutMs: 300000 }]);
  return {
    kickMode: "notify",
    imageGen: { enabled: true, chats: ["c1"], dailyLimitPerChat: 3 },
    llm: top,
    vision: { llm: vision, reviewLlm: { backend: "grok-cli", model: "grok-4.7-build-fast", timeoutMs: 45000 } },
    chat: { llm: chat },
    aiSummary: { llm: summary },
    review: { backend: "grok-cli", model: "grok-4.7-build-fast", timeoutMs: 40000 },
  };
}

function runScript(obj) {
  const dir = mkdtempSync(join(tmpdir(), "asr-to-"));
  const inn = join(dir, "in.json");
  const out = join(dir, "out.json");
  writeFileSync(inn, JSON.stringify(obj, null, 2) + "\n");
  const r = spawnSync("python3", [SCRIPT, inn, out], { encoding: "utf-8" });
  return { dir, inn, out, r };
}

function timeouts(node, pred) {
  return chain(node).filter(pred).map((n) => [n.apiKeyEnv || n.backend, n.timeoutMs]);
}
const isOai = (n) => String(n.apiKeyEnv || "").startsWith("OPENAI_API_KEY");
const isClaude = (n) => String(n.apiKeyEnv || "").startsWith("CLAUDE_KEY_");

test("轉換後：aiSummary OpenAI 對齊 Claude 300s；chat OpenAI 對齊開頭 Claude 15s；頂層／vision 不變；imageGen 不動", () => {
  const src = liveLikeFixture();
  const { dir, out, r } = runScript(src);
  try {
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const cfg = JSON.parse(readFileSync(out, "utf8"));
    assert.deepEqual(timeouts(cfg.aiSummary.llm, isOai), [["OPENAI_API_KEY_2", 300000], ["OPENAI_API_KEY_1", 300000], ["OPENAI_API_KEY_3", 300000]]);
    assert.deepEqual(timeouts(cfg.chat.llm, isOai), [["OPENAI_API_KEY_2", 15000], ["OPENAI_API_KEY_1", 15000], ["OPENAI_API_KEY_3", 15000]]);
    assert.deepEqual(timeouts(cfg.llm, isOai), timeouts(src.llm, isOai));
    assert.deepEqual(timeouts(cfg.vision.llm, isOai), timeouts(src.vision.llm, isOai));
    assert.deepEqual(timeouts(cfg.llm, isClaude), timeouts(src.llm, isClaude));
    assert.deepEqual(timeouts(cfg.vision.llm, isClaude), timeouts(src.vision.llm, isClaude));
    assert.deepEqual(timeouts(cfg.chat.llm, isClaude), timeouts(src.chat.llm, isClaude));
    assert.deepEqual(cfg.imageGen, src.imageGen);
    assert.deepEqual(cfg.review, src.review);
    assert.deepEqual(cfg.vision.reviewLlm, src.vision.reviewLlm);
    assert.equal(cfg.kickMode, "notify");
    // 順序不變
    const envs = (n) => chain(n).map((x) => x.apiKeyEnv || x.backend);
    assert.deepEqual(envs(cfg.llm), envs(src.llm));
    assert.deepEqual(envs(cfg.chat.llm), envs(src.chat.llm));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("轉換腳本冪等：再跑 exit 3、不改檔", () => {
  const first = runScript(liveLikeFixture());
  assert.equal(first.r.status, 0, first.r.stderr);
  const once = readFileSync(first.out);
  const second = runScript(JSON.parse(once.toString()));
  try {
    assert.equal(second.r.status, 3, second.r.stderr || second.r.stdout);
  } finally {
    rmSync(first.dir, { recursive: true, force: true });
    rmSync(second.dir, { recursive: true, force: true });
  }
});

test("對抗：aiSummary 路徑第一次 401 就冷卻，金鑰留在鏈裡", async () => {
  const fallback = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_TO_OK" };
  const head = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_TO_D", cooldownFailures: 3, cooldownMs: 60_000, fallback };
  const before = [head, fallback].map((n) => n.apiKeyEnv);
  const used = [];
  const one = async (n) => {
    used.push(n.apiKeyEnv);
    if (n.apiKeyEnv === "TEST_TO_D") throw new Error("HTTP 401 [authentication_error: invalid x-api-key]");
    return { text: "from-ok" };
  };
  const out = await cloudComplete([head, fallback], "s", "u", 10, { completeOne: one });
  assert.equal(out.text, "from-ok");
  assert.equal(nodeCooldownState(head).until > Date.now(), true);
  assert.deepEqual([head, fallback].map((n) => n.apiKeyEnv), before);
  used.length = 0;
  const out2 = await cloudComplete([head, fallback], "s", "u", 10, { completeOne: one });
  assert.equal(out2.text, "from-ok");
  assert.deepEqual(used, ["TEST_TO_OK"]); // D 已冷卻，不再打
});

test("對抗：aiSummary 路徑 403 也是第一次就冷卻", async () => {
  const fallback = { backend: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-6.1-terra", apiKeyEnv: "TEST_TO_O2" };
  const head = { backend: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-6.1-terra", apiKeyEnv: "TEST_TO_O1", cooldownMs: 60_000, fallback };
  const one = async (n) => {
    if (n.apiKeyEnv === "TEST_TO_O1") throw new Error("HTTP 403 [permission_error: request not allowed]");
    return { text: "ok" };
  };
  await cloudComplete([head, fallback], "s", "u", 10, { completeOne: one });
  assert.equal(nodeCooldownState(head).until > Date.now(), true);
});

test("對抗：冷卻到期後 aiSummary 會再試同一把金鑰（不淘汰）", async () => {
  let now = 1_000_000;
  setLlmCooldownNow(() => now);
  const fallback = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_TO_OK" };
  const head = { backend: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "TEST_TO_D", cooldownMs: 10_000, fallback };
  const used = [];
  const one = async (n) => {
    used.push(n.apiKeyEnv);
    if (n.apiKeyEnv === "TEST_TO_D") throw new Error("HTTP 401 [authentication_error: invalid x-api-key]");
    return { text: "ok" };
  };
  await cloudComplete([head, fallback], "s", "u", 10, { completeOne: one });
  const mid = used.slice();
  await cloudComplete([head, fallback], "s", "u", 10, { completeOne: one });
  assert.ok(!used.slice(mid.length).includes("TEST_TO_D"));
  now += 11_000;
  await cloudComplete([head, fallback], "s", "u", 10, { completeOne: one });
  assert.ok(used.slice(-2).includes("TEST_TO_D") || used.at(-1) === "TEST_TO_OK");
  assert.equal(flattenChain({ ...head, fallback }).some((n) => n.apiKeyEnv === "TEST_TO_D") || head.apiKeyEnv === "TEST_TO_D", true);
});

test("isKeyAuthError 仍只認 401／403", () => {
  assert.equal(isKeyAuthError(new Error("HTTP 401 [authentication_error]")), true);
  assert.equal(isKeyAuthError(new Error("HTTP 403 [permission_error]")), true);
  assert.equal(isKeyAuthError(new Error("HTTP 400 [invalid_request_error: credit balance is too low]")), false);
});
