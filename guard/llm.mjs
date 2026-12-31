// 語言模型介面：本機 AI 派工器（免費，只在這台電腦），或 OpenAI 相容 API。
// OpenAI 相容 API 可以是付費服務（GPT、Grok），也可以是主機上自己跑的免費模型（llama.cpp 的 llama-server 等）。
//
// 設定範例：
//   { "backend": "local", "url": "http://127.0.0.1:11440", "capability": "text_fast" }
//   { "backend": "openai", "baseUrl": "https://api.openai.com/v1", "model": "<模型名稱>", "apiKeyEnv": "OPENAI_API_KEY" }
//   { "backend": "openai", "baseUrl": "https://api.x.ai/v1", "model": "<模型名稱>", "apiKeyEnv": "XAI_API_KEY" }
//   { "backend": "openai", "baseUrl": "http://127.0.0.1:8080/v1", "model": "qwen3-vl-2b", "apiKeyEnv": "", "maxTokensField": "max_tokens" }
// apiKeyEnv 設成空字串＝不帶金鑰（主機上自己跑的模型）。
// 推理型模型會把一部分 token 花在思考上，回答被截斷時把 maxTokens 調高。
import { grokCliText } from "./grok-cli.mjs";
import { wellFormedText } from "./unicode-safe.mjs";
import { responsesBody, responsesText } from "./responses-api.mjs";
import {
  backoffCooldownMs,
  chainPreferOtherModels,
  flattenChain,
  httpErrorFromResponse,
  isCountableFailure,
  isEnvironmentFailure,
  isKeyAuthError,
  isQuotaExhausted,
  nodeLabel,
  noteUnclearFailure,
  recordFailure,
  recordSuccess,
  redactErrorText,
  remainingMs,
  reorderChainPreferredFirst,
  resolveCooldownOpts,
  shouldSkipNode,
} from "./llm-cooldown.mjs";

export { resetLlmCooldown, setLlmCooldownNow } from "./llm-cooldown.mjs";

/**
 * 回傳模型的文字回答；連不上、逾時或格式不對時回 undefined（呼叫端自行退回保守處理）。
 * `image`（選用）：{ mime, base64 }，給看得懂圖片的模型。
 */
// 錯誤回報（給守衛寫進每日稽核紀錄）；只帶模型名稱、環境變數名與錯誤摘要，不帶金鑰或內容。
let errorSink = () => {};
export function onModelError(fn) { errorSink = fn; }

// 呼叫結果回報（開始／成功／空回答／逾時／失敗）。只帶模型、環境變數名、毫秒與錯誤類型，不帶金鑰。
let eventSink = () => {};
export function onModelEvent(fn) { eventSink = fn; }

function emitCall(ev) {
  try { eventSink(ev); } catch {}
}

function classifyCallError(error) {
  const raw = redactErrorText(error?.message ?? error);
  const name = error?.name ?? "";
  const isTimeout = name === "TimeoutError" || name === "AbortError" || error?.code === "ABORT_ERR" || /逾時|\bTIMEOUT\b|aborted due to timeout|The operation was aborted/i.test(String(error?.message ?? ""));
  if (isTimeout) return { kind: "timeout", message: `逾時（${raw}）` };
  return { kind: "error", message: raw };
}

/** 取出 chat/completions 的文字。新模型可能給 content 陣列或 refusal。 */
export function openaiOutputText(data) {
  const msg = data?.choices?.[0]?.message;
  if (!msg || typeof msg !== "object") return { text: undefined, refusal: undefined };
  const refusal = typeof msg.refusal === "string" && msg.refusal.trim() ? msg.refusal.trim() : undefined;
  const c = msg.content;
  if (typeof c === "string") return { text: c, refusal };
  if (Array.isArray(c)) {
    const texts = [];
    for (const part of c) {
      if (typeof part === "string") texts.push(part);
      else if (part && typeof part === "object") {
        if (typeof part.text === "string") texts.push(part.text);
        else if (typeof part.content === "string") texts.push(part.content);
      }
    }
    return { text: texts.length ? texts.join("\n") : undefined, refusal };
  }
  return { text: undefined, refusal };
}

