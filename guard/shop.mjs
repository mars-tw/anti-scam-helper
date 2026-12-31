import { classifyFetch, isChallengeKind } from "./kick-scope.mjs";
// 一頁式詐騙購物站：網域特徵＋訊息文字＋（選用）安全抓頁面（不執行 JS、短逾時、限大小、拒絕內網）。
// 只輸出分數與訊號名稱，不記網址內容。
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// 大型正規電商：連結全部屬於這些網域就不判。
export const LEGIT_SHOPS = [
  "shopee.tw", "shopee.com", "shp.ee", "momoshop.com.tw", "momo.dm", "pchome.com.tw", "24h.pchome.com.tw", "coupang.com", "tw.coupang.com",
  "buy.yahoo.com", "tw.buy.yahoo.com", "tw.bid.yahoo.com", "yahoo.com", "books.com.tw", "amazon.com", "amazon.co.jp", "amzn.to", "amzn.asia",
  "rakuten.com.tw", "rakuten.co.jp", "rakuten.com", "etmall.com.tw", "friday.tw", "shopping.friday.tw", "ruten.com.tw", "pcstore.com.tw",
  "costco.com.tw", "carrefour.com.tw", "ikea.com", "uniqlo.com", "apple.com", "decathlon.tw", "nike.com", "adidas.com.tw", "taobao.com", "tmall.com",
  "aliexpress.com", "ebay.com", "zalora.com.tw", "pinkoi.com", "line.me", "shop.line.me", "gift.line.me",
  "ti.com", // 2026-10-20 德州儀器官網被誤判一頁式（成員分享開發板連結）
  "vocus.cc", // 2026-11-22 自動反思：方格子（台灣內容／付費專欄平台）文章因 .cc 與文章內名牌字樣被當一頁式可疑（覆核 OK，未發話）
  "channelnewsasia.com", "technode.com", "thinkingmachines.ai", // 2026-11-24 自動反思：成員貼 AI 新聞整理（CNA、TechNode、Thinking Machines Lab 官網），長英文單字網域被當「亂碼網域」＋文章頁名牌字樣 → 一頁式可疑（覆核 OK，未發話）
  "tca.org.tw", // 2026-12-03 自動反思：台灣會計／活動類社團法人官網（seminars 子網域的正規研討會報名頁，士軒 12/2 指出被誤標一頁式）；只放寬一頁式判斷與「外部連結」旗標，不碰超高分類別、踢人、白名單
];
const ODD_TLD = /\.(shop|store|top|xyz|vip|club|online|site|buzz|icu|cyou|sbs|cfd|life|live|fun|mom|bond|best|today|sale|deals|boutique|fashion|bags|click|link|monster|rest|quest|work|win|bid|loan|cn|cc|ws|tk|ml|ga|cf|gq)$/i;
const URL_RE = /(https?:\/\/)?(?<![\w.@-])((?:[a-z0-9-]+\.)+[a-z]{2,})(\/[^\s，。）)」』]*)?/gi;
const LUXURY = /\bLV\b|louis\s*vuitton|gucci|chanel|香奈兒|hermes|hermès|愛馬仕|prada|dior|迪奧|coach|celine|ysl|聖羅蘭|burberry|巴寶莉|balenciaga|fendi|bottega|longchamp|michael\s*kors|rolex|勞力士|名牌|精品|專櫃|正品|名品/i;
const DISCOUNT = /快閃|清倉|出清|破盤|下殺|殺到|跳樓|虧本|一折|[1-3１-３]\s*折|骨折|低至|只要\s*\$?\s*\d{2,4}|NT\$?\s*\d{2,4}(?!\d)|\$\s*\d{2,4}(?!\d)|\d{2,4}\s*元(?!\d)|大招|特賣|福利(品|社)|最後\s*\d+\s*(個|件|組)|限時|倒數|搶購|工廠直/i;
const COD = /貨到付款|貨到付|到府付款|超商取貨付款|取貨付款|先收貨後付款|不滿意.{0,4}退/;
const ORDER_FORM = /立即(訂購|搶購|下單|購買)|填寫.{0,6}(訂單|資料)|收件人|配送地址|聯絡電話.{0,10}地址|訂購數量/;

export function isLegitShop(host) {
  const h = String(host ?? "").toLowerCase().replace(/^www\./, "");
  return LEGIT_SHOPS.some((domain) => h === domain || h.endsWith(`.${domain}`));
}

/** 從（已清掉白名單連結的）文字抽出外部網址的 host 清單（去掉正規電商）。 */
export function shopLinks(text) {
  const out = [];
  for (const match of String(text ?? "").matchAll(URL_RE)) {
    const host = match[2].toLowerCase();
    if (!match[1] && !match[3]) continue; // 「abc.com」純網域字樣（沒有 http、沒有路徑）不算連結
    if (isLegitShop(host)) continue;
    out.push({ host, url: `${match[1] ? "" : "https://"}${match[0]}` });
  }
  return out;
}

