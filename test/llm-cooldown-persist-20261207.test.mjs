// 12/7（維護者「都直接完成，這些本來就應該及時改進」）：
//   沒餘額的金鑰每小時白打一次、每次重啟又全部重打一輪（12/5 一天 108 筆模型錯誤，84 筆是沒餘額）；
//   Grok CLI 沙箱起不來（SANDBOX_EXIT_1，23 筆）沒有冷卻，每次輪到都再試。
// 改成：冷卻狀態存檔（重啟不歸零）、連續長冷卻加倍到上限、環境問題也算長冷卻。純函式＋假 fetch，不連外網。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { complete, onModelError, resetLlmCooldown, setLlmCooldownNow } from "../guard/llm.mjs";
import {
  DEFAULT_AUTH_COOLDOWN_MAX_MS, DEFAULT_AUTH_COOLDOWN_MS, DEFAULT_ENV_COOLDOWN_MAX_MS, DEFAULT_ENV_COOLDOWN_MS,
  DEFAULT_QUOTA_COOLDOWN_MAX_MS, DEFAULT_QUOTA_COOLDOWN_MS,
  backoffCooldownMs, enableCooldownPersistence, isCooling, isEnvironmentFailure, longCooldownMaxMs, longCooldownMs, nodeCooldownState, recordFailure, recordSuccess,
} from "../guard/llm-cooldown.mjs";

const HOUR = 3_600_000;
const GPT = "gpt-6.1-terra", SPARK = "muse-spark-1.3-contributor";
function okOpenAi(text) { return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 }); }
function errJson(status, body) { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }
async function withFetch(impl, fn) { const orig = globalThis.fetch; globalThis.fetch = impl; try { return await fn(); } finally { globalThis.fetch = orig; } }
const quiet = async (fn) => { const orig = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = orig; } };
const node = (model, env, extra = {}) => { process.env[env] = `test-secret-${env}`; return { backend: "openai", baseUrl: `https://example.invalid/${env}/v1`, model, apiKeyEnv: env, timeoutMs: 2000, ...extra }; };
const NO_CREDIT = () => errJson(429, { error: { type: "insufficient_quota", message: "You have no credits remaining. Add credits to continue." } });

let dir;
test.beforeEach(() => { resetLlmCooldown(); onModelError(() => {}); dir = mkdtempSync(join(tmpdir(), "llm-cooldown-persist-")); });
test.afterEach(() => {
  resetLlmCooldown(); setLlmCooldownNow(() => Date.now());
  for (const k of Object.keys(process.env).filter((k) => k.startsWith("TEST_CP_"))) delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
});

test("沒餘額連續失敗：冷卻 1 → 2 → 4 → 6 小時（上限）；額度回來一次成功就歸零，下次又從 1 小時起算", async () => {
  let now = 10_000_000;
  setLlmCooldownNow(() => now);
  const dead = node(GPT, "TEST_CP_DEAD");
  const chain = { ...dead, fallback: node(SPARK, "TEST_CP_META") };
  let quota = true, deadCalls = 0;
  const impl = async (url) => {
    if (String(url).includes("TEST_CP_DEAD")) { deadCalls++; return quota ? NO_CREDIT() : okOpenAi("OK 正常"); }
    return okOpenAi("OK 正常");
  };
  const seen = [];
  for (let round = 0; round < 5; round++) {
    await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, {})));
    seen.push((nodeCooldownState(dead).until - now) / HOUR);
    now = nodeCooldownState(dead).until + 1;
  }
  assert.deepEqual(seen, [1, 2, 4, 6, 6]);
  assert.equal(deadCalls, 5, "每次冷卻到期才再試一次");
  quota = false;
  const back = {};
  await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, back)));
  assert.equal(back.model, GPT, "額度回來自動接回");
  assert.equal(nodeCooldownState(dead).streak, 0);
  quota = true;
  await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, {})));
  assert.equal(nodeCooldownState(dead).until - now, HOUR, "歸零後從 1 小時起算");
});

test("重啟不歸零：冷卻存檔，讀回後照樣略過——不再打、不再記錯誤；檔案只有節點名稱與時間，沒有金鑰值", async () => {
  let now = 20_000_000;
  setLlmCooldownNow(() => now);
  const file = join(dir, "llm-cooldown.json");
  assert.equal(enableCooldownPersistence(file), 0, "還沒有存檔");
  const dead = node(GPT, "TEST_CP_DEAD2");
  const chain = { ...dead, fallback: node(SPARK, "TEST_CP_META2") };
  let deadCalls = 0;
  const impl = async (url) => (String(url).includes("TEST_CP_DEAD2") ? (deadCalls++, NO_CREDIT()) : okOpenAi("OK 正常"));
  await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, {})));
  const saved = readFileSync(file, "utf8");
  assert.match(saved, /TEST_CP_DEAD2/, "存節點身分（金鑰環境變數名稱）");
  assert.doesNotMatch(saved, /test-secret-/, "不存金鑰值");
  // 模擬守衛重啟：記憶體清空，再讀存檔。
  resetLlmCooldown(); setLlmCooldownNow(() => now + 10 * 60_000);
  assert.equal(enableCooldownPersistence(file, now + 10 * 60_000), 1);
  const errors = [];
  onModelError((e) => errors.push(e));
  const used = {};
  await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, used)));
  assert.equal(deadCalls, 1, "重啟後冷卻中不再打");
  assert.equal(used.model, SPARK);
  assert.deepEqual(errors, [], "也不再記一筆錯誤");
  assert.equal(isCooling(dead, now + 10 * 60_000), true);
});

