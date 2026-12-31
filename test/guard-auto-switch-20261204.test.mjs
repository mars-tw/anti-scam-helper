// 12/4（維護者「修好能自動切換就好，額度是免費額度我不付錢補」）：判斷不再寫死 Claude、覆核避開第一層的模型、沒額度的金鑰冷卻拉長後自動再試。
// 純函式＋假 fetch，不連外網。
import test from "node:test";
import assert from "node:assert/strict";
import { decideChatKick, differentFamilies, independentModels, modelFamily, strongFirstLayer } from "../guard/policy.mjs";
import { minerAction, reviewOnlyScam } from "../guard/notify-rules.mjs";
import { complete, onModelError, resetLlmCooldown, setLlmCooldownNow } from "../guard/llm.mjs";
import { DEFAULT_AUTH_COOLDOWN_MS, DEFAULT_QUOTA_COOLDOWN_MS, chainPreferOtherModels, flattenChain, longCooldownMs, nodeCooldownState } from "../guard/llm-cooldown.mjs";

const GPT = "gpt-6.1-terra", CLAUDE = "claude-haiku-5-5", GROK = "grok-4.7-build-fast", SPARK = "muse-spark-1.3-contributor", WONDER = "muse-wonder-1.0";

test("模型家族與強的第一層：Claude、官方 GPT 算強；Grok、Meta 不算；none／cached／空白沒有家族", () => {
  assert.deepEqual([CLAUDE, GPT, GROK, SPARK, WONDER, "none", "cached", ""].map(modelFamily), ["claude", "openai", "grok", "meta", "meta", "", "", ""]);
  assert.deepEqual([CLAUDE, GPT, GROK, SPARK].map(strongFirstLayer), [true, true, false, false]);
  assert.equal(independentModels(SPARK, WONDER), true, "同一家不同模型算兩個意見");
  assert.equal(independentModels(GROK, GROK), false);
  assert.equal(independentModels(GPT, undefined), false);
  assert.equal(differentFamilies(SPARK, WONDER), false);
  assert.equal(differentFamilies(SPARK, GROK), true);
});

test("踢人群踢人：第一層 GPT 照原本 Claude 的條件（覆核 SCAM、沒回應照踢；OK／UNSURE 只通知）", () => {
  const base = { score: 7, strongScore: 6, verdict: "SCAM", model: GPT };
  assert.equal(decideChatKick({ ...base, review: "SCAM", reviewModel: SPARK }), "kick");
  assert.equal(decideChatKick({ ...base, review: undefined }), "kick");
  assert.equal(decideChatKick({ ...base, review: "UNAVAILABLE" }), "kick");
  assert.equal(decideChatKick({ ...base, review: "OK", reviewModel: SPARK }), "notice");
  assert.equal(decideChatKick({ ...base, review: "UNSURE", reviewModel: SPARK }), "notice");
  assert.equal(decideChatKick({ ...base, model: CLAUDE, review: undefined }), "kick", "Claude 不變");
});

test("踢人群踢人：第一層落到 Grok／Meta 要「不同家族」明確判 SCAM 才踢；只剩 Meta、沒回應、沒寫覆核模型都只通知", () => {
  const base = { score: 7, strongScore: 6, verdict: "SCAM" };
  assert.equal(decideChatKick({ ...base, model: SPARK, review: "SCAM", reviewModel: GROK }), "kick");
  assert.equal(decideChatKick({ ...base, model: GROK, review: "SCAM", reviewModel: SPARK }), "kick");
  assert.equal(decideChatKick({ ...base, model: SPARK, review: "SCAM", reviewModel: WONDER }), "notice", "全是 Meta 只通知");
  assert.equal(decideChatKick({ ...base, model: SPARK, review: "SCAM" }), "notice");
  assert.equal(decideChatKick({ ...base, model: SPARK, review: undefined }), "notice");
  assert.equal(decideChatKick({ ...base, model: GROK, review: "OK", reviewModel: SPARK }), "notice");
  assert.equal(decideChatKick({ ...base, model: "none", review: undefined }), "notice");
  assert.equal(decideChatKick({ ...base, score: 5, model: GPT, review: "SCAM" }), undefined, "分數不夠交回一般流程");
});

