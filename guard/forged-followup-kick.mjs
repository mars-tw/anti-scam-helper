// guard/forged-followup-kick.mjs
// 偽造跟進（forged followup）踢人防護：活躍度豁免、名單比對、活躍度持久化儲存。
// 本檔自給自足，不依賴 forged-followup-activity.mjs；若兩檔重複，以本檔為準。
// 注意：只儲存「次數」與「日期」，絕不儲存訊息正文。

import fs from "node:fs";
import path from "node:path";

// ───────────────────────── 日曆工具（台北 UTC+8） ─────────────────────────

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// 單日展開成時間戳的上限，避免惡意或損壞的資料造成記憶體爆炸
const MAX_EXPAND_PER_DAY = 10000;
const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// 是否為可用的毫秒時間戳（正的有限數，且加上時區偏移後仍在 Date 範圍內）
function isValidMs(ms) {
  return (
    typeof ms === "number" &&
    Number.isFinite(ms) &&
    ms > 0 &&
    ms < 8.64e15 - TAIPEI_OFFSET_MS
  );
}

// 毫秒 -> 台北日曆日序號（自 1970-01-01 起算的天數）
function taipeiDayIndex(ms) {
  return Math.floor((ms + TAIPEI_OFFSET_MS) / DAY_MS);
}

// 毫秒 -> 台北日期字串 'YYYY-MM-DD'
export function taipeiDayKey(ms) {
  if (!isValidMs(ms)) return "";
  return new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
}

// 'YYYY-MM-DD'（台北日期）-> 該日台北正午的毫秒時間戳；格式或日期不合法回 NaN
export function taipeiNoonMs(dayKey) {
  if (typeof dayKey !== "string") return NaN;
  const m = DAY_KEY_RE.exec(dayKey);
  if (!m) return NaN;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const utc = Date.UTC(y, mo - 1, d, 12, 0, 0);
  const check = new Date(utc);
  // 反向檢查，擋掉 2025-02-30 這類會被自動進位的日期
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d
  ) {
    return NaN;
  }
  const ms = utc - TAIPEI_OFFSET_MS;
  return isValidMs(ms) ? ms : NaN;
}

// ───────────────────────── 設定預設值與解析 ─────────────────────────

// 取正整數：必須是 number、有限、floor 後 >= 1，否則用預設
function positiveIntOr(value, fallback) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const n = Math.floor(value);
  return n >= 1 ? n : fallback;
}

export function followupKickActiveDefaults() {
  return {
    enabled: true,
    lifetimeMinMessages: 40,
    windowDays: 14,
    minMessages: 20,
    minActiveDays: 5,
  };
}

// 從 config 物件合併預設；只有 enabled === false 才關閉；非數字或 <=0 用預設
export function parseFollowupKickActiveExempt(raw) {
  const def = followupKickActiveDefaults();
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: src.enabled === false ? false : true,
    lifetimeMinMessages: positiveIntOr(src.lifetimeMinMessages, def.lifetimeMinMessages),
    windowDays: positiveIntOr(src.windowDays, def.windowDays),
    minMessages: positiveIntOr(src.minMessages, def.minMessages),
    minActiveDays: positiveIntOr(src.minActiveDays, def.minActiveDays),
  };
}

// ───────────────────────── 活躍度豁免判斷 ─────────────────────────

// 判斷是否因「夠活躍」而豁免踢除。
// 參數：
//   timestampsMs        訊息時間戳（毫秒）陣列
//   dayCounts           可選，{ 'YYYY-MM-DD': n }，每天 n 則換成該日台北正午的 n 個時間戳後併入
//                       （呼叫端請勿讓同一批訊息同時出現在 timestampsMs 與 dayCounts，否則會重複計算）
//   lifetimeTotal       可選，終身總訊息數（持久化資料可能已裁掉舊日期，取其與實際時間戳數的較大者）
//   now                 目前時間（毫秒），預設 Date.now()
//   lifetimeMinMessages 終身門檻，預設 40（達標即豁免，優先於視窗判斷）
//   windowDays          近期視窗天數（含今天的台北日曆日），預設 14
//   minMessages         視窗內最少訊息數，預設 20
//   minActiveDays       視窗內最少活躍天數，預設 5
// 回傳：{ exempt, reason, total, windowCount, windowDaysHit }
//   reason：'lifetime' | 'window' | 'insufficient'

