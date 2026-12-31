// @ 頭貼即時查（維護者 12/2 20:08「要，改成 @ 誰都能馬上抓到頭貼，改好可以重啟 LINE」）。
// 起因：20:04「/影片 @某人」回 no-picture——守衛 memberProfiles 與 LINE provider 的頭像都只在記憶體，對方沒在守衛面前講過話就沒有 pictureId。
// 做法：生圖／生影片要用 @ 的頭貼、手上沒有 pictureId 時，向 LINE 服務的 bot 端點 POST /api/member/picture（loopback＋既有 bot token，無 Origin）即時查一次。
// - 查到：放進快取（也回寫守衛的 memberProfiles），之後不再問。
// - 查無／對方沒頭貼：負快取 10 分鐘，回失敗並提示「請對方先在群裡講一句話再試」。
// - 端點不存在（舊版 LINE：404 無 NOT_FOUND code、405）或連不到：退回現行行為（no-picture），10 分鐘內不再打；LINE 忙（429／502／503／逾時）退 1 分鐘。
// - 不丟例外；同一人同時多個查詢共用一次；日誌由呼叫端只記 id 前綴。
import { deriveLineUploadUrl } from "./image-gen.mjs";

export const AVATAR_LOOKUP_DEFAULTS = Object.freeze({
  timeoutSeconds: 6,
  positiveTtlMs: 6 * 60 * 60_000,
  negativeTtlMs: 10 * 60_000,
  downBackoffMs: 10 * 60_000,
  busyBackoffMs: 60_000,
  maxEntries: 2000,
});

const PICTURE_ID = /^avatar-[po]-[A-Za-z0-9_-]{8,200}$/; // 與 LINE media AVATAR_ID、fakeadmin.avatarUrl 同格式
const MEMBER_ID = /^[pu][0-9a-f]{32}$/;

/** 從守衛的 WebSocket 位址推出 http://loopback/api/member/picture；不是 loopback 就回 undefined。 */
export function deriveLineMemberPictureUrl(wsUrl) {
  const upload = deriveLineUploadUrl(wsUrl);
  if (!upload) return undefined;
  const u = new URL(upload);
  u.pathname = "/api/member/picture";
  return u.href;
}

/** 只回日誌用的前綴（例：p1a2b3…），不寫完整 id。 */
export function idPrefix(id) {
  return typeof id === "string" && id ? `${id.slice(0, 5)}…` : undefined;
}

/**
 * 問 LINE 服務一次。回：
 * { ok:true, pictureId } 找到；{ ok:true } 是成員但沒頭貼；
 * { ok:false, code:"NOT_FOUND" } 查無此人／不在這個社群（LINE 回 404＋code MEMBER_NOT_FOUND）；
 * { ok:false, code:"UNAVAILABLE", status? } 端點不存在（404 無 code、405）或連不到（舊版 LINE、LINE 重啟中）；
 * { ok:false, code:"BUSY", status } 429／502／503／逾時；其他 { ok:false, code:"HTTP"|"BAD_JSON"|"BAD_ID"|"NO_ENDPOINT", status }。
 * 不丟例外，不印 id、token。
 */
export async function fetchMemberPicture({ fetchImpl = globalThis.fetch, endpoint, token, chatId, memberId, timeoutSeconds = AVATAR_LOOKUP_DEFAULTS.timeoutSeconds }) {
  if (!endpoint || !token) return { ok: false, code: "NO_ENDPOINT" };
  if (typeof chatId !== "string" || !chatId || !MEMBER_ID.test(String(memberId ?? ""))) return { ok: false, code: "BAD_ID" };
  const body = JSON.stringify({ chatId, memberId });
  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) },
      body,
      signal: AbortSignal.timeout(timeoutSeconds * 1000),
      redirect: "error",
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") return { ok: false, code: "BUSY", reason: "timeout" };
    return { ok: false, code: "UNAVAILABLE", reason: "network" };
  }
  let json;
  try { json = await res.json(); } catch { json = undefined; }
  if (res.status === 200) {
    if (!json || typeof json !== "object") return { ok: false, code: "BAD_JSON", status: 200 };
    if (json.pictureId === undefined) return { ok: true };
    return typeof json.pictureId === "string" && PICTURE_ID.test(json.pictureId) ? { ok: true, pictureId: json.pictureId } : { ok: false, code: "BAD_JSON", status: 200 };
  }
  if (res.status === 404 && json?.code === "MEMBER_NOT_FOUND") return { ok: false, code: "NOT_FOUND", status: 404 };
  if (res.status === 404 || res.status === 405) return { ok: false, code: "UNAVAILABLE", status: res.status };
  if (res.status === 429 || res.status === 502 || res.status === 503) return { ok: false, code: "BUSY", status: res.status };
  return { ok: false, code: "HTTP", status: res.status };
}

