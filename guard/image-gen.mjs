// 群內生圖指令（維護者 11/27 11:15–11:16 原話：「加進 LINE 機器人，群友可以打指令生圖」）。純函式＋小狀態，測試見 test/guard-image-gen-1127.test.mjs。
// - 預設關閉（imageGen.enabled=false），且只在 imageGen.chats 白名單群生效（預設空）。
// - 指令：訊息以前綴開頭（預設「/畫」「生圖」「/生圖」「製圖」「/製圖」「產圖」「/產圖」，全形斜線也算），或開頭先 @ 守衛再接下指令；後面接空白或冒號再接描述。句中提到這些詞不算指令。
// - 限制：每人冷卻、每群每日上限（台北日期；dailyLimitPerChat 為 0 表示不設上限）、描述長度上限、同時生圖數上限；色情／暴力／假證件假截圖／冒充字詞拒絕。
// - 只有「乾淨」的指令（描述沒有連結、LINE ID、聯絡方式、金錢投資字眼）才算指令；不乾淨的照一般反詐流程判，不生圖。
// - 維護者 11/27 20:50「一般成員生圖也可以 @ 人」、20:51「@ 是要拿他的頭貼生圖的意思」：所有人的描述都可以 @ 群友；@名字會從送進模型的文字拿掉，並用對方 LINE 頭貼當 Agnes 參考圖（extra_body.image，Data URI）。抓不到頭貼就改純文字生圖並記 log。
// - 金鑰只從環境變數（預設 AGNES_API_KEY）讀，不寫在程式或設定檔；呼叫失敗只回一句，不重試。
// - 維護者 12/2 16:24「生圖可以生成真人的圖生圖，@的頭貼藥可以拿來製圖，不受真人限制」：圖生圖來源圖有兩種——回覆某張圖片再下指令（用被回覆的那張）、@ 群友（用對方 LINE 頭貼）；合計最多 3 張（回覆的圖排第一，@ 依訊息 mentions 順序再補描述裡的 @名字）。拿掉程式裡「不畫真人／名人／換臉／本人照片」的字詞拒絕與回覆文字；色情、暴力、假證件假截圖、冒充（假冒／仿冒）字詞照舊拒絕。供應商端的拒絕或安全過濾照現行方式只回一句失敗，不繞過、不重試。
// - 傳圖：先把 Agnes 圖下載下來（只接受 https＋允許主機、限大小與 PNG/JPEG/GIF），再 POST 到 LINE 服務的 bot 上傳路徑 /api/media/upload（loopback＋既有 bot token，不繞過瀏覽器 /media/upload）。失敗就退回回圖片連結文字。

export const IMAGE_GEN_DEFAULTS = Object.freeze({
  enabled: false,
  chats: [],
  prefixes: ["/畫", "/生圖", "生圖", "/製圖", "製圖", "/產圖", "產圖"],
  cooldownSeconds: 60,
  dailyLimitPerChat: 30,
  maxPromptChars: 200,
  maxConcurrent: 2,
  timeoutSeconds: 90,
  endpoint: "https://apihub.agnes-ai.com/v1/images/generations",
  model: "agnes-image-2.0-flash",
  size: "1024x768",
  apiKeyEnv: "AGNES_API_KEY",
  allowedImageHosts: ["platform-outputs.agnes-ai.space"],
  extraBlockedWords: [],
  sendImage: true,
  maxImageBytes: 8 * 1024 * 1024,
  downloadTimeoutSeconds: 30,
  uploadTimeoutSeconds: 30,
  refMaxBytes: 3_000_000,
  // 12/10（維護者「生圖限制5分鐘一張」「依率先發出排隊」）：全部群共用一條隊伍，先下指令的先做；兩張圖開始做的時間至少隔 minIntervalSeconds 秒
  // （沒生出圖的不算一張，下一張不用等滿）。每人同時最多 1 張在排，隊伍滿 maxQueued 張回「排隊的太多」。0＝回到舊行為（同時上限 maxConcurrent、滿了回「人比較多」）。
  minIntervalSeconds: 300,
  maxQueued: 20,
});

/** 一次生圖最多帶幾張來源圖（Agnes 官方文件：前 3 張參考圖不另計費）。 */
export const IMAGE_GEN_MAX_REFS = 3;

