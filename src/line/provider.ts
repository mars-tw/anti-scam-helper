import { threadMessagesFromEvents, type ThreadEvent, type ThreadEventRaw } from "./threads.js";
import { Client } from "@evex/linejs";
import { BaseClient, type Device, type FetchLike } from "@evex/linejs/base";
import { LINEStruct } from "@evex/linejs/thrift";
import type { Message as LineMessage, SquareMessage as LineSquareMessage } from "@evex/linejs-types";
import { avatarMediaId, mp4DurationMs, sniffImage, sniffMedia, type AvatarHost, type MediaBytes } from "../media/service.js";
import type { Note, Channel, ChannelRef, ChatManager, HistoryPage, MemberRole, Mention, Message, Profile, ReactionKind, Reactions, ReadPosition, StickerPackage } from "../model/dto.js";
import { withMyReaction } from "../model/store.js";
import { memberRole, mentionMetadata, orderManagers, parseMentions, readManagers, replyTarget } from "./members.js";
import { parseEmojis } from "./emoji.js";
import { parseCheckedOperation, parseReadOperation, parseReadRanges, parseUnsendOperation } from "./read.js";
import { parseOwnedProducts, parsePackageMeta, type PackageMeta } from "./stickers.js";
import { chatEventMids, chatEventText, isChatEvent } from "./chatEvent.js";
import { contentTypeName, messageCard } from "./cards.js";
import { isEmptySquareStatus, squareReactions, talkReactions } from "./reactions.js";
import { SessionStorage } from "./session.js";
import { LivenessMonitor, type LivenessOptions, type StaleReason } from "./liveness.js";
import { describeFailure, requestTrail } from "../errorLog.js";

// LINE's encrypted LEGY gateway (gf.line.naver.jp/enc) has answered Talk calls with an empty HTTP 404
// since 2026-11-18 (evex-dev/linejs#280): getProfile fails right after a QR approval, so the new session
// is never activated. Plain /S4 still validates V3 tokens. Default to plain; LINEJS_LEGY_ENCRYPTED=auto|true restores.
function legyEncrypted(): boolean | "auto" {
  const value = (process.env.LINEJS_LEGY_ENCRYPTED ?? "false").trim().toLowerCase();
  return value === "auto" ? "auto" : value === "true";
}

export interface QRCallbacks {
  onQRUrl: (url: string) => void;
  onPinCode: (code: string) => void;
}

export interface ProviderEvents {
  onMessage: (message: Message, kind: "new" | "edit") => void;
  onRead: (chatId: string, position: ReadPosition) => void;
  /** A message was taken back. `chatHint` is where LINE placed it (see parseUnsendOperation). */
  onUnsend: (chatHint: string, messageId: string) => void;
  /** This account read the chat on another device (SEND_CHAT_CHECKED). The id is a claim: check it. */
  onChecked: (chatId: string) => void;
  /** A chat, group or profile changed name, picture or membership: the list should be fetched again. */
  onChatsChanged: () => void;
  /**
   * A message's reactions changed (OpenChat NOTIFIED_UPDATE_MESSAGE_STATUS); undefined means nobody reacts now.
   * Talk chats have no parsed live event: their reactions come with the message and with history.
   */
  onReactions: (chatId: string, messageId: string, reactions: Reactions | undefined) => void;
  /** An OpenChat's note count changed (NOTIFIED_UPDATE_SQUARE_NOTE_STATUS); `chatIds` are its chats this account is in. */
  onNoteStatus?: (chatIds: string[], noteCount: number | undefined, latestCreatedAt: number | undefined) => void;
  onStatus: (state: "listening" | "reconnecting") => void;
  onError: (code: "SESSION_WRITE_FAILED" | "LINE_LISTEN_FAILED" | "MESSAGE_PARSE_FAILED") => void;
  /**
   * The LINE connection is dead although nothing errored (typically after the host was suspended).
   * The provider does not recover by itself: the owner restarts the process (see main.ts).
   */
  onStale?: (reason: StaleReason, detail: { silentMs: number; jumpMs?: number }) => void;
}

export interface LogoutResult {
  /** False when LINE could not confirm the server-side logout; local data is cleared regardless. */
  remoteRevoked: boolean;
}

export interface SendTextOptions {
  mentions?: Mention[];
  /** Id of the message being answered. */
  replyTo?: string;
}

export interface LineProvider {
  restoreSession(): Promise<boolean>;
  loginQR(callbacks: QRCallbacks): Promise<void>;
  logout(): Promise<LogoutResult>;
  getProfile(): Profile;
  fetchSticker(stickerId: string, animated: boolean): Promise<MediaBytes | undefined>;
  fetchAvatar(host: AvatarHost, hash: string, full: boolean): Promise<MediaBytes | undefined>;
  fetchMessageMedia(messageId: string): Promise<MediaBytes | undefined>;
  /** A file someone sent, as raw bytes with its name; never sniffed or shown inline. */
  fetchMessageFile(messageId: string): Promise<MediaBytes | undefined>;
  /** Tab icon of an owned sticker package. */
  fetchStickerPack(packageId: string): Promise<MediaBytes | undefined>;
  /** One LINE emoji (sticon) picture from the public CDN. */
  fetchEmoji(productId: string, sticonId: string): Promise<MediaBytes | undefined>;
  /** Sticker packages the account owns, each with its sendable sticker ids. */
  fetchStickerPackages(): Promise<StickerPackage[]>;
  /** Tells LINE the account has read the chat up to `messageId` (the other side sees "read"). */
  markRead(channel: ChannelRef, messageId: string): Promise<void>;
  /** Where other members have read up to; empty when LINE has none (or the chat type has no receipts). */
  fetchReadPositions(channel: ChannelRef): Promise<ReadPosition[]>;
  fetchChannels(): Promise<Channel[]>;
  fetchHistory(channel: ChannelRef, limit: number, before?: string): Promise<HistoryPage>;
  sendText(channel: ChannelRef, text: string, options?: SendTextOptions): Promise<Message>;
  sendSticker(channel: ChannelRef, packageId: number, stickerId: number): Promise<Message>;
  /** The returned message is what the browser should show now: LINE sends no live event for our own sends. */
  sendMedia(channel: ChannelRef, media: MediaBytes): Promise<Message>;
  /** Takes back one of this account's messages for everyone (LINE decides whether it still may). */
  unsendMessage(channel: ChannelRef, messageId: string): Promise<void>;
  /** Sets (or, with undefined, removes) this account's reaction to a message. */
  react(channel: ChannelRef, messageId: string, kind: ReactionKind | undefined): Promise<void>;
  /** Removes another member: from a group, or from the whole OpenChat community (`p…` member id). Needs the rights to do so. */
  removeMember(channel: ChannelRef, memberId: string): Promise<void>;
  /** Deletes someone else's message for everyone; OpenChat only (as a manager). */
  deleteMessage(channel: ChannelRef, messageId: string): Promise<void>;
  /** Recent OpenChat notes (記事本), read-only, newest first. Optional: providers without notes leave it out. */
  listNotes?(chatId: string, limit?: number): Promise<Note[]>;
  /** Deletes someone else's note (記事本 post) of an OpenChat; needs manager rights. `already`: deleted before, LINE not called again. Optional. */
  deleteNote?(chatId: string, postId: string): Promise<{ already: boolean }>;
  /** Read-only: this OpenChat's own invitation links (community + chat) and its square mid. Never creates or resets a link. */
  ownInvite?(chatId: string): Promise<{ squareMid: string; links: string[] }>;
  /** Read-only: which OpenChat an invitation ticket belongs to (does not join). Undefined when LINE does not know it. */
  lookupInvite?(ticket: string): Promise<InviteLookup | undefined>;
  /**
   * Read-only: the OpenChat's owner and co-admins (LINE's crown), owner first. They may be tagged even when they have
   * not spoken lately, as in LINE's own @ list. Optional: providers without OpenChat leave it out.
   */
  chatManagers?(chatId: string): Promise<ChatManager[]>;
  /**
   * Read-only: one member's avatar id right now (維護者 12/2 20:08「改成 @ 誰都能馬上抓到頭貼」). OpenChat members are
   * looked up with getSquareMember and must belong to this chat's community; group members with getContactsV2.
   * `undefined`: LINE does not know the member (or not in this community); `{}`: known, no picture. Throws when LINE fails.
   */
  lookupMemberPicture?(channel: ChannelRef, memberId: string): Promise<{ pictureId?: string } | undefined>;
  /** Read-only: messages of one OpenChat thread (討論串), oldest first. Never joins the thread. */
  fetchSquareThread?(chatId: string, threadId: string, limit: number): Promise<Message[]>;
  close(): Promise<void>;
}

/** What LINE tells about the OpenChat behind an invitation ticket; absent fields were missing or unusable. */
export interface InviteLookup {
  squareMid: string;
  chatMid?: string;
  chatName?: string;
  chatMemberCount?: number;
  squareName?: string;
  squareMemberCount?: number;
}

const INVITE_NAME_MAX = 100;
// OpenChat managers (crown holders) per community: kept 30 minutes, at most 100 (two pages of searchSquareMembers).
const MANAGERS_TTL_MS = 30 * 60_000;
const MANAGERS_MAX = 100;
const MANAGERS_PAGES = 2;
const MANAGERS_CACHE_ENTRIES = 200;
const INVITE_MID = /^[a-z][0-9a-f]{32}$/;
const inviteField = (source: unknown, key: string): unknown =>
  typeof source === "object" && source !== null ? (source as Record<string, unknown>)[key] : undefined;

/** A display name from LINE: control characters removed, trimmed, at most 100 characters; undefined when nothing is left. */
function inviteName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "").trim();
  const text = Array.from(clean).slice(0, INVITE_NAME_MAX).join("").trim();
  return text || undefined;
}

/** A count from LINE: a finite integer >= 0 (a number, or an Int64 as bigint or digit string that fits a safe Number). */
function inviteCount(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value + 0 : undefined;
  const digits = typeof value === "bigint" ? String(value) : value;
  if (typeof digits !== "string" || !/^\d{1,16}$/.test(digits)) return undefined;
  const count = Number(digits);
  return Number.isSafeInteger(count) ? count : undefined;
}

/** The OpenChat of an invitation reply; undefined when the reply has no square mid. Every other field is optional and read defensively. */
function readInviteLookup(reply: unknown): InviteLookup | undefined {
  const squareMid = inviteField(inviteField(reply, "square"), "mid");
  if (typeof squareMid !== "string") return undefined;
  const result: InviteLookup = { squareMid };
  const chat = inviteField(reply, "chat");
  const chatMid = inviteField(chat, "squareChatMid");
  if (typeof chatMid === "string" && INVITE_MID.test(chatMid)) result.chatMid = chatMid;
  const chatName = inviteName(inviteField(chat, "name"));
  if (chatName !== undefined) result.chatName = chatName;
  const chatMemberCount = inviteCount(inviteField(inviteField(reply, "chatStatus"), "memberCount"));
  if (chatMemberCount !== undefined) result.chatMemberCount = chatMemberCount;
  const squareName = inviteName(inviteField(inviteField(reply, "square"), "name"));
  if (squareName !== undefined) result.squareName = squareName;
  const squareMemberCount = inviteCount(inviteField(inviteField(reply, "squareStatus"), "memberCount"));
  if (squareMemberCount !== undefined) result.squareMemberCount = squareMemberCount;
  return result;
}

const UNKNOWN_MEMBER = "成員";

