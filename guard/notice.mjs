// 守衛通知的共用工具（純函式，測試見 test/guard-notice.test.mjs）。
// - 通知一律「回覆」那則詐騙訊息（LINE 的引用回覆），大家一看就知道是哪一則。
// - LINE 群組可能設了禁止關鍵字（例如「換群」）：含禁字的訊息 LINE 會收下但不給別人看，所以送出前先替換掉。
// - 不引用詐騙者的訊息內容；暱稱是對方取的，也去掉網址、LINE ID 與禁字再放進通知。

export const DEFAULT_BLOCKED_WORDS = { 換群: "假群組" };

/** 把禁字換成安全的說法。blockedWords：{ 禁字: 替代字 } 或 [禁字…]（陣列時換成「＊」）。 */
export function scrubNotice(text, blockedWords = DEFAULT_BLOCKED_WORDS) {
  const pairs = Array.isArray(blockedWords) ? blockedWords.map((word) => [word, "＊"]) : Object.entries(blockedWords ?? {});
  let out = String(text ?? "");
  for (const [word, replacement] of pairs) {
    if (!word) continue;
    // 也抓用空白拆開的寫法（「換 群」）。
    const spaced = [...word].map((ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\u3000]*");
    out = out.replace(new RegExp(spaced, "g"), replacement);
  }
  return out;
}

/** 通知裡的暱稱：去掉網址、LINE ID 樣式、換行，最多 20 字，再過禁字。 */
export function safeName(name, blockedWords = DEFAULT_BLOCKED_WORDS) {
  const cleaned = String(name ?? "").normalize("NFKC")
    .replace(/(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?/gi, "")
    .replace(/@?[\w.-]*\d[\w.-]{4,}/g, "")
    .replace(/[\r\n\t]+/g, " ").trim().slice(0, 20);
  return scrubNotice(cleaned, blockedWords) || "某位成員";
}

/**
 * 拿掉 @ 段落：mention 沒送成功時，不能留下「@名字」純文字（看起來像標到人、甚至像標到同名冒名者）。
 * 每個 mention 範圍連同後面一個空白一起刪掉，其餘文字不動。
 */
export function stripMentions(text, mentions = []) {
  let out = String(text ?? "");
  for (const m of [...mentions].sort((a, b) => b.start - a.start)) {
    let end = m.end;
    if (out[end] === " ") end += 1;
    out = out.slice(0, m.start) + out.slice(end);
  }
  return out.replace(/\n[ \t]+/g, "\n");
}

export const NOTICE_LABEL = "（AI代理）";
/** 守門員送進群的每則訊息結尾都帶（AI代理）；已經有就不重複加（加在結尾，不影響 @ 位置）。 */
export function withAgentLabel(text) {
  const body = String(text ?? "");
  return body.includes(NOTICE_LABEL) ? body : `${body.replace(/\s+$/, "")}${NOTICE_LABEL}`;
}

/**
 * 只留下 keep(userId) 為 true 的 @：其餘 @ 段落從文字刪掉，留下的 @ 位置跟著平移。
 * 原因：LINE 服務只准 @「最近在這個聊天室發過言」的人，只要有一個不符合，整則就回 INVALID_REQUEST。
 */
export function keepMentions(text, mentions = [], keep = () => true) {
  const sorted = [...mentions].sort((a, b) => a.start - b.start);
  const dropped = sorted.filter((m) => !keep(m.userId));
  if (!dropped.length) return { text: String(text ?? ""), mentions: sorted };
  const out = stripMentions(text, dropped);
  const src = String(text ?? "");
  const kept = [];
  for (const m of sorted) {
    if (!keep(m.userId)) continue;
    const label = src.slice(m.start, m.end);
    const from = kept.length ? kept.at(-1).end : 0;
    const start = out.indexOf(label, from);
    if (start < 0) continue;
    kept.push({ ...m, start, end: start + label.length });
  }
  return { text: out, mentions: kept };
}

/** 一則通知最多 @ 幾位管理員（11/5 誤判審查 3：@ 太多人容易 SEND_FAILED）。pinnedIds（發文的詐騙帳號）另計，不佔這 3 位。 */
export const MAX_NOTICE_MENTIONS = 3;
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TRANSIENT = new Set(["TIMEOUT", "RATE_LIMITED"]);

/**
 * 這次要 @ 的人：依文字位置挑，pinned（12/14 第三則：發文的詐騙帳號）一定留、不佔 maxMentions；其餘最多 maxMentions 位。
 * allowUnverified=false 時只挑 canMention 准的（守衛自己記得最近講過話的人）。
 */
function pickMentionIds(mentions, { canMention, maxMentions, pinned, allowUnverified }) {
  const ids = new Set();
  let counted = 0;
  for (const m of [...mentions].sort((a, b) => a.start - b.start)) {
    if (!allowUnverified && canMention && !canMention(m.userId)) continue;
    if (pinned.has(m.userId)) { ids.add(m.userId); continue; }
    if (counted >= maxMentions || ids.has(m.userId)) continue;
    ids.add(m.userId);
    counted += 1;
  }
  return ids;
}
const idsKey = (ids) => [...ids].sort().join(",");

// 組出通知的第一個 frame 與「不引用」重送 frame（sendNotice 與冷卻後補送共用同一套邏輯）。
// 12/14 第三則（士軒「如果沒有權限 那就一定要@管理員 +詐騙者」）：
// - pinnedIds：一定要 @ 的人（發文的詐騙帳號），不佔 maxMentions，管理員滿 3 位也不讓位。
// - tryUnverified：守衛不確定最近講過話的人（例如管理員很久沒講話、守衛重啟後還沒看到）也先帶 @ 試一次；
//   LINE 服務只准 @ 最近 500 則內講過話的人，有一個不符合整則就回 INVALID_REQUEST（本機擋下、沒送到 LINE），
//   這時依序縮小 @ 名單重送（narrowed：先只留守衛確認講過話的，再只留發文帳號），還是不行才拿掉全部 @。
function buildNoticeFrames({ chatId, text, mentions = [], replyTo, canMention, aboutName, maxMentions = MAX_NOTICE_MENTIONS, pinnedIds = [], tryUnverified = false }) {
  text = withAgentLabel(text);
  const plain = mentions.length ? stripMentions(text, mentions) : text;
  const pinned = new Set((pinnedIds ?? []).filter((id) => id && mentions.some((m) => m.userId === id)));
  const allowedIds = pickMentionIds(mentions, { canMention, maxMentions, pinned, allowUnverified: Boolean(tryUnverified) });
  const first = mentions.length ? keepMentions(text, mentions, (id) => allowedIds.has(id)) : { text, mentions };
  const frameOf = (body, ms, reply) => ({ type: "message:send", chatId, text: body, ...(ms.length ? { mentions: ms } : {}), ...(reply ? { replyTo: reply } : {}) });
  const firstFrame = frameOf(first.mentions.length ? first.text : plain, first.mentions, replyTo);
  const narrowed = [];
  if (first.mentions.length) {
    const seen = new Set([idsKey(allowedIds)]);
    const sets = [];
    if (tryUnverified) sets.push(pickMentionIds(mentions, { canMention, maxMentions, pinned, allowUnverified: false }));
    if (pinned.size) sets.push(new Set([...pinned].filter((id) => tryUnverified || !canMention || canMention(id))));
    for (const ids of sets) {
      const key = idsKey(ids);
      if (!ids.size || seen.has(key)) continue;
      seen.add(key);
      const kept = keepMentions(text, mentions, (id) => ids.has(id));
      narrowed.push(frameOf(kept.text, kept.mentions, replyTo));
    }
  }
  // 10/31：回覆送失敗改一般訊息時，文字帶上對方暱稱（無法引用原訊息時仍看得出指誰）。
  let retryText = plain;
  if (aboutName) {
    const who = safeName(aboutName);
    const tag = `（對象：「${who}」）`;
    if (who && who !== "某位成員" && !retryText.includes(who)) {
      retryText = withAgentLabel(retryText.replace(/（AI代理）\s*$/, "").trimEnd() + tag);
    }
  }
  // 11/28 11:16（Grok Bot 准）：階段 1 重送只拿掉引用、保留 @（文字帶對象暱稱，原訊息引用沒了仍看得出指誰）。
  // 沒有 @、或第一次本來就沒引用時沒有這個 frame（沒東西可「只拿掉引用」）。@ 位置不變（暱稱標記接在結尾）。
  let mentionRetry;
  if (first.mentions.length && replyTo) {
    let body = first.text;
    if (aboutName) {
      const who = safeName(aboutName);
      if (who && who !== "某位成員" && !plain.includes(who)) body = withAgentLabel(body.replace(/（AI代理）\s*$/, "").trimEnd() + `（對象：「${who}」）`);
    }
    mentionRetry = frameOf(body, first.mentions, undefined);
  }
  return { first: firstFrame, noQuote: frameOf(retryText, [], undefined), noQuoteMentions: mentionRetry, narrowed, plain, frameOf };
}

/** 純函式：通知會送的第一個 frame（first）、拿掉引用與 @ 的最後重送 frame（noQuote，含暱稱標記），以及（有 @ 且有引用時）只拿掉引用、保留 @ 的階段 1 重送 frame（noQuoteMentions）；有縮小的 @ 名單時另附 narrowed。 */
export function noticeFrames(options) {
  const { first, noQuote, noQuoteMentions, narrowed } = buildNoticeFrames(options);
  return { first, noQuote, ...(noQuoteMentions ? { noQuoteMentions } : {}), ...(narrowed?.length ? { narrowed } : {}) };
}

/**
 * 送出通知：
 * 1. 先送「引用該則訊息＋@」（@ 只留 canMention 准的人，最多 maxMentions 位，其他人名字整段拿掉）。
 * 2. 伺服器明確拒絕（SEND_FAILED 等）→ 分階段補送，每次之間等 retryDelayMs（2.5 秒）：
 *    階段 1（11/28 Grok Bot 准）：只拿掉引用、保留 @（第一次有 @ 且有引用才有這一步）；
 *    階段 2（階段 1 又失敗，或沒有階段 1）：拿掉所有 @（不留「@名字」純文字）與引用。
 *    帶 @ 被拒（INVALID_REQUEST，或錯誤碼含 MENTION）是伺服器明講 @ 不行：不做階段 1；INVALID_REQUEST 照舊保留引用、拿掉 @ 補送一次，其他 @ 被拒碼照舊拿掉引用與 @ 補送一次。
 *    12/14 第三則：帶 @ 被拒時，若有縮小的 @ 名單（tryUnverified／pinnedIds，見 buildNoticeFrames），先照順序各試一次（保留引用），還是被拒才拿掉全部 @；
 *    拿掉 @、保留引用的那次又回 INVALID_REQUEST＝引用的原訊息已不在（例如詐騙者收回），再改送不引用的版本一次。
 * 3. 11/5：逾時（TIMEOUT）與限流（RATE_LIMITED）各退避一次（backoffMs，5 秒）再送同一則；同一種不會退避第二次。
 * 每次失敗都呼叫 onFailure({ code, attempt, replied, replyTo })（記錯誤碼、查原訊息還在不在），onFailure 出錯不影響送出。
 * Grok Bot 11/14 22:18 交辦：選用 pauseRetry() 回 true（例如帳號冷卻中）時，任何失敗後都不再送（不退避、不補送），回傳 held:true 由呼叫端決定之後怎麼補。
 * @param send (frame) => Promise<reply>，reply.type 為 "sent" 或 "error"（含 code）
 */
export async function sendNotice(send, { chatId, text, mentions = [], replyTo, canMention, aboutName, maxMentions = MAX_NOTICE_MENTIONS, pinnedIds = [], tryUnverified = false, retryDelayMs = 2500, backoffMs = 5000, sleep = defaultSleep, onFailure, pauseRetry }) {
  const { first: firstFrame, noQuote, noQuoteMentions, narrowed, plain, frameOf } = buildNoticeFrames({ chatId, text, mentions, replyTo, canMention, aboutName, maxMentions, pinnedIds, tryUnverified });
  const tried = [];
  const backedOff = new Set();
  // Grok Bot 11/14 22:18 交辦：失敗後、再送之前先問 pauseRetry（例如帳號冷卻中）；要暫停就停手並回 held。
  let held = false;
  let lastFrame;
  const paused = () => { if (typeof pauseRetry !== "function") return false; try { return Boolean(pauseRetry()); } catch { return false; } };
  const attempt = async (frame) => {
    lastFrame = frame;
    const answer = await send(frame);
    tried.push({ reply: Boolean(frame.replyTo), mentions: Boolean(frame.mentions), result: answer.type === "sent" ? "sent" : answer.code });
    if (answer.type !== "sent" && onFailure) {
      try { await onFailure({ code: answer.code ?? "UNKNOWN", attempt: tried.length, replied: Boolean(frame.replyTo), replyTo: frame.replyTo }); } catch {}
    }
    return answer;
  };
  // 逾時／限流：同一種只退避一次，再送同一則。
  const withBackoff = async (frame, answer) => {
    while (answer.type !== "sent" && TRANSIENT.has(answer.code) && !backedOff.has(answer.code)) {
      if (paused()) { held = true; break; }
      backedOff.add(answer.code);
      await sleep(backoffMs);
      answer = await attempt(frame);
    }
    return answer;
  };
  let answer = await withBackoff(firstFrame, await attempt(firstFrame));
  if (answer.type !== "sent" && !TRANSIENT.has(answer.code)) {
    const keepReply = Boolean(firstFrame.mentions) && answer.code === "INVALID_REQUEST" ? replyTo : undefined;
    // 伺服器明講 @ 不行（INVALID_REQUEST，或錯誤碼含 MENTION，例如 MENTION_DENIED）→ 再送一次帶 @ 的只會白送一則，不做階段 1。
    const mentionRejected = Boolean(firstFrame.mentions) && (answer.code === "INVALID_REQUEST" || /MENTION/i.test(String(answer.code ?? "")));
    // 10/31：回覆送失敗改一般訊息時，文字帶上對方暱稱（無法引用原訊息時仍看得出指誰）。
    const finalRetry = keepReply ? frameOf(plain, [], keepReply) : noQuote;
    // 階段 1：只拿掉引用、保留 @（@ 本身被拒時不做）。階段 2：照舊的最後一次補送。
    // 12/14 第三則：@ 被拒時先試縮小的 @ 名單（只留守衛確認講過話的人 → 只留發文帳號），都不行才走階段 2。
    const stages = [];
    if (mentionRejected) for (const frame of narrowed ?? []) stages.push(frame);
    if (!mentionRejected && noQuoteMentions && firstFrame.mentions && firstFrame.replyTo && JSON.stringify(noQuoteMentions) !== JSON.stringify(firstFrame)) stages.push(noQuoteMentions);
    if (JSON.stringify(finalRetry) !== JSON.stringify(firstFrame)) stages.push(finalRetry);
    for (let i = 0; i < stages.length; i += 1) {
      const retry = stages[i];
      if (paused()) { held = true; break; }
      await sleep(retryDelayMs);
      answer = await withBackoff(retry, await attempt(retry));
      if (answer.type === "sent") break;
      // 拿掉 @、保留引用仍回 INVALID_REQUEST：問題在引用（原訊息已被收回或刪掉），改送不引用的版本一次。
      if (retry === finalRetry && keepReply && answer.code === "INVALID_REQUEST" && i === stages.length - 1 && JSON.stringify(noQuote) !== JSON.stringify(finalRetry)) stages.push(noQuote);
    }
  }
  const last = tried.at(-1);
  const mentioned = answer.type === "sent" && Boolean(last?.mentions);
  // 12/14 第三則：實際 @ 到的人（送出那一次的 mentions），日誌記這個才看得出管理員／詐騙帳號有沒有真的被 @。
  return { answer, tried, replied: answer.type === "sent" && Boolean(last?.reply), mentioned, ...(mentioned ? { mentionedIds: (lastFrame?.mentions ?? []).map((m) => m.userId) } : {}), ...(held ? { held: true } : {}) };
}

/**
 * 各聊天室最近發言者（成員 id → 最後發言時間）：通知只 @ 有效期內發過言的人。
 * 依時間淘汰（預設 7 天），每群有上限（預設 500 人，滿了淘汰最久沒發言的）。
 */
export class SpeakerBook {
  constructor({ ttlMs = 7 * 24 * 3600_000, maxPerChat = 500, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs; this.maxPerChat = maxPerChat; this.now = now; this.chats = new Map();
  }
  note(chatId, userId, at) {
    if (!chatId || !userId) return;
    const now = this.now();
    const when = Math.min(Number.isFinite(at) ? at : now, now);
    if (now - when > this.ttlMs) return;
    let chat = this.chats.get(chatId);
    if (!chat) this.chats.set(chatId, chat = new Map());
    const prev = chat.get(userId);
    if (prev !== undefined && prev >= when) return;
    chat.delete(userId);
    chat.set(userId, when);
    this.prune(chatId);
  }
  prune(chatId) {
    const chat = this.chats.get(chatId);
    if (!chat) return;
    const cutoff = this.now() - this.ttlMs;
    for (const [id, when] of chat) if (when < cutoff) chat.delete(id);
    if (chat.size > this.maxPerChat) {
      const oldest = [...chat].sort((a, b) => a[1] - b[1]).slice(0, chat.size - this.maxPerChat);
      for (const [id] of oldest) chat.delete(id);
    }
    if (!chat.size) this.chats.delete(chatId);
  }
  has(chatId, userId) {
    const when = this.chats.get(chatId)?.get(userId);
    return when !== undefined && this.now() - when <= this.ttlMs;
  }
  /** 這個人最後一次在這群講話的時間（毫秒）；沒看過或超過 ttlMs 回 undefined。 */
  lastSeen(chatId, userId) {
    const when = this.chats.get(chatId)?.get(userId);
    return when !== undefined && this.now() - when <= this.ttlMs ? when : undefined;
  }
  size(chatId) { return this.chats.get(chatId)?.size ?? 0; }
}

/** 通知要 @ 的對象：排除被判詐騙的人本人，以及暱稱含隱形／顯示不出來字元的人（冒名常見手法）。 */
export const INVISIBLE_NAME = /[\u2800\u3164\u115f\u1160\uffa0\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad\u034f\u180e]/;
export function safeMentionTargets(admins = [], { excludeIds = [] } = {}) {
  const skip = new Set(excludeIds.filter(Boolean));
  return admins.filter(([id, admin]) => id && !skip.has(id) && !INVISIBLE_NAME.test(String(admin?.name ?? "")));
}

/**
 * 先通知、再處置：notify() 送出通知（引用那則訊息），等 delayMs，再 act(notified) 刪訊息／踢人。
 * 通知失敗也照樣處置（不能因為發不出通知就放著詐騙訊息）；回傳通知是否送出。
 */
export async function notifyThenAct(notify, act, delayMs = 2000, sleep = (ms) => new Promise((done) => setTimeout(done, ms))) {
  let notified = false;
  try { notified = Boolean(await notify()); } catch { notified = false; }
  await sleep(delayMs);
  await act(notified);
  return notified;
}
