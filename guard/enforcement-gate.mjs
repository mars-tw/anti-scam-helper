// 踢人／刪文總關卡（2026-11-06：受保護成員換新 ID 後被踢）。
// guard.mjs 的 sendKick／call，以及 ws.send 最後一道，還有 manual-kick-once.mjs，都走這裡。
// 只會更保守，不改詐騙評分門檻，也不會把新 ID 寫進 protectedIds。
import { existsSync, readFileSync } from "node:fs";
import { kickModeFor } from "./policy.mjs";

export const ENFORCEMENT_FRAMES = new Set(["member:remove", "message:delete", "message:unsend"]);
export const DEFAULT_NO_KICK_FLAG = "/home/antiscam/GUARD_NO_KICK";
export const DEFAULT_NO_KICK_CHATS = "/home/antiscam/GUARD_NO_KICK_CHATS";
/** 維護者 2026-11-06 08:32「先關Tao踢人」。Tao 三群不自動踢；groupPolicies[id].autoKick=true 才重新允許。
 *  審查者 2026-11-29 10:43：真實群 ID 不放 git。哪幾群不自動踢改由主機 config 指定：groupPolicies[id].autoKick=false（可加 _label、kickNote）。
 *  程式內建名單為空（安全預設：主機另有 GUARD_NO_KICK_CHATS 旗標檔擋 Tao 三群）。 */
export const TAO_KICK_NOTE = "2026-11-06 08:32 維護者「先關Tao踢人」。此群不自動踢。";
export const NO_AUTO_KICK_NOTE = "此群不自動踢（config groupPolicies.autoKick=false）。";
export const TAO_NO_AUTO_KICK = Object.freeze([]);

/** 依 config 列出不自動踢的群：內建名單（空）＋ groupPolicies[id].autoKick === false；autoKick === true 的排除。 */
export function noAutoKickEntries(groupPolicies = {}) {
  const out = new Map(TAO_NO_AUTO_KICK.map((entry) => [entry.chatId, { ...entry }]));
  for (const [chatId, policy] of Object.entries(groupPolicies ?? {})) {
    if (policy?.autoKick !== false) continue;
    const note = typeof policy.kickNote === "string" && policy.kickNote.trim() ? policy.kickNote.trim() : NO_AUTO_KICK_NOTE;
    const label = typeof policy._label === "string" && policy._label.trim() ? policy._label.trim() : `${chatId.slice(0, 8)}…`;
    out.set(chatId, { chatId, label, kickNote: note });
  }
  for (const [chatId, policy] of Object.entries(groupPolicies ?? {})) if (policy?.autoKick === true) out.delete(chatId);
  return [...out.values()];
}

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFFC\uFFFD\u3164\u115F\u1160]/g;

