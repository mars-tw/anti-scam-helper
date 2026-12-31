// 士軒 11/26 20:32（Grok Bot 轉述）：「你沒有進去連結辨識是不是引流群組投資詐騙。你不要亂標註連結」；13:44「網址一律展開進去查看」。
// 根因（11/26 主機唯讀查證）：守衛用 Node 內建 fetch 抓網頁，許多正常網站（Cloudflare 防機器人）對 Node 的連線指紋回 403「Just a moment...」挑戰頁；
// 同一台主機用 curl 抓同一網址是 200、讀得到標題。結果連結內容根本沒讀到，就被標「AI 無法辨識，請管理員人工審核」。
// 本模組：Node 抓不到（例外、Cloudflare 挑戰、HTTP ≥400）時，改用系統 curl 再讀「同一跳」一次（不自動轉址，轉址仍由 expandUrlSafe 逐跳檢查內網）；
// curl 讀到才用 curl 的結果。另提供 LINE 群組／社群邀請頁的公開網頁讀取（只 GET 公開頁抓群名／介紹，不用 LINE 帳號、不加入、不建立邀請）。
// 唯讀：不寫檔；curl 輸出只進記憶體（上限 maxBytes）。
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

function privateIp(ip) {
  if (/^(?:0|10|127)\./.test(ip) || /^169\.254\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(ip) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;
  if (/^(?:22[4-9]|2[3-5]\d)\./.test(ip)) return true;
  const v6 = ip.toLowerCase();
  if (v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6)) return true;
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return mapped ? privateIp(mapped[1]) : false;
}
// RFC 5737 文件用 IP、RFC 6761 保留網域：真實網路上不存在，curl 不連（也讓測試的假網域不會真的連出去）。
const RESERVED_IP = /^(?:192\.0\.2|198\.51\.100|203\.0\.113)\./;
const RESERVED_HOST = /(?:^|\.)(?:test|example|invalid|localhost|local)$/i;

/** 解析 curl -i 的輸出（可能有多段 1xx／proxy 標頭，取最後一段）。 */
export function parseCurlOutput(buf) {
  let rest = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf ?? ""), "utf8");
  let status, headers = [];
  for (let guard = 0; guard < 5; guard++) {
    const text = rest.subarray(0, 16_384).toString("latin1");
    if (!/^HTTP\/[\d.]+\s+\d{3}/.test(text)) break;
    let end = text.indexOf("\r\n\r\n"), sep = 4;
    if (end < 0) { end = text.indexOf("\n\n"); sep = 2; }
    if (end < 0) { end = text.length; sep = 0; }
    const lines = text.slice(0, end).split(/\r?\n/);
    status = Number(lines[0].match(/^HTTP\/[\d.]+\s+(\d{3})/)[1]);
    headers = lines.slice(1).map((l) => { const i = l.indexOf(":"); return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : undefined; }).filter(Boolean);
    rest = rest.subarray(end + sep);
    if (status >= 200 || status === 0) break;
  }
  return status === undefined ? undefined : { status, headers, body: rest };
}

/** curl 回應 → 標準 Response（讓 expandUrlSafe 照原本流程讀 status／headers／body）。 */
export function curlToResponse(parsed) {
  if (!parsed || !(parsed.status >= 200 && parsed.status <= 599)) return undefined;
  const headers = new Headers();
  for (const [k, v] of parsed.headers) { try { headers.append(k, v); } catch {} }
  const response = new Response(NULL_BODY.has(parsed.status) ? null : parsed.body, { status: parsed.status, headers });
  try { Object.defineProperty(response, "via", { value: "curl" }); } catch {}
  return response;
}

/**
 * 用系統 curl 抓「一跳」（不跟轉址）。fetch 介面相容：curlFetch(url, { headers, signal })。
 * 自己再解析一次 DNS、擋內網，並用 --resolve 把連線釘在檢查過的 IP（避免 DNS 重綁）。
 */