const FRIEND_BATCH = 100;
const FRIEND_BATCH_CONCURRENCY = 3;
const STICKER_TIMEOUT_MS = 10_000;
const STICKER_MAX_BYTES = 2 * 1024 * 1024;
const SQUARE_PAGE_SIZE = 100;
const SQUARE_MAX_PAGES = 50;
// The walked OpenChat history is kept current by live messages (see rememberSquareMessage), so it
// can live longer than a page-through; any gap in listening drops it.
const SQUARE_CACHE_MS = 10 * 60_000;
const SQUARE_CACHE_ENTRIES = 5;
const SQUARE_MAX_MESSAGES = SQUARE_PAGE_SIZE * SQUARE_MAX_PAGES;
const CONTACT_BATCH = 100;
const SQUARE_LOOKUP_CONCURRENCY = 5;
const MAX_LOOKUPS_PER_CALL = 100;
const LOOKUP_TIMEOUT_MS = 5000;
const LOOKUP_RETRY_MS = 5 * 60 * 1000;
// Past this many remembered failures, expired ones are dropped (they no longer block a retry anyway).
const MAX_LOOKUP_MISSES = 2000;
const TALK_USER_MID = /^u[0-9a-f]{32}$/;
/** OpenChat member ids (`p…`) as LINE hands them out; anything else is refused before calling LINE. */
const SQUARE_MEMBER_MID = /^p[0-9a-f]{32}$/;
const MAX_SQUARE_MEMBER_MEMO = 5000;
const STICKER_PACKS_CACHE_MS = 10 * 60 * 1000;
const PACK_META_CONCURRENCY = 4;
const UNREAD_MAX_PAGES = 20;
const MAX_UNREAD_SHOWN = 9999;
// Decrypted "last message" of each chat, kept across list refreshes so E2EE previews are decrypted once.
const MAX_PREVIEW_DECRYPTS = 1000;
/** Operations after which the chat list (names, pictures, members, chats joined or left) is stale. */
const LIST_CHANGES: ReadonlySet<string> = new Set([
  "NOTIFIED_UPDATE_PROFILE", "2", "NOTIFIED_UPDATE_PROFILE_CONTENT", "141",
  "NOTIFIED_UPDATE_GROUP", "11", "NOTIFIED_LEAVE_GROUP", "15", "NOTIFIED_ACCEPT_GROUP_INVITATION", "17", "NOTIFIED_KICKOUT_FROM_GROUP", "19",
  "NOTIFIED_JOIN_CHAT", "60", "NOTIFIED_LEAVE_CHAT", "61", "UPDATE_CHAT", "121", "NOTIFIED_UPDATE_CHAT", "122",
  "DELETE_SELF_FROM_CHAT", "127", "NOTIFIED_DELETE_SELF_FROM_CHAT", "128", "ACCEPT_CHAT_INVITATION", "129",
  "NOTIFIED_ACCEPT_CHAT_INVITATION", "130", "NOTIFIED_DELETE_OTHER_FROM_CHAT", "133",
]);

/** What the UI shows for a person. `settled` means LINE answered a profile lookup (or the friend list did). */
interface MemberProfile {
  name: string;
  pictureId?: string;
  settled: boolean;
  role?: MemberRole;
}

/** The LINE message kinds shown inline (numeric forms appear in some payloads). */
const MEDIA_KIND: Record<string, "IMAGE" | "VIDEO" | "AUDIO"> = { IMAGE: "IMAGE", 1: "IMAGE", VIDEO: "VIDEO", 2: "VIDEO", AUDIO: "AUDIO", 3: "AUDIO" };
const isFileType = (contentType: unknown): boolean => String(contentType) === "FILE" || String(contentType) === "14";
const MAX_FILE_NAME = 255;
const MAX_MEDIA_ORIGINS = 500;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_DOWNLOAD_BYTES = 50 * 1024 * 1024;

interface SquareHistory {
  at: number;
  messages: Message[];
  origins: Map<string, LineMessage>;
  updates: Map<string, { unsent?: boolean; reactions?: Reactions }>;
  liveUpdates: Set<string>;
  loading?: Promise<Message[]>;
}

export class EvexLineProvider implements LineProvider {
  private base?: BaseClient;
  private client?: Client;
  private signal?: AbortController;
  private retry?: NodeJS.Timeout;
  private retryDelay = 1000;
  private stopped = false;
  // While true, token rotations triggered by the logout request itself must not be persisted.
  private loggingOut = false;
  // Names and pictures keyed by mid. LINE events carry only mids, so these are learned from the
  // friend list, profile lookups and (for OpenChat history) the sender names inside events.
  private profiles = new Map<string, MemberProfile>();
  // mid -> time before which a failed lookup is not retried.
  private lookupMisses = new Map<string, number>();
  // Per chat, the tail of its delivery chain: one slow member lookup holds back only its own chat.
  private deliveries = new Map<string, Promise<void>>();
  private squareCache = new Map<string, SquareHistory>();
  private stickerPackages?: { at: number; packages: StickerPackage[] };
  // Messages whose media the browser may ask for, newest last. Requests are only honoured for
  // messages seen here, so the browser cannot use this session to probe arbitrary LINE objects.
  private mediaOrigins = new Map<string, { raw: LineMessage; square: boolean }>();
  private previewDecrypts = new Map<string, { raw: LineMessage; undecryptable: boolean }>();
  private liveness?: LivenessMonitor;

  constructor(
    private readonly storage: SessionStorage,
    private readonly device: Device,
    private readonly events: ProviderEvents,
    private readonly fetch?: FetchLike,
    private readonly downloadMaxBytes = DEFAULT_DOWNLOAD_BYTES,
    private readonly livenessOptions: Omit<LivenessOptions, "onStale"> = {},
  ) {}

  private createBase(): BaseClient {
    const base = new BaseClient({ device: this.device, storage: this.storage, legy: { encrypted: legyEncrypted() }, ...(this.fetch ? { fetch: this.fetch } : {}) });
    // Helpers return Client only after login, too late to attach this listener.
    base.on("update:authtoken", (token) => {
      if (this.base !== base || this.loggingOut) return;
      base.authToken = token;
      void this.storage.set("userAuthToken", token).catch(() => {
        this.events.onError("SESSION_WRITE_FAILED");
        void this.close().catch(() => {});
      });
    });
    base.on("log", ({ type, data }) => {
      // Record only: a bounded trail of request names and paths for the failure log (never headers, bodies or tokens).
      requestTrail.record(type, data);
      // Any inbound bytes on the PUSH stream (LINE pings it every ~30 s) prove the connection is alive.
      if (typeof type === "string" && type.startsWith("[LEGY/PUSH] readByte")) {
        if (this.base === base && this.liveness) {
          this.liveness.touch();
          if (this.liveness.activityCount === 1) console.info("LINE_PUSH_ALIVE（PUSH 連線有心跳）");
        }
        return;
      }
      // Never forward upstream log data: it can contain authentication material.
      if (type !== "LegyPusherError" && type !== "LegyPusherError_cannot_init") return;
      setImmediate(() => {
        // Live events may have been missed: the OpenChat history cache can no longer be trusted as current.
        if (this.base === base) this.squareCache.clear();
        if (this.stopped || this.base !== base || base.poll.islisten || this.retry) return;
        this.events.onError("LINE_LISTEN_FAILED");
        this.events.onStatus("reconnecting");
        this.retry = setTimeout(() => {
          this.retry = undefined;
          if (!this.stopped && this.client) this.listen();
        }, this.retryDelay);
        this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
      });
    });
    this.base = base;
    return base;
  }

  async restoreSession(): Promise<boolean> {
    const token = await this.storage.get("userAuthToken");
    if (typeof token !== "string" || !token) return false;
    const base = this.createBase();
    base.authToken = token;
    try {
      await base.loginProcess.ready();
    } catch (error) {
      try { console.error("LINE_RESTORE_FAILED", describeFailure(error, { recent: requestTrail })); } catch { /* never block restore */ }
      await this.storage.flush();
      base.authToken = undefined;
      return false;
    }
    await this.activate(base);
    return true;
  }

  async loginQR(callbacks: QRCallbacks): Promise<void> {
    if (this.stopped || this.client) throw new Error("LOGIN_UNAVAILABLE");
    const base = this.createBase();
    base.on("qrcall", callbacks.onQRUrl);
    base.on("pincall", callbacks.onPinCode);
    try {
      await base.loginProcess.withQrCode({});
      console.info("[login] QR 已核准，權杖與 E2EE 金鑰已取得");
      await base.loginProcess.ready();
      console.info("[login] getProfile 成功，啟用連線");
      await this.activate(base);
    } finally {
      base.off("qrcall", callbacks.onQRUrl);
      base.off("pincall", callbacks.onPinCode);
    }
  }

  private async activate(base: BaseClient): Promise<void> {
    await this.storage.flush();
    if (this.stopped) throw new Error("LOGIN_STOPPED");
    const client = new Client(base);
    this.client = client;
    const profile = this.getProfile();
    this.rememberProfile(profile.userId, profile.displayName, profile.pictureId, true);
    // Sender lookups are asynchronous; chaining per chat keeps each chat's messages in arrival order.
    const deliver = (chatId: string, source: "talk" | "square", senderMid: string, convert: () => Message, kind: "new" | "edit", extraMids: string[] = []) => {
      const next = (this.deliveries.get(chatId) ?? Promise.resolve()).then(async () => {
        await this.resolveMembers(client, source, [senderMid, ...extraMids]);
        if (this.client !== client) return;
        let message: Message;
        try {
          message = convert();
        } catch {
          this.events.onError("MESSAGE_PARSE_FAILED");
          return;
        }
        this.retryDelay = 1000;
        if (message.channelKind === "square") this.rememberSquareMessage(message);
        this.events.onMessage(message, kind);
      }).catch(() => this.events.onError("MESSAGE_PARSE_FAILED"));
      this.deliveries.set(chatId, next);
      void next.then(() => { if (this.deliveries.get(chatId) === next) this.deliveries.delete(chatId); });
    };
    const talkChat = (raw: LineMessage): string => (raw.to === profile.userId ? raw.from : raw.to);
    client.on("message", (message) => deliver(talkChat(message.raw), "talk", message.raw.from, () => this.talkToMessage(message.raw, profile.userId), "new", chatEventMids(message.raw.contentMetadata)));
    client.on("message:edit", (message) => deliver(talkChat(message.raw), "talk", message.raw.from, () => this.talkToMessage(message.raw, profile.userId), "edit"));
    client.on("square:message", (message) => deliver(message.raw.message.to, "square", message.raw.message.from, () => this.squareToMessage(message.raw), "new"));
    client.on("event", (operation) => {
      if (this.client !== client) return;
      const type = String(operation.type);
      if (type === "NOTIFIED_READ_MESSAGE" || type === "55") {
        const read = parseReadOperation(operation, profile.userId);
        if (read) this.events.onRead(read.chatId, read.position);
      } else if (type === "NOTIFIED_DESTROY_MESSAGE" || type === "65" || type === "DESTROY_MESSAGE" || type === "64") {
        const unsent = parseUnsendOperation(operation);
        if (unsent) this.unsent(unsent.chatId, unsent.messageId);
      } else if (type === "SEND_CHAT_CHECKED" || type === "40") {
        const chatId = parseCheckedOperation(operation);
        if (chatId) this.events.onChecked(chatId);
      } else if (LIST_CHANGES.has(type)) {
        // Names, pictures and members are read back from LINE by a list refresh; no parameter is parsed here.
        this.events.onChatsChanged();
      }
    });
    client.on("square:event", (event) => {
      if (this.client !== client) return;
      const type = String(event.type);
      if (type === "NOTIFIED_DESTROY_MESSAGE" || type === "5") {
        const destroyed = event.payload?.notifiedDestroyMessage;
        if (typeof destroyed?.squareChatMid === "string" && typeof destroyed.messageId === "string" && /^\d{1,24}$/.test(destroyed.messageId)) {
          this.unsent(destroyed.squareChatMid, destroyed.messageId);
        }
      } else if (type === "NOTIFIED_UPDATE_SQUARE_NOTE_STATUS" || type === "36") {
        const update = event.payload?.notifiedUpdateSquareNoteStatus;
        if (typeof update?.squareMid !== "string") return;
        const count = Number(update.noteStatus?.noteCount);
        const latest = Number(update.noteStatus?.latestCreatedAt);
        this.events.onNoteStatus?.(this.chatsOfSquare(update.squareMid), Number.isFinite(count) ? count : undefined, Number.isFinite(latest) && latest > 0 ? latest : undefined);
      } else if (type === "NOTIFIED_UPDATE_MESSAGE_STATUS" || type === "46") {
        const update = event.payload?.notifiedUpdateMessageStatus;
        const status = update?.messageStatus?.contents?.messageReactionStatus;
        if (typeof update?.squareChatMid !== "string" || typeof update.messageId !== "string" || !/^\d{1,24}$/.test(update.messageId)) return;
        // Only a status that parses (or plainly says zero) changes what is shown; anything else is ignored.
        const reactions = squareReactions(status);
        if (reactions || isEmptySquareStatus(status)) {
          this.updateSquareMessage(update.squareChatMid, update.messageId, { reactions });
          this.events.onReactions(update.squareChatMid, update.messageId, reactions);
        }
      }
    });
    this.startLiveness();
    this.listen();
  }