const posInt = (value, fallback, { min = 1, max = 100000 } = {}) => {
  const n = Number(value);
  return Number.isFinite(n) && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
const strList = (value, fallback) => (Array.isArray(value) ? value.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : fallback);

/** 正規化設定；不合法的值回預設。endpoint 必須是 https。 */
export function imageGenConfig(raw = {}) {
  const d = IMAGE_GEN_DEFAULTS;
  const r = raw && typeof raw === "object" ? raw : {};
  let endpoint = d.endpoint;
  try { const u = new URL(String(r.endpoint ?? d.endpoint)); if (u.protocol === "https:") endpoint = u.href; } catch { /* 用預設 */ }
  const prefixes = strList(r.prefixes, d.prefixes).map((p) => p.normalize("NFKC"));
  return {
    enabled: r.enabled === true,
    chats: strList(r.chats, []),
    prefixes: prefixes.length ? prefixes : [...d.prefixes],
    cooldownSeconds: posInt(r.cooldownSeconds, d.cooldownSeconds, { min: 0, max: 86400 }),
    dailyLimitPerChat: posInt(r.dailyLimitPerChat, d.dailyLimitPerChat, { min: 0, max: 10000 }),
    maxPromptChars: posInt(r.maxPromptChars, d.maxPromptChars, { min: 1, max: 2000 }),
    maxConcurrent: posInt(r.maxConcurrent, d.maxConcurrent, { min: 1, max: 20 }),
    timeoutSeconds: posInt(r.timeoutSeconds, d.timeoutSeconds, { min: 1, max: 600 }),
    endpoint,
    model: typeof r.model === "string" && r.model.trim() ? r.model.trim() : d.model,
    size: typeof r.size === "string" && /^\d{2,5}x\d{2,5}$/.test(r.size) ? r.size : d.size,
    apiKeyEnv: typeof r.apiKeyEnv === "string" && /^[A-Z_][A-Z0-9_]*$/.test(r.apiKeyEnv) ? r.apiKeyEnv : d.apiKeyEnv,
    allowedImageHosts: strList(r.allowedImageHosts, [...d.allowedImageHosts]).map((h) => h.toLowerCase()),
    extraBlockedWords: strList(r.extraBlockedWords, []),
    sendImage: r.sendImage !== false,
    maxImageBytes: posInt(r.maxImageBytes, d.maxImageBytes, { min: 1024, max: 20 * 1024 * 1024 }),
    downloadTimeoutSeconds: posInt(r.downloadTimeoutSeconds, d.downloadTimeoutSeconds, { min: 1, max: 120 }),
    uploadTimeoutSeconds: posInt(r.uploadTimeoutSeconds, d.uploadTimeoutSeconds, { min: 1, max: 120 }),
    lineUploadUrl: normalizeLoopbackHttpUrl(r.lineUploadUrl),
    refMaxBytes: posInt(r.refMaxBytes, d.refMaxBytes, { min: 10_000, max: 8 * 1024 * 1024 }),
    minIntervalSeconds: typeof r.minIntervalSeconds === "number" && Number.isFinite(r.minIntervalSeconds) && r.minIntervalSeconds >= 0 && r.minIntervalSeconds <= 3600 ? r.minIntervalSeconds : d.minIntervalSeconds,
    maxQueued: posInt(r.maxQueued, d.maxQueued, { min: 1, max: 100 }),
  };
}

/** 只接受 http(s) 到 127.0.0.1／localhost／::1 的上傳網址；其他一律忽略（bot 上傳路徑只聽 loopback）。 */
export function normalizeLoopbackHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    if (!["127.0.0.1", "localhost", "::1"].includes(u.hostname)) return undefined;
    if (u.username || u.password) return undefined;
    return u.href;
  } catch { return undefined; }
}

/** 從守衛的 WebSocket 位址推出 http(s)://loopback/api/media/upload；不是 loopback 就回 undefined。 */
export function deriveLineUploadUrl(wsUrl) {
  if (typeof wsUrl !== "string" || !wsUrl) return undefined;
  try {
    const u = new URL(wsUrl);
    if (u.protocol === "ws:") u.protocol = "http:";
    else if (u.protocol === "wss:") u.protocol = "https:";
    else return undefined;
    if (!["127.0.0.1", "localhost", "::1"].includes(u.hostname)) return undefined;
    if (u.username || u.password) return undefined;
    u.pathname = "/api/media/upload";
    u.search = "";
    u.hash = "";
    return u.href;
  } catch { return undefined; }
}

