// 群內「生影片」指令（維護者 12/2 18:15 原話：「agnes 有免費生影片 幫我改上去小幫手讓他可以產片」）。做法沿用生圖（image-gen.mjs），純函式＋小狀態；測試見 test/guard-video-gen-20261202.test.mjs。
// 指令前綴：預設「/影片」「生影片」「/生影片」「生影」「/生影」「製影」「/製影」「製影片」「/製影片」「產影」「/產影」「產影片」「/產影片」（全形斜線也算）。比對由長到短，避免「生影片」被「生影」吃掉。開頭 @ 守衛再接下指令也算；句中提到不算。
// - Agnes 影片 API（官方文件 agnes-video-2.5-flash，2026-12-02 查）：POST https://apihub.agnes-ai.com/v1/videos 交件（回 video_id）→ GET https://apihub.agnes-ai.com/agnesapi?video_id=…&model_name=… 輪詢，
//   status＝queued／in_progress／completed／failed；completed 時頂層 url 是 mp4。模式 text（文生影片）、reference（images 最多 5 張參考圖，Flash 限制）。Flash 只支援 size "720P"、seconds "4"–"12"。
// - 只准用 agnes-video-2.5-flash＋720P（文件標示限時 $0）；模型與解析度不開放設定，避免誤用付費模型。另設「全部群合計每日上限」當保險（免費活動結束時花費有上限）。
// - 生影片是生圖的子功能：只在 imageGen 已啟用、且在 imageGen.chats 裡的群生效（只學習群的窄放行沿用生圖那道門）；金鑰、拒絕字詞、乾淨指令判斷、（AI代理）標記全部沿用生圖。
// - 產片在背景跑（不卡守衛主迴圈）：交件後每 pollIntervalSeconds 輪詢一次，429／5xx／逾時就拉長間隔重試，直到 totalTimeoutSeconds。失敗、逾時、供應商拒絕都只回一句並退回額度，不丟例外。
// - 傳結果：先試「下載 mp4 → LINE bot 上傳 → 用 mediaId 傳影片」；現行 LINE 服務的 bot 上傳只收圖片（回 400），就改回影片連結文字（只接受 https＋Agnes 主機），
//   並記住「這條連線的 LINE 不收影片」，同一條連線不再試（重連後再試一次，所以 LINE 服務升級重啟後會自動改成直接傳影片，守衛不用再改）。sendVideo=false 只回連結。