export function createCurlFetch({ curlBin = "curl", allowReserved = false, timeoutMs = 8000, maxBytes = 300_000, resolve = lookup, spawnImpl = spawn, userAgent = BROWSER_UA } = {}) {
  return async function curlFetch(input, init = {}) {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new TypeError("curl: unsupported url");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const ips = isIP(host) ? [host] : (await resolve(host, { all: true }).catch(() => [])).map((e) => e.address);
    if (!allowReserved && RESERVED_HOST.test(host)) throw new TypeError("curl: reserved host");
    if (!ips.length || ips.some(privateIp) || (!allowReserved && ips.some((ip) => RESERVED_IP.test(ip)))) throw new TypeError("curl: blocked or unresolved host");
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    const pin = isIP(host) ? [] : ["--resolve", `${host}:${port}:${ips[0].includes(":") ? `[${ips[0]}]` : ips[0]}`];
    const secs = String(Math.max(1, Math.ceil(timeoutMs / 1000)));
    const args = ["-sS", "-i", "--compressed", "--proto", "=http,https", "--max-redirs", "0", "--max-time", secs, "--connect-timeout", secs,
      ...pin, "-A", userAgent,
      "-H", "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "-H", "Accept-Language: zh-TW,zh;q=0.9,en;q=0.8",
      "--", url.href];
    return await new Promise((done, fail) => {
      let child;
      const cmd = Array.isArray(curlBin) ? curlBin : [curlBin];
      try { child = spawnImpl(cmd[0], [...cmd.slice(1), ...args], { stdio: ["ignore", "pipe", "ignore"] }); } catch (error) { fail(error); return; }
      const chunks = []; let size = 0, over = false;
      const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, timeoutMs + 2000);
      const onAbort = () => { try { child.kill("SIGKILL"); } catch {} };
      init?.signal?.addEventListener?.("abort", onAbort, { once: true });
      child.stdout.on("data", (c) => {
        if (over) return;
        chunks.push(c); size += c.length;
        if (size >= maxBytes + 16_384) { over = true; try { child.kill("SIGKILL"); } catch {} }
      });
      child.on("error", (e) => { clearTimeout(timer); fail(e); });
      child.on("close", () => {
        clearTimeout(timer);
        init?.signal?.removeEventListener?.("abort", onAbort);
        const parsed = parseCurlOutput(Buffer.concat(chunks));
        const response = curlToResponse(parsed);
        if (response) done(response); else fail(new TypeError("curl: no response"));
      });
    });
  };
}

const isCfServer = (r) => /cloudflare/i.test(r?.headers?.get?.("server") ?? "") || Boolean(r?.headers?.has?.("cf-ray"));
/** 這個 Node 回應要不要用 curl 再讀一次：例外（undefined）、Cloudflare 挑戰標頭、Cloudflare 403/429/503、或任何 HTTP ≥400。 */
export function needsFallback(response, { anyError = true } = {}) {
  if (!response) return true;
  if (/challenge/i.test(response.headers?.get?.("cf-mitigated") ?? "")) return true;
  if (isCfServer(response) && [403, 429, 503].includes(response.status)) return true;
  return anyError ? response.status >= 400 : false;
}

/**
 * fetch 包一層：先用 Node fetch；抓不到（見 needsFallback）就用 curl 抓同一跳。
 * curl 回 2xx／3xx 才採用 curl；否則回 Node 原本的回應（Node 是例外就回 curl 的回應或丟原例外）。
 * onFallback({ url, primary, fallback, used }) 供日誌。
 */