/**
 * 快取＋退避＋同人併查。lookup(chatId, memberId) 就是 fetchMemberPicture 綁好 endpoint／token 的版本。
 * resolve() 回 { pictureId, source:"cache"|"live" } 或 { pictureId:undefined, reason }；reason：
 * "none"（查無／沒頭貼，負快取）、"down"（端點不在／連不到，退避中）、"busy"、"error"。永不丟例外。
 */
export class AvatarLookup {
  constructor({ lookup, now = () => Date.now(), ...opts } = {}) {
    this.lookup = lookup;
    this.now = now;
    this.cfg = { ...AVATAR_LOOKUP_DEFAULTS, ...opts };
    this.cache = new Map(); // `${chatId} ${memberId}` → { pictureId?, until }
    this.pending = new Map();
    this.downUntil = 0;
    this.calls = 0;
  }

  key(chatId, memberId) { return `${chatId} ${memberId}`; }

  /** 只看快取（不打 LINE）。 */
  peek(chatId, memberId) {
    const hit = this.cache.get(this.key(chatId, memberId));
    if (!hit) return undefined;
    if (hit.until <= this.now()) { this.cache.delete(this.key(chatId, memberId)); return undefined; }
    return hit;
  }

  remember(chatId, memberId, pictureId, ttl) {
    const key = this.key(chatId, memberId);
    this.cache.delete(key);
    this.cache.set(key, { ...(pictureId ? { pictureId } : {}), until: this.now() + ttl });
    while (this.cache.size > this.cfg.maxEntries) this.cache.delete(this.cache.keys().next().value);
  }

  /** 端點目前是否在退避（不在才會打）。 */
  isDown() { return this.downUntil > this.now(); }

  async resolve(chatId, memberId) {
    const hit = this.peek(chatId, memberId);
    if (hit) return hit.pictureId ? { pictureId: hit.pictureId, source: "cache" } : { reason: "none", source: "cache" };
    if (typeof this.lookup !== "function") return { reason: "down" };
    if (this.isDown()) return { reason: "down", source: "backoff" };
    const key = this.key(chatId, memberId);
    if (this.pending.has(key)) return this.pending.get(key);
    const job = (async () => {
      let answer;
      this.calls += 1;
      try { answer = await this.lookup(chatId, memberId); } catch { answer = { ok: false, code: "UNAVAILABLE", reason: "exception" }; }
      if (answer?.ok && answer.pictureId) { this.remember(chatId, memberId, answer.pictureId, this.cfg.positiveTtlMs); return { pictureId: answer.pictureId, source: "live" }; }
      if (answer?.ok || answer?.code === "NOT_FOUND") { this.remember(chatId, memberId, undefined, this.cfg.negativeTtlMs); return { reason: "none", source: "live", code: answer?.code }; }
      if (answer?.code === "UNAVAILABLE" || answer?.code === "NO_ENDPOINT") { this.downUntil = this.now() + this.cfg.downBackoffMs; return { reason: "down", source: "live", code: answer.code, status: answer.status }; }
      if (answer?.code === "BUSY") { this.downUntil = this.now() + this.cfg.busyBackoffMs; return { reason: "busy", source: "live", code: answer.code, status: answer.status }; }
      return { reason: "error", source: "live", code: answer?.code, status: answer?.status };
    })();
    this.pending.set(key, job);
    try { return await job; } finally { this.pending.delete(key); }
  }
}

export const AVATAR_LOOKUP_REPLY = Object.freeze({
  image: () => "抓不到被 @ 的人的頭貼，這次沒有生圖。請對方先在群裡講一句話再試。",
  video: () => "抓不到被 @ 的人的頭貼，這次沒有生影片。請對方先在群裡講一句話再試。",
});