/** 新聞／文章頁結構：Article／NewsArticle／BlogPosting schema、og:type article、發布時間或作者 meta。 */
export function isArticlePage(html) {
  const h = String(html ?? "");
  return /"@type"\s*:\s*\[?\s*"(News|Report|Blog|Analysis)?(Article|Posting)"/i.test(h)
    || /<meta[^>]+property=["']og:type["'][^>]+content=["']article["']/i.test(h)
    || /<meta[^>]+content=["']article["'][^>]+property=["']og:type["']/i.test(h)
    || /<meta[^>]+(property|name)=["'](article:published_time|article:author|pubdate|publishdate)["']/i.test(h);
}

/** 頁面 HTML（不執行 JS）的訊號。 */
export function pageSignals(html) {
  const text = String(html ?? "").replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const internal = (String(html ?? "").match(/<a\s[^>]*href=["'](\/|#|\.\/|[a-z]+\.html)[^"']*["']/gi) ?? []).length;
  const signals = [];
  const cod = COD.test(text);
  const luxuryLow = LUXURY.test(text) && DISCOUNT.test(text);
  // 11/5 誤判：新聞站文章頁（訂閱、「立即購買」廣告、讀者服務的「收件人」等字樣）被當單頁訂購表單。
  // 文章頁結構＋站內連結多＋沒有貨到付款／名牌低價 → 不算訂購表單。假冒 og:type article 但有貨到付款、名牌低價或連結很少的單頁仍照抓。
  const form = ORDER_FORM.test(text) && !(isArticlePage(html) && internal > 5 && !cod && !luxuryLow);
  if (cod) signals.push("頁面：貨到付款");
  if (form) signals.push("頁面：單頁訂購表單");
  if (luxuryLow) signals.push("頁面：名牌低價");
  if (internal <= 5 && form) signals.push("頁面：一頁式");
  return signals;
}

/**
 * 打分數。confident：強訊號（≥5 分，或 Meta 判 SCAM 且 ≥3 分）且 Meta 沒判 OK；unsure：≥2 分。
 * @returns {{ score:number, signals:string[], level:"confident"|"unsure"|"none" }}
 */
export function scoreScamShop({ text, links, page = [], review }) {
  if (!links?.length) return { score: 0, signals: [], level: "none" };
  const signals = [];
  let score = 0;
  const add = (points, name) => { score += points; signals.push(name); };
  const t = String(text ?? "");
  if (LUXURY.test(t) && DISCOUNT.test(t)) add(2, "名牌低價");
  else if (LUXURY.test(t) || /快閃店|大招/.test(t)) add(1, "名牌／快閃");
  if (COD.test(t)) add(2, "貨到付款");
  if (links.some((link) => ODD_TLD.test(link.host))) add(1, "可疑網域");
  if (links.some((link) => /\d{3,}|[a-z]{12,}|(-[a-z0-9]+){2,}/i.test(link.host.split(".")[0]))) add(1, "亂碼網域");
  for (const name of page) add(name === "頁面：名牌低價" ? 1 : 2, name);
  let level = "none";
  if (review !== "OK" && (score >= 5 || (review === "SCAM" && score >= 3))) level = "confident";
  else if (score >= 2) level = "unsure";
  return { score, signals, level };
}

/**
 * 11/4 誤通知：一般成員貼購物連結，只有頁面結構訊號（單頁訂購表單、一頁式），文字沒有名牌低價、貨到付款、怪網域，
 * 覆核又判 OK → 當一般購物頁，只發溫和的「勿亂下單」提醒，不貼「一頁式詐騙網站特徵」通知。只影響通知，不影響刪踢。
 */
const SHOP_PAGE_STRONG = new Set(["頁面：名牌低價", "頁面：貨到付款"]);
export function shopPageOnlyReviewOk(result, review) {
  if (!result || result.level !== "unsure" || review !== "OK") return false;
  const signals = result.signals ?? [];
  // 11/5 誤判審查 2：「頁面：貨到付款」也排除（一頁式＋單頁表單＋貨到付款是典型一頁式詐騙，覆核誤判 OK 也不能只發溫和提醒）。
  return signals.length > 0 && signals.every((name) => name.startsWith("頁面：") && !SHOP_PAGE_STRONG.has(name));
}

function privateIp(ip) {
  if (isIP(ip) === 6) return /^(::1|::|fc|fd|fe80|::ffff:(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.))/i.test(ip);
  return /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);
}

/** 安全抓頁面：只 http(s)、拒絕內網、手動跟轉址（最多 3 次）、逾時、限大小、只收 HTML。失敗回 undefined。 */
export async function fetchPageSafe(url, { timeoutMs = 5000, maxBytes = 300_000, fetchImpl = fetch, resolve = lookup } = {}) {
  let target = url;
  for (let hop = 0; hop < 4; hop++) {
    let parsed;
    try { parsed = new URL(target); } catch { return undefined; }
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return undefined;
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const ips = isIP(host) ? [host] : (await resolve(host, { all: true }).catch(() => [])).map((entry) => entry.address);
    if (ips.length === 0 || ips.some(privateIp)) return undefined;
    let response;
    try {
      response = await fetchImpl(parsed, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html" } });
    } catch { return undefined; }
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { target = new URL(response.headers.get("location"), parsed).toString(); continue; }
    if (!response.ok || !/text\/html|application\/xhtml/i.test(response.headers.get("content-type") ?? "")) return undefined;
    const reader = response.body?.getReader();
    if (!reader) return undefined;
    const chunks = [];
    let size = 0;
    while (size < maxBytes) {
      const { done, value } = await reader.read().catch(() => ({ done: true }));
      if (done) break;
      chunks.push(value); size += value.length;
    }
    reader.cancel().catch(() => {});
    return Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, maxBytes).toString("utf8");
  }
  return undefined;
}

/** 違規紀錄：只存 成員 ID → 時間戳陣列，30 天過期。 */
export function pruneOffenses(map, now = Date.now(), ttlMs = 30 * 86_400_000) {
  for (const [id, times] of Object.entries(map)) {
    const kept = (Array.isArray(times) ? times : []).filter((t) => Number.isFinite(t) && now - t < ttlMs);
    if (kept.length) map[id] = kept; else delete map[id];
  }
  return map;
}

/** 訊息裡的網址全部是正規電商（至少一個）：一般「詐騙連結刪除」也不處理。 */
export function allLinksLegit(text) {
  const hosts = [...String(text ?? "").matchAll(URL_RE)].filter((m) => m[1] || m[3]).map((m) => m[2]);
  return hosts.length > 0 && hosts.every(isLegitShop);
}

/** 唯讀展開短網址（不執行 JS、只跟 HTTP 轉址，最多 5 次，擋內網）：回 { url, html, invite }；invite＝最終網址或頁面裡寫死的 LINE 群組／社群邀請。 */
// 12/2 誤判審查（Grok Bot 裁定屬 11/26「一律打開連結檢查」）：is.gd／v.gd 被 Cloudflare 挑戰頁擋住時，
// 改用該服務官方查詢 API（forward.php?format=simple）取目的網址，再照原流程唯讀展開；查不到維持 cf-challenge（人工審核）。
// 只多一個讀取來源，不改任何判定、刪文、踢人或通知門檻。
const SHORTENER_LOOKUP_HOSTS = new Set(["is.gd", "v.gd"]);
export function shortenerLookupUrl(input) {
  let parsed;
  try { parsed = input instanceof URL ? input : new URL(input); } catch { return undefined; }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!SHORTENER_LOOKUP_HOSTS.has(host)) return undefined;
  const code = parsed.pathname.replace(/^\/+|\/+$/g, "");
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(code)) return undefined;
  return `https://${host}/forward.php?format=simple&shorturl=${encodeURIComponent(code)}`;
}
export function parseShortenerLookup(body) {
  const t = String(body ?? "").trim();
  if (!t || t.length > 2048 || /\s/.test(t)) return undefined;
  try { const u = new URL(t); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.toString() : undefined; } catch { return undefined; }
}
async function shortenerLookup(parsed, { timeoutMs, fetchImpl }) {
  const api = shortenerLookupUrl(parsed);
  if (!api) return undefined;
  try {
    const response = await fetchImpl(new URL(api), { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", Accept: "text/plain" } });
    if (!response?.ok) return undefined;
    return parseShortenerLookup(String(await response.text()).slice(0, 4096));
  } catch { return undefined; }
}

export async function expandUrlSafe(url, { timeoutMs = 5000, maxBytes = 200_000, fetchImpl = fetch, resolve = lookup, noLookup = false } = {}) {
  let target = url;
  for (let hop = 0; hop < 5; hop++) {
    let parsed;
    try { parsed = new URL(target); } catch { return undefined; }
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return undefined;
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const ips = isIP(host) ? [host] : (await resolve(host, { all: true }).catch(() => [])).map((entry) => entry.address);
    if (ips.length === 0 || ips.some(privateIp)) return undefined;
    if (/^(?:[\w-]+\.)*line\.me$/i.test(host) && /^\/(?:R\/)?ti\/g2?\//i.test(parsed.pathname)) return { url: parsed.toString(), html: "", invite: true };
    // OpenChat 封面／加入頁也算群組／社群邀請（士軒 11/5 18:21）。
    if (/^openchat\.line\.me$/i.test(host) && /^\/[a-z]{2}(?:-[a-z]{2,4})?\/(?:cover|join)\//i.test(parsed.pathname)) return { url: parsed.toString(), html: "", invite: true };
    // 11/4 18:20：短網址 302 到 LINE 官方帳號（line.me/R/ti/p/@ID、lin.ee、page.line.me）→ 停在這一跳標 lineOa，交給帶單老師 LINE@ 判斷（不再抓 LINE 頁）。
    if ((/^(?:[\w-]+\.)*line\.me$/i.test(host) && /^\/(?:R\/)?ti\/p\/@/i.test(parsed.pathname)) || /^lin\.ee$/i.test(host) || /^page\.line\.me$/i.test(host)) return { url: parsed.toString(), html: "", lineOa: true };
    let response;
    try {
      response = await fetchImpl(parsed, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", Accept: "text/html" } });
    } catch { return undefined; }
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { target = new URL(response.headers.get("location"), parsed).toString(); continue; }
    let html = "";
    const cfServer = /cloudflare/i.test(response.headers.get("server") ?? "") || response.headers.has?.("cf-ray");
    const readable = response.ok || (cfServer && [403, 429, 503].includes(response.status));
    // 12/4：其他家防機器人擋頁（401／403／405／429／503）也讀一下，只用來認出驗證牆（classifyFetch）；不拿來找邀請、不跟下一跳、不當網站內容。
    const wallCandidate = !readable && [401, 403, 405, 429, 503].includes(response.status);
    if ((readable || wallCandidate) && /text\/html|application\/xhtml/i.test(response.headers.get("content-type") ?? "")) {
      const reader = response.body?.getReader();
      const chunks = []; let size = 0;
      while (reader && size < maxBytes) { const { done, value } = await reader.read().catch(() => ({ done: true })); if (done) break; chunks.push(value); size += value.length; }
      reader?.cancel().catch(() => {});
      html = Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, maxBytes).toString("utf8");
    }
    const invite = readable && (/line\.me(?:\\?\/)+(?:R(?:\\?\/)+)?ti(?:\\?\/)+g2?(?:\\?\/)/i.test(html)
      || /openchat\.line\.me\/[a-z]{2}(?:-[a-z]{2,4})?\/(?:cover|join)\//i.test(html));
    // 短網址中繼頁用 meta refresh 或 location 轉址（不是 3xx）：再跟下一跳，免得只停在第一跳。
    // 短網址中繼頁：meta refresh、JS location、og:url／canonical（指向不同主機）都跟下一跳，避免停在短網址站卻標成 normal。
    let next = invite || !readable ? undefined : html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["']?\s*\d*\s*;?\s*url\s*=\s*['"]?([^"'>\s]+)/i)?.[1] ?? html.match(/(?:window\.)?location(?:\.href)?\s*(?:=|\.replace\(|\.assign\()\s*["'](https?:\/\/[^"']+)["']/i)?.[1];
    if (!next && !invite && html && readable) {
      const og = html.match(/property=["']og:url["'][^>]*content=["']([^"']+)/i)?.[1]
        ?? html.match(/content=["']([^"']+)["'][^>]*property=["']og:url["']/i)?.[1]
        ?? html.match(/rel=["']canonical["'][^>]*href=["']([^"']+)/i)?.[1]
        ?? html.match(/href=["']([^"']+)["'][^>]*rel=["']canonical["']/i)?.[1];
      if (og) {
        try {
          const n = new URL(og.replace(/&amp;/g, "&"), parsed);
          const same = n.hostname.replace(/^www\./i, "").toLowerCase() === host.replace(/^www\./i, "").toLowerCase();
          if (!same && /^https?:$/i.test(n.protocol)) next = n.toString();
        } catch {}
      }
    }
    if (next && hop < 4) { try { target = new URL(next.replace(/&amp;/g, "&"), parsed).toString(); continue; } catch {} }
    const headers = {}; for (const key of ["server", "cf-ray", "cf-mitigated"]) { const v = response.headers.get(key); if (v !== null) headers[key] = v; }
    const kind = classifyFetch({ status: response.status, headers, html });
    if (kind === "cf-challenge" && !noLookup) {
      const dest = await shortenerLookup(parsed, { timeoutMs, fetchImpl });
      if (dest) {
        const via = await expandUrlSafe(dest, { timeoutMs, maxBytes, fetchImpl, resolve, noLookup: true }).catch(() => undefined);
        if (via) return { ...via, lookup: "shortener-api" };
      }
    }
    // CF 挑戰頁與其他驗證牆的 html 不是網站內容：不交給後面判斷。
    return { url: parsed.toString(), html: isChallengeKind(kind) ? "" : (response.ok ? html : ""), invite, status: response.status, kind };
  }
  return undefined;
}