/**
 * `used`（選用）：呼叫後 used.model 會是實際回答的模型 ID。
 * `avoidModel`（選用，12/4）：覆核用——這個模型（第一層剛用它判過）排到最後，先問別的模型，別的都不行才問它。
 */
export async function complete(llm, system, user, maxTokens, image, used, { avoidModel } = {}) {
  // 11/23：送任何模型前先移除落單代理字元（被截斷的半個 emoji），避免對方回「not valid JSON」。
  // 11/27：設定鏈若把 Claude／官方 OpenAI 寫在 Grok 後面，執行時仍先試還有額度的金鑰，再退 Grok。不改設定檔。
  const ordered = chainPreferOtherModels(reorderChainPreferredFirst(llm), avoidModel);
  return completeChain(ordered, wellFormedText(system), wellFormedText(user), maxTokens, image, used, ordered);
}

async function completeChain(llm, system, user, maxTokens, image, used, root) {
  const chain = flattenChain(root);
  if (shouldSkipNode(llm, chain)) {
    const secs = Math.max(1, Math.ceil(remainingMs(llm) / 1000));
    console.error(`模型冷卻中略過（${nodeLabel(llm)}，還有 ${secs} 秒）`);
    if (llm.fallback) {
      console.error(`模型 ${modelName(llm)} 無法使用，改用備援模型（${modelName(llm.fallback)}）`);
      return completeChain(llm.fallback, system, user, maxTokens, image, used, root);
    }
    return undefined;
  }
  const startedAt = Date.now();
  const info = {};
  const answer = await completeOne(llm, system, user, maxTokens, image, info);
  if (answer !== undefined) {
    recordSuccess(llm);
    if (used) used.model = modelName(llm);
    const ms = Date.now() - startedAt;
    console.error(`模型呼叫成功（${nodeLabel(llm)}，${ms}ms）`);
    emitCall({ event: "success", model: modelName(llm), apiKeyEnv: llm.apiKeyEnv ?? "", ms });
    return answer;
  }
  if (lastCountableError) {
    // 12/4：沒額度／金鑰無效冷卻較久（預設 1 小時／6 小時），到期自動再試；其他失敗照舊（3 次、10 分鐘）。
    // 12/7：環境問題（Grok CLI 沙箱起不來）也算長冷卻；連續長冷卻每次加倍到上限（見 llm-cooldown.mjs backoffCooldownMs）。
    const opts = resolveCooldownOpts(root, llm);
    const kind = lastKeyAuthError ? "auth" : lastQuotaError ? "quota" : lastEnvError ? "env" : undefined;
    const ms = kind ? backoffCooldownMs(root, llm, kind) : opts.ms;
    recordFailure(llm, { ...opts, ms, immediate: Boolean(kind), long: Boolean(kind), kind });
  } else noteUnclearFailure(llm);
  // 備援：主模型連不上、沒金鑰或答非所問時，改問 llm.fallback（例如主機上的 llama-server）。
  if (answer === undefined && !lastFailureThrown) {
    // 12/18：Responses API 會說為什麼沒答案（例如 incomplete:max_output_tokens＝推理用完字數上限），一併記下。
    const why = info.emptyReason ? `（${info.emptyReason}）` : "";
    try { errorSink({ model: modelName(llm), apiKeyEnv: llm.apiKeyEnv ?? "", error: `empty-or-unusable-answer${why}` }); } catch {}
    console.error(`模型空回答（${nodeLabel(llm)}）${why}`);
    emitCall({ event: "empty", model: modelName(llm), apiKeyEnv: llm.apiKeyEnv ?? "", ...(info.emptyReason ? { detail: info.emptyReason } : {}) });
  }
  if (answer === undefined && llm.fallback) {
    console.error(`模型 ${modelName(llm)} 無法使用，改用備援模型（${modelName(llm.fallback)}）`);
    // 備援可以再有備援（例如 Meta → muse-wonder → 地端）。
    return completeChain(llm.fallback, system, user, maxTokens, image, used, root);
  }
  return answer;
}

function modelName(llm) {
  return llm.model ?? llm.capability ?? llm.backend ?? "local";
}