export function withCurlFallback(primary = fetch, fallback, { onFallback, anyError = true } = {}) {
  if (typeof fallback !== "function") return primary;
  return async function fetchWithFallback(input, init) {
    let first, firstError;
    try { first = await primary(input, init); } catch (error) { firstError = error; }
    if (!needsFallback(first, { anyError })) return first;
    let second, secondError;
    try { second = await fallback(input, { ...init, signal: undefined }); } catch (error) { secondError = error; }
    const useSecond = second && second.status < 400 && !/challenge/i.test(second.headers?.get?.("cf-mitigated") ?? "");
    try { onFallback?.({ url: String(input?.href ?? input), primary: first ? first.status : "error", fallback: second ? second.status : `error:${secondError?.message ?? ""}`.slice(0, 60), used: useSecond ? "curl" : "node" }); } catch {}
    if (useSecond) { try { first?.body?.cancel?.(); } catch {} return second; }
    try { second?.body?.cancel?.(); } catch {}
    if (first) return first;
    if (second) return second;
    throw firstError ?? secondError;
  };
}

const LINE_INVITE = /^https?:\/\/(?:(?:[\w-]+\.)*line\.me\/(?:R\/)?ti\/g2?\/|openchat\.line\.me\/[a-z]{2}(?:-[a-z]{2,4})?\/(?:cover|join)\/)/i;
const meta = (html, name) => html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']{0,500})`, "i"))?.[1]
  ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']{0,500})["'][^>]*(?:property|name)=["']${name}["']`, "i"))?.[1] ?? "";
const decode = (s) => String(s ?? "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&#x27;/g, "'").trim();

/**
 * 讀 LINE 群組／社群邀請的公開網頁（line.me/ti/g、ti/g2、openchat.line.me cover/join），回 { ok, title, description, status }。
 * 只跟 line.me 網域內的轉址（最多 3 跳）；讀不到群名或介紹就 ok=false。
 */
export async function readInvitePage(url, { fetchImpl = fetch, timeoutMs = 6000, maxBytes = 200_000 } = {}) {
  if (!LINE_INVITE.test(String(url ?? ""))) return { ok: false, reason: "not-invite" };
  let target = String(url);
  for (let hop = 0; hop < 4; hop++) {
    let parsed; try { parsed = new URL(target); } catch { return { ok: false, reason: "bad-url" }; }
    if (!/^https?:$/.test(parsed.protocol) || !/(?:^|\.)line\.me$/i.test(parsed.hostname)) return { ok: false, reason: "left-line" };
    let response;
    try { response = await fetchImpl(parsed, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": BROWSER_UA, Accept: "text/html", "Accept-Language": "zh-TW,zh;q=0.9" } }); }
    catch { return { ok: false, reason: "unreachable" }; }
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { target = new URL(response.headers.get("location"), parsed).toString(); continue; }
    let html = "";
    try {
      const reader = response.body?.getReader(); const chunks = []; let size = 0;
      while (reader && size < maxBytes) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; }
      reader?.cancel().catch(() => {});
      html = Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, maxBytes).toString("utf8");
    } catch {}
    const title = decode(meta(html, "og:title")) || (response.ok ? "" : "");
    const description = decode(meta(html, "og:description") || meta(html, "description"));
    const generic = /^(?:LINE(?:\s*OPENCHAT)?|LINE\s*Open\s*Chat|OpenChat)$/i;
    const name = generic.test(title) ? "" : title;
    if (!response.ok || (!name && !description)) return { ok: false, reason: response.ok ? "no-content" : `http-${response.status}`, status: response.status };
    return { ok: true, title: name, description, status: response.status, url: parsed.toString() };
  }
  return { ok: false, reason: "too-many-redirects" };
}

const LINE_OA = /^https?:\/\/(?:lin\.ee\/|page\.line\.me\/|(?:[\w-]+\.)*line\.me\/(?:R\/)?ti\/p\/)/i;

/**
 * 讀 LINE 官方帳號公開頁（lin.ee、page.line.me、line.me/ti/p）：只 GET、只跟 line.me／lin.ee／page.line.me 網域內轉址（最多 3 跳），不加入、不用 LINE 帳號。
 * 回 { ok, title, description, status, url }；讀不到就 ok=false。
 */
export async function readLineAccountPage(url, { fetchImpl = fetch, timeoutMs = 6000, maxBytes = 200_000 } = {}) {
  if (!LINE_OA.test(String(url ?? ""))) return { ok: false, reason: "not-oa" };
  let target = String(url);
  for (let hop = 0; hop < 4; hop++) {
    let parsed; try { parsed = new URL(target); } catch { return { ok: false, reason: "bad-url" }; }
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return { ok: false, reason: "bad-url" };
    const host = parsed.hostname.toLowerCase();
    if (!(/^lin\.ee$/i.test(host) || /^page\.line\.me$/i.test(host) || /(?:^|\.)line\.me$/i.test(host))) return { ok: false, reason: "left-line" };
    let response;
    try { response = await fetchImpl(parsed, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": BROWSER_UA, Accept: "text/html", "Accept-Language": "zh-TW,zh;q=0.9" } }); }
    catch { return { ok: false, reason: "unreachable" }; }
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { target = new URL(response.headers.get("location"), parsed).toString(); continue; }
    let html = "";
    try {
      const reader = response.body?.getReader(); const chunks = []; let size = 0;
      while (reader && size < maxBytes) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; }
      reader?.cancel().catch(() => {});
      html = Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, maxBytes).toString("utf8");
    } catch {}
    const title = decode(meta(html, "og:title") || meta(html, "og:site_name")) || (response.ok ? (html.match(/<title[^>]*>([^<]{0,300})<\/title>/i)?.[1] ?? "").trim() : "");
    const description = decode(meta(html, "og:description") || meta(html, "description"));
    const generic = /^(?:LINE(?:\s*Official\s*Account)?|LINE\s*OA)?$/i;
    const name = generic.test(title) ? "" : title;
    if (!response.ok || (!name && !description)) return { ok: false, reason: response.ok ? "no-content" : `http-${response.status}`, status: response.status };
    return { ok: true, title: name, description, status: response.status, url: parsed.toString() };
  }
  return { ok: false, reason: "too-many-redirects" };
}

/** 依 Content-Type 或 <meta charset> 解碼（big5、gbk、shift_jis…；Node 內建 ICU）。不認得就用 utf-8。 */
export function decodeHtml(bytes, contentType = "") {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  const head = buf.subarray(0, 4096).toString("latin1");
  const cs = (String(contentType).match(/charset=["']?([\w-]+)/i)?.[1] ?? head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? "utf-8").toLowerCase();
  try { return new TextDecoder(cs === "big5-hkscs" ? "big5" : cs).decode(buf); } catch { return buf.toString("utf8"); }
}

/**
 * 包 fetch：每一跳若是 HTML，複製一份回應讀前 maxBytes（正確字元集解碼）放進 hops，讓呼叫端拿到「中繼頁」內容
 * （例如先顯示「包包 精品」標題、再 meta refresh 到 LINE 邀請的跳板頁）。不影響原回應。
 */
export function capturingFetch(inner, hops, { maxBytes = 200_000 } = {}) {
  return async function capture(input, init) {
    const response = await inner(input, init);
    try {
      const type = response.headers?.get?.("content-type") ?? "";
      if (Array.isArray(hops) && response.status >= 200 && response.status < 300 && /text\/html|application\/xhtml/i.test(type) && typeof response.clone === "function") {
        const copy = response.clone();
        const reader = copy.body?.getReader();
        const chunks = []; let size = 0;
        while (reader && size < maxBytes) { const { done, value } = await reader.read(); if (done) break; chunks.push(Buffer.from(value)); size += value.length; }
        reader?.cancel().catch(() => {});
        hops.push({ url: String(input?.href ?? input), html: decodeHtml(Buffer.concat(chunks).subarray(0, maxBytes), type) });
      }
    } catch {}
    return response;
  };
}