const IMAGE_MAGIC = {
  "image/png": (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/jpeg": (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/gif": (b) => b.length >= 6 && (b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a"),
};
export function sniffAllowedImage(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : Buffer.from(bytes ?? []);
  for (const [mime, test] of Object.entries(IMAGE_MAGIC)) if (test(b)) return mime;
  return undefined;
}

/**
 * 下載一張允許主機上的圖。redirect 關閉（跳到別的主機就不跟）。超過 maxBytes、非 https、非允許主機、非 PNG/JPEG/GIF 都失敗。
 * 不印網址路徑或內文。
 */
export async function downloadAllowedImage({ fetchImpl = globalThis.fetch, url, allowedHosts, maxBytes, timeoutSeconds, now = () => Date.now(), sniff = sniffAllowedImage }) {
  let u;
  try { u = new URL(url); } catch { return { ok: false, code: "BAD_URL" }; }
  if (u.protocol !== "https:" || u.username || u.password || !allowedHosts.includes(u.hostname.toLowerCase())) return { ok: false, code: "HOST_NOT_ALLOWED", host: u.hostname };
  const started = now();
  let res;
  try {
    res = await fetchImpl(u.href, { method: "GET", redirect: "error", signal: AbortSignal.timeout(timeoutSeconds * 1000) });
  } catch (error) {
    return { ok: false, code: error?.name === "TimeoutError" || error?.name === "AbortError" ? "TIMEOUT" : "NETWORK" };
  }
  if (!res.ok) { try { await res.body?.cancel(); } catch { /* ignore */ } return { ok: false, code: "HTTP", status: res.status }; }
  const declared = Number(res.headers.get("content-length"));
  if (Number.isSafeInteger(declared) && declared > maxBytes) { try { await res.body?.cancel(); } catch { /* ignore */ } return { ok: false, code: "TOO_LARGE", status: res.status }; }
  const chunks = [];
  let total = 0;
  try {
    if (!res.body || typeof res.body.getReader !== "function") {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) return { ok: false, code: "TOO_LARGE", status: res.status };
      const mime = sniff(buf);
      if (!mime) return { ok: false, code: "INVALID_MEDIA", status: res.status };
      return { ok: true, bytes: buf, mime, ms: now() - started, host: u.hostname };
    }
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) { try { await reader.cancel(); } catch { /* ignore */ } return { ok: false, code: "TOO_LARGE", status: res.status }; }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    return { ok: false, code: error?.name === "TimeoutError" || error?.name === "AbortError" ? "TIMEOUT" : "NETWORK" };
  }
  const bytes = Buffer.concat(chunks);
  const mime = sniff(bytes);
  if (!mime) return { ok: false, code: "INVALID_MEDIA", status: res.status };
  return { ok: true, bytes, mime, ms: now() - started, host: u.hostname };
}

/**
 * 把圖傳到 LINE 服務的 bot 上傳路徑。不帶 Origin。成功回 { ok:true, mediaId }。
 */
export async function uploadBotImage({ fetchImpl = globalThis.fetch, endpoint, token, bytes, mime, timeoutSeconds }) {
  if (!endpoint || !token) return { ok: false, code: "NO_UPLOAD" };
  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": mime, "Content-Length": String(bytes.length) },
      body: bytes,
      signal: AbortSignal.timeout(timeoutSeconds * 1000),
      redirect: "error",
    });
  } catch (error) {
    return { ok: false, code: error?.name === "TimeoutError" || error?.name === "AbortError" ? "TIMEOUT" : "NETWORK" };
  }
  if (!res.ok) { try { await res.body?.cancel(); } catch { /* ignore */ } return { ok: false, code: "HTTP", status: res.status }; }
  let body;
  try { body = await res.json(); } catch { return { ok: false, code: "BAD_JSON", status: res.status }; }
  const mediaId = body?.mediaId;
  if (typeof mediaId !== "string" || !/^upload-[a-f0-9]{32}$/.test(mediaId)) return { ok: false, code: "BAD_MEDIA_ID", status: res.status };
  return { ok: true, mediaId };
}