  private startLiveness(): void {
    if (!this.events.onStale) return;
    this.liveness?.stop();
    this.liveness = new LivenessMonitor({
      ...this.livenessOptions,
      onStale: (reason, detail) => { if (!this.stopped) this.events.onStale?.(reason, detail); },
    });
    this.liveness.start();
  }

  /** OpenChat chat → its OpenChat (square) mid, learned from the chat list. */
  private readonly squareOfChat = new Map<string, string>();

  private chatsOfSquare(squareMid: string): string[] {
    return [...this.squareOfChat].filter(([, square]) => square === squareMid).map(([chat]) => chat);
  }

  private readonly ownInviteCache = new Map<string, { at: number; value: { squareMid: string; links: string[] } }>();
  private readonly inviteLookupCache = new Map<string, { at: number; value: InviteLookup | undefined }>();
  // OpenChat managers per community (squareMid), and lookups in flight.
  private readonly managersCache = new Map<string, { at: number; value: ChatManager[] }>();
  private readonly managersLoading = new Map<string, Promise<ChatManager[]>>();

  // Notes already deleted, keyed "squareMid:postId" (oldest first, at most 2000), and deletions in flight.
  private readonly deletedNotes = new Set<string>();
  private readonly deletingNotes = new Map<string, Promise<{ already: boolean }>>();

  /** The OpenChat (square) mid of a chat: from the chat list cache, else asked from LINE. */
  private async squareMidOf(client: Client, chatId: string): Promise<string> {
    let squareMid = this.squareOfChat.get(chatId);
    if (!squareMid) {
      const chat = await client.base.square.getSquareChat({ squareChatMid: chatId });
      const mid = (chat as { squareChat?: { squareMid?: unknown } } | undefined)?.squareChat?.squareMid;
      if (typeof mid !== "string") throw new Error("NO_SQUARE");
      squareMid = mid;
      this.squareOfChat.set(chatId, mid);
    }
    return squareMid;
  }

  /**
   * Every timeline (note) call goes through here. linejs keeps the timeline channel token and the headers (with the
   * auth token) once fetched, so after an expiry or a token rotation every call answers 401 forever. On a 401 the
   * cached token and headers are cleared (linejs fetches them again on the next call) and the call is made once more.
   * Only one retry: a second 401 is returned or thrown as it is.
   */
  private async timelineCall<T>(client: Client, fn: () => Promise<T>): Promise<T> {
    let first: T;
    try {
      first = await fn();
    } catch (error) {
      const failure = error as { status?: unknown; message?: unknown } | undefined;
      if (!(failure?.status === 401 || String(failure?.message ?? "").includes("401"))) throw error;
      this.resetTimelineToken(client);
      return await fn();
    }
    const code = (first as { code?: unknown } | undefined)?.code;
    if (code !== 401 && code !== "401") return first;
    this.resetTimelineToken(client);
    return await fn();
  }

  private resetTimelineToken(client: Client): void {
    const timeline = client.base.timeline as unknown as { timelineToken?: string; timelineHeaders: Record<string, string | undefined> };
    timeline.timelineToken = undefined;
    timeline.timelineHeaders = {};
    console.info("TIMELINE_TOKEN_RESET（記事本權杖 401，已清掉重取）");
  }

  /** A LINE reply code as a short, safe suffix for an error message. */
  private noteCode(code: unknown): string {
    const text = String(code ?? "NO_CODE");
    return /^-?\d{1,10}$/.test(text) ? text : "BAD_CODE";
  }

  /** Re-reads the OpenChat's notes (same call as listNotes) and returns the post with this id, if any. */
  private async findNote(client: Client, squareMid: string, postId: string): Promise<Record<string, any> | undefined> {
    const reply = await this.timelineCall(client, () => client.base.timeline.listPost({ homeId: squareMid, sourceType: "TALKROOM" })) as { code?: unknown; result?: { feeds?: unknown[] } };
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    if (reply?.code !== 0) throw new Error(`NOTE_LIST_${this.noteCode(reply?.code)}`);
    for (const feed of reply.result?.feeds ?? []) {
      const post = (feed as { post?: Record<string, any> } | undefined)?.post;
      if (post?.postInfo?.postId === postId) return post;
    }
    return undefined;
  }

  /**
   * Deletes someone else's note (記事本 post) of the OpenChat a chat belongs to. This account must be a manager there;
   * the note is re-read first, and never deleted when its author is this account, a manager, or cannot be told.
   * The same note is deleted at most once: later calls answer `already`, parallel calls share one run.
   */
  async deleteNote(chatId: string, postId: string): Promise<{ already: boolean }> {
    const client = this.client;
    if (!client) throw new Error("NOT_READY");
    const squareMid = await this.squareMidOf(client, chatId);
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    const key = `${squareMid}:${postId}`;
    if (this.deletedNotes.has(key)) return { already: true };
    const running = this.deletingNotes.get(key);
    if (running) return running;
    const job = this.runDeleteNote(client, squareMid, postId, key).finally(() => { this.deletingNotes.delete(key); });
    this.deletingNotes.set(key, job);
    return job;
  }

  private async runDeleteNote(client: Client, squareMid: string, postId: string, key: string): Promise<{ already: boolean }> {
    const square = await client.base.square.getSquare({ squareMid }) as unknown as { myMembership?: { role?: unknown; squareMemberMid?: unknown } } | undefined;
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    const mine = square?.myMembership;
    if (!memberRole(mine?.role)) throw new Error("NOTE_DELETE_FORBIDDEN");
    const myMemberMid = typeof mine?.squareMemberMid === "string" ? mine.squareMemberMid : undefined;

    const post = await this.findNote(client, squareMid, postId);
    if (!post) throw new Error("NOTE_NOT_FOUND");
    const writerMid = post.userInfo?.writerMid;
    if (typeof writerMid !== "string" || !writerMid) throw new Error("NOTE_PROTECTED");
    if (myMemberMid !== undefined && writerMid === myMemberMid) throw new Error("NOTE_PROTECTED");
    let writerRole: unknown;
    let known = false;
    try {
      const member = await client.base.square.getSquareMember({ squareMemberMid: writerMid }) as unknown as { squareMember?: { role?: unknown } } | undefined;
      known = member?.squareMember !== undefined && member.squareMember !== null;
      writerRole = member?.squareMember?.role;
    } catch {
      // The author cannot be looked up: not deleted.
      known = false;
    }
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    if (!known || memberRole(writerRole)) throw new Error("NOTE_PROTECTED");

    const reply = await this.timelineCall(client, () => client.base.timeline.deletePost({ homeId: squareMid, postId })) as { code?: unknown };
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    if (reply?.code !== 0) throw new Error(`NOTE_DELETE_${this.noteCode(reply?.code)}`);

    // linejs sends this call as POST with "x-lhm: GET"; whether LINE really deletes is checked by reading again.
    const after = await this.findNote(client, squareMid, postId);
    if (after) throw new Error("NOTE_DELETE_UNCONFIRMED");

    this.deletedNotes.add(key);
    while (this.deletedNotes.size > 2000) this.deletedNotes.delete(this.deletedNotes.values().next().value as string);
    return { already: false };
  }

  /**
   * Read-only: the invitation links LINE already shows for this OpenChat (getSquareChat + getSquare), cached 30 minutes.
   * Only reads existing fields; never calls anything that issues, reissues or resets a ticket.
   */
  async ownInvite(chatId: string): Promise<{ squareMid: string; links: string[] }> {
    const cached = this.ownInviteCache.get(chatId);
    if (cached && Date.now() - cached.at < 30 * 60_000) return cached.value;
    const client = this.client;
    if (!client) throw new Error("NOT_READY");
    const chat = await client.base.square.getSquareChat({ squareChatMid: chatId }) as { squareChat?: { squareMid?: unknown; invitationUrl?: unknown } } | undefined;
    const squareMid = chat?.squareChat?.squareMid;
    if (typeof squareMid !== "string") throw new Error("NO_SQUARE");
    this.squareOfChat.set(chatId, squareMid);
    const links: string[] = [];
    if (typeof chat?.squareChat?.invitationUrl === "string" && chat.squareChat.invitationUrl) links.push(chat.squareChat.invitationUrl.slice(0, 300));
    const square = await client.base.square.getSquare({ squareMid }) as { square?: { invitationURL?: unknown } } | undefined;
    if (typeof square?.square?.invitationURL === "string" && square.square.invitationURL) links.push(square.square.invitationURL.slice(0, 300));
    const value = { squareMid, links: [...new Set(links)] };
    this.ownInviteCache.set(chatId, { at: Date.now(), value });
    return value;
  }

  /**
   * Read-only: this OpenChat community's managers, the owner (ADMIN) and co-admins (CO_ADMIN) that LINE marks with a
   * crown and lists first in its @ picker (維護者 12/14「@的前幾位都會是管理員 有皇冠標誌的」). searchSquareMembers
   * filtered by role, JOINED only, owner first, at most MANAGERS_MAX. Cached 30 minutes per community, one lookup at a
   * time per community; a failure is not cached.
   */
  async chatManagers(chatId: string): Promise<ChatManager[]> {
    const client = this.client;
    if (!client) throw new Error("NOT_READY");
    const squareMid = await this.squareMidOf(client, chatId);
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    const cached = this.managersCache.get(squareMid);
    if (cached && Date.now() - cached.at < MANAGERS_TTL_MS) return cached.value;
    const running = this.managersLoading.get(squareMid);
    if (running) return running;
    const job = this.loadManagers(client, squareMid).finally(() => { this.managersLoading.delete(squareMid); });
    this.managersLoading.set(squareMid, job);
    return job;
  }