import { ImageGenLimiter } from "./image-gen.mjs";
export const VIDEO_GEN_DEFAULTS = Object.freeze({
  prefixes: ["/生影片", "生影片", "/製影片", "製影片", "/產影片", "產影片", "/生影", "生影", "/製影", "製影", "/產影", "產影", "/影片"],
  cooldownSeconds: 180,
  dailyLimitPerChat: 10,
  dailyLimitTotal: 30,
  maxPromptChars: 200,
  maxConcurrent: 1,
  seconds: "5",
  aspectRatio: "16:9",
  createTimeoutSeconds: 30,
  pollRequestTimeoutSeconds: 15,
  pollIntervalSeconds: 5,
  maxPollIntervalSeconds: 30,
  totalTimeoutSeconds: 600,
  resumeMaxAgeSeconds: 3600,
  endpoint: "https://apihub.agnes-ai.com/v1/videos",
  pollEndpoint: "https://apihub.agnes-ai.com/agnesapi",
  allowedVideoHostSuffixes: ["agnes-ai.space", "agnes-ai.com"],
  sendVideo: true,
  maxVideoBytes: 20 * 1024 * 1024,
  downloadTimeoutSeconds: 60,
  uploadTimeoutSeconds: 60,
  // 12/2 20:37（維護者 20:35「怎麼製作影片都失敗」，20:33 create HTTP 503）：交件遇 429／5xx 等 15–30 秒（亂數）自動重試 1 次。
  createRetrySecondsMin: 15,
  createRetrySecondsMax: 30,
  // 12/2 22:06（維護者「請自動重試」；整天交件都回 503「video queue is full, please retry later」）：
  // 快速重試（上面 15–30 秒）後仍是 429／5xx 暫時性錯誤（不是額度）→ 回「影片排隊中」一次，之後每 2 分鐘再交件一次，最多 30 分鐘（從第一次失敗算）。0＝關閉排隊。
  // 12/10（維護者「生影每五分鐘重試相同提示詞直到產出」）：排隊重試的間隔也改 5 分鐘（原本 2 分鐘）。
  queueRetryIntervalSeconds: 300,
  queueMaxMinutes: 30,
  // 12/4（維護者「優化影片製作功能 要求製片失敗自動重試 不要讓使用者重複輸入指令」）：
  // 一支影片（＝一個指令）最多做 retryAttempts 次（交件含上面的快速重試＋排隊重試、輪詢都算在一次裡）；暫時性失敗（排隊太擠、5xx、網路、
  // 供應商回 failed、做太久、做好卻沒網址）隔 retryDelaySeconds 自動重做，從收到指令起最多 jobMaxMinutes。額度、明確拒絕（4xx）、
  // 內容審核、非 Agnes 網址不重做。retryAttempts=1＝回到只做一次。
  retryAttempts: 3,
  // 12/10（維護者「生影每五分鐘重試相同提示詞直到產出，依率先發出排隊」）：retryUntilDone（預設開）＝不數次數，每 retryDelaySeconds（5 分鐘）
  // 用同一個描述重做，直到做出來或從收到指令起滿 jobMaxMinutes（24 小時，只是防呆）；Agnes 說額度用完也照樣每 5 分鐘再試（額度回來就做得出來）。
  // 內容審核、明確拒絕（4xx）、沒金鑰、非 Agnes 網址照舊不重做（同一個描述再送也不會過）。等候隊照舊先來先做。retryUntilDone:false 回到 retryAttempts 次。
  retryUntilDone: true,
  retryDelaySeconds: 300,
  jobMaxMinutes: 1440,
  // 正在做的時候別人（或同一個人換個描述）下指令：排進等候隊（先來先做），回一次「排好隊了」，輪到自動開始，不用再打一次。
  // 每人同時最多 1 支在等；等候隊滿 maxQueued 支才回「排隊的太多」。0＝回到舊行為（回「有人在生影片」、不排）。
  maxQueued: 10,
});
/** 唯一允許的模型與解析度（文件標示 Angel User Trial Price $0）。 */
export const VIDEO_GEN_MODEL = "agnes-video-2.5-flash";
export const VIDEO_GEN_SIZE = "720P";
/** 一次最多帶幾張參考圖（沿用生圖的 3 張；Flash 上限 5）。 */
export const VIDEO_GEN_MAX_REFS = 3;
const ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];

