// 拆開貼的假換群、冒用管理員名字的同一波（士軒 2026-12-24「修 然後重啟」「冒用的規則需要有假換群才踢，因為有誤判過」；
// 12/25「改成『冒用管理員名字＋確認是假換群』就連人一起踢」「記事本也要確認」）。
// 起因：12/24 19:33 xAI Grok 群，同一人 31 秒內把一篇假換群拆成三則——公告（沒連結）、只有 is.gd 短網址（主機被 Cloudflare 擋，讀不到）、
// 「重新➕一下」。兩個模型都判詐騙，但守衛一則一則看：公告要跟連結同一則才標注，只有連結的那則只發「請人工看」，三則都留在群裡。
//
// 規則一（拆開貼）：同群同一人前後 windowMinutes（預設 10）分鐘內，有「確認的搬家文」（confirmedMoveText），又貼過「讀不到的連結」或「別群邀請」
//   （直接貼、短網址落地、QR、記事本）→ 整波刪文。同一則裡兩樣都有也算。
// 規則二（冒用名字）：名字像受保護管理員、但 ID 不是本人的帳號，守衛要刪他的訊息時原本會被「受保護名稱」暫緩。
//   他在那則前後 windowMinutes 分鐘內有確認過的假換群（上面那種搬家文，或讀過連結確認是換群／新群）→ 整波刪文、同一分鐘清理、踢出後補刪不暫緩。
//   沒有假換群照舊暫緩；其他刪文路徑也照舊（11/27：偽造名本身不連刪）。
// 前兩條都只刪文、不踢人，也不影響原本的踢人條件。
// 規則三（冒用名字連人踢，12/25）：冒用管理員名字的帳號，貼了「確認是假換群」的公告、連結或記事本 → 踢人並刪光他的訊息；踢不了的群改通知管理員。
//   管理員名字＝設定檔的受保護名字＋那個社群真正的管理員（LINE 皇冠名單、發言時帶身分的）。起因：12/25 10:17 有人用「Robin＋空白字元」
//   在記事本和聊天室貼假換群，Robin 是那群的群主、不在設定檔裡，守衛只刪了記事本，人和聊天室的訊息都留著。
// 這裡只存 messageId、時間、種類與模型名稱，不存原文；只在記憶體，守衛重啟就清空。config.splitMove.enabled:false 整個關掉，kickImpersonators:false 只關規則三。
import { classifyProtectedName, normalizeGuardName } from "./enforcement-gate.mjs";
import { independentModels } from "./policy.mjs";
import { MOVE_GROUP_RULE_NAMES } from "./rules.mjs";

/** 規則名稱（日誌、通知理由用）。不能寫「換群」兩個字：那是 LINE 群組禁字，通知會被清掉。 */
export const SPLIT_MOVE_NAME = "同一波附可疑連結";
export const LOOKALIKE_NAME = "冒用管理員名字";

export function splitMoveConfig(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const minutes = Number(src.windowMinutes);
  const windowMinutes = src.windowMinutes !== undefined && Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 60) : 10;
  return { enabled: src.enabled !== false, kickImpersonators: src.enabled !== false && src.kickImpersonators !== false, windowMinutes, windowMs: windowMinutes * 60_000 };
}

/** 規則層認得的搬家文（假群組公告／假群組連結／催促加入新群）。 */
export const hasMoveRule = (names) => (names ?? []).some((name) => MOVE_GROUP_RULE_NAMES.has(name));

/**
 * 確認的搬家文：規則層搬家文、兩個不同模型都判 SCAM、規則原始分數到門檻、不是提醒或詢問。
 * 呼叫端另外排除管理員／受保護成員（依 ID），並判斷文字是不是提醒口氣（warning）。
 */
export function confirmedMoveText(entry = {}, { rawScore, strongScore = 6, warning = false } = {}) {
  if (warning === true || !hasMoveRule(entry.names) || entry.names.includes("提醒／詢問詐騙")) return false;
  if (entry.verdict !== "SCAM" || entry.review !== "SCAM" || !independentModels(entry.model, entry.reviewModel)) return false;
  return Number(rawScore) >= strongScore;
}

/** 算不算「冒用管理員名字」（規則三踢人、公告用語）：同名、塞字一定算；相近的只有對方名字夠長（5 字以上）才算，免得暱稱裡剛好有 AI、Ken 的人被當成冒用。kind／matched 來自 classifyProtectedName。 */
export function clearlyImpersonates({ kind, matched } = {}) {
  return kind === "exact" || kind === "forged" || (kind === "similar" && normalizeGuardName(matched).length >= 5);
}