  private async loadManagers(client: Client, squareMid: string): Promise<ChatManager[]> {
    const found: ChatManager[] = [];
    let continuationToken: string | undefined;
    for (let page = 0; page < MANAGERS_PAGES; page += 1) {
      const request = { squareMid, searchOption: { membershipState: "JOINED", memberRoles: ["ADMIN", "CO_ADMIN"] }, limit: 100, ...(continuationToken ? { continuationToken } : {}) };
      const reply = await client.base.square.searchSquareMembers({ request } as never) as unknown as { members?: unknown; continuationToken?: unknown } | undefined;
      if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
      for (const manager of readManagers(reply?.members)) if (!found.some((known) => known.userId === manager.userId)) found.push(manager);
      continuationToken = typeof reply?.continuationToken === "string" && reply.continuationToken ? reply.continuationToken : undefined;
      if (!continuationToken || found.length >= MANAGERS_MAX) break;
    }
    const value = orderManagers(found, MANAGERS_MAX);
    this.managersCache.set(squareMid, { at: Date.now(), value });
    while (this.managersCache.size > MANAGERS_CACHE_ENTRIES) this.managersCache.delete(this.managersCache.keys().next().value as string);
    return value;
  }

  /** Read-only: the OpenChat an invitation ticket points to (findSquareByInvitationTicketV2; does not join). Cached 6 hours. */
  async lookupInvite(ticket: string): Promise<InviteLookup | undefined> {
    if (!/^[\w-]{4,100}$/.test(ticket)) throw new Error("BAD_TICKET");
    const cached = this.inviteLookupCache.get(ticket);
    if (cached && Date.now() - cached.at < 6 * 3_600_000) return cached.value;
    const client = this.client;
    if (!client) throw new Error("NOT_READY");
    let value: InviteLookup | undefined;
    try {
      const reply = await client.base.square.findSquareByInvitationTicketV2({ request: { invitationTicket: ticket } });
      value = readInviteLookup(reply);
    } catch (error) {
      // LINE answers an unknown or expired ticket with an error: remember "unknown" too, so a flood of one QR costs one call.
      const code = String((error as { code?: unknown; message?: unknown })?.code ?? (error as Error)?.message ?? "");
      if (!/NOT_FOUND|not.?found|INVALID|5\b/i.test(code)) throw error;
      value = undefined;
    }
    if (this.inviteLookupCache.size >= 500) this.inviteLookupCache.delete(this.inviteLookupCache.keys().next().value as string);
    this.inviteLookupCache.set(ticket, { at: Date.now(), value });
    return value;
  }

  /**
   * Recent notes (記事本) of the OpenChat a chat belongs to, read-only, newest first. LINE serves OpenChat notes
   * from the note gateway (`/sn`, homeId = the square mid); the reply shape is not a documented contract, so every
   * field is read defensively and anything unparsable is dropped. Throws with LINE's code when the call fails.
   */
  async listNotes(chatId: string, limit = 20): Promise<Note[]> {
    const client = this.client;
    if (!client) throw new Error("NOT_READY");
    const squareMid = await this.squareMidOf(client, chatId);
    const reply = await this.timelineCall(client, () => client.base.timeline.listPost({ homeId: squareMid, sourceType: "TALKROOM" })) as { code?: unknown; message?: unknown; result?: { feeds?: unknown[] } };
    if (reply?.code !== 0) throw new Error(`NOTES_${String(reply?.code ?? "NO_CODE").slice(0, 20)}`);
    const notes: Note[] = [];
    for (const feed of reply.result?.feeds ?? []) {
      const post = (feed as { post?: Record<string, any> } | undefined)?.post;
      const info = post?.postInfo ?? {};
      const postId = typeof info.postId === "string" ? info.postId : undefined;
      const text = typeof post?.contents?.text === "string" ? post.contents.text : "";
      const createdAt = Number(info.createdTime);
      if (!postId || !Number.isFinite(createdAt)) continue;
      const updatedAt = Number(info.updatedTime);
      const writer = post?.userInfo ?? {};
      notes.push({
        postId: postId.slice(0, 64),
        ...(typeof writer.writerMid === "string" ? { authorId: writer.writerMid } : {}),
        ...(typeof writer.nickname === "string" ? { authorName: writer.nickname.slice(0, 100) } : {}),
        text: text.slice(0, 4000),
        createdAt,
        ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
      });
      if (notes.length >= limit) break;
    }
    return notes.sort((a, b) => b.createdAt - a.createdAt);
  }

  /** The message's media is no longer fetchable through us, and the hub replaces what it shows. */
  private unsent(chatHint: string, messageId: string): void {
    this.mediaOrigins.delete(messageId);
    this.updateSquareMessage(chatHint, messageId, { unsent: true });
    this.events.onUnsend(chatHint, messageId);
  }

  private listen(): void {
    this.signal?.abort();
    this.signal = new AbortController();
    this.client?.listen({ talk: true, square: true, signal: this.signal.signal });
    this.events.onStatus("listening");
  }

  /** `preview` (the chat list's last message) registers no media: only shown messages may be fetched. */
  private talkToMessage(raw: LineMessage, myMid: string, undecryptable = false, preview = false): Message {
    const type = String(raw.toType);
    const channelKind = type === "USER" || type === "0" ? "user" : type === "ROOM" || type === "1" ? "room" : "group";
    const channelId = channelKind === "user" && raw.from === myMid ? raw.to : channelKind === "user" ? raw.from : raw.to;
    const contentType = String(raw.contentType);
    const eventText = isChatEvent(contentType) && channelKind !== "user"
      ? chatEventText(raw.contentMetadata, channelKind === "room" ? "聊天室" : "群組", (mid) => this.profiles.get(mid)?.name ?? UNKNOWN_MEMBER)
      : undefined;
    return this.toMessage({
      id: raw.id, channelId, channelKind, senderId: raw.from, text: raw.text, contentType,
      createdTime: raw.createdTime, encrypted: undecryptable || (raw.chunks?.length ?? 0) > 0, metadata: raw.contentMetadata,
      mediaId: preview ? undefined : this.rememberMedia(raw, false), replyTo: replyTarget(raw.messageRelationType, raw.relatedMessageId), eventText, location: raw.location,
      reactions: talkReactions(raw.reactions, myMid),
    });
  }

  /** `reactionStatus` comes with history events (SquareEventReceiveMessage.messageReactionStatus). */
  private squareToMessage(raw: LineSquareMessage, senderName?: string, preview = false, reactionStatus?: unknown): Message {
    const message = raw.message;
    // History events carry the sender's display name; live events only carry a member mid.
    if (senderName) this.rememberName(message.from, senderName);
    return this.withThread(this.toMessage({
      id: message.id, channelId: message.to, channelKind: "square", senderId: message.from, text: message.text, contentType: String(message.contentType),
      createdTime: message.createdTime, encrypted: (message.chunks?.length ?? 0) > 0, metadata: message.contentMetadata,
      mediaId: preview ? undefined : this.rememberMedia(message, true), replyTo: replyTarget(message.messageRelationType, message.relatedMessageId), location: message.location,
      reactions: squareReactions(reactionStatus),
    }), raw);
  }

  private withThread(message: Message, raw: LineSquareMessage): Message {
    const info = (raw as { threadInfo?: { chatThreadMid?: string; threadRoot?: boolean } }).threadInfo;
    if (info?.chatThreadMid) { message.threadId = info.chatThreadMid; if (info.threadRoot) message.threadRoot = true; }
    return message;
  }

  async fetchSquareThread(chatId: string, threadId: string, limit: number): Promise<Message[]> {
    const client = this.requireClient();
    const found: Array<{ raw: LineSquareMessage; name?: string }> = [];
    let token: { syncToken?: string; continuationToken?: string } = {};
    for (let page = 0; page < 3 && found.length < limit; page += 1) {
      const response = await client.base.square.fetchSquareChatEvents({
        squareChatMid: chatId, threadMid: threadId, limit: Math.min(100, limit), ...token,
      } as Parameters<Client["base"]["square"]["fetchSquareChatEvents"]>[0]);
      if (this.client !== client) throw new Error("HISTORY_INVALIDATED");
      found.push(...threadMessagesFromEvents<LineSquareMessage & ThreadEventRaw>(response.events as unknown as ThreadEvent[], chatId));
      if (response.events.length === 0 || !response.continuationToken) break;
      token = { syncToken: response.syncToken, continuationToken: response.continuationToken };
    }
    const byId = new Map<string, Message>();
    for (const { raw, name } of found) {
      const message = this.squareToMessage(raw, name, true);
      if (!message.threadId) message.threadId = threadId;
      byId.set(message.messageId, message);
    }
    return [...byId.values()].sort((a, b) => this.compareSquareMessages(a, b)).slice(-limit);
  }

  /** Fail closed: an E2EE message that cannot be decrypted stays a "cannot decrypt" placeholder, never a guess. */
  private async decryptTalk(client: Client, raw: LineMessage): Promise<{ raw: LineMessage; undecryptable: boolean }> {
    if (!raw.contentMetadata?.e2eeVersion) return { raw, undecryptable: false };
    try {
      return { raw: await client.base.e2ee.decryptE2EEMessage(raw), undecryptable: false };
    } catch {
      return { raw, undecryptable: true };
    }
  }

  private rememberMedia(raw: LineMessage, square: boolean): string | undefined {
    const file = isFileType(raw.contentType);
    if ((!MEDIA_KIND[String(raw.contentType)] && !file) || !/^\d{1,24}$/.test(raw.id)) return undefined;
    this.mediaOrigins.delete(raw.id);
    this.mediaOrigins.set(raw.id, { raw, square });
    if (this.mediaOrigins.size > MAX_MEDIA_ORIGINS) this.mediaOrigins.delete(this.mediaOrigins.keys().next().value!);
    return `${file ? "file" : "msg"}-${raw.id}`;
  }

  private toMessage(fields: {
    id: unknown; channelId: string; channelKind: Message["channelKind"]; senderId: string;
    text: string | undefined; contentType: string; createdTime: unknown; encrypted: boolean;
    metadata: Record<string, string> | undefined; mediaId?: string | undefined; replyTo?: string | undefined; eventText?: string | undefined; location?: unknown;
    reactions?: Reactions | undefined;
  }): Message {
    const { text } = fields;
    // Numeric content types are normalised so the browser only ever sees one spelling.
    const contentType = contentTypeName(fields.contentType);
    const isText = contentType === "NONE";
    const created = Number(fields.createdTime);
    const stickerId = contentType === "STICKER" ? fields.metadata?.STKID : undefined;
    const fileId = fields.mediaId?.startsWith("file-") ? fields.mediaId : undefined;
    // Only a numeric id may become a sticker media id: it is later spliced into a CDN URL path.
    const mediaId = fileId ? undefined : fields.mediaId ?? (stickerId && /^\d{1,12}$/.test(stickerId) ? `sticker-${stickerId}${fields.metadata?.STKOPT === "A" ? "-a" : ""}` : undefined);
    const mentions = isText && text ? parseMentions(fields.metadata, text) : [];
    const emojis = isText && text ? parseEmojis(fields.metadata, text) : [];
    const parsed = isText ? undefined : messageCard(contentType, fields.metadata, fields.location);
    const card = parsed?.kind === "file" && fileId ? { ...parsed, fileId } : parsed;
    return {
      messageId: String(fields.id),
      channelId: fields.channelId,
      channelKind: fields.channelKind,
      senderId: fields.senderId,
      senderName: this.profiles.get(fields.senderId)?.name ?? UNKNOWN_MEMBER,
      ...(this.profiles.get(fields.senderId)?.pictureId ? { senderPictureId: this.profiles.get(fields.senderId)!.pictureId } : {}),
      ...(this.profiles.get(fields.senderId)?.role ? { senderRole: this.profiles.get(fields.senderId)!.role } : {}),
      ...(isText && text ? { text } : fields.eventText ? { text: fields.eventText } : {}),
      contentType: isChatEvent(contentType) ? "CHATEVENT" : contentType,
      createdAt: Number.isFinite(created) && created > 0 ? created : Date.now(),
      ...(mediaId ? { mediaId } : {}),
      ...(fields.replyTo ? { replyTo: fields.replyTo } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(emojis.length > 0 ? { emojis } : {}),
      ...(card ? { card } : {}),
      ...(fields.reactions ? { reactions: fields.reactions } : {}),
      // Fail closed: an E2EE payload without readable text is a placeholder, never a guess.
      ...(isText && !text && fields.encrypted ? { decryptFailed: true } : {}),
    };
  }

  /**
   * Stickers live on LINE's public sticker CDN, not behind the authenticated API, so the
   * browser never talks to a third party: the server fetches and re-serves them.
   */
  async fetchSticker(stickerId: string, animated: boolean): Promise<MediaBytes | undefined> {
    const variants = animated ? ["sticker_animation", "sticker"] : ["sticker"];
    for (const variant of variants) {
      const response = await fetch(`https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerId}/android/${variant}.png`, {
        signal: AbortSignal.timeout(STICKER_TIMEOUT_MS),
        redirect: "error",
      });
      if (response.status === 404 || response.status === 403) continue;
      if (!response.ok) throw new Error("STICKER_FETCH_FAILED");
      if (!response.headers.get("content-type")?.startsWith("image/png")) throw new Error("STICKER_BAD_TYPE");
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0 || bytes.length > STICKER_MAX_BYTES) throw new Error("STICKER_BAD_SIZE");
      return { mime: "image/png", bytes };
    }
    return undefined;
  }