/** 名稱正規化：NFKC、去隱形字元／物件取代字元（￼）、去空白與符號、小寫。 */
export function normalizeGuardName(name) {
  if (typeof name !== "string") return "";
  return name.normalize("NFKC").replace(INVISIBLE, "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
}

/** protectedIds 的 note 取名稱：第一個括號、空白或逗號前的字。 */
export function nameFromNote(note) {
  if (typeof note !== "string") return "";
  return note.split(/[（(\s，,]/)[0].trim();
}

function editDistanceAtMost1(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    diff += 1;
    if (diff > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else { i += 1; j += 1; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

const SHORT_ASCII = /^[a-z0-9]{1,4}$/;

/** 取出名稱中的 ASCII 單字：NFKC、去隱形字元、小寫後，取連續的 [a-z0-9]；空白、標點、emoji、中日韓字元都當分隔。 */
export function asciiWords(name) {
  if (typeof name !== "string") return [];
  return name.normalize("NFKC").replace(INVISIBLE, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/**
 * 相同或相似：正規化後相同；或兩邊都 ≥3 字且編輯距離 ≤1；或一方 ≥2 字且被另一方包含。
 * 例外（依維護者 11/14「漏刪的原因要學習」：11/13、11/15 兩次引流訊息因暱稱亂碼含 ai 被當受保護名而未刪）：
 * 較短的一方若是「短 ASCII」（只含 [a-z0-9] 且 ≤4 字），不再做任意子字串比對，
 * 改成必須等於另一方的某個完整 ASCII 單字（空白、標點、符號、中文等皆視為單字邊界）。
 * 例：受保護名 AI → 「ai 助理」「AI助理」「小AI」仍受保護；「Kx9aiQ7」「dk2aio」「Jaimie」不再受保護。
 * 已知限制：「MyAI」不算（可接受）。相等與編輯距離規則不變；中文、混合、ASCII >4 字的名稱維持原本子字串規則。
 */
export function similarName(a, b) {
  const x = normalizeGuardName(a);
  const y = normalizeGuardName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 3 && y.length >= 3 && editDistanceAtMost1(x, y)) return true;
  const xShorter = x.length <= y.length;
  const shorter = xShorter ? x : y;
  const longer = xShorter ? y : x;
  const longerRaw = xShorter ? b : a;
  if (shorter.length < 2) return false;
  // 短 ASCII：必須是較長名稱的完整單字（邊界在去符號之前判斷）
  if (SHORT_ASCII.test(shorter)) return asciiWords(longerRaw).includes(shorter);
  return longer.includes(shorter);
}

const surfaceName = (name) => (typeof name === "string" ? name.normalize("NFKC").trim().toLowerCase() : "");

/**
 * 發訊者名稱對受保護名稱的分類（維護者 11/19 07:32「受保護的管理員 不會惡意將名稱塞入符號或是空白鍵偽造」）。
 * exact：表面正規化（NFKC＋trim＋小寫）後相等，只是換 ID，維持暫緩。
 * forged：非 exact，但 normalizeGuardName 後相等且非空（被塞入符號、空白、不可見字元）。
 * similar：非上兩者，但 similarName 為真（編輯距離／子字串，維持舊暫緩）。
 * none：都不是。優先順序 exact > forged > similar。
 */
export function classifyProtectedName(senderName, protectedNames = []) {
  if (typeof senderName !== "string" || !senderName) return { kind: "none", matched: undefined };
 const names = Array.isArray(protectedNames) ? protectedNames.filter((n) => typeof n === "string" && n) : [];
  const surface = surfaceName(senderName);
  const exact = names.find((n) => surfaceName(n) === surface);
  if (exact !== undefined) return { kind: "exact", matched: exact };
  const norm = normalizeGuardName(senderName);
  if (norm) {
    const forged = names.find((n) => normalizeGuardName(n) === norm);
    if (forged !== undefined) return { kind: "forged", matched: forged };
  }
  const similar = names.find((n) => similarName(senderName, n));
  if (similar !== undefined) return { kind: "similar", matched: similar };
  return { kind: "none", matched: undefined };
}

/** 從設定收集受保護 ID 與受保護名稱。不寫回設定。 */
export function protectedFromConfig(config = {}) {
  const ids = new Set(config.whitelist ?? []);
  const names = new Set();
  for (const entry of config.protectedIds ?? []) {
    if (typeof entry === "string") { ids.add(entry); continue; }
    for (const id of [...(entry?.ids ?? []), ...(entry?.id ? [entry.id] : [])]) ids.add(id);
    const name = entry?.name ?? nameFromNote(entry?.note);
    if (name) names.add(name);
  }
  for (const entry of config.protectedMembers ?? []) {
    for (const id of entry?.ids ?? []) ids.add(id);
    if (entry?.name) names.add(entry.name);
  }
  for (const name of config.protectedNames ?? []) if (name) names.add(name);
  return { ids, names: [...names] };
}

export function noKickPaths(config = {}, env = process.env) {
  return {
    flagFile: config?.enforcement?.noKickFlagFile ?? env.GUARD_NO_KICK_FILE ?? DEFAULT_NO_KICK_FLAG,
    chatsFile: config?.enforcement?.noKickChatsFile ?? env.GUARD_NO_KICK_CHATS_FILE ?? DEFAULT_NO_KICK_CHATS,
  };
}

/** 熱修旗標：全域檔存在，或按群檔含這個聊天室，就不送 member:remove。 */
export function readNoKickFlags({ flagFile = DEFAULT_NO_KICK_FLAG, chatsFile = DEFAULT_NO_KICK_CHATS, exists = existsSync, read = readFileSync } = {}) {
  let chats = [];
  try { chats = String(read(chatsFile, "utf8")).split(/\s+/).filter(Boolean); } catch { chats = []; }
  let global = false;
  try { global = exists(flagFile); } catch { global = false; }
  return { global, chats: new Set(chats) };
}

export function noAutoKickSet(groupPolicies = {}) {
  return new Set(noAutoKickEntries(groupPolicies).map((entry) => entry.chatId));
}

export function kickNoteFor(chatId, groupPolicies = {}) {
  const fromConfig = groupPolicies?.[chatId]?.kickNote;
  if (typeof fromConfig === "string" && fromConfig.trim()) return fromConfig.trim();
  return noAutoKickEntries(groupPolicies).find((entry) => entry.chatId === chatId)?.kickNote;
}

/**
 * @param {object} [options]
 * @param {() => boolean} [options.killSwitch]
 * @param {(chatId: string) => "kick"|"notify"} [options.kickModeOf]
 * @param {Set<string>} [options.protectedIds]
 * @param {string[]} [options.protectedNames]
 * @param {string|(() => string)} [options.self]
 * @param {Set<string>} [options.noAutoKickChats]
 * @param {(chatId: string) => string} [options.kickNoteOf]
 * @param {() => { global: boolean, chats: Set<string> }} [options.noKickState]
 * @param {(frame: object, who: { senderId?: string, senderName?: string }) => boolean} [options.kickExceptionOf] 逐筆窄例外：回 true 時 member:remove 只略過 GUARD_NO_KICK 全域檔與 kickMode-notify，其餘關卡照舊（預設不傳＝和原本一致）
 */
export function makeEnforcementGate({
  killSwitch = () => false,
  kickModeOf = () => "notify",
  protectedIds = new Set(),
  protectedNames = [],
  self,
  noAutoKickChats = new Set(),
  kickNoteOf = () => undefined,
  noKickState = () => ({ global: false, chats: new Set() }),
  kickExceptionOf = () => false,
  maxIds = 20_000,
} = {}) {
  const senders = new Map();
  function note(message) {
    if (!message?.messageId) return;
    senders.set(message.messageId, { senderId: message.senderId, senderName: message.senderName });
    if (senders.size > maxIds) senders.delete(senders.keys().next().value);
  }
  function matchProtectedName(name) {
    return protectedNames.find((protectedName) => similarName(name, protectedName));
  }
  function check(frame, hint = {}) {
    if (!frame || !ENFORCEMENT_FRAMES.has(frame.type)) return { allow: true };
    const noted = senders.get(frame.messageId) ?? {};
    const who = { ...noted, ...Object.fromEntries(Object.entries(hint ?? {}).filter(([, value]) => value !== undefined)) };
    const mine = typeof self === "function" ? self() : self;
    let excepted = false;
    if (frame.type === "member:remove") { try { excepted = kickExceptionOf(frame, who) === true; } catch { excepted = false; } }
    if (frame.type === "member:remove") {
      let flags = { global: false, chats: new Set() };
      try { flags = noKickState() ?? flags; } catch { flags = { global: false, chats: new Set() }; }
      // 維護者 11/26 21:00–21:03：high-risk9 經展開確認的明確詐騙（呼叫端已逐筆授權 excepted，且帶 highRisk9Confirmed）不受 GUARD_NO_KICK_CHATS 與 Tao kickNote 限制。
      const confirmedOverride = excepted && (hint?.highRisk9Confirmed === true || frame?.highRisk9Confirmed === true);
      if ((flags.global && !excepted) || (flags.chats?.has?.(frame.chatId) && !confirmedOverride)) return { allow: false, reason: "no-kick-switch", senderId: who.senderId };
      if (noAutoKickChats.has(frame.chatId) && !confirmedOverride) return { allow: false, reason: "recorded-kick-note", kickNote: kickNoteOf(frame.chatId), senderId: who.senderId };
    }
    if (killSwitch()) return { allow: false, reason: "kill-switch", senderId: who.senderId };
    if (frame.type === "member:remove" && !excepted && kickModeOf(frame.chatId) !== "kick") return { allow: false, reason: "kickMode-notify", senderId: who.senderId };
    if (who.senderId && (protectedIds.has(who.senderId) || who.senderId === mine)) return { allow: false, reason: "protected-id", senderId: who.senderId };
    const matched = who.senderName ? matchProtectedName(who.senderName) : undefined;
    if (matched) {
      // 維護者 11/19 07:35（取代 07:32）：完全同名（exact）或塞入字元的偽造名（forged），且呼叫端明示 forgedNameDelete，只放行刪文；踢人與 similar 一律照舊暫緩。
      if ((hint?.forgedNameDelete === true || frame?.forgedNameDelete === true) && (frame.type === "message:delete" || frame.type === "message:unsend") && ["forged", "exact"].includes(classifyProtectedName(who.senderName, protectedNames).kind)) {
        return { allow: true, forgedNameDelete: true, matched };
      }
      // 維護者 11/22 18:03：冒名後續踢人只由該路徑帶 hint；僅放行 member:remove，且名稱須為 forged／exact；similar 仍暫緩。
      if ((hint?.forgedFollowupKick === true || frame?.forgedFollowupKick === true) && frame.type === "member:remove" && ["forged", "exact"].includes(classifyProtectedName(who.senderName, protectedNames).kind)) {
        return { allow: true, forgedFollowupKick: true, matched };
      }
      // 維護者 11/26 13:44「冒充管理員是9.9分詐騙」：超高分路徑（high-risk9）只在呼叫端已用 ID 排除真管理員／受保護成員本人後帶 hint；
      // 名字像受保護名（exact／forged／similar）但 ID 不在 protectedIds（上面已擋）→ 放行踢人與刪文。其他路徑照舊暫緩。
      if ((hint?.highRisk9Kick === true || frame?.highRisk9Kick === true) && frame.type === "member:remove") return { allow: true, highRisk9Kick: true, matched };
      if ((hint?.highRisk9 === true || frame?.highRisk9 === true) && (frame.type === "message:delete" || frame.type === "message:unsend")) return { allow: true, highRisk9: true, matched };
      // 維護者 12/24「冒用的規則需要有假換群才踢，因為有誤判過」：呼叫端已用 ID 排除本人與管理員，而且這個人同一波有確認過的假換群（split-move.mjs）
      // 才帶 hint；只放行刪文，踢人照舊暫緩。沒有假換群的不帶 hint，照舊暫緩。
      if ((hint?.lookalikeMove === true || frame?.lookalikeMove === true) && frame.type === "message:delete") return { allow: true, lookalikeMove: true, matched };
      return { allow: false, reason: "protected-name-hold", hold: true, matched, senderId: who.senderId };
    }
    if (frame.type === "member:remove" && !who.senderId && !who.senderName) return { allow: false, reason: "unknown-sender-hold", hold: true };
    return { allow: true };
  }
  return { note, check, matchProtectedName, size: () => senders.size };
}

/** 守衛與手動腳本共用的同一套設定解讀。 */
export function gateForConfig(config = {}, { env = process.env, self, kickExceptionOf } = {}) {
  const protectedInfo = protectedFromConfig(config);
  const noAutoKickChats = noAutoKickSet(config.groupPolicies);
  const globalMode = config.kickMode === "notify" ? "notify" : "kick";
  const killSwitchOn = () => config.enforcement?.killSwitch === true;
  const flagsNow = () => readNoKickFlags(noKickPaths(config, env));
  const chatKickMode = (chatId) => {
    if (killSwitchOn()) return "notify";
    if (noAutoKickChats.has(chatId)) return "notify";
    const flags = flagsNow();
    if (flags.global || flags.chats.has(chatId)) return "notify";
    return kickModeFor(chatId, { globalMode, groupPolicies: config.groupPolicies ?? {} });
  };
  const gate = makeEnforcementGate({
    killSwitch: killSwitchOn,
    kickModeOf: chatKickMode,
    protectedIds: protectedInfo.ids,
    protectedNames: protectedInfo.names,
    self,
    noAutoKickChats,
    kickNoteOf: (chatId) => kickNoteFor(chatId, config.groupPolicies),
    noKickState: flagsNow,
    kickExceptionOf,
  });
  return { protectedInfo, killSwitchOn, chatKickMode, globalMode, gate, noAutoKickChats, noKickState: flagsNow };
}