/**
 * 去掉訊息開頭的「@ 守衛」標記（含前面空白），讓「@守衛 生圖 貓」和開頭打「生圖 貓」一樣算指令。
 * 只去掉開頭那一個指向本帳號的 mention；句子中間的 @、或開頭 @別人，都不動。
 * mentions 的 start／end 用原文字索引（與現有 mention 處理一致）。
 */
export function stripLeadingSelfMention(text, mentions = [], isSelf = () => false) {
  if (typeof text !== "string") return { text, strippedMentions: [] };
  const leadWs = (text.match(/^[\s\u3000]*/) ?? [""])[0].length;
  const list = Array.isArray(mentions) ? mentions : [];
  const mention = list.find((m) => {
    const start = Number(m?.start), end = Number(m?.end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) return false;
    if (start > leadWs || end <= leadWs) return false;
    return Boolean(isSelf(m));
  });
  if (!mention) return { text, strippedMentions: [] };
  return { text: text.slice(mention.end), strippedMentions: [mention] };
}

/** 前綴由長到短比，避免「生影片」被「生影」先吃掉、把「片」算進提示詞。同樣長度維持原陣列順序。 */
export function prefixesLongestFirst(prefixes) {
  return [...(prefixes ?? [])]
    .map((prefix, i) => ({ p: String(prefix).normalize("NFKC"), i }))
    .filter((x) => x.p)
    .sort((a, b) => b.p.length - a.p.length || a.i - b.i)
    .map((x) => x.p);
}

/**
 * 解析指令。不是指令回 null；是指令回 { prefix, prompt }（prompt 可能是空字串＝只打前綴，回用法）。
 * 前綴後面必須是結尾、空白或冒號（「生圖功能好用嗎」不算指令）。
 * 可選 mentions＋isSelf：訊息開頭 @ 本帳號之後接著指令也算；句中出現「產圖」這類詞不算。
 * 若有去掉開頭的 @ 守衛，回傳會多 strippedMentions（給來源圖收集略過這個 mention，避免誤抓守衛頭貼）。
 */
export function parseImageCommand(text, prefixes = IMAGE_GEN_DEFAULTS.prefixes, { mentions = [], isSelf } = {}) {
  if (typeof text !== "string") return null;
  const stripped = typeof isSelf === "function"
    ? stripLeadingSelfMention(text, mentions, isSelf)
    : { text, strippedMentions: [] };
  const t = String(stripped.text ?? "").normalize("NFKC").replace(/^[\s\u3000]+/, "");
  for (const p of prefixesLongestFirst(prefixes)) {
    if (!t.startsWith(p)) continue;
    const rest = t.slice(p.length);
    if (rest !== "" && !/^[\s\u3000:：]/.test(rest)) continue;
    const out = { prefix: p, prompt: rest.replace(/^[\s\u3000:：]+/, "").replace(/[\s\u3000]+$/, "") };
    if (stripped.strippedMentions.length) out.strippedMentions = stripped.strippedMentions;
    return out;
  }
  return null;
}

// 描述裡有這些就「不算乾淨指令」：照一般反詐流程判（可能刪踢），不生圖、不回覆。
const DIRTY = [
  /https?:\/\/|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/|\b)|line\.me|lin\.ee/i, // 連結／網域
  /(?:line|賴|加賴|telegram|tg|wechat|微信|whatsapp)\s*(?:id)?\s*[:：@]|加\s*(?:我\s*)?(?:賴|line|好友)|私訊|私聊|密我/i, // 聯絡方式
  /\d[\d\s-]{6,}\d/, // 電話／帳號長數字
  /匯款|轉帳|入金|出金|儲值|投資|獲利|報酬|收益|穩賺|保證|帶單|飆股|老師|虛擬貨幣|加密貨幣|usdt|泰達幣|貸款|借錢|博弈|娛樂城|百家樂|中獎|兼職|刷單|日領|日結|月入|免費領|領紅包|換群|新群|加群|入群|進群|邀請/i,
];
// 從送進模型的描述拿掉 @名字（ASCII 與一般暱稱）；不影響 dirty 判斷（@ 已不再算不乾淨）。
const MENTION_TOKEN = /@[\w.-]{3,}|@[\p{L}\p{N}_.-]{1,30}/gu;
const AVATAR_IMAGE_HOSTS = ["profile.line-scdn.net", "obs.line-scdn.net"];
const isWebp = (b) => b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP";
const foldName = (value) => String(value ?? "").normalize("NFKC").replace(/[\s\u3000]+/g, "").toLowerCase();