  /**
   * Profile pictures sit on LINE's public CDNs; like stickers they are fetched and re-served here.
   * Lists use the small `/preview`; the enlarged view asks for the original.
   */
  async fetchAvatar(host: AvatarHost, hash: string, full: boolean): Promise<MediaBytes | undefined> {
    const origin = host === "profile" ? "https://profile.line-scdn.net" : "https://obs.line-scdn.net";
    const response = await fetch(`${origin}/${hash}${full ? "" : "/preview"}`, { signal: AbortSignal.timeout(STICKER_TIMEOUT_MS), redirect: "error" });
    if (response.status === 404 || response.status === 403) return undefined;
    if (!response.ok) throw new Error("AVATAR_FETCH_FAILED");
    const bytes = Buffer.from(await response.arrayBuffer());
    const mime = sniffImage(bytes);
    if (!mime || bytes.length > STICKER_MAX_BYTES) throw new Error("AVATAR_BAD_CONTENT");
    return { mime, bytes };
  }

  async fetchStickerPack(packageId: string): Promise<MediaBytes | undefined> {
    for (const name of ["tab_on.png", "main.png"]) {
      const response = await fetch(`https://stickershop.line-scdn.net/stickershop/v1/product/${packageId}/android/${name}`, {
        signal: AbortSignal.timeout(STICKER_TIMEOUT_MS),
        redirect: "error",
      });
      if (response.status === 404 || response.status === 403) continue;
      if (!response.ok) throw new Error("STICKER_PACK_FETCH_FAILED");
      const bytes = Buffer.from(await response.arrayBuffer());
      const mime = sniffImage(bytes);
      if (!mime || bytes.length > STICKER_MAX_BYTES) throw new Error("STICKER_PACK_BAD_CONTENT");
      return { mime, bytes };
    }
    return undefined;
  }

  /** LINE emoji sit on the same public CDN as stickers; only the static picture is served. */
  async fetchEmoji(productId: string, sticonId: string): Promise<MediaBytes | undefined> {
    const response = await fetch(`https://stickershop.line-scdn.net/sticonshop/v1/sticon/${productId}/android/${sticonId}.png`, {
      signal: AbortSignal.timeout(STICKER_TIMEOUT_MS),
      redirect: "error",
    });
    if (response.status === 404 || response.status === 403) return undefined;
    if (!response.ok) throw new Error("EMOJI_FETCH_FAILED");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (sniffImage(bytes) !== "image/png" || bytes.length > STICKER_MAX_BYTES) throw new Error("EMOJI_BAD_CONTENT");
    return { mime: "image/png", bytes };
  }

  /**
   * The packages come from the account's own product list (so only owned stickers are offered);
   * sticker ids and titles come from the public CDN metadata, falling back to LINE's id ranges.
   */
  async fetchStickerPackages(): Promise<StickerPackage[]> {
    const client = this.requireClient();
    if (this.stickerPackages && Date.now() - this.stickerPackages.at < STICKER_PACKS_CACHE_MS) return this.stickerPackages.packages;
    const result: unknown = await client.base.request.request(
      LINEStruct.getOwnedProductSummaries_args({ shopId: "stickershop", offset: 0, limit: 200, locale: { language: "zh", country: "TW" }, request: {} }),
      "getOwnedProductSummaries",
      4,
      true,
      "/TSHOP4",
    );
    const owned = parseOwnedProducts(result);
    const packages: StickerPackage[] = [];
    for (let offset = 0; offset < owned.length; offset += PACK_META_CONCURRENCY) {
      const batch = await Promise.all(owned.slice(offset, offset + PACK_META_CONCURRENCY).map(async (product): Promise<StickerPackage | undefined> => {
        const meta = await this.fetchPackageMeta(product.packageId);
        const stickerIds = meta?.stickerIds ?? product.rangeStickerIds;
        if (stickerIds.length === 0) return undefined;
        return { packageId: product.packageId, name: meta?.name || product.name || `貼圖包 ${product.packageId}`, stickerIds, animated: meta?.animated ?? false };
      }));
      for (const entry of batch) if (entry) packages.push(entry);
    }
    if (this.client === client) this.stickerPackages = { at: Date.now(), packages };
    return packages;
  }

  private async fetchPackageMeta(packageId: number): Promise<PackageMeta | undefined> {
    try {
      const response = await fetch(`https://stickershop.line-scdn.net/stickershop/v1/product/${packageId}/android/productInfo.meta`, {
        signal: AbortSignal.timeout(STICKER_TIMEOUT_MS),
        redirect: "error",
      });
      if (!response.ok) return undefined;
      const text = await response.text();
      return text.length > 1_000_000 ? undefined : parsePackageMeta(JSON.parse(text));
    } catch {
      // The id ranges from the product list still give a usable (if untitled) package.
      return undefined;
    }
  }

  async markRead(channel: ChannelRef, messageId: string): Promise<void> {
    const client = this.requireClient();
    if (channel.kind === "square") {
      await client.base.square.markAsRead({ request: { squareChatMid: channel.channelId, messageId } });
      return;
    }
    await client.base.talk.sendChatChecked({ chatMid: channel.channelId, lastMessageId: messageId, seq: await client.base.getReqseq() });
  }

  /**
   * Image/video/audio that someone sent. Encrypted (E2EE) media is decrypted here; plain media is
   * downloaded with the session's credentials, capped by size, and its type is decided by sniffing.
   */
  async fetchMessageMedia(messageId: string): Promise<MediaBytes | undefined> {
    const origin = this.mediaOrigins.get(messageId);
    if (!origin || !MEDIA_KIND[String(origin.raw.contentType)]) return undefined;
    const bytes = await this.messageBytes(messageId, origin);
    const mime = bytes && sniffMedia(bytes);
    return bytes && mime ? { mime, bytes } : undefined;
  }

  /** Served only as a download (`Content-Disposition: attachment`), so the bytes are never interpreted. */
  async fetchMessageFile(messageId: string): Promise<MediaBytes | undefined> {
    const origin = this.mediaOrigins.get(messageId);
    if (!origin || !isFileType(origin.raw.contentType)) return undefined;
    const bytes = await this.messageBytes(messageId, origin);
    if (!bytes) return undefined;
    const name = String(origin.raw.contentMetadata?.FILE_NAME ?? "").replace(/[\u0000-\u001f\u007f/\\]/g, "_").slice(0, MAX_FILE_NAME);
    return { mime: "application/octet-stream", bytes, filename: name || "file" };
  }

  private async messageBytes(messageId: string, { raw, square }: { raw: LineMessage; square: boolean }): Promise<Buffer | undefined> {
    const client = this.requireClient();
    // FILE_SIZE is advisory (and the encrypted size for E2EE); the real limit is enforced on the bytes below.
    if (Number(raw.contentMetadata?.FILE_SIZE) > this.downloadMaxBytes) return undefined;
    let bytes: Buffer | undefined;
    if ((raw.chunks?.length ?? 0) > 0 && raw.contentMetadata?.e2eeVersion) {
      if (square) return undefined;
      const file = await client.base.obs.downloadMediaByE2EE(raw);
      bytes = file ? Buffer.from(await file.arrayBuffer()) : undefined;
    } else {
      bytes = await this.downloadPlainMedia(client, messageId, square);
    }
    return bytes && bytes.length > 0 && bytes.length <= this.downloadMaxBytes ? bytes : undefined;
  }

  private async downloadPlainMedia(client: Client, messageId: string, square: boolean): Promise<Buffer | undefined> {
    const { base } = client;
    if (!base.authToken) throw new Error("NOT_AUTHENTICATED");
    // No redirects: the LINE token header must never follow a redirect to another host.
    const response = await base.fetch(base.obs.getMessageDataUrl(messageId, false, square), {
      headers: { accept: "*/*", "x-line-application": base.request.systemType, "x-Line-access": base.authToken },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      redirect: "error",
    });
    if (response.status === 404 || response.status === 403 || response.status === 410) return undefined;
    if (!response.ok) throw new Error("MEDIA_FETCH_FAILED");
    if (Number(response.headers.get("content-length")) > this.downloadMaxBytes || !response.body) {
      await response.body?.cancel();
      return undefined;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      total += part.value.length;
      if (total > this.downloadMaxBytes) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(part.value);
    }
    return Buffer.concat(chunks);
  }

  async fetchReadPositions(channel: ChannelRef): Promise<ReadPosition[]> {
    if (channel.kind === "square") return [];
    const client = this.requireClient();
    const result = await client.base.talk.getMessageReadRange({ chatIds: [channel.channelId] });
    return parseReadRanges(result, this.getProfile().userId);
  }

  private rememberProfile(mid: string, name: string, pictureId: string | undefined, settled: boolean, role?: MemberRole): void {
    this.profiles.set(mid, { name: name || UNKNOWN_MEMBER, ...(pictureId ? { pictureId } : {}), ...(role ? { role } : {}), settled });
  }

  private rememberName(mid: string, name: string): void {
    const known = this.profiles.get(mid);
    this.profiles.set(mid, { ...known, name, settled: known?.settled ?? false });
  }

  /**
   * Fills in names and pictures for senders the friend list does not cover (group members,
   * OpenChat members). Never throws and is time-boxed: a failed lookup only means the UI shows
   * the generic member name until the retry delay passes.
   */
  private async resolveMembers(client: Client, source: "talk" | "square", mids: Iterable<string>): Promise<void> {
    const now = Date.now();
    const pending = [...new Set(mids)]
      .filter((mid) => (source === "square" ? mid.length > 0 : TALK_USER_MID.test(mid)))
      .filter((mid) => !this.profiles.get(mid)?.settled && (this.lookupMisses.get(mid) ?? 0) <= now)
      .slice(0, MAX_LOOKUPS_PER_CALL);
    if (pending.length === 0) return;
    const timeout = Promise.withResolvers<void>();
    const timer = setTimeout(timeout.resolve, LOOKUP_TIMEOUT_MS);
    try {
      await Promise.race([source === "square" ? this.lookupSquareMembers(client, pending) : this.lookupContacts(client, pending), timeout.promise]);
    } finally {
      clearTimeout(timer);
    }
    const retryAt = Date.now() + LOOKUP_RETRY_MS;
    for (const mid of pending) if (!this.profiles.get(mid)?.settled) this.lookupMisses.set(mid, retryAt);
    if (this.lookupMisses.size > MAX_LOOKUP_MISSES) {
      const now = Date.now();
      for (const [mid, until] of this.lookupMisses) if (until <= now) this.lookupMisses.delete(mid);
    }
  }

