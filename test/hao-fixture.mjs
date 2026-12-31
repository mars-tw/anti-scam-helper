// 測試用假 Hao 三群（Grok Bot 2026-11-29 10:43：真實群 ID 不放 git，程式只讀 config）。
// 線上主機以 config groupPolicies[id].autoKick=false 指定；測試同樣以 config 傳入，行為與舊內建名單相同。
import { HAO_KICK_NOTE } from "../guard/enforcement-gate.mjs";

export const HAO_FIXTURE = Object.freeze([
  Object.freeze({ chatId: "mtesthao0000000000000000000claude", label: "Claude Code", kickNote: HAO_KICK_NOTE }),
  Object.freeze({ chatId: "mtesthao00000000000000000000codex", label: "Codex", kickNote: HAO_KICK_NOTE }),
  Object.freeze({ chatId: "mtesthao0000000000000000000xaigrok", label: "xAI Grok", kickNote: HAO_KICK_NOTE }),
]);

/** 與線上 config 同形：groupPolicies[id] = { autoKick:false, kickNote, _label }。可再疊加其他欄位。 */
export function haoPolicies(extra = {}) {
  const out = {};
  for (const e of HAO_FIXTURE) out[e.chatId] = { autoKick: false, kickNote: e.kickNote, _label: e.label };
  for (const [id, p] of Object.entries(extra)) out[id] = { ...(out[id] ?? {}), ...p };
  return out;
}

/** 測試用假 Robin 群（線上以 config lureKick.eventAllowChats 指定）。 */
export const ROBIN_FIXTURE = "mtestrobin00000000000000000000001";
