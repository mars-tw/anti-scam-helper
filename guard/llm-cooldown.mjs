// 語言模型節點冷卻（輪替，不是淘汰）：連續失敗先暫停，到期再試；成功就清零。
// 不改設定檔、不刪金鑰。節點身分用 backend+model+apiKeyEnv 名稱，不含金鑰值。
// 12/7 起守衛會呼叫 enableCooldownPersistence 把冷卻狀態存檔（重啟不歸零）；沒呼叫時（測試、單獨腳本）只存在記憶體。
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export const DEFAULT_COOLDOWN_FAILURES = 3;
export const DEFAULT_COOLDOWN_MS = 10 * 60 * 1000;
export const ERROR_DETAIL_MAX = 200;
export const ERROR_BODY_READ_MAX = 65536;

let nowFn = () => Date.now();
const states = new Map();

export function setLlmCooldownNow(fn) { nowFn = typeof fn === "function" ? fn : () => Date.now(); }
export function resetLlmCooldown() { states.clear(); nowFn = () => Date.now(); persistFile = undefined; }
export function llmNow() { return nowFn(); }

export function nodeIdentity(llm) {
  const backend = llm?.backend ?? "local";
  const model = llm?.model ?? llm?.capability ?? "";
  const apiKeyEnv = llm?.apiKeyEnv ?? "";
  return `${backend}|${model}|${apiKeyEnv}`;
}

export function nodeLabel(llm) {
  const model = llm?.model ?? llm?.capability ?? llm?.backend ?? "local";
  const keyEnv = llm?.apiKeyEnv ? llm.apiKeyEnv : "(none)";
  return `${model} / ${keyEnv}`;
}

// 12/4（維護者「修好能自動切換就好，額度是免費額度我不付錢補」）：沒額度、金鑰無效的節點不用每 10 分鐘白打一次——
// 冷卻拉長（預設 1 小時／6 小時，可用 quotaCooldownMs／authCooldownMs 調），到期照樣自動再試一次；免費額度恢復就自己接回來。
export const DEFAULT_QUOTA_COOLDOWN_MS = 60 * 60 * 1000;
export const DEFAULT_AUTH_COOLDOWN_MS = 6 * 60 * 60 * 1000;
// 12/7（維護者「都直接完成，這些本來就應該及時改進」）：沒餘額的金鑰每小時白打一次、每次重啟又全部重打一輪——
// 12/5 一天 108 筆模型錯誤，84 筆是沒餘額、23 筆是 Grok CLI 沙箱起不來。改成：
//   連續長冷卻（沒餘額／金鑰無效／環境問題）每次加倍，有上限（沒餘額 6 小時；金鑰無效、環境問題 24 小時），成功一次歸零；
//   額度回來最晚上限時間內自動接回（維護者 12/6：沒餘額的留著，額度回來會自動接回）。
export const DEFAULT_QUOTA_COOLDOWN_MAX_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_AUTH_COOLDOWN_MAX_MS = 24 * 60 * 60 * 1000;
// 環境問題：Grok CLI 沙箱起不來（SANDBOX_EXIT_*，12/4 起主機 /run/podman 只有 root 讀得到）、找不到 CLI（NO_CLI）。不會自己好，第一次就冷卻。
export const DEFAULT_ENV_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_ENV_COOLDOWN_MAX_MS = 24 * 60 * 60 * 1000;
const LONG_KINDS = {
  quota: { field: "quotaCooldownMs", def: DEFAULT_QUOTA_COOLDOWN_MS, maxField: "quotaCooldownMaxMs", maxDef: DEFAULT_QUOTA_COOLDOWN_MAX_MS },
  auth: { field: "authCooldownMs", def: DEFAULT_AUTH_COOLDOWN_MS, maxField: "authCooldownMaxMs", maxDef: DEFAULT_AUTH_COOLDOWN_MAX_MS },
  env: { field: "envCooldownMs", def: DEFAULT_ENV_COOLDOWN_MS, maxField: "envCooldownMaxMs", maxDef: DEFAULT_ENV_COOLDOWN_MAX_MS },
};
/** kind："quota"（餘額／配額用完）、"auth"（401／403 金鑰無效）或 "env"（環境問題）。節點設定 → 鏈頭設定 → 預設；至少跟一般冷卻一樣長。 */
export function longCooldownMs(root, node, kind) {
  const { field, def } = LONG_KINDS[kind] ?? LONG_KINDS.quota;
  const v = Number(node?.[field] ?? root?.[field] ?? def);
  return Math.max(Number.isFinite(v) && v > 0 ? v : def, resolveCooldownOpts(root, node).ms);
}
/** 長冷卻上限（quotaCooldownMaxMs／authCooldownMaxMs／envCooldownMaxMs）；至少等於基本長冷卻。 */
export function longCooldownMaxMs(root, node, kind) {
  const { maxField, maxDef } = LONG_KINDS[kind] ?? LONG_KINDS.quota;
  const v = Number(node?.[maxField] ?? root?.[maxField] ?? maxDef);
  return Math.max(Number.isFinite(v) && v > 0 ? v : maxDef, longCooldownMs(root, node, kind));
}
/** 這一次長冷卻要多久：基本時間 × 2^(之前連續長冷卻次數)，不超過上限。 */
export function backoffCooldownMs(root, node, kind) {
  const streak = Math.min(Math.max(0, stateOf(node).streak ?? 0), 20);
  return Math.min(longCooldownMaxMs(root, node, kind), longCooldownMs(root, node, kind) * 2 ** streak);
}