export function followupKickActivityExempt(opts = {}) {
  // 注意：本函式的 reason 以此為準：'active-lifetime' | 'active-window' | ''
  const o = opts && typeof opts === "object" ? opts : {};
  const def = followupKickActiveDefaults();
  const lifetimeMin = positiveIntOr(o.lifetimeMinMessages, def.lifetimeMinMessages);
  const windowDays = positiveIntOr(o.windowDays, def.windowDays);
  const minMessages = positiveIntOr(o.minMessages, def.minMessages);
  const minActiveDays = positiveIntOr(o.minActiveDays, def.minActiveDays);
  const nowMs = isValidMs(o.now) ? o.now : Date.now();

  // 以「台北日序號 -> 訊息數」彙整，不實際展開時間戳，省記憶體
  const perDay = new Map();
  let actualCount = 0;
  const bump = (idx, n) => {
    perDay.set(idx, (perDay.get(idx) || 0) + n);
    actualCount += n;
  };

  if (Array.isArray(o.timestampsMs)) {
    for (const ms of o.timestampsMs) {
      if (!isValidMs(ms)) continue;
      bump(taipeiDayIndex(ms), 1);
    }
  }

  if (o.dayCounts && typeof o.dayCounts === "object") {
    for (const [k, v] of Object.entries(o.dayCounts)) {
      const noon = taipeiNoonMs(k);
      if (Number.isNaN(noon)) continue;
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      const n = Math.min(Math.floor(v), MAX_EXPAND_PER_DAY);
      if (n < 1) continue;
      bump(taipeiDayIndex(noon), n);
    }
  }

  // 終身總數：持久化資料可能已裁掉舊日期，取較大者
  let lifetime = 0;
  if (typeof o.lifetimeTotal === "number" && Number.isFinite(o.lifetimeTotal)) {
    lifetime = Math.max(0, Math.floor(o.lifetimeTotal));
  }
  const total = Math.max(actualCount, lifetime);

  // 視窗：含今天往前共 windowDays 個台北日曆日；未來日期不計入視窗
  const todayIdx = taipeiDayIndex(nowMs);
  const startIdx = todayIdx - windowDays + 1;
  let windowCount = 0;
  let windowDaysHit = 0;
  for (const [idx, c] of perDay) {
    if (idx < startIdx || idx > todayIdx) continue;
    windowCount += c;
    windowDaysHit += 1;
  }

  const result = { exempt: false, reason: "", total, windowCount, windowDaysHit };
  if (o.enabled === false) return result;

  if (total >= lifetimeMin) {
    result.exempt = true;
    result.reason = "active-lifetime";
    return result;
  }
  if (windowCount >= minMessages && windowDaysHit >= minActiveDays) {
    result.exempt = true;
    result.reason = "active-window";
  }
  return result;
}

// ───────────────────────── 名單比對 ─────────────────────────

// ID 正規化：接受 string / number / bigint，其餘視為空字串
function normalizeId(v) {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "bigint") return String(v);
  return "";
}

// 名稱正規化：NFKC + trim + 轉小寫
function normalizeName(v) {
  if (typeof v !== "string") return "";
  return v.normalize("NFKC").trim().toLowerCase();
}

// 把名單轉成可迭代物件；單一字串視為只有一筆；其他型別視為空
function toList(list) {
  if (Array.isArray(list) || list instanceof Set) return list;
  if (typeof list === "string") return [list];
  return [];
}

// 此聊天室是否在「偽造跟進踢人」啟用名單內（ID 以字串完全相等比對）
export function forgedFollowupInKickChat(chatId, kickChats) {
  const id = normalizeId(chatId);
  if (!id || !Array.isArray(kickChats)) return false;
  return kickChats.some((item) => normalizeId(item) === id);
}

// 此使用者是否在「永不踢」ID 名單內
export function forgedFollowupNeverUser(userId, neverUserIds) {
  const id = normalizeId(userId);
  if (!id) return false;
  for (const item of toList(neverUserIds)) {
    if (normalizeId(item) === id) return true;
  }
  return false;
}