  private async lookupContacts(client: Client, mids: string[]): Promise<void> {
    for (let offset = 0; offset < mids.length; offset += CONTACT_BATCH) {
      try {
        const { contacts } = await client.base.talk.getContactsV2({ mids: mids.slice(offset, offset + CONTACT_BATCH) });
        if (this.client !== client) return;
        for (const { contact } of Object.values(contacts ?? {})) {
          if (contact?.mid) this.rememberProfile(contact.mid, contact.displayNameOverridden || contact.displayName, avatarMediaId("profile", contact.pictureStatus), true);
        }
      } catch {
        // Unresolved mids get a retry delay in resolveMembers.
      }
    }
  }

  private async lookupSquareMembers(client: Client, mids: string[]): Promise<void> {
    for (let offset = 0; offset < mids.length; offset += SQUARE_LOOKUP_CONCURRENCY) {
      await Promise.all(mids.slice(offset, offset + SQUARE_LOOKUP_CONCURRENCY).map(async (mid) => {
        try {
          const { squareMember } = await client.base.square.getSquareMember({ squareMemberMid: mid });
          if (this.client === client) this.rememberProfile(mid, squareMember.displayName, avatarMediaId("obs", squareMember.profileImageObsHash), true, memberRole(squareMember.role));
        } catch {
          // Unresolved mids get a retry delay in resolveMembers.
        }
      }));
    }
  }

  /** See LineProvider.lookupMemberPicture. A remembered picture answers without asking LINE; a fresh answer is remembered. */
  async lookupMemberPicture(channel: ChannelRef, memberId: string): Promise<{ pictureId?: string } | undefined> {
    const client = this.requireClient();
    const known = this.profiles.get(memberId);
    if (channel.kind === "square") {
      if (!SQUARE_MEMBER_MID.test(memberId)) return undefined;
      const squareMid = await this.squareMidOf(client, channel.channelId);
      if (known?.settled && known.pictureId && this.squareOfMember.get(memberId) === squareMid) return { pictureId: known.pictureId };
      const reply = await client.base.square.getSquareMember({ squareMemberMid: memberId }) as unknown as {
        squareMember?: { squareMid?: unknown; displayName?: unknown; profileImageObsHash?: unknown; role?: unknown };
      } | undefined;
      if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
      const member = reply?.squareMember;
      if (!member || member.squareMid !== squareMid) return undefined;
      const pictureId = avatarMediaId("obs", typeof member.profileImageObsHash === "string" ? member.profileImageObsHash : undefined);
      this.rememberProfile(memberId, typeof member.displayName === "string" ? member.displayName : "", pictureId, true, memberRole(member.role));
      this.rememberSquareMember(memberId, squareMid);
      return pictureId ? { pictureId } : {};
    }
    if (!TALK_USER_MID.test(memberId)) return undefined;
    if (known?.settled && known.pictureId) return { pictureId: known.pictureId };
    const { contacts } = await client.base.talk.getContactsV2({ mids: [memberId] });
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    const contact = Object.values(contacts ?? {}).map((entry) => entry?.contact).find((entry) => entry?.mid === memberId);
    if (!contact) return undefined;
    const pictureId = avatarMediaId("profile", contact.pictureStatus);
    this.rememberProfile(memberId, contact.displayNameOverridden || contact.displayName, pictureId, true);
    return pictureId ? { pictureId } : {};
  }

  /** Which community an OpenChat member id was confirmed in by lookupMemberPicture (bounded; oldest dropped first). */
  private readonly squareOfMember = new Map<string, string>();

  private rememberSquareMember(memberId: string, squareMid: string): void {
    this.squareOfMember.delete(memberId);
    this.squareOfMember.set(memberId, squareMid);
    while (this.squareOfMember.size > MAX_SQUARE_MEMBER_MEMO) this.squareOfMember.delete(this.squareOfMember.keys().next().value!);
  }

  private requireClient(): Client {
    if (!this.client || this.stopped) throw new Error("NOT_AUTHENTICATED");
    return this.client;
  }

  async fetchHistory(channel: ChannelRef, limit: number, before?: string): Promise<HistoryPage> {
    const client = this.requireClient();
    return channel.kind === "square"
      ? this.fetchSquareHistory(client, channel, limit, before)
      : this.fetchTalkHistory(client, channel, limit, before);
  }

  private async fetchTalkHistory(client: Client, channel: ChannelRef, limit: number, before?: string): Promise<HistoryPage> {
    const talk = client.base.talk;
    let fetched: LineMessage[];
    let requested = limit;
    let anchorId: string | undefined;
    if (before) {
      const [deliveredTime, messageId] = before.split(":");
      // LINE's end cursor is inclusive: ask for one extra and drop the message we already have.
      requested = limit + 1;
      anchorId = messageId;
      fetched = await talk.getPreviousMessagesV2WithRequest({
        request: { messageBoxId: channel.channelId, endMessageId: { deliveredTime: BigInt(deliveredTime!), messageId: BigInt(messageId!) }, messagesCount: requested },
      });
    } else {
      fetched = await talk.getRecentMessagesV2({ messageBoxId: channel.channelId, messagesCount: limit });
    }
    if (this.client !== client) throw new Error("HISTORY_INVALIDATED");
    const raws = fetched.filter((raw) => raw.id !== anchorId);
    const readable: { raw: LineMessage; undecryptable: boolean }[] = [];
    for (const raw of raws) readable.push(await this.decryptTalk(client, raw));
    await this.resolveMembers(client, "talk", readable.flatMap((entry) => [entry.raw.from, ...chatEventMids(entry.raw.contentMetadata)]));
    if (this.client !== client) throw new Error("HISTORY_INVALIDATED");
    const myMid = this.getProfile().userId;
    const messages = readable.map((entry) => this.talkToMessage(entry.raw, myMid, entry.undecryptable));
    messages.sort((a, b) => a.createdAt - b.createdAt);
    const oldest = raws.reduce<LineMessage | undefined>((found, raw) => (!found || Number(raw.createdTime) < Number(found.createdTime) ? raw : found), undefined);
    const anchor = oldest && (Number(oldest.deliveredTime) > 0 ? oldest.deliveredTime : oldest.createdTime);
    return {
      messages,
      hasMore: fetched.length >= requested && oldest !== undefined,
      ...(oldest ? { cursor: `${anchor}:${oldest.id}` } : {}),
    };
  }

  // Walk LINE's retained event window once. Cursors identify messages rather than array offsets:
  // a refreshed window or an out-of-order live delivery must not shift the next page.
  private async fetchSquareHistory(client: Client, channel: ChannelRef, limit: number, before?: string): Promise<HistoryPage> {
    const all = await this.loadSquareMessages(client, channel.channelId);
    if (this.client !== client) throw new Error("HISTORY_INVALIDATED");
    let end = all.length;
    if (before !== undefined) {
      const match = /^(\d+):(\d{1,24})$/.exec(before);
      if (!match || !Number.isSafeInteger(Number(match[1]))) throw new Error("INVALID_CURSOR");
      end = all.findIndex((message) => this.compareSquareMessages(message, { createdAt: Number(match[1]), messageId: match[2]! }) >= 0);
      if (end < 0) end = all.length;
    }
    const start = Math.max(0, end - limit);
    const messages = all.slice(start, end);
    const cached = this.squareCache.get(channel.channelId);
    for (const message of messages) {
      const raw = cached?.origins.get(message.messageId);
      if (raw && !message.unsent) this.rememberMedia(raw, true);
    }
    const oldest = messages[0];
    return { messages, hasMore: start > 0, ...(start > 0 && oldest ? { cursor: `${oldest.createdAt}:${oldest.messageId}` } : {}) };
  }

  private async loadSquareMessages(client: Client, squareChatMid: string): Promise<Message[]> {
    const cached = this.squareCache.get(squareChatMid);
    if (cached?.loading) return cached.loading;
    if (cached && Date.now() - cached.at < SQUARE_CACHE_MS) return cached.messages;
    const entry: SquareHistory = { at: 0, messages: [], origins: new Map(), updates: new Map(), liveUpdates: new Set() };
    // Take-backs are permanent; reaction snapshots are not. Only events arriving during this
    // walk override its history statuses, otherwise an expired live snapshot would win forever.
    if (cached) for (const [id, update] of cached.updates) {
      if (update.unsent) entry.updates.set(id, { unsent: true });
    }
    if (!cached && this.squareCache.size >= SQUARE_CACHE_ENTRIES) this.squareCache.delete(this.squareCache.keys().next().value!);
    this.squareCache.set(squareChatMid, entry);
    const loading = this.walkSquareMessages(client, squareChatMid, entry);
    entry.loading = loading;
    try {
      return await loading;
    } catch (error) {
      if (this.squareCache.get(squareChatMid) === entry) this.squareCache.delete(squareChatMid);
      throw error;
    } finally {
      entry.loading = undefined;
    }
  }

  private async walkSquareMessages(client: Client, squareChatMid: string, entry: SquareHistory): Promise<Message[]> {
    const found = new Map<string, { raw: LineSquareMessage; name?: string; reactions?: unknown }>();
    let token: { syncToken?: string; continuationToken?: string } = {};
    for (let page = 0; page < SQUARE_MAX_PAGES; page += 1) {
      // The installed 3.4.2 wrapper spreads options; thrift declares continuationToken.
      const response = await client.base.square.fetchSquareChatEvents({
        squareChatMid, limit: SQUARE_PAGE_SIZE, ...token,
      } as Parameters<Client["base"]["square"]["fetchSquareChatEvents"]>[0]);
      if (this.client !== client || this.squareCache.get(squareChatMid) !== entry) throw new Error("HISTORY_INVALIDATED");
      for (const event of response.events) {
        const payload = event.payload.receiveMessage ?? event.payload.sendMessage;
        if (payload?.squareMessage?.message.to === squareChatMid) {
          found.set(payload.squareMessage.message.id, { raw: payload.squareMessage, name: payload.senderDisplayName, reactions: payload.messageReactionStatus });
        }
        const destroyed = event.payload.notifiedDestroyMessage;
        if (destroyed?.squareChatMid === squareChatMid) this.updateSquareMessage(squareChatMid, destroyed.messageId, { unsent: true }, false);
        const update = event.payload.notifiedUpdateMessageStatus;
        const status = update?.messageStatus?.contents?.messageReactionStatus;
        if (update?.squareChatMid === squareChatMid) {
          const reactions = squareReactions(status);
          if (reactions || isEmptySquareStatus(status)) this.updateSquareMessage(squareChatMid, update.messageId, { reactions }, false);
        }
      }
      if (response.events.length === 0 || !response.continuationToken) break;
      token = { syncToken: response.syncToken, continuationToken: response.continuationToken };
    }
    for (const { raw, name } of found.values()) if (name) this.rememberName(raw.message.from, name);
    await this.resolveMembers(client, "square", [...found.values()].map(({ raw }) => raw.message.from));
    if (this.client !== client || this.squareCache.get(squareChatMid) !== entry) throw new Error("HISTORY_INVALIDATED");
    const merged = new Map<string, Message>();
    for (const { raw, reactions } of found.values()) {
      const message = this.squareToMessage(raw, undefined, true, reactions);
      // Conversion is preview-only until a page is shown; preserve the media descriptor without
      // registering all 5,000 walked objects in the 500-entry download allowlist.
      const media = MEDIA_KIND[String(raw.message.contentType)];
      if (media && /^\d{1,24}$/.test(message.messageId)) message.mediaId = `msg-${message.messageId}`;
      if (message.card?.kind === "file" && /^\d{1,24}$/.test(message.messageId)) message.card = { ...message.card, fileId: `file-${message.messageId}` };
      entry.origins.set(message.messageId, raw.message);
      merged.set(message.messageId, message);
    }
    for (const message of entry.messages) merged.set(message.messageId, message);
    entry.messages = [...merged.values()];
    entry.messages.sort((a, b) => this.compareSquareMessages(a, b));
    for (const [id, update] of entry.updates) this.applySquareUpdate(entry, id, update);
    this.boundSquareHistory(entry);
    entry.at = Date.now();
    return entry.messages;
  }