test("存檔讀不到、格式壞掉、到期又沒有連續紀錄 → 當沒有；到期但有連續紀錄 → 留著，下次失敗照樣加倍", () => {
  const file = join(dir, "llm-cooldown.json");
  writeFileSync(file, "{壞掉");
  assert.equal(enableCooldownPersistence(file, 1_000), 0);
  assert.equal(enableCooldownPersistence(join(dir, "沒有這個檔.json"), 1_000), 0);
  const a = { backend: "openai", model: GPT, apiKeyEnv: "TEST_CP_A" };
  const b = { backend: "openai", model: GPT, apiKeyEnv: "TEST_CP_B" };
  writeFileSync(file, JSON.stringify({ version: 1, nodes: {
    "openai|gpt-6.1-terra|TEST_CP_A": { until: 500, startedAt: 100, failures: 3, streak: 0 },
    "openai|gpt-6.1-terra|TEST_CP_B": { until: 500, startedAt: 100, failures: 3, streak: 2 },
    "壞的身分": { until: 99_999 },
  } }));
  resetLlmCooldown();
  assert.equal(enableCooldownPersistence(file, 1_000), 0, "兩個都已到期");
  assert.equal(nodeCooldownState(a).streak, 0);
  assert.equal(nodeCooldownState(b).streak, 2);
  assert.equal(backoffCooldownMs({}, b, "quota"), 4 * HOUR, "第三次連續：1×2×2");
  recordSuccess(b);
  assert.equal(backoffCooldownMs({}, b, "quota"), HOUR);
  assert.doesNotMatch(readFileSync(file, "utf8"), /TEST_CP_B/, "成功後從存檔拿掉");
});

test("Grok CLI 沙箱起不來（SANDBOX_EXIT_1）、找不到 CLI 算環境問題：第一次就冷卻 6 小時，連續加倍到 24 小時", async () => {
  assert.equal(isEnvironmentFailure(new Error("SANDBOX_EXIT_1")), true);
  assert.equal(isEnvironmentFailure(new Error("NO_CLI")), true);
  assert.equal(isEnvironmentFailure(new Error("EXIT_1")), false, "一般結束碼不算（可能只是偶發）");
  assert.equal(isEnvironmentFailure(new Error("HTTP 500")), false);
  let now = 30_000_000;
  setLlmCooldownNow(() => now);
  // 用假 fetch 丟出同樣的錯誤，確認 complete() 會把它當環境問題冷卻（實際的 Grok CLI 是 grok-cli.mjs 丟出這個錯誤）。
  const broken = node("grok-like", "TEST_CP_ENV");
  const chain = { ...broken, fallback: node(SPARK, "TEST_CP_META3") };
  let brokenCalls = 0;
  const impl = async (url) => { if (String(url).includes("TEST_CP_ENV")) { brokenCalls++; throw new Error("SANDBOX_EXIT_1"); } return okOpenAi("OK 正常"); };
  const seen = [];
  for (let round = 0; round < 4; round++) {
    await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, {})));
    seen.push((nodeCooldownState(broken).until - now) / HOUR);
    now = nodeCooldownState(broken).until + 1;
  }
  assert.deepEqual(seen, [6, 12, 24, 24]);
  assert.equal(brokenCalls, 4);
  assert.equal(DEFAULT_ENV_COOLDOWN_MS, 6 * HOUR);
  assert.equal(DEFAULT_ENV_COOLDOWN_MAX_MS, 24 * HOUR);
});

test("預設值與設定：沒餘額 1 小時起、上限 6 小時；金鑰無效 6 小時起、上限 24 小時；可用 *CooldownMs／*CooldownMaxMs 調，上限不低於起始", () => {
  assert.equal(DEFAULT_QUOTA_COOLDOWN_MS, HOUR);
  assert.equal(DEFAULT_QUOTA_COOLDOWN_MAX_MS, 6 * HOUR);
  assert.equal(DEFAULT_AUTH_COOLDOWN_MS, 6 * HOUR);
  assert.equal(DEFAULT_AUTH_COOLDOWN_MAX_MS, 24 * HOUR);
  assert.equal(longCooldownMs({}, {}, "env"), 6 * HOUR);
  assert.equal(longCooldownMaxMs({ quotaCooldownMaxMs: 3 * HOUR }, {}, "quota"), 3 * HOUR);
  assert.equal(longCooldownMaxMs({ quotaCooldownMaxMs: 60_000 }, {}, "quota"), HOUR, "上限比起始短 → 用起始");
  assert.equal(longCooldownMs({}, { envCooldownMs: 2 * HOUR }, "env"), 2 * HOUR);
  const n = { backend: "openai", model: GPT, apiKeyEnv: "TEST_CP_X" };
  recordFailure(n, { failures: 3, ms: HOUR, immediate: true, long: true }, 0);
  recordFailure(n, { failures: 3, ms: HOUR, immediate: true, long: true }, 0);
  assert.equal(backoffCooldownMs({ authCooldownMaxMs: 10 * HOUR }, n, "auth"), 10 * HOUR, "6×2×2＝24 → 上限 10");
});