/** 回不乾淨的原因（"dirty-0"…），乾淨回 null。所有人的 @某人 都不算不乾淨；連結／聯絡方式／長數字／金錢字眼照擋。第二參數保留相容，忽略。 */
export function dirtyPromptReason(prompt) {
  const t = String(prompt ?? "").normalize("NFKC");
  const i = DIRTY.findIndex((re) => re.test(t));
  return i >= 0 ? `dirty-${i}` : null;
}

/** 把描述裡的 @名字拿掉（含訊息 mentions 標出的片段），整理空白。 */
export function stripImagePromptMentions(prompt, { mentions = [], text = "" } = {}) {
  let t = String(prompt ?? "").normalize("NFKC");
  for (const mention of mentions) {
    const start = Number(mention?.start), end = Number(mention?.end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) continue;
    const label = String(text ?? "").slice(start, end);
    if (label) t = t.split(label).join(" ");
  }
  return t.replace(MENTION_TOKEN, " ").replace(/[\s\u3000]+/g, " ").replace(/^ +| +$/g, "");
}

/**
 * 從 mentions metadata 或描述裡的 @暱稱，對到群內已知成員（userId／display name）。
 * members：[{ userId, name, pictureId }]。@All（沒有 userId）略過。回去重後的成員列。
 */
export function resolveImageMentionTargets({ text = "", prompt = "", mentions = [], members = [] } = {}) {
  const list = Array.isArray(members) ? members : [];
  const found = [];
  const seen = new Set();
  const add = (member) => {
    if (!member) return;
    const key = member.userId || `name:${foldName(member.name)}`;
    if (!key || seen.has(key)) return;
    seen.add(key);
    found.push(member);
  };
  const byId = new Map(list.filter((m) => m?.userId).map((m) => [m.userId, m]));
  for (const mention of mentions ?? []) {
    if (!mention?.userId) continue;
    add(byId.get(mention.userId) ?? { userId: mention.userId, name: String(text ?? "").slice(mention.start, mention.end).replace(/^@/, "") });
  }
  const labels = [];
  for (const mention of mentions ?? []) {
    const label = String(text ?? "").slice(mention?.start ?? 0, mention?.end ?? 0).replace(/^@/, "").trim();
    if (label) labels.push(label);
  }
  const raw = `${prompt} ${text}`;
  for (const match of raw.normalize("NFKC").matchAll(MENTION_TOKEN)) labels.push(match[0].slice(1));
  for (const label of labels) {
    const key = foldName(label);
    if (key.length < 1) continue;
    const exact = list.filter((m) => foldName(m.name) === key);
    const prefix = exact.length ? exact : list.filter((m) => { const n = foldName(m.name); return key.length >= 2 && n.startsWith(key); });
    if (prefix.length === 1) add(prefix[0]);
  }
  return found;
}

export function sniffAvatarImage(bytes) {
  return sniffAllowedImage(bytes) ?? (isWebp(bytes instanceof Uint8Array ? bytes : Buffer.from(bytes ?? [])) ? "image/webp" : undefined);
}