let lastFailureThrown = false;
let lastCountableError = false;
let lastQuotaError = false;
let lastKeyAuthError = false;
let lastEnvError = false;
async function completeOne(llm, system, user, maxTokens, image, info = {}) {
  lastFailureThrown = true;
  lastCountableError = false;
  lastQuotaError = false;
  lastKeyAuthError = false;
  lastEnvError = false;
  // 沒設金鑰的雲端模型直接跳過，不送請求、不等逾時。
  if ((llm.backend === "openai" || llm.backend === "responses" || llm.backend === "anthropic") && llm.apiKeyEnv && !process.env[llm.apiKeyEnv]) {
    console.error(`模型無法使用（${nodeLabel(llm)}）：缺少環境變數 ${llm.apiKeyEnv}`);
    return undefined;
  }
  lastFailureThrown = false;
  console.error(`模型呼叫開始（${nodeLabel(llm)}）`);
  emitCall({ event: "start", model: modelName(llm), apiKeyEnv: llm.apiKeyEnv ?? "" });
  try {
    const backend = llm.backend ?? "local";
    const answer = backend === "grok-cli"
      ? await grokCliText(llm, system, user, maxTokens, image, { onAuthError: () => console.error("Grok CLI 登入失效或無法更新，30 分鐘內略過 Grok（請在主機上重新 grok login）") })
      : backend === "openai"
      ? await openai(llm, system, user, maxTokens, image)
      : backend === "anthropic"
      ? await anthropic(llm, system, user, maxTokens, image)
      : backend === "responses"
        ? await responses(llm, system, user, maxTokens, image, info)
        : await local(llm, system, user, maxTokens, image);
    // Qwen3 等模型可能先輸出 <think>…</think> 的思考過程，只留最後的回答。
    return answer?.replace(/<think>[\s\S]*?<\/think>/g, "").trim() || undefined;
  } catch (error) {
    const classified = classifyCallError(error);
    const msg = classified.message;
    if (classified.kind === "timeout") console.error(`模型呼叫逾時（${nodeLabel(llm)}）：${msg}`);
    else console.error(`模型無法使用（${nodeLabel(llm)}）：${msg}`);
    lastFailureThrown = true;
    lastQuotaError = isQuotaExhausted(error);
    lastKeyAuthError = isKeyAuthError(error);
    lastEnvError = isEnvironmentFailure(error);
    lastCountableError = lastQuotaError || lastKeyAuthError || lastEnvError || isCountableFailure(error);
    try { errorSink({ model: modelName(llm), apiKeyEnv: llm.apiKeyEnv ?? "", error: String(msg).slice(0, 200) }); } catch {}
    emitCall({ event: classified.kind, model: modelName(llm), apiKeyEnv: llm.apiKeyEnv ?? "", detail: String(msg).slice(0, 200) });
    return undefined;
  }
}

async function openai(llm, system, user, maxTokens, image) {
  const keyEnv = llm.apiKeyEnv ?? "OPENAI_API_KEY";
  const key = keyEnv ? process.env[keyEnv] : undefined;
  if (keyEnv && !key) throw new Error(`缺少環境變數 ${keyEnv}`);
  if (!llm.model) throw new Error("設定檔缺少 model");
  const content = image
    ? [{ type: "text", text: user }, { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.base64}` } }]
    : user;
  const response = await fetch(`${(llm.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model: llm.model,
      messages: [{ role: "system", content: system }, { role: "user", content }],
      // OpenAI 新模型只收 max_completion_tokens；llama-server 等其他相容服務用 max_tokens，可在設定改 maxTokensField。
      [llm.maxTokensField ?? "max_completion_tokens"]: llm.maxTokens ?? maxTokens,
    }),
    signal: AbortSignal.timeout(llm.timeoutMs ?? 60_000),
  });
  // 非 2xx 只取錯誤 type／message（遮蔽金鑰後截斷），讀不到就只記狀態碼；不含請求或使用者內容。
  if (!response.ok) throw await httpErrorFromResponse(response);
  const data = await response.json();
  const out = openaiOutputText(data);
  if (out.refusal) throw new Error(`OpenAI refusal: ${redactErrorText(out.refusal).slice(0, 200)}`);
  return out.text;
}