  private compareSquareMessages(a: Pick<Message, "createdAt" | "messageId">, b: Pick<Message, "createdAt" | "messageId">): number {
    return a.createdAt - b.createdAt || a.messageId.length - b.messageId.length || a.messageId.localeCompare(b.messageId);
  }

  private boundSquareHistory(entry: SquareHistory): void {
    if (entry.messages.length > SQUARE_MAX_MESSAGES) {
      for (const message of entry.messages.splice(0, entry.messages.length - SQUARE_MAX_MESSAGES)) {
        entry.origins.delete(message.messageId);
        entry.updates.delete(message.messageId);
        entry.liveUpdates.delete(message.messageId);
      }
    }
  }

  private applySquareUpdate(entry: SquareHistory, id: string, update: { unsent?: boolean; reactions?: Reactions }): void {
    const index = entry.messages.findIndex((message) => message.messageId === id);
    if (index < 0) return;
    const message = entry.messages[index]!;
    if (update.unsent) {
      entry.messages[index] = { messageId: message.messageId, channelId: message.channelId, channelKind: message.channelKind, senderId: message.senderId, senderName: message.senderName, createdAt: message.createdAt, contentType: message.contentType, unsent: true };
      entry.origins.delete(id);
    } else if (!message.unsent && "reactions" in update) {
      const { reactions: _old, ...rest } = message;
      entry.messages[index] = { ...rest, ...(update.reactions ? { reactions: update.reactions } : {}) };
    }
  }

  private updateSquareMessage(chatId: string, id: string, update: { unsent?: boolean; reactions?: Reactions }, live = true): void {
    const entry = this.squareCache.get(chatId);
    if (!entry) return;
    const known = entry.updates.get(id);
    if (live) entry.liveUpdates.add(id);
    entry.updates.set(id, !live && entry.liveUpdates.has(id) ? { ...update, ...known } : { ...known, ...update });
    if (entry.updates.size > SQUARE_MAX_MESSAGES) {
      const oldest = entry.updates.keys().next().value!;
      entry.updates.delete(oldest);
      entry.liveUpdates.delete(oldest);
    }
    this.applySquareUpdate(entry, id, entry.updates.get(id)!);
  }

  /** Merge live/own deliveries even while the initial walk is awaiting LINE or sender lookups. */
  private rememberSquareMessage(message: Message): void {
    const cached = this.squareCache.get(message.channelId);
    if (!cached) return;
    const index = cached.messages.findIndex((entry) => entry.messageId === message.messageId);
    if (index >= 0) cached.messages[index] = message;
    else cached.messages.push(message);
    if (cached.messages.length > 1 && this.compareSquareMessages(cached.messages.at(-2)!, cached.messages.at(-1)!) > 0) cached.messages.sort((a, b) => this.compareSquareMessages(a, b));
    const origin = this.mediaOrigins.get(message.messageId);
    if (origin?.square) cached.origins.set(message.messageId, origin.raw);
    const update = cached.updates.get(message.messageId);
    if (update) this.applySquareUpdate(cached, message.messageId, update);
    if (update?.unsent) this.mediaOrigins.delete(message.messageId);
    this.boundSquareHistory(cached);
  }

  async sendText(channel: ChannelRef, text: string, options: SendTextOptions = {}): Promise<Message> {
    const client = this.requireClient();
    const me = this.getProfile();
    const contentMetadata = mentionMetadata(options.mentions ?? []);
    const reply = options.replyTo ? { relatedMessageId: options.replyTo } : {};
    // The echo carries what we sent even if LINE's answer omits it (an E2EE reply has only ciphertext chunks).
    const echo = ({ decryptFailed: _unreadable, ...message }: Message): Message => ({
      ...message, text, ...(options.replyTo ? { replyTo: options.replyTo } : {}), ...(options.mentions?.length ? { mentions: options.mentions } : {}),
    });
    if (channel.kind === "square") {
      const { createdSquareMessage } = await client.base.square.sendMessage({ squareChatMid: channel.channelId, text, contentMetadata, ...reply });
      if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
      const message = echo(this.squareToMessage(createdSquareMessage, me.displayName));
      this.rememberSquareMessage(message);
      return message;
    }
    const sent = await this.sendTalkText(client, channel.channelId, text, contentMetadata, options.replyTo);
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    return echo(this.talkToMessage({ ...sent, to: channel.channelId, from: me.userId }, me.userId));
  }

  /**
   * Plain first; when LINE demands E2EE the payload is encrypted here rather than by linejs' own retry,
   * which encrypts the text alone and leaves MENTION only in plain metadata. Received E2EE messages
   * carry such metadata inside the payload (decryptE2EEMessage merges it back), so it goes there too.
   */
  private async sendTalkText(client: Client, to: string, text: string, contentMetadata: Record<string, string>, replyTo?: string): Promise<LineMessage> {
    const reply = replyTo ? { relatedMessageId: replyTo } : {};
    try {
      return await client.base.talk.sendMessage({ to, text, contentMetadata, ...reply, e2ee: false });
    } catch (error) {
      if (!String((error as { data?: { code?: unknown } } | undefined)?.data?.code ?? "").includes("E2EE")) throw error;
    }
    const chunks = await client.base.e2ee.encryptE2EEMessage(to, { ...contentMetadata, text }, "NONE");
    return client.base.talk.sendMessage({
      to, contentType: "NONE", chunks, e2ee: true, ...reply,
      contentMetadata: { ...contentMetadata, e2eeVersion: "2", contentType: "0", e2eeMark: "2" },
    });
  }

  async sendSticker(channel: ChannelRef, packageId: number, stickerId: number): Promise<Message> {
    const client = this.requireClient();
    const me = this.getProfile();
    const contentMetadata = { STKVER: "100", STKPKGID: String(packageId), STKID: String(stickerId) };
    if (channel.kind === "square") {
      const { createdSquareMessage } = await client.base.square.sendMessage({ squareChatMid: channel.channelId, contentType: "STICKER", contentMetadata });
      if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
      const message = this.squareToMessage(createdSquareMessage, me.displayName);
      this.rememberSquareMessage(message);
      return message;
    }
    const sent = await client.base.talk.sendMessage({ to: channel.channelId, contentType: "STICKER", contentMetadata });
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    return this.talkToMessage({ ...sent, to: channel.channelId, from: me.userId, contentType: "STICKER", contentMetadata }, me.userId);
  }

  /**
   * LINE creates the message server-side while the media is uploaded, and the sending client gets
   * no live event for its own message, so the message is built here for the caller to show.
   */
  async sendMedia(channel: ChannelRef, media: MediaBytes): Promise<Message> {
    const client = this.requireClient();
    const me = this.getProfile();
    const isVideo = media.mime.startsWith("video/");
    const blob = new Blob([new Uint8Array(media.bytes)], { type: media.mime });
    const filename = isVideo ? `video.${media.mime === "video/quicktime" ? "mov" : "mp4"}` : `image.${media.mime === "image/png" ? "png" : media.mime === "image/gif" ? "gif" : "jpg"}`;
    // LINE shows this number as the clip length and never works it out itself.
    const durationMs = isVideo ? mp4DurationMs(media.bytes) : undefined;
    try {
      const uploaded = await client.base.obs.uploadObjTalk(channel.channelId, isVideo ? "video" : "image", blob, undefined, filename, durationMs);
      if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
      if (uploaded.objId) return this.outgoingMedia(channel, me, uploaded.objId, isVideo ? "VIDEO" : "IMAGE");
    } catch {
      // Fall through: end-to-end encrypted chats reject plain uploads.
    }
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    if (channel.kind === "square" || !(channel.channelId.startsWith("u") || channel.channelId.startsWith("c"))) {
      throw new Error("MEDIA_SEND_FAILED");
    }
    const oType = isVideo ? "video" : media.mime === "image/gif" ? "gif" : "image";
    const message = await client.base.obs.uploadMediaByE2EE({ data: blob, oType, to: channel.channelId, filename, ...(durationMs ? { durationMs } : {}) });
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    return this.talkToMessage({ ...message, to: channel.channelId, from: me.userId }, me.userId);
  }

  async unsendMessage(channel: ChannelRef, messageId: string): Promise<void> {
    const client = this.requireClient();
    // Same calls as linejs' TalkMessage.unsend()/SquareMessage.unsend(), without their extra ownership lookup (the hub checks).
    if (channel.kind === "square") await client.base.square.unsendMessage({ messageId, squareChatMid: channel.channelId });
    else await client.base.talk.unsendMessage({ messageId });
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    this.mediaOrigins.delete(messageId);
    this.updateSquareMessage(channel.channelId, messageId, { unsent: true });
  }

  async removeMember(channel: ChannelRef, memberId: string): Promise<void> {
    const client = this.requireClient();
    if (channel.kind === "square") {
      // linejs' own helper: re-reads the member and sets its membership to KICK_OUT (removes it from the whole community).
      await client.base.square.deleteOtherFromSquare(memberId);
    } else if (channel.kind === "group") {
      const reqSeq = await client.base.getReqseq("talk");
      await client.base.talk.deleteOtherFromChat({ request: { reqSeq, chatMid: channel.channelId, targetUserMids: [memberId] } });
    } else {
      throw new Error("REMOVE_UNSUPPORTED");
    }
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
  }

  async deleteMessage(channel: ChannelRef, messageId: string): Promise<void> {
    const client = this.requireClient();
    // Only OpenChat lets a manager delete someone else's message for everyone.
    if (channel.kind !== "square") throw new Error("DELETE_UNSUPPORTED");
    await client.base.square.destroyMessage({ messageId, squareChatMid: channel.channelId });
    if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
    this.mediaOrigins.delete(messageId);
    this.updateSquareMessage(channel.channelId, messageId, { unsent: true });
  }