const posInt = (value, fallback, { min = 1, max = 100000 } = {}) => {
  const n = Number(value);
  return Number.isFinite(n) && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
const strList = (value, fallback) => (Array.isArray(value) ? value.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : fallback);
const httpsOr = (value, fallback, path) => {
  try { const u = new URL(String(value ?? fallback)); if (u.protocol === "https:" && !u.username && !u.password && u.pathname === path) return u.href; } catch { /* 用預設 */ }
  return fallback;
};

/**
 * 正規化設定。image＝已正規化的 imageGen 設定（生影片跟著它：imageGen 沒開就沒開，群只能是 imageGen.chats 的子集）。
 * config 沒寫 videoGen 時：imageGen 開著就開、群＝imageGen.chats。videoGen.enabled=false 可單獨關掉。
 */
export function videoGenConfig(raw = {}, image = {}) {
  const d = VIDEO_GEN_DEFAULTS;
  const r = raw && typeof raw === "object" ? raw : {};
  const imageChats = Array.isArray(image.chats) ? image.chats : [];
  const chats = Array.isArray(r.chats) ? strList(r.chats, []).filter((c) => imageChats.includes(c)) : [...imageChats];
  const prefixes = strList(r.prefixes, d.prefixes).map((p) => p.normalize("NFKC")).filter((p) => !(image.prefixes ?? []).includes(p));
  const seconds = posInt(r.seconds, Number(d.seconds), { min: 4, max: 8 });
  return {
    enabled: image.enabled === true && r.enabled !== false && chats.length > 0,
    chats,
    prefixes: prefixes.length ? prefixes : [...d.prefixes],
    cooldownSeconds: posInt(r.cooldownSeconds, d.cooldownSeconds, { min: 0, max: 86400 }),
    dailyLimitPerChat: posInt(r.dailyLimitPerChat, d.dailyLimitPerChat, { min: 0, max: 1000 }),
    dailyLimitTotal: posInt(r.dailyLimitTotal, d.dailyLimitTotal, { min: 1, max: 1000 }),
    maxPromptChars: posInt(r.maxPromptChars, d.maxPromptChars, { min: 1, max: 1000 }),
    maxConcurrent: posInt(r.maxConcurrent, d.maxConcurrent, { min: 1, max: 5 }),
    seconds: String(seconds),
    aspectRatio: ASPECTS.includes(r.aspectRatio) ? r.aspectRatio : d.aspectRatio,
    createTimeoutSeconds: posInt(r.createTimeoutSeconds, d.createTimeoutSeconds, { min: 1, max: 120 }),
    ...(() => { const num = (v, f) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 120 ? v : f); const lo = num(r.createRetrySecondsMin, d.createRetrySecondsMin); const hi = num(r.createRetrySecondsMax, d.createRetrySecondsMax); return { createRetrySecondsMin: Math.min(lo, hi), createRetrySecondsMax: Math.max(lo, hi) }; })(),
    queueRetryIntervalSeconds: typeof r.queueRetryIntervalSeconds === "number" && Number.isFinite(r.queueRetryIntervalSeconds) && r.queueRetryIntervalSeconds >= 0.01 && r.queueRetryIntervalSeconds <= 600 ? r.queueRetryIntervalSeconds : d.queueRetryIntervalSeconds,
    queueMaxMinutes: typeof r.queueMaxMinutes === "number" && Number.isFinite(r.queueMaxMinutes) && r.queueMaxMinutes >= 0 && r.queueMaxMinutes <= 120 ? r.queueMaxMinutes : d.queueMaxMinutes,
    retryAttempts: posInt(r.retryAttempts, d.retryAttempts, { min: 1, max: 5 }),
    retryDelaySeconds: typeof r.retryDelaySeconds === "number" && Number.isFinite(r.retryDelaySeconds) && r.retryDelaySeconds >= 0 && r.retryDelaySeconds <= 600 ? r.retryDelaySeconds : d.retryDelaySeconds,
    jobMaxMinutes: typeof r.jobMaxMinutes === "number" && Number.isFinite(r.jobMaxMinutes) && r.jobMaxMinutes > 0 && r.jobMaxMinutes <= 2880 ? r.jobMaxMinutes : d.jobMaxMinutes,
    retryUntilDone: r.retryUntilDone !== false,
    maxQueued: posInt(r.maxQueued, d.maxQueued, { min: 0, max: 50 }),
    pollRequestTimeoutSeconds: posInt(r.pollRequestTimeoutSeconds, d.pollRequestTimeoutSeconds, { min: 1, max: 60 }),
    pollIntervalSeconds: posInt(r.pollIntervalSeconds, d.pollIntervalSeconds, { min: 1, max: 60 }),
    maxPollIntervalSeconds: posInt(r.maxPollIntervalSeconds, d.maxPollIntervalSeconds, { min: 1, max: 300 }),
    totalTimeoutSeconds: posInt(r.totalTimeoutSeconds, d.totalTimeoutSeconds, { min: 5, max: 1800 }),
    resumeMaxAgeSeconds: posInt(r.resumeMaxAgeSeconds, d.resumeMaxAgeSeconds, { min: 0, max: 86400 }),
    endpoint: httpsOr(r.endpoint, d.endpoint, "/v1/videos"),
    pollEndpoint: httpsOr(r.pollEndpoint, d.pollEndpoint, "/agnesapi"),
    allowedVideoHostSuffixes: strList(r.allowedVideoHostSuffixes, [...d.allowedVideoHostSuffixes]).map((h) => h.toLowerCase().replace(/^\.+/, "")),
    sendVideo: r.sendVideo !== false,
    maxVideoBytes: posInt(r.maxVideoBytes, d.maxVideoBytes, { min: 100000, max: 50 * 1024 * 1024 }),
    downloadTimeoutSeconds: posInt(r.downloadTimeoutSeconds, d.downloadTimeoutSeconds, { min: 5, max: 300 }),
    uploadTimeoutSeconds: posInt(r.uploadTimeoutSeconds, d.uploadTimeoutSeconds, { min: 5, max: 300 }),
    model: VIDEO_GEN_MODEL,
    size: VIDEO_GEN_SIZE,
    apiKeyEnv: image.apiKeyEnv ?? "AGNES_API_KEY",
    extraBlockedWords: [...(image.extraBlockedWords ?? []), ...strList(r.extraBlockedWords, [])],
  };
}

const netCode = (error) => (error?.name === "TimeoutError" || error?.name === "AbortError" ? "TIMEOUT" : "NETWORK");