// 12/7：冷卻狀態存檔（重啟不歸零）。只存節點身分（backend|model|金鑰環境變數名稱）、時間與次數，不含金鑰值。
let persistFile;
/** 讀回存檔（到期且沒有連續紀錄的丟掉）並開始存檔；回傳還在冷卻中的節點數。讀不到、格式壞掉就當沒有。 */
export function enableCooldownPersistence(file, now = nowFn()) {
  persistFile = undefined;
  let restored = 0;
  if (!file) return restored;
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    for (const [id, s] of Object.entries(data?.nodes ?? {})) {
      if (!id.includes("|")) continue;
      const until = Number(s?.until) || 0;
      const streak = Math.max(0, Math.floor(Number(s?.streak) || 0));
      if (until <= now && !streak) continue;
      // 12/24 以前的存檔沒有 kind：有連續長冷卻就是額度／金鑰／環境其中一種，記成 long（分不出是哪一種）。
      const kind = typeof s?.kind === "string" ? s.kind : streak ? "long" : undefined;
      states.set(id, { failures: Math.max(0, Math.floor(Number(s?.failures) || 0)), until, startedAt: Number(s?.startedAt) || 0, endLogged: until <= now, streak, kind });
      if (until > now) restored++;
    }
  } catch {}
  persistFile = file;
  return restored;
}
function saveCooldown() {
  if (!persistFile) return;
  const now = nowFn();
  const nodes = {};
  for (const [id, st] of states) {
    if (st.until > now || st.streak > 0) nodes[id] = { until: st.until, startedAt: st.startedAt, failures: st.failures, streak: st.streak ?? 0, ...(st.kind ? { kind: st.kind } : {}) };
  }
  try {
    const tmp = `${persistFile}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, savedAt: now, nodes })}\n`, { mode: 0o600 });
    renameSync(tmp, persistFile);
  } catch {}
}

export function resolveCooldownOpts(root, node) {
  const failures = Number(node?.cooldownFailures ?? root?.cooldownFailures ?? DEFAULT_COOLDOWN_FAILURES);
  const ms = Number(node?.cooldownMs ?? root?.cooldownMs ?? DEFAULT_COOLDOWN_MS);
  return {
    failures: Number.isFinite(failures) && failures > 0 ? failures : DEFAULT_COOLDOWN_FAILURES,
    ms: Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_COOLDOWN_MS,
  };
}

function stateOf(llm) {
  const id = nodeIdentity(llm);
  if (!states.has(id)) states.set(id, { failures: 0, until: 0, startedAt: 0, endLogged: false, streak: 0 });
  return states.get(id);
}