// 此顯示名稱是否命中「永不踢」名稱名單。
// NFKC + trim + 不分大小寫，完全相等才算命中（非子字串比對）。
// 只回 boolean，不是豁免函式，不可與活躍度豁免混用。
export function forgedFollowupNeverNameHit(name, neverNames) {
  const n = normalizeName(name);
  if (!n) return false;
  for (const item of toList(neverNames)) {
    if (normalizeName(item) === n) return true;
  }
  return false;
}

// ───────────────────────── 活躍度持久化儲存 ─────────────────────────

const STORE_VERSION = 1;
const MAX_STORE_USERS = 50000;
const DEFAULT_RETAIN_DAYS = 90;

// 建立活躍度儲存。只存「每日次數」與「終身總數」，不存訊息正文。
// 選項：
//   filePath    JSON 檔路徑；未提供則只存記憶體，save() 回 false
//   retainDays  每日明細保留天數（預設 90）；終身總數不受影響
//   now         取得目前毫秒的函式（測試用），預設 Date.now
//   autoLoad    建立時是否立即載入（預設 true）
export function makeFollowupActivityStore(options = {}) {
  const opt = options && typeof options === "object" ? options : {};
  const filePath = typeof opt.filePath === "string" && opt.filePath ? opt.filePath : "";
  const retainDays = positiveIntOr(opt.retainDays, DEFAULT_RETAIN_DAYS);
  const nowFn = typeof opt.now === "function" ? opt.now : Date.now;

  // 內部用 Map，避免 "__proto__" 之類的鍵污染原型
  // users: Map<key, { total: number, days: Map<'YYYY-MM-DD', number> }>
  const users = new Map();

  function currentNow() {
    const n = nowFn();
    return isValidMs(n) ? n : Date.now();
  }

  function normalizeKey(key) {
    return normalizeId(key);
  }

  function getOrCreate(key) {
    let entry = users.get(key);
    if (!entry) {
      if (users.size >= MAX_STORE_USERS) return null;
      entry = { total: 0, days: new Map(), lastAt: undefined };
      users.set(key, entry);
    }
    return entry;
  }

  // 裁掉超過保留天數的每日明細
  function pruneEntry(entry, nowMs) {
    const cutoff = taipeiDayIndex(nowMs) - retainDays;
    for (const dayKey of [...entry.days.keys()]) {
      const noon = taipeiNoonMs(dayKey);
      if (Number.isNaN(noon) || taipeiDayIndex(noon) < cutoff) {
        entry.days.delete(dayKey);
      }
    }
  }

  // 記錄一則訊息（只記次數）。成功回 true。
  function record(key, ms = currentNow()) {
    const k = normalizeKey(key);
    if (!k || !isValidMs(ms)) return false;
    const entry = getOrCreate(k);
    if (!entry) return false;
    const dayKey = taipeiDayKey(ms);
    if (!dayKey) return false;
    entry.days.set(dayKey, (entry.days.get(dayKey) || 0) + 1);
    entry.total += 1;
    entry.lastAt = ms;
    pruneEntry(entry, currentNow());
    return true;
  }

  // 批次併入時間戳（例如從歷史回補）。回傳實際記入的筆數。
  // 呼叫端須自行避免與既有紀錄重複，否則會重複計算。
  function mergeTimestamps(key, timestampsMs) {
    const k = normalizeKey(key);
    if (!k || !Array.isArray(timestampsMs)) return 0;
    const entry = getOrCreate(k);
    if (!entry) return 0;
    let added = 0;
    for (const ms of timestampsMs) {
      if (!isValidMs(ms)) continue;
      const dayKey = taipeiDayKey(ms);
      if (!dayKey) continue;
      entry.days.set(dayKey, (entry.days.get(dayKey) || 0) + 1);
      entry.total += 1;
      added += 1;
    }
    pruneEntry(entry, currentNow());
    return added;
  }

  // 將某使用者的每日次數展開為時間戳（每則取該日台北正午），由小到大排序。
  // 每日展開上限 MAX_EXPAND_PER_DAY。可直接餵給 followupKickActivityExempt 的 timestampsMs；
  // 此時不要再同時傳 dayCounts，避免重複計算。
  function timestamps(key) {
    const k = normalizeKey(key);
    const entry = k ? users.get(k) : null;
    if (!entry) return [];
    const out = [];
    for (const [dayKey, count] of entry.days) {
      const noon = taipeiNoonMs(dayKey);
      if (Number.isNaN(noon)) continue;
      const n = Math.min(count, MAX_EXPAND_PER_DAY);
      for (let i = 0; i < n; i += 1) out.push(noon);
    }
    out.sort((a, b) => a - b);
    return out;
  }

  // 深拷貝快照：{ version, users: { [key]: { total, days: { 'YYYY-MM-DD': n } } } }
  // 回傳物件皆為無原型物件，修改它不影響內部狀態。
  function snapshot() {
    const outUsers = Object.create(null);
    for (const [k, entry] of users) {
      const days = Object.create(null);
      for (const [dayKey, n] of entry.days) days[dayKey] = n;
      outUsers[k] = { total: entry.total, days };
    }
    return { version: STORE_VERSION, users: outUsers };
  }

  // 載入檔案。檔案不存在、讀取失敗、JSON 壞掉或結構不對一律當空，不 throw。
  // 回傳載入的使用者數。
  function load() {
    users.clear();
    if (!filePath) return 0;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      return 0;
    }
    try {
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return 0;
      const rawUsers = parsed.users;
      if (!rawUsers || typeof rawUsers !== "object" || Array.isArray(rawUsers)) return 0;
      const nowMs = currentNow();
      for (const [rawKey, rawEntry] of Object.entries(rawUsers)) {
        if (users.size >= MAX_STORE_USERS) break;
        const k = normalizeKey(rawKey);
        if (!k || !rawEntry || typeof rawEntry !== "object") continue;
        const days = new Map();
        const rawDays =
          rawEntry.days && typeof rawEntry.days === "object" && !Array.isArray(rawEntry.days)
            ? rawEntry.days
            : {};
        let daySum = 0;
        for (const [dayKey, v] of Object.entries(rawDays)) {
          if (Number.isNaN(taipeiNoonMs(dayKey))) continue;
          if (!Number.isSafeInteger(v) || v < 1) continue;
          days.set(dayKey, v);
          daySum += v;
        }
        let total = Number.isSafeInteger(rawEntry.total) && rawEntry.total >= 0 ? rawEntry.total : 0;
        if (total < daySum) total = daySum;
        const entry = { total, days };
        pruneEntry(entry, nowMs);
        users.set(k, entry);
      }
    } catch {
      users.clear();
      return 0;
    }
    return users.size;
  }


  // 儲存檔案：先寫暫存檔再 rename（原子替換），並 chmod 600。任何錯誤都回 false，不丟出。
  function save() {
    if (!filePath) return false;
    try {
      const dir = path.dirname(filePath);
      if (dir && dir !== ".") {
        try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
      }
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot()), { mode: 0o600 });
      try { fs.chmodSync(tmp, 0o600); } catch {}
      fs.renameSync(tmp, filePath);
      try { fs.chmodSync(filePath, 0o600); } catch {}
      return true;
    } catch {
      return false;
    }
  }

  // 物件介面：用 chatId＋senderId，不靠顯示名稱。
  const keyOf = (chatId, senderId) => {
    const c = normalizeId(chatId);
    const s = normalizeId(senderId);
    return c && s ? `${c}\n${s}` : "";
  };

  if (opt.autoLoad !== false) load();

  return {
    record(input = {}) {
      const { chatId, senderId, at } = input && typeof input === "object" ? input : {};
      const k = keyOf(chatId, senderId);
      if (!k) return false;
      const ms = isValidMs(at) ? at : currentNow();
      return record(k, ms);
    },
    timestamps(input = {}) {
      const { chatId, senderId } = input && typeof input === "object" ? input : {};
      return timestamps(keyOf(chatId, senderId));
    },
    snapshot(input) {
      if (input && typeof input === "object" && (input.chatId || input.senderId)) {
        const k = keyOf(input.chatId, input.senderId);
        const entry = k ? users.get(k) : null;
        if (!entry) return { total: 0, dayCounts: {}, lastAt: undefined };
        const dayCounts = Object.create(null);
        for (const [dayKey, n] of entry.days) dayCounts[dayKey] = n;
        return { total: entry.total, dayCounts, lastAt: entry.lastAt };
      }
      return snapshot();
    },
    mergeTimestamps(input = {}) {
      const { chatId, senderId, extraMs = [] } = input && typeof input === "object" ? input : {};
      return mergeTimestamps(keyOf(chatId, senderId), extraMs);
    },
    load,
    save,
    size: () => users.size,
  };
}