// Anthropic 原生格式（POST https://api.anthropic.com/v1/messages）。
// 金鑰沒綁 workspace 時要帶 anthropic-workspace-id（workspaceIdEnv 指定環境變數，預設 ANTHROPIC_WORKSPACE_ID）。
async function anthropic(llm, system, user, maxTokens, image) {
  const keyEnv = llm.apiKeyEnv ?? "ANTHROPIC_API_KEY";
  const key = keyEnv ? process.env[keyEnv] : undefined;
  if (!key) throw new Error(`缺少環境變數 ${keyEnv}`);
  if (!llm.model) throw new Error("設定檔缺少 model");
  const workspaceEnv = llm.workspaceIdEnv ?? "ANTHROPIC_WORKSPACE_ID";
  const workspace = workspaceEnv ? process.env[workspaceEnv] : undefined;
  const content = image
    ? [{ type: "image", source: { type: "base64", media_type: image.mime, data: image.base64 } }, { type: "text", text: user }]
    : user;
  const response = await fetch(`${(llm.baseUrl ?? "https://api.anthropic.com/v1").replace(/\/$/, "")}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": llm.anthropicVersion ?? "2023-06-01", ...(workspace ? { "anthropic-workspace-id": workspace } : {}) },
    body: JSON.stringify({ model: llm.model, system, messages: [{ role: "user", content }], max_tokens: llm.maxTokens ?? maxTokens ?? 1024 }),
    signal: AbortSignal.timeout(llm.timeoutMs ?? 60_000),
  });
  if (!response.ok) throw await httpErrorFromResponse(response);
  const data = await response.json();
  const texts = (data.content ?? []).filter((part) => part.type === "text").map((part) => part.text);
  return texts.length ? texts.join("\n") : undefined;
}

// OpenAI Responses 格式（例如 Meta：POST https://api.meta.ai/v1/responses）。本文與解析見 responses-api.mjs。
// 節點設 effort 會送 reasoning.effort（Meta 推理模型預設想很久，推理字數會吃掉 max_output_tokens，見該檔說明）。
async function responses(llm, system, user, maxTokens, image, info = {}) {
  const keyEnv = llm.apiKeyEnv ?? "OPENAI_API_KEY";
  const key = keyEnv ? process.env[keyEnv] : undefined;
  if (keyEnv && !key) throw new Error(`缺少環境變數 ${keyEnv}`);
  if (!llm.model) throw new Error("設定檔缺少 model");
  const content = [{ type: "input_text", text: user }, ...(image ? [{ type: "input_image", image_url: `data:${image.mime};base64,${image.base64}` }] : [])];
  const response = await fetch(`${(llm.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/responses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(responsesBody(llm, system, content, maxTokens)),
    signal: AbortSignal.timeout(llm.timeoutMs ?? 60_000),
  });
  if (!response.ok) throw await httpErrorFromResponse(response);
  const { text, emptyReason } = responsesText(await response.json());
  if (emptyReason) info.emptyReason = emptyReason;
  return text;
}

async function local(llm, system, user, maxTokens, image) {
  const url = llm.url ?? "http://127.0.0.1:11440";
  const payload = { task: `${system}\n\n${user}`, max_tokens: maxTokens, allow_cloud: false, ...(image ? { image_url: `data:${image.mime};base64,${image.base64}` } : {}) };
  const created = await fetch(`${url}/v1/dispatch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ capability: llm.capability ?? (image ? "vision" : "text_fast"), payload, priority: 5 }),
    signal: AbortSignal.timeout(10_000),
  }).then((response) => response.json());
  const deadline = Date.now() + (llm.timeoutMs ?? 120_000);
  while (Date.now() < deadline) {
    const task = await fetch(`${url}/v1/tasks/${created.id}`, { signal: AbortSignal.timeout(10_000) }).then((response) => response.json());
    if (task.status === "completed") {
      const text = task.result?.output?.answer;
      return typeof text === "string" ? text : undefined;
    }
    if (["failed", "cancelled", "rejected"].includes(task.status)) throw new Error(`任務 ${task.status}`);
    await new Promise((done) => setTimeout(done, 1000));
  }
  throw new Error("逾時");
}