export function nodeCooldownState(llm) {
  const st = stateOf(llm);
  return { failures: st.failures, until: st.until, startedAt: st.startedAt, streak: st.streak ?? 0 };
}

export function isCooling(llm, now = nowFn()) {
  return stateOf(llm).until > now;
}

export function remainingMs(llm, now = nowFn()) {
  return Math.max(0, stateOf(llm).until - now);
}

/** 若冷卻剛到期，記一行結束日誌（只含節點名稱、apiKeyEnv 名稱、秒數）。 */
export function noteCooldownExpiry(llm, now = nowFn()) {
  const st = stateOf(llm);
  if (st.until && st.until <= now && !st.endLogged) {
    st.endLogged = true;
    const secs = Math.max(0, Math.round((st.until - (st.startedAt || st.until)) / 1000));
    console.error(`模型冷卻結束（${nodeLabel(llm)}，已暫停 ${secs} 秒）`);
    return true;
  }
  return false;
}

export function recordSuccess(llm) {
  const st = stateOf(llm);
  const changed = Boolean(st.failures || st.until || st.streak);
  st.failures = 0;
  st.until = 0;
  st.startedAt = 0;
  st.endLogged = false;
  st.streak = 0;
  st.kind = undefined;
  if (changed) saveCooldown();
}

/** opts.long：這次是長冷卻（沒餘額／金鑰無效／環境問題），連續次數加一（下次 backoffCooldownMs 會加倍）。 */
export function recordFailure(llm, opts, now = nowFn()) {
  const st = stateOf(llm);
  const limit = opts?.failures ?? DEFAULT_COOLDOWN_FAILURES;
  const ms = opts?.ms ?? DEFAULT_COOLDOWN_MS;
  st.kind = opts?.kind; // quota／auth／env；一般 429、逾時、5xx 沒有
  if (opts?.immediate) st.failures = Math.max(st.failures, limit);
  else st.failures += 1;
  if (opts?.long) st.streak = (st.streak ?? 0) + 1;
  if (st.failures >= limit) {
    const wasCooling = st.until > now;
    st.until = now + ms;
    if (!wasCooling) {
      st.startedAt = now;
      st.endLogged = false;
      console.error(`模型冷卻開始（${nodeLabel(llm)}，暫停 ${Math.round(ms / 1000)} 秒）`);
    }
    saveCooldown();
  }
}

/** 空回答、原因不明的失敗：不算「確定不能用」。 */
export function noteUnclearFailure(llm) {
  stateOf(llm).kind = undefined;
}

/**
 * 12/24 夜間備援用：這幾條模型鏈是不是「確定」全部不能用。
 * 主模型（第一條鏈實際最先問的那個）要是額度用完；其餘每一個要是額度用完、金鑰無效、環境壞掉或沒設金鑰，而且還在冷卻。
 * 一般 429、逾時、5xx、空回答、原因不明都不算。
 */
export function confirmedOutage(chains, { env = process.env, now = nowFn() } = {}) {
  const nodes = (chains ?? []).filter(Boolean).flatMap((llm) => flattenChain(reorderChainPreferredFirst(llm)));
  const kindOf = (node) => (node.apiKeyEnv && !env[node.apiKeyEnv] ? "nokey" : isCooling(node, now) ? stateOf(node).kind : undefined);
  return nodes.length > 0 && kindOf(nodes[0]) === "quota" && nodes.every((node) => Boolean(kindOf(node)));
}

/**
 * 是否略過這個節點、不送請求。
 * chain：整條備援鏈（根到鏈尾）。鏈尾永遠不跳過；若整條都在冷卻，另放行最接近到期的那個。
 */
export function shouldSkipNode(llm, chain, now = nowFn()) {
  const list = chain?.length ? chain : [llm];
  for (const node of list) noteCooldownExpiry(node, now);
  if (!isCooling(llm, now)) return false;
  const last = list[list.length - 1];
  if (nodeIdentity(llm) === nodeIdentity(last)) return false;
  const allCooling = list.every((node) => isCooling(node, now));
  if (allCooling) {
    let best = list[0];
    let bestUntil = stateOf(best).until;
    for (const node of list) {
      const until = stateOf(node).until;
      if (until < bestUntil) { best = node; bestUntil = until; }
    }
    if (nodeIdentity(best) === nodeIdentity(llm)) return false;
  }
  return true;
}