/** 影片網址只接受 https、沒有帳密、主機是允許清單（本身或其子網域）。 */
export function allowedVideoUrl(url, suffixes) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  return suffixes.some((s) => host === s || host.endsWith(`.${s}`)) ? u : null;
}

const MP4_VIDEO_BRANDS = new Set(["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "dash", "qt  "]);
/** 只認 MP4／MOV 影片（ftyp＋影片品牌）；M4A 音訊、HEIC 圖、其他內容都不算。 */
export function sniffVideoMp4(bytes) {
  if (!bytes || bytes.length < 12 || bytes.toString("latin1", 4, 8) !== "ftyp") return undefined;
  const brand = bytes.toString("latin1", 8, 12);
  if (!MP4_VIDEO_BRANDS.has(brand)) return undefined;
  return brand === "qt  " ? "video/quicktime" : "video/mp4";
}

/** 有參考圖時，在描述後面點名 <Picture N>（官方文件建議 reference 模式要說明每張圖的用途）。 */
export function videoPrompt(prompt, refCount) {
  if (!refCount) return prompt;
  const pics = Array.from({ length: refCount }, (_, i) => `<Picture ${i + 1}>`).join("、");
  return `${prompt}（人物與畫面參考 ${pics}）`;
}

/** 交件。成功回 { ok:true, videoId, mode }；失敗回 { ok:false, code, status }。不重試、不讀錯誤內文。 */
export async function createVideoTask({ fetchImpl = globalThis.fetch, cfg, apiKey, prompt, referenceImages } = {}) {
  if (!apiKey) return { ok: false, code: "NO_KEY" };
  const refs = Array.isArray(referenceImages) ? referenceImages.filter((x) => typeof x === "string" && x).slice(0, VIDEO_GEN_MAX_REFS) : [];
  const mode = refs.length ? "reference" : "text";
  const body = { model: VIDEO_GEN_MODEL, prompt: videoPrompt(prompt, refs.length), mode, seconds: cfg.seconds, size: VIDEO_GEN_SIZE, aspect_ratio: cfg.aspectRatio, n: 1 };
  if (refs.length) body.images = refs;
  let res;
  try {
    res = await fetchImpl(cfg.endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(cfg.createTimeoutSeconds * 1000),
      redirect: "error",
    });
  } catch (error) { return { ok: false, code: netCode(error) }; }
  // 12/2 20:37：錯誤內文只讀前 4KB，取錯誤碼與訊息（去掉金鑰、Bearer、sk-、網址、各種 ID，前 300 字）供日誌與白話回覆判斷。
  if (!res.ok) return { ok: false, code: res.status === 429 ? "RATE_LIMITED" : "HTTP", status: res.status, ...agnesErrorFields(await readErrorBody(res), apiKey) };
  let data;
  try { data = await res.json(); } catch { return { ok: false, code: "BAD_JSON", status: res.status }; }
  const videoId = data?.video_id;
  if (typeof videoId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(videoId)) return { ok: false, code: "NO_VIDEO_ID", status: res.status, ...agnesErrorFields(data, apiKey) };
  if (data?.status === "failed") return { ok: false, code: "FAILED", status: res.status, ...agnesErrorFields(data, apiKey) };
  return { ok: true, videoId, mode };
}

/**
 * 輪詢到完成、失敗或總逾時。sleep 由呼叫端給（守衛用 setTimeout，不卡主迴圈）。
 * 429／5xx／網路錯誤／單次逾時：間隔加倍（上限 maxPollIntervalSeconds）再試；其他 4xx 直接失敗。
 * 回 { ok:true, url, host, seconds, polls } 或 { ok:false, code: TIMEOUT|FAILED|HTTP|NO_URL|HOST_NOT_ALLOWED, polls }。
 */
export async function pollVideoTask({ fetchImpl = globalThis.fetch, cfg, apiKey, videoId, startedAt, now = () => Date.now(), sleep = (ms) => new Promise((done) => setTimeout(done, ms)), stopped = () => false } = {}) {
  const deadline = (startedAt ?? now()) + cfg.totalTimeoutSeconds * 1000;
  let interval = cfg.pollIntervalSeconds * 1000;
  let polls = 0;
  const q = new URL(cfg.pollEndpoint);
  q.searchParams.set("video_id", videoId);
  q.searchParams.set("model_name", VIDEO_GEN_MODEL);
  for (;;) {
    const left = deadline - now();
    if (left <= 0 || stopped()) return { ok: false, code: "TIMEOUT", polls };
    await sleep(Math.min(interval, Math.max(1, left)));
    if (deadline - now() <= 0 || stopped()) return { ok: false, code: "TIMEOUT", polls };
    polls += 1;
    let res;
    try {
      res = await fetchImpl(q.href, { method: "GET", headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(cfg.pollRequestTimeoutSeconds * 1000), redirect: "error" });
    } catch { interval = Math.min(interval * 2, cfg.maxPollIntervalSeconds * 1000); continue; }
    if (res.status === 429 || res.status >= 500) { try { await res.body?.cancel(); } catch { /* ignore */ } interval = Math.min(interval * 2, cfg.maxPollIntervalSeconds * 1000); continue; }
    if (!res.ok) return { ok: false, code: "HTTP", status: res.status, polls, ...agnesErrorFields(await readErrorBody(res), apiKey) };
    let data;
    try { data = await res.json(); } catch { interval = Math.min(interval * 2, cfg.maxPollIntervalSeconds * 1000); continue; }
    interval = cfg.pollIntervalSeconds * 1000;
    if (data?.status === "failed") return { ok: false, code: "FAILED", polls, ...agnesErrorFields(data, apiKey) };
    if (data?.status !== "completed") continue;
    if (typeof data.url !== "string" || !data.url) return { ok: false, code: "NO_URL", polls };
    const u = allowedVideoUrl(data.url, cfg.allowedVideoHostSuffixes);
    if (!u) { let host; try { host = new URL(data.url).hostname; } catch { host = undefined; } return { ok: false, code: "HOST_NOT_ALLOWED", host, polls }; }
    return { ok: true, url: u.href, host: u.hostname, seconds: String(data.seconds ?? cfg.seconds), polls };
  }
}

/**
 * 讀錯誤回應內文（最多 maxBytes），能解析成 JSON 就回物件，否則回字串；讀不到回 undefined。不丟例外。
 */
export async function readErrorBody(res, maxBytes = 4096) {
  try {
    let text;
    if (res?.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = []; let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value)); total += value.length;
        if (total >= maxBytes) { try { await reader.cancel(); } catch { /* ignore */ } break; }
      }
      text = Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8");
    } else if (typeof res?.text === "function") text = String(await res.text()).slice(0, maxBytes);
    else if (typeof res?.json === "function") return await res.json();
    else return undefined;
    try { return JSON.parse(text); } catch { return text; }
  } catch { return undefined; }
}