test("踢人群通知層刪踢（minerAction）同一套：GPT 比照 Claude；Grok／Meta 要不同家族確認", () => {
  const k = (o) => minerAction({ perChatKick: true, reasons: ["冒充負責人問帳戶／指定匯款"], verdict: "SCAM", ...o });
  assert.equal(k({ model: GPT, review: "TIMEOUT" }), "kick");
  assert.equal(k({ model: GPT, review: "OK" }), "notice");
  assert.equal(k({ model: SPARK, review: "SCAM", reviewModel: GROK }), "kick");
  assert.equal(k({ model: SPARK, review: "SCAM", reviewModel: WONDER }), "notice");
  assert.equal(k({ model: GROK, review: "SCAM" }), "notice");
  assert.equal(k({ model: GPT, review: "SCAM", protectedMember: true }), "notice");
});

test("只有覆核判 SCAM 就降成只記錄：第一層 GPT 判 OK 也算（比照 Claude）；Grok 判 OK 照舊不降", () => {
  const base = { verdict: "OK", review: "SCAM", names: ["網址"] };
  assert.equal(reviewOnlyScam({ ...base, model: GPT }), true);
  assert.equal(reviewOnlyScam({ ...base, model: CLAUDE }), true);
  assert.equal(reviewOnlyScam({ ...base, model: GROK }), false);
  assert.equal(reviewOnlyScam({ ...base, model: GPT, names: ["網址", "假群組公告"] }), false, "有確定特徵不降");
});

test("chainPreferOtherModels：第一層用過的模型排到最後（先問別的、不拿掉），不改原鏈；整條都是它或沒指定就照原樣", () => {
  const c = { backend: "responses", model: "muse-spark-1.3" };
  const b = { backend: "responses", model: WONDER, fallback: c };
  const a = { backend: "responses", model: SPARK, fallback: b };
  const out = chainPreferOtherModels(a, SPARK);
  assert.deepEqual(flattenChain(out).map((n) => n.model), [WONDER, "muse-spark-1.3", SPARK]);
  assert.equal(a.fallback, b, "原鏈不動");
  assert.equal(chainPreferOtherModels(a, "none"), a);
  assert.equal(chainPreferOtherModels(a, undefined), a);
  assert.equal(chainPreferOtherModels(a, GPT), a, "鏈裡沒有就照原樣");
  const only = { backend: "responses", model: SPARK };
  assert.equal(chainPreferOtherModels(only, SPARK), only, "整條都是它就照樣問");
});

test("覆核別的模型都叫不到時，最後還是問第一層用過的那個（不讓覆核落空）", async () => {
  const chain = node(SPARK, "TEST_AS_SPARK2", { fallback: node(WONDER, "TEST_AS_WONDER_DOWN") });
  const used = {};
  const answer = await withFetch(async (url) => (String(url).includes("TEST_AS_WONDER_DOWN") ? errJson(503, { error: { type: "overloaded", message: "busy" } }) : okOpenAi("SCAM 測試")),
    () => quiet(() => complete(chain, "sys", "訊息", 20, undefined, used, { avoidModel: SPARK })));
  assert.match(answer, /^SCAM/);
  assert.equal(used.model, SPARK);
});

test("沒額度／金鑰無效的冷卻：預設 1 小時／6 小時，可調，至少跟一般冷卻一樣長", () => {
  assert.equal(DEFAULT_QUOTA_COOLDOWN_MS, 3_600_000);
  assert.equal(DEFAULT_AUTH_COOLDOWN_MS, 21_600_000);
  assert.equal(longCooldownMs({}, {}, "quota"), 3_600_000);
  assert.equal(longCooldownMs({}, {}, "auth"), 21_600_000);
  assert.equal(longCooldownMs({ quotaCooldownMs: 120_000 }, {}, "quota"), 600_000, "不短於一般冷卻（預設 10 分鐘）");
  assert.equal(longCooldownMs({}, { quotaCooldownMs: 7_200_000 }, "quota"), 7_200_000);
  assert.equal(longCooldownMs({ authCooldownMs: 3_600_000 }, {}, "auth"), 3_600_000);
});