export function flattenChain(llm) {
  const nodes = [];
  for (let node = llm; node; node = node.fallback) nodes.push(node);
  return nodes;
}

/** Claude（anthropic）與官方 OpenAI（api.openai.com）視為「有額度就先用」的金鑰節點。Grok CLI、xAI、Meta 等不列在內。 */
export function isPreferredQuotaNode(llm) {
  const backend = llm?.backend;
  if (backend === "anthropic") return true;
  if (backend === "openai" || backend === "responses") {
    try {
      const host = new URL(String(llm.baseUrl ?? "https://api.openai.com/v1")).hostname.toLowerCase();
      return host === "api.openai.com" || host.endsWith(".openai.com");
    } catch {
      return false;
    }
  }
  return false;
}

/** 穩定分組：先保留偏好金鑰原順序，再接其餘節點原順序。不改傳入陣列。 */
export function orderPreferredFirst(nodes) {
  const pref = [];
  const rest = [];
  for (const node of nodes ?? []) (isPreferredQuotaNode(node) ? pref : rest).push(node);
  return [...pref, ...rest];
}

/**
 * 12/4：覆核盡量避開第一層剛用的模型——同一個模型的節點移到鏈尾：先問別的模型，別的都失敗才問它（不讓覆核整個落空）。
 * 同一個模型自己確認算不算兩個意見，由判斷那邊決定（通知照算；刪文、踢人不算）。淺拷貝鏈，不改原始設定物件；沒有可移的就照原樣回傳。
 */
export function chainPreferOtherModels(llm, model) {
  const want = String(model ?? "").trim().toLowerCase();
  if (!want || want === "none" || want === "cached") return llm;
  const nodes = flattenChain(llm);
  const name = (n) => String(n?.model ?? n?.capability ?? n?.backend ?? "local").toLowerCase();
  const others = nodes.filter((n) => name(n) !== want);
  const same = nodes.filter((n) => name(n) === want);
  if (!others.length || !same.length) return llm;
  const copies = [...others, ...same].map((n) => ({ ...n, fallback: undefined }));
  for (let i = 0; i < copies.length - 1; i++) copies[i].fallback = copies[i + 1];
  return copies[0];
}

/** 淺拷貝整條 fallback 鏈，把 Claude／官方 OpenAI 放到 Grok／Meta 等前面。不改原始設定物件。 */
export function reorderChainPreferredFirst(llm) {
  const copies = flattenChain(llm).map((node) => ({ ...node, fallback: undefined }));
  if (copies.length <= 1) return copies[0] ?? llm;
  const ordered = orderPreferredFirst(copies);
  for (let i = 0; i < ordered.length - 1; i++) ordered[i].fallback = ordered[i + 1];
  return ordered[0];
}

/** HTTP 4xx 且內容是餘額／配額用盡（不是一般 400 格式錯誤或 401 金鑰錯）。 */
export function isQuotaExhausted(error) {
  const msg = String(error?.message ?? error ?? "");
  if (!/^HTTP [43]\d\d\b/.test(msg)) return false;
  return /credit balance is too low|credit balance too low|insufficient[_\s-]?quota|insufficient[_\s-]?credit|insufficient[_\s-]?funds|billing[_\s-]?hard[_\s-]?limit|exceeded your current quota|quota[_\s-]?exceeded|purchase credits|Plans & Billing|no credits remaining|add credits to/i.test(msg);
}

/** HTTP 401／403：金鑰無效、無權限等。第一次就冷卻；金鑰仍留在輪替鏈，不淘汰。 */
export function isKeyAuthError(error) {
  const msg = String(error?.message ?? error ?? "");
  return /^HTTP 401\b/.test(msg) || /^HTTP 403\b/.test(msg);
}