  async react(channel: ChannelRef, messageId: string, kind: ReactionKind | undefined): Promise<void> {
    const client = this.requireClient();
    // OpenChat requests count on their own sequence ("sq"), as linejs' square sends do.
    const reqSeq = await client.base.getReqseq(channel.kind === "square" ? "sq" : "talk");
    if (channel.kind === "square") {
      // OpenChat has no cancel call: MessageReactionType UNDO takes the reaction back.
      await client.base.square.reactToMessage({ request: { reqSeq, squareChatMid: channel.channelId, messageId, reactionType: kind ?? "UNDO" } });
      if (this.client !== client) throw new Error("NOT_AUTHENTICATED");
      const message = this.squareCache.get(channel.channelId)?.messages.find((entry) => entry.messageId === messageId);
      if (message && !message.unsent) {
        this.updateSquareMessage(channel.channelId, messageId, {
          reactions: withMyReaction(message.reactions, kind),
        });
      }
    } else if (kind) {
      await client.base.talk.react({ id: BigInt(messageId), reaction: kind, reqSeq });
    } else {
      await client.base.talk.cancelReaction({ cancelReactionRequest: { reqSeq, messageId: BigInt(messageId) } });
    }
  }

  /** A plain upload's object id is the id of the message LINE created for it. */
  private outgoingMedia(channel: ChannelRef, me: Profile, id: string, contentType: "IMAGE" | "VIDEO"): Message {
    const toType = { user: "USER", room: "ROOM", group: "GROUP", square: "SQUARE_CHAT" }[channel.kind];
    const raw = { id, to: channel.channelId, from: me.userId, toType, contentType, contentMetadata: {}, createdTime: String(Date.now()) } as unknown as LineMessage;
    if (channel.kind !== "square") return this.talkToMessage(raw, me.userId);
    const message = this.squareToMessage({ message: raw } as LineSquareMessage, me.displayName);
    this.rememberSquareMessage(message);
    return message;
  }

  // linejs 3.4.2 `fetchUsers()` sends every friend mid in one getContactsV3 call, which
  // LINE rejects above 100 mids ("max_size":100). Page it here instead.
  private async fetchFriends(client: Client): Promise<Channel[]> {
    const { userFriendMids } = await client.base.relation.getUserFriendIds({ request: { blockStatus: "ALL" } });
    const batches: string[][] = [];
    for (let offset = 0; offset < (userFriendMids?.length ?? 0); offset += FRIEND_BATCH) batches.push(userFriendMids.slice(offset, offset + FRIEND_BATCH));
    const friends: Channel[] = [];
    // A few batches at a time: a large friend list is not a long line of sequential round trips,
    // and LINE is not hit with every batch at once.
    for (let wave = 0; wave < batches.length; wave += FRIEND_BATCH_CONCURRENCY) {
      const answers = await Promise.all(batches.slice(wave, wave + FRIEND_BATCH_CONCURRENCY).map((mids) => client.base.relation.getContactsV3({ mids })));
      for (const { responses } of answers) {
        for (const contact of responses) {
          const name = contact.friendDetail?.user?.overriddenName || contact.targetProfileDetail?.profileName || UNKNOWN_MEMBER;
          const pictureId = avatarMediaId("profile", contact.targetProfileDetail?.pictureStatus);
          this.rememberProfile(contact.targetUserMid, name, pictureId, true);
          friends.push({ channelId: contact.targetUserMid, kind: "user", name, ...(pictureId ? { pictureId } : {}) });
        }
      }
    }
    return friends;
  }

  async fetchChannels(): Promise<Channel[]> {
    const client = this.client;
    if (!client || this.stopped) throw new Error("NOT_AUTHENTICATED");
    // Square access is optional (accounts without OpenChat must still list talk chats); all four start at once.
    const squaresLoading = Promise.allSettled([client.fetchJoinedSquares(), client.fetchJoinedSquareChats()]);
    const [chats, friends] = await Promise.all([client.fetchJoinedChats(), this.fetchFriends(client)]);
    const [squares, squareChats] = await squaresLoading;
    const channels: Channel[] = [...friends];
    for (const chat of chats) {
      const type = String(chat.raw.type);
      const members = Object.keys(chat.raw.extra?.groupExtra?.memberMids ?? {}).length;
      const pictureId = avatarMediaId("profile", chat.raw.picturePath);
      channels.push({
        channelId: chat.mid,
        kind: type === "ROOM" || type === "1" ? "room" : "group",
        name: chat.name || "未命名聊天",
        ...(members > 0 ? { memberCount: members } : {}),
        ...(pictureId ? { pictureId } : {}),
      });
    }
    if (squareChats.status === "fulfilled") {
      const squareNames: Record<string, string> = {};
      if (squares.status === "fulfilled") for (const square of squares.value) squareNames[square.mid] = square.name;
      for (const chat of squareChats.value) {
        const squareName = squareNames[chat.raw.squareMid];
        if (typeof chat.raw.squareMid === "string") this.squareOfChat.set(chat.raw.squareChatMid, chat.raw.squareMid);
        const chatName = chat.raw.name || "未命名聊天";
        const pictureId = avatarMediaId("obs", chat.raw.chatImageObsHash);
        channels.push({
          channelId: chat.raw.squareChatMid,
          kind: "square",
          name: squareName && squareName !== chatName ? `${squareName} / ${chatName}` : chatName,
          ...(pictureId ? { pictureId } : {}),
        });
      }
    }
    await this.attachSummaries(client, channels);
    return channels;
  }

  /**
   * Per chat, what LINE's own list shows: the unread count, when it was last active and its last message
   * (the list preview). Badges must match LINE (a chat read on the phone has none), not what this page
   * happened to receive. Best effort: without a summary the list simply shows no badge or preview.
   */
  private async attachSummaries(client: Client, channels: Channel[]): Promise<void> {
    const counts = new Map<string, number>();
    const activeAt = new Map<string, number>();
    const talkLast = new Map<string, LineMessage>();
    const squareLast = new Map<string, { raw: LineSquareMessage; name?: string }>();
    try {
      const seen = new Set<string>();
      let minChatId: string | undefined;
      for (let page = 0; page < UNREAD_MAX_PAGES; page += 1) {
        const { messageBoxes, hasNext } = await client.base.talk.getMessageBoxes({
          messageBoxListRequest: { withUnreadCount: true, lastMessagesPerMessageBoxCount: 1, ...(minChatId ? { minChatId } : {}) },
        });
        const fresh = (messageBoxes ?? []).filter((box) => !seen.has(box.id));
        for (const box of fresh) {
          seen.add(box.id);
          counts.set(box.id, Number(box.unreadCount));
          const delivered = Number(box.lastDeliveredMessageId?.deliveredTime);
          if (Number.isFinite(delivered) && delivered > 0) activeAt.set(box.id, delivered);
          const last = box.lastMessages?.[0];
          if (last && typeof last.id === "string") talkLast.set(box.id, last);
        }
        if (!hasNext || fresh.length === 0) break;
        minChatId = fresh.at(-1)!.id;
      }
    } catch {
      // Talk chats just show no badge or preview this time.
    }
    const squares = channels.filter((channel) => channel.kind === "square");
    for (let offset = 0; offset < squares.length; offset += SQUARE_LOOKUP_CONCURRENCY) {
      await Promise.all(squares.slice(offset, offset + SQUARE_LOOKUP_CONCURRENCY).map(async (channel) => {
        try {
          const { chatStatus } = await client.base.square.getSquareChatStatus({ request: { squareChatMid: channel.channelId } });
          counts.set(channel.channelId, Number(chatStatus.otherStatus.unreadMessageCount));
          const members = Number(chatStatus.otherStatus.memberCount);
          if (Number.isInteger(members) && members > 0) channel.memberCount = members;
          const last = chatStatus.lastMessage;
          if (last?.message && typeof last.message.id === "string") squareLast.set(channel.channelId, { raw: last, name: chatStatus.senderDisplayName });
        } catch {
          // This OpenChat shows no badge or preview this time.
        }
      }));
    }
    const previews = await this.previewMessages(client, talkLast, squareLast);
    for (const channel of channels) {
      const count = counts.get(channel.channelId);
      if (count && Number.isFinite(count) && count > 0) channel.unreadCount = Math.min(count, MAX_UNREAD_SHOWN);
      const preview = previews.get(channel.channelId);
      const at = Math.max(activeAt.get(channel.channelId) ?? 0, preview?.createdAt ?? 0);
      if (at > 0) channel.lastMessageAt = at;
      if (preview) channel.lastMessage = preview;
    }
  }

  /** The last message of each chat as a preview: decrypted (once per message), named, but registering no media. */
  private async previewMessages(client: Client, talkLast: Map<string, LineMessage>, squareLast: Map<string, { raw: LineSquareMessage; name?: string }>): Promise<Map<string, Message>> {
    const previews = new Map<string, Message>();
    const myMid = this.getProfile().userId;
    const decrypted = new Map<string, { raw: LineMessage; undecryptable: boolean }>();
    for (const [chatId, raw] of talkLast) {
      let entry = this.previewDecrypts.get(raw.id);
      if (!entry) {
        entry = await this.decryptTalk(client, raw);
        if (this.client !== client) return previews;
        this.previewDecrypts.set(raw.id, entry);
        if (this.previewDecrypts.size > MAX_PREVIEW_DECRYPTS) this.previewDecrypts.delete(this.previewDecrypts.keys().next().value!);
      }
      decrypted.set(chatId, entry);
    }
    for (const { raw, name } of squareLast.values()) if (name) this.rememberName(raw.message.from, name);
    await this.resolveMembers(client, "talk", [...decrypted.values()].flatMap((entry) => [entry.raw.from, ...chatEventMids(entry.raw.contentMetadata)]));
    await this.resolveMembers(client, "square", [...squareLast.values()].map(({ raw }) => raw.message.from));
    for (const [chatId, entry] of decrypted) {
      try {
        const message = this.talkToMessage(entry.raw, myMid, entry.undecryptable, true);
        // A box id is the chat; a message whose chat differs (a stray box) is not shown as this chat's preview.
        if (message.channelId === chatId) previews.set(chatId, message);
      } catch {
        // A preview that does not parse is simply absent.
      }
    }
    for (const [chatId, { raw }] of squareLast) {
      try {
        previews.set(chatId, this.squareToMessage(raw, undefined, true));
      } catch {
        // As above.
      }
    }
    return previews;
  }

  getProfile(): Profile {
    const profile = this.base?.profile;
    if (!profile || !this.client) throw new Error("NOT_AUTHENTICATED");
    const pictureId = avatarMediaId("profile", profile.pictureStatus);
    return { userId: profile.mid, displayName: profile.displayName, ...(pictureId ? { pictureId } : {}) };
  }

  async logout(): Promise<LogoutResult> {
    const base = this.base;
    if (!base || !this.client || this.stopped || this.loggingOut) throw new Error("NOT_AUTHENTICATED");
    this.loggingOut = true;
    try {
      let remoteRevoked = true;
      try {
        await base.auth.logoutZ();
      } catch {
        // Offline or token already invalid: still wipe local credentials, but tell the caller.
        remoteRevoked = false;
      }
      await this.teardown();
      await this.storage.flush();
      // Wipes the token and the E2EE key material; a new login starts from a clean slate.
      await this.storage.clear();
      return { remoteRevoked };
    } finally {
      this.loggingOut = false;
    }
  }

  private async teardown(): Promise<void> {
    this.liveness?.stop();
    this.liveness = undefined;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.signal?.abort();
    this.signal = undefined;
    const base = this.base;
    this.base = undefined;
    this.client = undefined;
    this.profiles.clear();
    this.lookupMisses.clear();
    this.squareOfMember.clear();
    this.mediaOrigins.clear();
    this.previewDecrypts.clear();
    this.stickerPackages = undefined;
    this.squareCache.clear();
    this.retryDelay = 1000;
    if (!base) return;
    base.authToken = undefined;
    base.disabled = true;
    for (const connection of base.push.conns) await connection.close().catch(() => {});
  }

  async close(): Promise<void> {
    this.stopped = true;
    await this.teardown();
    await this.storage.flush();
  }
}
