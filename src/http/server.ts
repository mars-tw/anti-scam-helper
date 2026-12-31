import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { Config } from "../config.js";
import { SlidingWindowLimiter } from "../limit.js";
import { isMediaId, sniffUpload, type MediaService } from "../media/service.js";
import type { ApiTokenStore } from "./apiToken.js";
import type { MemberPictureLookup, MemberPictureResult } from "./memberPicture.js";

/** Bot avatar lookups per minute (whole server); the guard asks at most once per unknown @-mention. */
const MEMBER_PICTURES_PER_MINUTE = 20;
const MEMBER_PICTURE_BODY_MAX = 1024;

export interface WebServer {
  server: Server;
  /** Origin (http or https) must have the request's own Host and the per-process browser cookie must match; used for the WS upgrade. */
  authorizeUpgrade(request: IncomingMessage): boolean;
  /** Bot endpoint: no Origin (so never a web page) and a valid `Authorization: Bearer` token. */
  authorizeApiUpgrade(request: IncomingMessage): boolean;
}

export function createWebServer(config: Config, webRoot: string, media: MediaService, apiTokens: ApiTokenStore, memberPicture?: MemberPictureLookup): WebServer {
  const browserToken = randomBytes(32).toString("hex");
  // The Host header is deliberately not pinned, on loopback binds too (owner's decision): the service is reached
  // under whatever name or IP the user uses (reverse proxy, LAN name, tunnel). Origin must still equal the Host
  // it came in under, the cookie is required and cross-site requests are refused, but a DNS-rebinding page
  // (attacker domain resolving to this address) is same-origin with itself, so that class is not defended here.
  const mime: Record<string, string> = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
    ".webmanifest": "application/manifest+json; charset=utf-8", ".png": "image/png", ".ico": "image/x-icon",
  };

  function json(response: ServerResponse, status: number, payload: unknown): void {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(payload));
  }

  function hasBrowserCookie(request: IncomingMessage): boolean {
    const cookie = request.headers.cookie?.split(";").map((entry) => entry.trim()).find((entry) => entry.startsWith("linejs_browser="))?.slice("linejs_browser=".length) ?? "";
    return /^[a-f0-9]{64}$/.test(cookie) && timingSafeEqual(Buffer.from(cookie), Buffer.from(browserToken));
  }

  // Behind a TLS-terminating reverse proxy or tunnel the page (and so Origin) is https while this server only sees
  // plain http, so the scheme cannot be pinned; the host part must still equal the Host the request came in under.
  function sameOrigin(request: IncomingMessage): boolean {
    const { host, origin } = request.headers;
    if (!host || !origin) return false;
    try {
      const parsed = new URL(origin);
      return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.host === host.toLowerCase();
    } catch {
      return false;
    }
  }

  function authorizeUpgrade(request: IncomingMessage): boolean {
    if (!sameOrigin(request)) return false;
    return hasBrowserCookie(request);
  }

  function authorizeApiUpgrade(request: IncomingMessage): boolean {
    // Browsers always attach Origin to a WebSocket handshake; a bot does not. Refusing it keeps every
    // web page out even if the token ever leaks into one.
    if (!config.api.enabled || request.headers.origin !== undefined) return false;
    const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1];
    return bearer !== undefined && apiTokens.verify(bearer);
  }

  /** Socket address only (never X-Forwarded-For). Bot HTTP is loopback-only, even if the server is later bound more widely. */
  function isLoopback(request: IncomingMessage): boolean {
    const addr = request.socket.remoteAddress;
    return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  }

  /** Same rules as the bot WebSocket: API on, no Origin, valid bearer. Plus the caller must be on loopback. */
  function authorizeBotHttp(request: IncomingMessage): boolean {
    return authorizeApiUpgrade(request) && isLoopback(request);
  }

  // Uploads are rare and single-user: one budget for the whole (single-browser) server.
  const uploadLimiter = new SlidingWindowLimiter(config.limits.uploadsPerMinute, 60_000);
  // Separate budget so a browser session cannot spend the bot's upload slots (or the other way around).
  const botUploadLimiter = new SlidingWindowLimiter(config.limits.uploadsPerMinute, 60_000);

  async function handleUpload(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Same-origin and cookie-bound: another website must not be able to queue media for sending.
    if (!sameOrigin(request) || !hasBrowserCookie(request)) {
      json(response, 403, { code: "FORBIDDEN" });
      return;
    }
    // The declared type only picks the size budget; what the bytes really are is decided below.
    const declaredType = request.headers["content-type"] ?? "";
    const isVideo = declaredType.startsWith("video/");
    if (!isVideo && !declaredType.startsWith("image/")) {
      json(response, 415, { code: "UNSUPPORTED_MEDIA_TYPE" });
      return;
    }
    const maxBytes = isVideo ? config.limits.uploadVideoMaxBytes : config.limits.uploadMaxBytes;
    const declared = Number(request.headers["content-length"]);
    if (!Number.isSafeInteger(declared) || declared <= 0) {
      json(response, 400, { code: "INVALID_REQUEST" });
      return;
    }
    const tooLarge = (): void => {
      response.writeHead(413, { "Content-Type": "application/json; charset=utf-8", Connection: "close" });
      response.end(JSON.stringify({ code: "TOO_LARGE" }), () => request.destroy());
    };
    if (declared > maxBytes) {
      tooLarge();
      return;
    }
    if (!uploadLimiter.allow()) {
      json(response, 429, { code: "RATE_LIMITED" });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      total += chunk.length;
      // Content-Length can lie; the byte count we actually receive is what is capped.
      if (total > maxBytes) {
        tooLarge();
        return;
      }
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const detected = sniffUpload(bytes);
    if (!detected) {
      json(response, 400, { code: "INVALID_MEDIA" });
      return;
    }
    // A big video must not pass as a picture just because it was declared as a video.
    if (detected.startsWith("image/") && bytes.length > config.limits.uploadMaxBytes) {
      tooLarge();
      return;
    }
    json(response, 200, { mediaId: media.putUpload({ mime: detected, bytes }) });
  }

  /**
   * Bot-only image upload (維護者 11/27 12:11「讓他可以傳圖」).
   * Does not use the browser cookie or /media/upload; same bearer token as /api/ws, no Origin, loopback only.
   * Images (PNG/JPEG/GIF) and, since 12/2, videos (MP4/MOV), always sniffed from the bytes
   * (維護者 12/2 18:15「agnes 有免費生影片 幫我改上去小幫手讓他可以產片」). The declared type only picks the size budget,
   * same as the page upload: video/* gets uploadVideoMaxBytes, anything else uploadMaxBytes; a picture over the image budget is refused.
   */
  async function handleBotUpload(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!authorizeBotHttp(request)) {
      json(response, 403, { code: "FORBIDDEN" });
      return;
    }
    const isVideo = String(request.headers["content-type"] ?? "").startsWith("video/");
    const maxBytes = isVideo ? config.limits.uploadVideoMaxBytes : config.limits.uploadMaxBytes;
    const declared = Number(request.headers["content-length"]);
    const tooLarge = (): void => {
      response.writeHead(413, { "Content-Type": "application/json; charset=utf-8", Connection: "close" });
      response.end(JSON.stringify({ code: "TOO_LARGE" }), () => request.destroy());
    };
    if (!Number.isSafeInteger(declared) || declared <= 0) {
      json(response, 400, { code: "INVALID_REQUEST" });
      return;
    }
    if (declared > maxBytes) {
      tooLarge();
      return;
    }
    if (!botUploadLimiter.allow()) {
      json(response, 429, { code: "RATE_LIMITED" });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge();
        return;
      }
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const detected = sniffUpload(bytes);
    if (!detected) {
      json(response, 400, { code: "INVALID_MEDIA" });
      return;
    }
    // A big picture must not pass just because it was declared as a video.
    if (detected.startsWith("image/") && bytes.length > config.limits.uploadMaxBytes) {
      tooLarge();
      return;
    }
    json(response, 200, { mediaId: media.putUpload({ mime: detected, bytes }, Date.now(), { bot: true }) });
  }

  // Avatar lookups reach LINE, so they get their own small budget (bot only, not shared with uploads).
  const memberPictureLimiter = new SlidingWindowLimiter(MEMBER_PICTURES_PER_MINUTE, 60_000);
  // `MEMBER_NOT_FOUND` (not plain NOT_FOUND) so a caller can tell "no such member" from "no such endpoint" on an older server.
  const MEMBER_PICTURE_STATUS: Record<Exclude<MemberPictureResult["status"], "ok">, [number, string]> = {
    "not-found": [404, "MEMBER_NOT_FOUND"], "unknown-chat": [403, "UNKNOWN_CHAT"], "invalid": [400, "INVALID_REQUEST"], "not-ready": [503, "NOT_READY"], "failed": [502, "LOOKUP_FAILED"],
  };

  /**
   * Bot-only `POST /api/member/picture` with a small JSON body `{ chatId, memberId }` (ids never go in the URL):
   * the member's avatar id right now (維護者 12/2 20:08「要，改成 @ 誰都能馬上抓到頭貼」). Same gate as the bot upload
   * (API on, bearer, no Origin, loopback). Answers `{ pictureId }` (absent when the member has none) or `{ code }`.
   */
  async function handleMemberPicture(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!authorizeBotHttp(request)) {
      json(response, 403, { code: "FORBIDDEN" });
      return;
    }
    if (!memberPicture) {
      json(response, 503, { code: "NOT_READY" });
      return;
    }
    if (!String(request.headers["content-type"] ?? "").startsWith("application/json")) {
      json(response, 415, { code: "UNSUPPORTED_MEDIA_TYPE" });
      return;
    }
    const declared = Number(request.headers["content-length"]);
    if (!Number.isSafeInteger(declared) || declared <= 0 || declared > MEMBER_PICTURE_BODY_MAX) {
      response.writeHead(declared > MEMBER_PICTURE_BODY_MAX ? 413 : 400, { "Content-Type": "application/json; charset=utf-8", Connection: "close" });
      response.end(JSON.stringify({ code: declared > MEMBER_PICTURE_BODY_MAX ? "TOO_LARGE" : "INVALID_REQUEST" }), () => request.destroy());
      return;
    }
    if (!memberPictureLimiter.allow()) {
      json(response, 429, { code: "RATE_LIMITED" });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > MEMBER_PICTURE_BODY_MAX) {
        response.writeHead(413, { "Content-Type": "application/json; charset=utf-8", Connection: "close" });
        response.end(JSON.stringify({ code: "TOO_LARGE" }), () => request.destroy());
        return;
      }
      chunks.push(chunk);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      json(response, 400, { code: "INVALID_REQUEST" });
      return;
    }
    const { chatId, memberId } = (body ?? {}) as { chatId?: unknown; memberId?: unknown };
    if (typeof chatId !== "string" || typeof memberId !== "string") {
      json(response, 400, { code: "INVALID_REQUEST" });
      return;
    }
    const result = await memberPicture(chatId, memberId);
    if (result.status === "ok") json(response, 200, result.pictureId ? { pictureId: result.pictureId } : {});
    else json(response, MEMBER_PICTURE_STATUS[result.status][0], { code: MEMBER_PICTURE_STATUS[result.status][1] });
  }

  let webRootPath: Promise<string> | undefined;

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; manifest-src 'self'; worker-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const host = request.headers.host;
    if (!host || request.headers["sec-fetch-site"] === "cross-site") {
      json(response, 403, { code: "FORBIDDEN" });
      return;
    }
    const url = new URL(request.url ?? "/", `http://${host}`);
    if (request.method === "POST" && url.pathname === "/media/upload") {
      await handleUpload(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/media/upload") {
      await handleBotUpload(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/member/picture") {
      await handleMemberPicture(request, response);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      json(response, 405, { code: "METHOD_NOT_ALLOWED" });
      return;
    }
    if (url.pathname.startsWith("/media/")) {
      const id = url.pathname.slice("/media/".length);
      if (!hasBrowserCookie(request) || !isMediaId(id)) {
        json(response, 404, { code: "NOT_FOUND" });
        return;
      }
      try {
        const found = await media.get(id);
        if (!found) {
          json(response, 404, { code: "NOT_FOUND" });
          return;
        }
        // Sticker and avatar bytes are immutable per id; received message media and files are private
        // content and must not linger in the browser cache (the server-side LRU already avoids refetching).
        const cacheControl = id.startsWith("msg-") || id.startsWith("file-") ? "private, no-store" : "private, max-age=86400";
        const length = found.bytes.length;
        const range = byteRange(request.headers.range, length);
        // Files are whatever the sender chose (HTML, SVG, scripts): always a download, never rendered here.
        const disposition = found.filename !== undefined
          ? { "Content-Disposition": `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(found.filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}` }
          : {};
        const headers = { "Content-Type": found.mime, "Accept-Ranges": "bytes", "Cache-Control": cacheControl, ...disposition };
        if (range === "unsatisfiable") {
          response.writeHead(416, { ...headers, "Content-Range": `bytes */${length}` });
          response.end();
        } else if (range) {
          response.writeHead(206, { ...headers, "Content-Length": range.end - range.start + 1, "Content-Range": `bytes ${range.start}-${range.end}/${length}` });
          response.end(request.method === "HEAD" ? undefined : found.bytes.subarray(range.start, range.end + 1));
        } else {
          response.writeHead(200, { ...headers, "Content-Length": length });
          response.end(request.method === "HEAD" ? undefined : found.bytes);
        }
      } catch {
        json(response, 502, { code: "MEDIA_UNAVAILABLE" });
      }
      return;
    }
    try {
      // The web root does not move while the service runs; a failed lookup is retried next time.
      webRootPath ??= realpath(webRoot).catch((error: unknown) => { webRootPath = undefined; throw error; });
      const root = await webRootPath;
      const path = await realpath(resolve(root, `.${decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)}`));
      if (!path.startsWith(`${root}${sep}`) || !mime[extname(path)]) {
        json(response, 404, { code: "NOT_FOUND" });
        return;
      }
      const body = await readFile(path);
      response.setHeader("Content-Type", mime[extname(path)]!);
      // Vite names every built asset after its content hash, so a given URL never changes: the
      // browser may keep it for good. Everything else (the page itself sets the cookie) stays no-store.
      if (url.pathname.startsWith("/assets/")) response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      if (url.pathname === "/" || url.pathname === "/index.html") {
        response.setHeader("Set-Cookie", `linejs_browser=${browserToken}; HttpOnly; SameSite=Strict; Path=/`);
      }
      response.writeHead(200);
      response.end(request.method === "HEAD" ? undefined : body);
    } catch {
      json(response, 404, { code: "NOT_FOUND" });
    }
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) json(response, 500, { code: "INTERNAL_ERROR" });
      else response.destroy();
    });
  });
  return { server, authorizeUpgrade, authorizeApiUpgrade };
}

/** A single `bytes=a-b` range, which is all a media element sends; anything else is served in full. */
function byteRange(header: string | undefined, length: number): { start: number; end: number } | "unsatisfiable" | undefined {
  const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header) : null;
  if (!match || (match[1] === "" && match[2] === "")) return undefined;
  let start: number;
  let end: number;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    start = Math.max(0, length - suffix);
    end = length - 1;
    if (suffix === 0) return "unsatisfiable";
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? length - 1 : Math.min(Number(match[2]), length - 1);
  }
  return start >= length || start > end ? "unsatisfiable" : { start, end };
}
