import type { Config } from "../config.js";
import type { LineProvider } from "../line/provider.js";
import type { ChatStore } from "../model/store.js";
import { CHAT_ID } from "../ws/requests.js";

/**
 * Bot-only, read-only: one member's avatar id for the guard's @-mention pictures
 * (維護者 12/2 20:08「要，改成 @ 誰都能馬上抓到頭貼，改好可以重啟 LINE」).
 * Held to the bot's `api.chats` scope; answers only `pictureId`, never names or other profile fields.
 */
export type MemberPictureResult =
  | { status: "ok"; pictureId?: string }
  | { status: "not-found" }
  | { status: "unknown-chat" }
  | { status: "invalid" }
  | { status: "not-ready" }
  | { status: "failed" };

export type MemberPictureLookup = (chatId: string, memberId: string) => Promise<MemberPictureResult>;

export const MEMBER_PICTURE_TIMEOUT_MS = 8000;
const MEMBER_ID = /^[pu][0-9a-f]{32}$/;

export function createMemberPictureLookup(deps: {
  config: Pick<Config, "api">;
  login: { readonly state: string };
  store: Pick<ChatStore, "channelOf">;
  provider: Pick<LineProvider, "lookupMemberPicture">;
  timeoutMs?: number;
}): MemberPictureLookup {
  const scope: ReadonlySet<string> = new Set(deps.config.api.chats);
  const timeoutMs = deps.timeoutMs ?? MEMBER_PICTURE_TIMEOUT_MS;
  return async (chatId, memberId) => {
    if (!CHAT_ID.test(chatId) || !MEMBER_ID.test(memberId)) return { status: "invalid" };
    if (!scope.has(chatId)) return { status: "unknown-chat" };
    if (deps.login.state !== "ready" || !deps.provider.lookupMemberPicture) return { status: "not-ready" };
    const channel = deps.store.channelOf(chatId);
    if (!channel || channel.kind === "user") return { status: "unknown-chat" };
    // OpenChat members are `p…`, group members `u…`; a mismatch never reaches LINE.
    if ((channel.kind === "square") !== memberId.startsWith("p")) return { status: "not-found" };
    let timer: NodeJS.Timeout | undefined;
    try {
      const answer = await Promise.race([
        deps.provider.lookupMemberPicture({ channelId: chatId, kind: channel.kind }, memberId),
        new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), timeoutMs); }),
      ]);
      if (answer === "timeout") return { status: "failed" };
      if (!answer) return { status: "not-found" };
      return answer.pictureId ? { status: "ok", pictureId: answer.pictureId } : { status: "ok" };
    } catch {
      return { status: "failed" };
    } finally {
      clearTimeout(timer);
    }
  };
}