/** 日誌用：去掉金鑰、Bearer、sk-、網址、Email、各種 ID（LINE mid、UUID、長英數混合字串、video_/task_ 編號），只留前 300 字。 */
export function sanitizeAgnesText(value, apiKey) {
  if (value === undefined || value === null) return undefined;
  let t = typeof value === "string" ? value : JSON.stringify(value);
  if (typeof apiKey === "string" && apiKey.length >= 4) t = t.split(apiKey).join("<key>");
  t = t
    .replace(/Bearer\s+[^\s"',;]+/gi, "<auth>")
    .replace(/\bsk-[A-Za-z0-9_\-]+/g, "<secret>")
    .replace(/\b(?:api[_-]?key|token|authorization)\b\s*[:=]\s*["']?[^\s"',;]+/gi, (m) => `${m.split(/[:=]/)[0]}=<redacted>`)
    .replace(/https?:\/\/[^\s"'<>)]+/gi, "<url>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b(?:video|task|req|request|chatcmpl|user|org|proj)[_-][A-Za-z0-9_-]+/gi, "<id>")
    .replace(/\b[ucmprs][0-9a-f]{32}\b/g, "<id>")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}\b/g, "<id>")
    .replace(/\s+/g, " ").trim();
  return t ? [...t].slice(0, 300).join("") : undefined;
}

/** 從 Agnes 回應（物件或字串）取 { errorCode, errorMessage }（都已清理）；沒有就回 {}。 */
export function agnesErrorFields(body, apiKey) {
  if (body === undefined || body === null || body === "") return {};
  let code, message;
  if (typeof body === "object") {
    const e = body.error && typeof body.error === "object" ? body.error : undefined;
    code = e?.code ?? e?.type ?? body.code ?? body.error_code ?? body.type;
    message = e?.message ?? (typeof body.error === "string" ? body.error : undefined) ?? body.message ?? body.msg ?? body.detail ?? body.fail_reason ?? body.failure_reason;
    if (message !== undefined && typeof message !== "string") message = JSON.stringify(message);
  } else message = String(body);
  const out = {};
  const c = code === undefined || code === null ? undefined : sanitizeAgnesText(String(code), apiKey);
  const m = sanitizeAgnesText(message, apiKey);
  if (c) out.errorCode = [...c].slice(0, 80).join("");
  if (m) out.errorMessage = m;
  return out;
}

/**
 * 是不是額度／方案限制（12/2 20:37）：HTTP 402，或錯誤碼／訊息含 quota、credit、insufficient、balance、plan、limit、額度、餘額。
 * 「rate limit／too many requests」（429 頻率限制）不算額度用完。
 */
export function isQuotaError(result) {
  if (!result || result.ok) return false;
  if (result.status === 402) return true;
  const text = `${result.errorCode ?? ""} ${result.errorMessage ?? ""}`;
  const stripped = text.replace(/rate[\s_-]*limit(?:ed|s)?|too many requests|requests? per (?:minute|second)/gi, " ");
  return /quota|credit|insufficient|balance|\bplan\b|limit|額度|餘額/i.test(stripped);
}

/**
 * 交件，遇 429 或 5xx 時等 createRetrySecondsMin～Max 秒（亂數）再試 1 次（12/2 20:37）。
 * 只有「伺服器明確回 429／5xx」才重試：那代表沒有建立任務；網路錯誤或逾時（可能已建立）、拿到 video_id 之後都絕不重送。
 * 回 createVideoTask 的結果，另加 retried（有沒有重試）與 firstStatus。
 */
export async function createVideoTaskWithRetry({ sleep = (ms) => new Promise((done) => setTimeout(done, ms)), random = Math.random, onRetry, ...args } = {}) {
  const first = await createVideoTask(args);
  if (first.ok || !(first.status === 429 || (first.status >= 500 && first.status <= 599))) return { ...first, retried: false };
  const cfg = args.cfg ?? {};
  const lo = Number.isFinite(cfg.createRetrySecondsMin) ? cfg.createRetrySecondsMin : VIDEO_GEN_DEFAULTS.createRetrySecondsMin;
  const hi = Number.isFinite(cfg.createRetrySecondsMax) ? cfg.createRetrySecondsMax : VIDEO_GEN_DEFAULTS.createRetrySecondsMax;
  const waitMs = Math.round((lo + (hi - lo) * Math.min(1, Math.max(0, random()))) * 1000);
  try { onRetry?.({ status: first.status, waitMs, errorCode: first.errorCode, errorMessage: first.errorMessage }); } catch { /* ignore */ }
  await sleep(waitMs);
  const second = await createVideoTask(args);
  return { ...second, retried: true, firstStatus: first.status, waitMs };
}

/** 交件失敗是不是「排隊滿／暫時性」：伺服器明確回 429 或 5xx，且不是額度／方案限制（12/2 22:06）。網路錯誤、逾時（任務可能已建立）不算。 */
export function isQueueRetryable(result) {
  if (!result || result.ok) return false;
  const st = result.status;
  if (!(st === 429 || (Number.isInteger(st) && st >= 500 && st <= 599))) return false;
  return !isQuotaError(result);
}

/**
 * 交件＋自動重試（一套流程，取代 createVideoTaskWithRetry 在守衛裡的用法；12/2 22:06 維護者「請自動重試」）：
 *   第 1 次交件 → 遇 429／5xx（含額度訊息）等 createRetrySecondsMin～Max 秒（亂數）快速重試 1 次（＝12/2 20:37 原行為）
 *   → 還是排隊滿／暫時性錯誤（isQueueRetryable，不是額度）且 canQueue() → 呼叫 onQueued（守衛回「影片排隊中」一次）
 *   → 每 queueRetryIntervalSeconds（120 秒）再交件一次，直到距第一次失敗 queueMaxMinutes（30 分鐘）；下一次會超過期限就放棄（code QUEUE_GAVE_UP）。
 * 任何一次拿到 video_id 立刻回成功（之後絕不重送）；遇到不是暫時性的錯誤（400／403／額度／網路錯誤／逾時）立刻回那次的失敗。
 * stopped() 為真就停（回 code STOPPED）。sleep／now／random 可注入（測試用假時鐘）。
 * 回 createVideoTask 的結果，另加 attempts、retried、firstStatus、queued（有沒有進排隊）、waitedMs（距第一次失敗）。
 */
export async function createVideoTaskQueued({ sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = () => Date.now(), random = Math.random, onRetry, onQueued, canQueue = () => true, stopped = () => false, ...args } = {}) {
  const first = await createVideoTask(args);
  if (first.ok || !(first.status === 429 || (first.status >= 500 && first.status <= 599))) return { ...first, attempts: 1, retried: false, queued: false };
  const cfg = args.cfg ?? {};
  const t0 = now();
  const lo = Number.isFinite(cfg.createRetrySecondsMin) ? cfg.createRetrySecondsMin : VIDEO_GEN_DEFAULTS.createRetrySecondsMin;
  const hi = Number.isFinite(cfg.createRetrySecondsMax) ? cfg.createRetrySecondsMax : VIDEO_GEN_DEFAULTS.createRetrySecondsMax;
  const quickMs = Math.round((lo + (hi - lo) * Math.min(1, Math.max(0, random()))) * 1000);
  const meta = (r, extra = {}) => ({ ...r, retried: true, firstStatus: first.status, waitedMs: now() - t0, ...extra });
  try { onRetry?.({ phase: "quick", attempt: 2, status: first.status, waitMs: quickMs, errorCode: first.errorCode, errorMessage: first.errorMessage }); } catch { /* ignore */ }
  await sleep(quickMs);
  if (stopped()) return meta({ ok: false, code: "STOPPED" }, { attempts: 1, queued: false });
  let r = await createVideoTask(args);
  let attempts = 2;
  if (r.ok) return meta(r, { attempts, queued: false });
  const intervalSeconds = Number.isFinite(cfg.queueRetryIntervalSeconds) ? cfg.queueRetryIntervalSeconds : VIDEO_GEN_DEFAULTS.queueRetryIntervalSeconds;
  const maxMinutes = Number.isFinite(cfg.queueMaxMinutes) ? cfg.queueMaxMinutes : VIDEO_GEN_DEFAULTS.queueMaxMinutes;
  const intervalMs = Math.round(intervalSeconds * 1000);
  const deadline = t0 + Math.round(maxMinutes * 60_000);
  if (!(maxMinutes > 0) || !isQueueRetryable(r) || now() + intervalMs > deadline || !canQueue()) return meta(r, { attempts, queued: false });
  try { await onQueued?.(r); } catch { /* ignore */ }
  for (;;) {
    if (now() + intervalMs > deadline) return meta({ ok: false, code: "QUEUE_GAVE_UP", status: r.status, errorCode: r.errorCode, errorMessage: r.errorMessage }, { attempts, queued: true });
    await sleep(intervalMs);
    if (stopped()) return meta({ ok: false, code: "STOPPED", status: r.status }, { attempts, queued: true });
    r = await createVideoTask(args);
    attempts += 1;
    try { onRetry?.({ phase: "queue", attempt: attempts, ok: r.ok, status: r.status, waitMs: intervalMs, errorCode: r.errorCode, errorMessage: r.errorMessage }); } catch { /* ignore */ }
    if (r.ok || !isQueueRetryable(r)) return meta(r, { attempts, queued: true });
  }
}

// 供應商明確表示「內容不能做」的字眼：重做也不會過，不重試。
const NO_RETRY_TEXT = /moderat|sensitive|content[\s_-]*policy|violat|nsfw|inappropriate|unsafe|prohibit|not allowed|審核|違規|敏感|不當|禁止/i;
/**
 * 一次製片（交件＋輪詢）失敗後，整支要不要自動重做（12/4）。
 * 重做：排隊放棄（QUEUE_GAVE_UP）、429／408／5xx、網路錯誤或逾時、供應商回 failed、做太久（TIMEOUT）、完成卻沒網址、回應壞掉／沒 video_id。
 * 不重做：成功、額度／方案限制、沒金鑰、非 Agnes 網址、手動停止、其他 4xx（被拒、找不到）、錯誤內容是內容審核／違規。
 * 交件網路錯誤／逾時可能其實已建立任務：整支重做時會多一個沒人收的任務（免費模型），換使用者不用再打一次指令。
 */
export function videoJobRetryable(result, { quota = false } = {}) {
  if (!result || result.ok) return false;
  // 12/10 retryUntilDone：額度用完也照樣隔 5 分鐘再試（額度回來就做得出來）。
  if (isQuotaError(result)) return quota === true && !NO_RETRY_TEXT.test(`${result.errorCode ?? ""} ${result.errorMessage ?? ""}`);
  if (["NO_KEY", "HOST_NOT_ALLOWED", "STOPPED"].includes(result.code)) return false;
  if (NO_RETRY_TEXT.test(`${result.errorCode ?? ""} ${result.errorMessage ?? ""}`)) return false;
  const st = result.status;
  if (Number.isInteger(st) && st >= 400 && st < 500 && st !== 408 && st !== 429) return false;
  return ["QUEUE_GAVE_UP", "RATE_LIMITED", "HTTP", "TIMEOUT", "NETWORK", "FAILED", "NO_URL", "BAD_JSON", "NO_VIDEO_ID"].includes(result.code);
}

/**
 * 冷卻與每日上限（沿用生圖的 ImageGenLimiter），多一個 release：生影片失敗時把這次的冷卻撤回（12/2 20:37「失敗不套冷卻」）。
 * 只在冷卻戳記仍是這次 accept 的那個時才撤，回到 accept 之前的值（沒有就刪掉）；之後別的指令再 accept 過就不動。
 */
export class VideoGenLimiter extends ImageGenLimiter {
  lastAccepted(chatId, senderId) { return this.last.get(`${chatId} ${senderId}`); }
  release(chatId, senderId, acceptedAt, prevAt) {
    const key = `${chatId} ${senderId}`;
    if (acceptedAt === undefined || this.last.get(key) !== acceptedAt) return false;
    if (prevAt === undefined) this.last.delete(key); else this.last.set(key, prevAt);
    this.coolNoticed.delete(key);
    return true;
  }
}

export const VIDEO_GEN_REPLY = Object.freeze({
  accepted: (refs) => `🎬 收到，影片開始做了${refs ? `（用 ${refs} 張參考圖）` : ""}，大約 1～5 分鐘，好了會回在這裡。`,
  done: (url, seconds) => `🎬 影片好了（約 ${seconds} 秒）：\n${url}\n（影片連結由 Agnes 產生，過一段時間可能會失效）`,
  usage: (prefix) => `生影片用法：${prefix} 想要的畫面描述\n例如：${prefix} 一隻柴犬在海邊奔跑，鏡頭慢慢拉遠\n回覆一張圖或 @ 群友，可以拿那張圖／對方頭貼當參考。`,
  tooLong: (n) => `描述太長了，請在 ${n} 字以內。`,
  refused: () => "這個描述不能生影片：不做色情、暴力，也不做證件、收據或截圖。",
  refFailed: () => "抓不到要拿來參考的圖（被 @ 的人的頭貼，或你回覆的那張圖），這次沒有生影片。請稍後再試，或換一張圖。",
  refTooBig: () => "要拿來參考的圖太大了，壓不下來，這次沒有生影片。請換一張小一點的圖。",
  cooldown: (s) => `生影片要等一下，${s} 秒後再試。`,
  daily: (n) => `本群今天的生影片額度（${n} 支）用完了，明天再來。`,
  dailyTotal: () => "今天大家的生影片額度用完了，明天再來。",
  busy: () => "現在有人在生影片，請稍後再試。",
  failed: () => "生影片暫時做不出來，等一下再試。",
  quota: () => "今天生影片額度用完了，明天再試。",
  queued: () => "影片排隊中，會自動重試，做好會貼上來。",
  queueBusy: () => "前一支還在排隊，等一下。",
  queueGaveUp: () => "今天 Agnes 排隊太擠，生影片做不出來，等一下再試。",
  timeout: () => "影片做太久了，這次先放棄，額度已退回，請稍後再試。",
  unavailable: () => "生影片功能暫時無法使用。",
  // 12/4 自動重做與等候隊
  waiting: (ahead) => `前面還有 ${ahead} 支影片在做，已經幫你排好隊，輪到會自動開始，做好會貼上來，不用再打一次指令。`,
  alreadyWaiting: () => "你前一支影片還在排隊，做好會貼上來，不用再打一次指令。",
  queueFull: () => "現在排隊的影片太多了，請晚一點再試。",
  retrying: () => "這次沒做成，會自動重做，做好會貼上來，不用再打一次指令。",
  gaveUp: (attempts) => `自動重做了 ${attempts} 次還是做不出來（Agnes 那邊可能太擠），額度已退回，晚一點再試。`,
});
