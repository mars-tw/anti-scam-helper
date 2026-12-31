// 聊天回答用的「近期對話」視窗：每群依時間保留（預設 48 小時），另有每群則數與字數上限，超過從最舊的丟。
// 只在記憶體，不落盤。回答時再依時間過濾一次，並從最新往回塞到字數上限（最舊的先被捨棄）。

/** 依時間插入（歷史補抓的舊訊息可能晚到），同 id 只記一次；回傳是否有新增。 */
export function addToWindow(list, entry, options = {}) {
  if (!entry || entry.id === undefined || list.some((item) => item.id === entry.id)) return false;
  const at = Number.isFinite(entry.at) ? entry.at : (options.now ?? Date.now());
  const item = { ...entry, at };
  let index = list.length;
  while (index > 0 && list[index - 1].at > at) index--;
  list.splice(index, 0, item);
  pruneWindow(list, options);
  return list.includes(item);
}

/** 丟掉超過時間窗、超過則數或總字數上限的最舊訊息。hours <= 0 時不看時間（舊行為）。 */
export function pruneWindow(list, { hours = 48, maxMessages = 800, maxChars = 120_000, now = Date.now() } = {}) {
  if (hours > 0) {
    const cutoff = now - hours * 3_600_000;
    let drop = 0;
    while (drop < list.length && list[drop].at < cutoff) drop++;
    if (drop) list.splice(0, drop);
  }
  if (maxMessages > 0 && list.length > maxMessages) list.splice(0, list.length - maxMessages);
  if (maxChars > 0) {
    let total = list.reduce((sum, item) => sum + (item.line?.length ?? 0), 0);
    let drop = 0;
    while (drop < list.length && total > maxChars) total -= list[drop++].line?.length ?? 0;
    if (drop) list.splice(0, drop);
  }
  return list;
}

/** 組回答用的上下文：時間窗內、排除這次發問那則，從最新往回加到 maxChars 為止。 */
export function buildContext(list, { hours = 48, maxChars = 2500, now = Date.now(), excludeId } = {}) {
  const cutoff = hours > 0 ? now - hours * 3_600_000 : -Infinity;
  const lines = list.filter((item) => item.id !== excludeId && item.at >= cutoff).map((item) => item.line);
  let context = "";
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (context.length + lines[i].length + 1 > maxChars) break;
    context = `${lines[i]}\n${context}`;
    used++;
  }
  return { text: context, lines: used, available: lines.length };
}
