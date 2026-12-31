// 維護者 12/14「@的前幾位都會是管理員 有皇冠標誌的」：LINE 社群的群主（ADMIN）與共同管理員（CO_ADMIN）名單，
// 也就是 LINE 在成員與 @ 名單上標皇冠、排最前面的人。名單由 LINE 服務的 managers:list 提供（唯讀，LINE 服務快取 30 分鐘），
// LINE 服務也准 @ 名單上的人（就算最近 500 則沒講話）。守衛用它決定通知要 @ 哪幾位管理員（adminsOf → mergeAdmins）。

const MEMBER_ID = /^p[0-9a-f]{32}$/;
const NAME_MAX = 100;

/**
 * 每群的皇冠名單。set(chatId, managers) 收 managers:list 的回覆（只留群主／共同管理員、p 開頭的成員 id），回傳留下幾位；
 * get(chatId) 回 Map(成員 id → { name, role })，沒查過、名單是空的、或超過 ttlMs 沒更新都回 undefined（退回守衛自己學到的管理員）。
 */
export function makeCrownBook({ ttlMs = 12 * 3_600_000, now = () => Date.now() } = {}) {
  const chats = new Map();
  const get = (chatId) => {
    const entry = chats.get(chatId);
    if (!entry || !entry.list.size || now() - entry.at > ttlMs) return undefined;
    return entry.list;
  };
  return {
    set(chatId, managers) {
      if (!chatId || !Array.isArray(managers)) return 0;
      const list = new Map();
      for (const manager of managers) {
        const role = manager?.role === "admin" || manager?.role === "coAdmin" ? manager.role : undefined;
        const id = manager?.userId;
        if (!role || typeof id !== "string" || !MEMBER_ID.test(id) || list.has(id)) continue;
        const name = typeof manager.name === "string" && manager.name.trim() ? manager.name.slice(0, NAME_MAX) : "管理員";
        list.set(id, { name, role });
      }
      chats.set(chatId, { at: now(), list });
      return list.size;
    },
    get,
    has: (chatId, userId) => get(chatId)?.has(userId) === true,
    size: (chatId) => get(chatId)?.size ?? 0,
  };
}

/** 皇冠名單的順序：最近在這群講過話的排前面（越近越前，比較可能馬上看到），其餘照 LINE 的順序。 */
function orderCrown(crown, lastSeen) {
  const entries = [...crown];
  const marks = entries.map(([id], index) => ({ index, at: lastSeen(id) }));
  const active = marks.filter((mark) => Number.isFinite(mark.at)).sort((a, b) => b.at - a.at || a.index - b.index);
  const quiet = marks.filter((mark) => !Number.isFinite(mark.at));
  return [...active, ...quiet].map((mark) => entries[mark.index]);
}

/**
 * 通知要 @ 的管理員（[id, { name, role }] 陣列）：
 * - 設定檔 notify.admins 指定的排前面（照舊）；
 * - 知道這群的皇冠名單時以名單為準：守衛自己從訊息學到、但已不在名單上的（例如被拔掉管理員）不 @；
 *   名單裡最近在這群講過話的排前面，其餘照 LINE 的順序；
 * - 不知道名單（舊版 LINE 服務、查詢失敗）時照舊用守衛自己學到的管理員；
 * - 最後群主（role admin）排最前面，本帳號自己拿掉，最多 max 位。
 */
export function mergeAdmins({ configured = [], crown, learned = [], lastSeen = () => undefined, isSelf = () => false, max = 20 } = {}) {
  const list = new Map();
  for (const [id, admin] of configured) if (id && !list.has(id)) list.set(id, admin);
  const extra = crown && crown.size ? orderCrown(crown, lastSeen) : [...learned];
  for (const [id, admin] of extra) if (id && !list.has(id)) list.set(id, admin);
  for (const id of [...list.keys()]) if (isSelf(id)) list.delete(id);
  return [...list].sort((a, b) => (a[1]?.role === "admin" ? 0 : 1) - (b[1]?.role === "admin" ? 0 : 1)).slice(0, max);
}