function okOpenAi(text) { return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 }); }
function errJson(status, body) { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }
async function withFetch(impl, fn) { const orig = globalThis.fetch; globalThis.fetch = impl; try { return await fn(); } finally { globalThis.fetch = orig; } }
const quiet = async (fn) => { const orig = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = orig; } };
const node = (model, env, extra = {}) => { process.env[env] = `test-${env}`; return { backend: "openai", baseUrl: `https://example.invalid/${env}/v1`, model, apiKeyEnv: env, timeoutMs: 2000, ...extra }; };

test.beforeEach(() => { resetLlmCooldown(); onModelError(() => {}); });
test.afterEach(() => { resetLlmCooldown(); setLlmCooldownNow(() => Date.now()); for (const k of Object.keys(process.env).filter((k) => k.startsWith("TEST_AS_"))) delete process.env[k]; });

test("覆核避開第一層剛用的模型：第一層是 Meta spark，覆核鏈 spark→wonder 只問 wonder", async () => {
  const chain = node(SPARK, "TEST_AS_SPARK", { fallback: node(WONDER, "TEST_AS_WONDER") });
  const calls = [];
  const used = {};
  const answer = await withFetch(async (url) => { calls.push(String(url)); return okOpenAi("SCAM 測試"); }, () => quiet(() => complete(chain, "sys", "訊息", 20, undefined, used, { avoidModel: SPARK })));
  assert.match(answer, /^SCAM/);
  assert.equal(used.model, WONDER);
  assert.deepEqual(calls.map((u) => u.includes("TEST_AS_WONDER")), [true]);
});

test("沒額度（429 insufficient_quota）→ 冷卻 1 小時、期間不再打；到期自動再試，額度恢復就接回來", async () => {
  let now = 1_000_000;
  setLlmCooldownNow(() => now);
  const dead = node(GPT, "TEST_AS_DEAD");
  const chain = { ...dead, fallback: node(SPARK, "TEST_AS_META") };
  let deadCalls = 0, quota = true;
  const impl = async (url) => {
    if (String(url).includes("TEST_AS_DEAD")) { deadCalls++; return quota ? errJson(429, { error: { type: "insufficient_quota", message: "You have no credits remaining. Add credits to continue." } }) : okOpenAi("OK 正常"); }
    return okOpenAi("OK 正常");
  };
  const used = {};
  await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, used)));
  assert.equal(used.model, SPARK, "第一次就改用下一個");
  assert.equal(nodeCooldownState(dead).until, now + DEFAULT_QUOTA_COOLDOWN_MS);
  now += 30 * 60_000;
  await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, {})));
  assert.equal(deadCalls, 1, "冷卻中不再打");
  now += 31 * 60_000; quota = false;
  const back = {};
  await withFetch(impl, () => quiet(() => complete(chain, "sys", "u", 20, undefined, back)));
  assert.equal(deadCalls, 2); assert.equal(back.model, GPT, "額度恢復後自動接回");
});

test("金鑰無效（401）→ 冷卻 6 小時", async () => {
  const now = 5_000_000;
  setLlmCooldownNow(() => now);
  const bad = node(GPT, "TEST_AS_BAD");
  const chain = { ...bad, fallback: node(SPARK, "TEST_AS_META2") };
  await withFetch(async (url) => (String(url).includes("TEST_AS_BAD") ? errJson(401, { error: { type: "authentication_error", message: "invalid x-api-key" } }) : okOpenAi("OK")), () => quiet(() => complete(chain, "sys", "u", 20, undefined, {})));
  assert.equal(nodeCooldownState(bad).until, now + DEFAULT_AUTH_COOLDOWN_MS);
});