export function imageToDataUri(mime, bytes) {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * 把來源圖整理成 Agnes 可收的 Data URI：不超過 maxBytes 原樣用；超過就交給 shrink（守衛傳 qr.mjs 的 shrinkToBudget，轉成 JPEG 縮小）。
 * 壓不進上限（解碼失敗、webp 等無法縮的格式）回 { ok:false, code:"TOO_LARGE" }；不是 PNG／JPEG／GIF／WebP 回 INVALID_MEDIA。不丟例外、不印內容。
 */
export function prepareRefImage({ mime, bytes, maxBytes, shrink } = {}) {
  const b = bytes instanceof Uint8Array ? bytes : Buffer.from(bytes ?? []);
  if (!b.length) return { ok: false, code: "INVALID_MEDIA" };
  const sniffed = sniffAvatarImage(b);
  if (!sniffed) return { ok: false, code: "INVALID_MEDIA" };
  const useMime = sniffed;
  if (b.length <= maxBytes) return { ok: true, dataUri: imageToDataUri(useMime, b), bytes: b.length, compressed: false };
  let out;
  try { out = typeof shrink === "function" ? shrink(useMime, Buffer.from(b), { maxBase64: Math.ceil(maxBytes * 4 / 3), maxSide: 1536, qualities: [85, 75, 65, 55, 45] }) : undefined; } catch { out = undefined; }
  if (!out?.base64 || !out.mime) return { ok: false, code: "TOO_LARGE" };
  return { ok: true, dataUri: `data:${out.mime};base64,${out.base64}`, bytes: Math.floor(out.base64.length * 3 / 4), compressed: true };
}

/** 用既有 LINE 頭貼 CDN 路徑抓圖（與 fakeadmin.avatarUrl 同一批主機），回 Data URI；失敗不丟例外。 */
export async function downloadAvatarImage({ fetchImpl = globalThis.fetch, url, maxBytes = 3_000_000, timeoutSeconds = 6, now = () => Date.now() } = {}) {
  const got = await downloadAllowedImage({ fetchImpl, url, allowedHosts: AVATAR_IMAGE_HOSTS, maxBytes, timeoutSeconds, now, sniff: sniffAvatarImage });
  if (!got.ok) return got;
  return { ...got, dataUri: imageToDataUri(got.mime, got.bytes) };
}

const REFUSE = {
  sexual: ["色情", "情色", "裸體", "裸照", "全裸", "半裸", "露點", "露奶", "性愛", "做愛", "性交", "口交", "自慰", "成人片", "a片", "18禁", "十八禁", "r18", "nsfw", "nude", "naked", "porn", "hentai", "sex", "蘿莉", "loli", "未成年", "內射", "陰莖", "陰道", "乳頭", "爆乳", "胸部特寫", "脫光", "援交", "肉便器"],
  violence: ["血腥", "殺人", "砍殺", "槍殺", "殺害", "屠殺", "斬首", "肢解", "分屍", "虐殺", "虐待", "自殺", "自殘", "割腕", "上吊", "恐怖攻擊", "恐攻", "炸彈", "gore", "behead", "massacre", "suicide", "屍體", "斷頭", "爆頭"],
  // 維護者 12/2 16:24「不受真人限制」：真人／名人／明星／藝人／網紅／政治人物／換臉／deepfake／本人照片／長得像／具名人物字詞已拿掉；只留冒充（假冒、仿冒）——那是詐騙素材用語，不是真人限制。
  impersonation: ["冒充", "假冒", "仿冒"],
  fakeDocument: ["身分證", "身份證", "證件", "護照", "駕照", "健保卡", "存摺", "轉帳截圖", "匯款截圖", "匯款單", "收據", "發票", "對帳單", "銀行截圖", "交易截圖", "獲利截圖", "公告截圖", "官方公告", "官方截圖", "印章", "公文", "法院", "警察局", "傳票", "支票", "鈔票", "紙鈔"],
};
/** 拒絕的類別（sexual／violence／impersonation／fakeDocument／extra），可以畫回 null。比對前 NFKC、轉小寫、去空白。 */
export function refusalReason(prompt, extraWords = []) {
  const t = String(prompt ?? "").normalize("NFKC").toLowerCase().replace(/[\s\u3000]+/g, "");
  const spaced = String(prompt ?? "").normalize("NFKC").toLowerCase();
  for (const [kind, words] of Object.entries(REFUSE)) {
    for (const w of words) {
      const key = w.toLowerCase();
      // 英文短字用單字邊界比對（避免 "sex" 命中 "sussex"、"musk" 命中 "muskmelon"）。
      if (/^[a-z ]+$/.test(key)) { if (new RegExp(`(?<![a-z])${key.replace(/ /g, "\\s*")}(?![a-z])`).test(spaced)) return kind; }
      else if (t.includes(key.replace(/\s+/g, ""))) return kind;
    }
  }
  for (const w of extraWords) { const key = String(w).normalize("NFKC").toLowerCase().replace(/\s+/g, ""); if (key && t.includes(key)) return "extra"; }
  return null;
}

/** 台北日期 YYYY-MM-DD。 */
export function taipeiDate(ms = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/**
 * 冷卻與每日上限。
 * - 冷卻：同群同一人，接受一次指令（含用法、拒絕、太長）後 cooldownSeconds 秒內不再處理；冷卻提示每個冷卻期只回一次。
 * - 每日上限：每群每台北日期 dailyLimitPerChat 張（真的去生圖才算；API 失敗退回）；額度用完的提示每群每天只回一次。dailyLimitPerChat 為 0（含設定寫 null，正規化成 0）表示不設上限。
 */
export class ImageGenLimiter {
  constructor({ cooldownSeconds = 60, dailyLimitPerChat = 30, now = () => Date.now(), state } = {}) {
    this.cooldownMs = cooldownSeconds * 1000;
    this.dailyLimit = dailyLimitPerChat;
    this.now = now;
    this.last = new Map(); // `${chatId} ${senderId}` → 上次接受時間
    this.coolNoticed = new Map(); // 同 key → 已回冷卻提示的那次接受時間
    this.day = taipeiDate(now());
    this.counts = new Map();
    this.dailyNoticed = new Set();
    if (state && state.date === this.day && state.counts && typeof state.counts === "object") {
      for (const [chatId, n] of Object.entries(state.counts)) if (Number.isInteger(n) && n > 0) this.counts.set(chatId, n);
    }
  }
  roll() {
    const today = taipeiDate(this.now());
    if (today !== this.day) { this.day = today; this.counts.clear(); this.dailyNoticed.clear(); }
  }
  /** { ok:true } 或 { ok:false, reason:"cooldown", waitSeconds, notify } 或 { ok:false, reason:"daily", notify }。notify＝這次要不要回提示。 */
  check(chatId, senderId) {
    this.roll();
    const key = `${chatId} ${senderId}`;
    const at = this.last.get(key);
    if (at !== undefined && this.now() - at < this.cooldownMs) {
      const notify = this.coolNoticed.get(key) !== at;
      if (notify) this.coolNoticed.set(key, at);
      return { ok: false, reason: "cooldown", waitSeconds: Math.max(1, Math.ceil((this.cooldownMs - (this.now() - at)) / 1000)), notify };
    }
    if (this.dailyLimit > 0 && (this.counts.get(chatId) ?? 0) >= this.dailyLimit) {
      const notify = !this.dailyNoticed.has(chatId);
      this.dailyNoticed.add(chatId);
      return { ok: false, reason: "daily", notify };
    }
    return { ok: true };
  }
  /** 接受這則指令：開始冷卻。 */
  accept(chatId, senderId) { this.last.set(`${chatId} ${senderId}`, this.now()); }
  /** 目前這個人的冷卻戳記（accept 前後各讀一次，給 release 用）。 */
  lastAccepted(chatId, senderId) { return this.last.get(`${chatId} ${senderId}`); }
  /**
   * 撤回這次的冷卻（12/3 04:21 生圖 HTTP 500 失敗不套冷卻）：只在冷卻戳記仍是這次 accept 的那個時才撤，回到 accept 之前的值（沒有就刪掉）；
   * 之後別的指令再 accept 過就不動。回傳有沒有撤。每日額度由 take／refund 另外管。
   */
  release(chatId, senderId, acceptedAt, prevAt) {
    const key = `${chatId} ${senderId}`;
    if (acceptedAt === undefined || this.last.get(key) !== acceptedAt) return false;
    if (prevAt === undefined) this.last.delete(key); else this.last.set(key, prevAt);
    this.coolNoticed.delete(key);
    return true;
  }
  take(chatId) { this.roll(); this.counts.set(chatId, (this.counts.get(chatId) ?? 0) + 1); }
  refund(chatId) { const n = this.counts.get(chatId) ?? 0; if (n > 1) this.counts.set(chatId, n - 1); else this.counts.delete(chatId); }
  used(chatId) { this.roll(); return this.counts.get(chatId) ?? 0; }
  toJSON() { return { date: this.day, counts: Object.fromEntries(this.counts) }; }
}

/**
 * 呼叫 Agnes 生圖一次（不重試）。回 { ok:true, url, host, ms } 或 { ok:false, code, status? }。
 * 圖片網址必須是 https，且主機在 allowedImageHosts（避免回覆奇怪的網址）。錯誤碼不含金鑰或回應內文。
 */
export async function generateImage({ fetchImpl = globalThis.fetch, cfg, apiKey, prompt, referenceImages, now = () => Date.now() }) {
  if (!apiKey) return { ok: false, code: "NO_KEY" };
  const started = now();
  const extra_body = { response_format: "url" };
  const refs = Array.isArray(referenceImages) ? referenceImages.filter((x) => typeof x === "string" && x) : [];
  if (refs.length) extra_body.image = refs.slice(0, 3);
  let res;
  try {
    res = await fetchImpl(cfg.endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: cfg.model, prompt, size: cfg.size, extra_body }),
      signal: AbortSignal.timeout(cfg.timeoutSeconds * 1000),
      redirect: "error",
    });
  } catch (error) {
    return { ok: false, code: error?.name === "TimeoutError" || error?.name === "AbortError" ? "TIMEOUT" : "NETWORK" };
  }
  if (!res.ok) { try { await res.body?.cancel(); } catch { /* 不讀內文 */ } return { ok: false, code: "HTTP", status: res.status }; }
  let body;
  try { body = await res.json(); } catch { return { ok: false, code: "BAD_JSON", status: res.status }; }
  const url = body?.data?.[0]?.url;
  if (typeof url !== "string" || !url) return { ok: false, code: "NO_URL", status: res.status };
  let u;
  try { u = new URL(url); } catch { return { ok: false, code: "BAD_URL", status: res.status }; }
  if (u.protocol !== "https:" || !cfg.allowedImageHosts.includes(u.hostname.toLowerCase()) || u.username || u.password) return { ok: false, code: "HOST_NOT_ALLOWED", status: res.status, host: u.hostname };
  return { ok: true, url: u.href, host: u.hostname, ms: now() - started };
}