const KIND_ORDER = ["exact", "forged", "similar"];
/** 暱稱冒用了 names 裡哪一位管理員：逐一比對，同名優先、再來塞字、相近；正規化後不到 2 字的名字不比。沒有回 undefined。 */
export function impersonatedAdmin(senderName, names = []) {
  return [...new Set(names)].filter((name) => normalizeGuardName(name).length >= 2)
    .map((name) => classifyProtectedName(senderName, [name])).filter(clearlyImpersonates)
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))[0];
}

const MOVE_RANK = { nick: 1, confirmed: 2, "two-model": 3 };
const strongerMove = (a, b) => ((MOVE_RANK[b] ?? 0) > (MOVE_RANK[a] ?? 0) ? b : a);

/**
 * 同群同一人最近貼過什麼。每則訊息可以記：
 *   move："two-model"（確認的搬家文，三條規則都用）、"confirmed"（讀過連結確認是換群／新群，規則二、三用）、
 *     "nick"（暱稱自稱管理員＋搬家字眼，還沒有模型或連結佐證，只給規則二用）；同一則有好幾種時留最強的；
 *   lure："unreadable"｜"invite"｜"qr"｜"note"（規則一的另一半）；
 *   judged：搬家文的判定（規則名稱、分數、模型名稱），給整波的紀錄與通知理由用；
 *   until：確認是假換群、但當下踢不了（只貼記事本、沒在聊天室說過話）→ 這個時間以前他一開口就算數（規則三）。
 */
export function makeSplitMoveLedger({ windowMs = 600_000, max = 2000, perSender = 40 } = {}) {
  const map = new Map(); // `${chatId}\n${senderId}` → Map(messageId → { at, move, lure, judged })
  const keyOf = (chatId, senderId) => (chatId && senderId ? `${chatId}\n${senderId}` : "");
  const near = (a, b) => Math.abs(a - b) <= windowMs;
  function note({ chatId, senderId, messageId, at, move, lure, judged, until } = {}) {
    const key = keyOf(chatId, senderId);
    if (!key || !messageId || !Number.isFinite(at) || !(move || lure)) return false;
    const items = map.get(key) ?? new Map();
    const prev = items.get(messageId);
    items.delete(messageId);
    items.set(messageId, {
      at: prev?.at ?? at,
      move: strongerMove(prev?.move, move),
      lure: prev?.lure ?? lure,
      judged: judged ?? prev?.judged,
      until: until ?? prev?.until,
    });
    while (items.size > perSender) items.delete(items.keys().next().value);
    map.delete(key);
    map.set(key, items);
    while (map.size > max) map.delete(map.keys().next().value);
    return true;
  }
  /** 這則所在的一波：確認的搬家文、讀不到的連結／別群邀請兩邊都有，時間差在視窗內。沒湊成回 undefined。 */
  function wave({ chatId, senderId, messageId } = {}) {
    const items = map.get(keyOf(chatId, senderId));
    if (!items?.has(messageId)) return undefined;
    const all = [...items].map(([id, item]) => ({ messageId: id, ...item }));
    const moves = all.filter((m) => m.move === "two-model" && all.some((l) => l.lure && near(m.at, l.at)));
    const lures = all.filter((l) => l.lure && moves.some((m) => near(m.at, l.at)));
    const messages = all.filter((x) => moves.includes(x) || lures.includes(x)).sort((a, b) => a.at - b.at);
    return messages.some((x) => x.messageId === messageId) ? { messages, moves, lures } : undefined;
  }
  /** 這個人在 at 前後視窗內有沒有確認過的假換群（規則二）。 */
  function moved({ chatId, senderId, at } = {}) {
    const items = map.get(keyOf(chatId, senderId));
    if (!items || !Number.isFinite(at)) return false;
    return [...items.values()].some((item) => Boolean(item.move) && near(item.at, at));
  }
  /** 規則三：這個人在 at 前後視窗內（或 until 以前）最近一則「確認是假換群」的紀錄；只有 nick 的不算。沒有回 undefined。 */
  function confirmed({ chatId, senderId, at } = {}) {
    const items = map.get(keyOf(chatId, senderId));
    if (!items || !Number.isFinite(at)) return undefined;
    return [...items].map(([messageId, item]) => ({ messageId, ...item }))
      .filter((x) => (MOVE_RANK[x.move] ?? 0) >= MOVE_RANK.confirmed && (near(x.at, at) || (at >= x.at && at <= x.until)))
      .sort((a, b) => b.at - a.at)[0];
  }
  return { note, wave, moved, confirmed, size: () => map.size };
}