/** 12/7：主機環境問題（Grok CLI 沙箱起不來 SANDBOX_EXIT_*、找不到 CLI NO_CLI）。不會自己好，第一次就長冷卻。 */
export function isEnvironmentFailure(error) {
  const msg = String(error?.message ?? error ?? "");
  return /^SANDBOX_EXIT_\d+$/.test(msg) || msg === "NO_CLI";
}

export function isCountableFailure(error) {
  const msg = String(error?.message ?? error ?? "");
  const name = error?.name ?? "";
  if (/^HTTP [45]\d\d\b/.test(msg)) return true;
  if (name === "TimeoutError" || name === "AbortError") return true;
  if (error?.code === "ABORT_ERR") return true;
  if (/逾時|\bTIMEOUT\b|aborted due to timeout|The operation was aborted/i.test(msg)) return true;
  return false;
}

export function redactErrorText(text) {
  let s = String(text ?? "");
  s = s.replace(/sk-[A-Za-z0-9_-]{4,}/g, "[REDACTED]");
  s = s.replace(/wrkspc_[A-Za-z0-9_-]+/gi, "[REDACTED]");
  s = s.replace(/(workspace(?:[_\s-]?id)?\s*[:=]\s*)([A-Za-z0-9_-]+)/gi, "$1[REDACTED]");
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, "[REDACTED]");
  s = s.replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[REDACTED]");
  return s;
}

function readJsonString(src, startQuote) {
  if (src[startQuote] !== '"') return undefined;
  let out = "";
  for (let i = startQuote + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      if (i + 1 >= src.length) break;
      const n = src[i + 1];
      const map = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\", "/": "/" };
      out += map[n] ?? n;
      i++;
      continue;
    }
    if (ch === '"') return out;
    out += ch;
  }
  return out; // 被截斷時仍回已讀到的內容
}

function extractErrorFields(raw) {
  try {
    const data = JSON.parse(raw);
    const err = data?.error;
    if (err && typeof err === "object") {
      return {
        type: typeof err.type === "string" ? err.type : undefined,
        message: typeof err.message === "string" ? err.message : undefined,
      };
    }
  } catch {}
  const objStart = raw.search(/"error"\s*:\s*\{/);
  const slice = objStart >= 0 ? raw.slice(objStart, objStart + ERROR_BODY_READ_MAX) : raw;
  const fields = {};
  for (const key of ["type", "message"]) {
    const m = slice.match(new RegExp(`"${key}"\\s*:\\s*"`));
    if (!m) continue;
    const at = slice.indexOf(m[0]);
    const value = readJsonString(slice, at + m[0].length - 1);
    if (typeof value === "string") fields[key] = value;
  }
  return fields;
}

export function formatHttpErrorMessage(status, bodyText) {
  const raw = String(bodyText ?? "").slice(0, ERROR_BODY_READ_MAX);
  if (!raw) return `HTTP ${status}`;
  const { type, message } = extractErrorFields(raw);
  if (!type && !message) return `HTTP ${status}`;
  const detail = redactErrorText([type, message].filter(Boolean).join(": ")).replace(/\s+/g, " ").trim().slice(0, ERROR_DETAIL_MAX);
  if (!detail) return `HTTP ${status}`;
  return `HTTP ${status} [${detail}]`;
}

async function readResponseTextLimited(response, max = ERROR_BODY_READ_MAX) {
  const reader = response.body?.getReader?.();
  if (!reader) return String(await response.text()).slice(0, max);
  const chunks = [];
  let size = 0;
  try {
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      size += value.byteLength ?? value.length ?? 0;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  const buf = new Uint8Array(Math.min(size, max));
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= max) break;
    const n = Math.min(chunk.byteLength, max - offset);
    buf.set(chunk.subarray(0, n), offset);
    offset += n;
  }
  return new TextDecoder().decode(buf.subarray(0, offset));
}

export async function httpErrorFromResponse(response) {
  const status = response.status;
  try {
    const text = await readResponseTextLimited(response);
    return new Error(formatHttpErrorMessage(status, text));
  } catch {
    return new Error(`HTTP ${status}`);
  }
}