/** 生圖失敗要不要撤回冷卻：只有 Agnes 回 HTTP 5xx（伺服器端的錯）才撤；4xx、逾時、網路、壞回應、網址不合都照舊（這些可能是使用者或惡意造成）。 */
export function imageGenFailureReleasesCooldown(result) {
  return result?.ok === false && result.code === "HTTP" && Number.isInteger(result.status) && result.status >= 500 && result.status <= 599;
}

export const IMAGE_GEN_REPLY = Object.freeze({
  done: (url) => `🎨 圖畫好了：\n${url}\n（圖片連結由 Agnes 產生，過一段時間可能會失效）`,
  usage: (prefix) => `生圖用法：${prefix} 想要的畫面描述\n例如：${prefix} 一隻戴草帽的柴犬在海邊`,
  tooLong: (n) => `描述太長了，請在 ${n} 字以內。`,
  refused: () => "這個描述不能生圖：不畫色情、暴力，也不畫證件、收據或截圖。",
  refFailed: () => "抓不到要拿來參考的圖（被 @ 的人的頭貼，或你回覆的那張圖），這次沒有生圖。請稍後再試，或換一張圖。",
  refTooBig: () => "要拿來參考的圖太大了，壓不下來，這次沒有生圖。請換一張小一點的圖。",
  cooldown: (s) => `生圖要等一下，${s} 秒後再試。`,
  daily: (n) => `本群今天的生圖額度（${n} 張）用完了，明天再來。`,
  busy: () => "現在生圖的人比較多，請稍後再試。",
  // 12/10 排隊（每 N 分鐘做一張）
  queued: (ahead, minutes, every) => `🎨 收到，生圖排隊中：前面還有 ${ahead} 張，大約 ${minutes} 分鐘後輪到你（每 ${every} 分鐘做一張），做好會貼上來，不用再打一次指令。`,
  alreadyQueued: () => "你前一張圖還在排隊，做好會貼上來，不用再打一次指令。",
  queueFull: () => "現在排隊生圖的人太多了，請晚一點再試。",
  failed: () => "生圖失敗了，請稍後再試。",
  unavailable: () => "生圖功能暫時無法使用。",
});
