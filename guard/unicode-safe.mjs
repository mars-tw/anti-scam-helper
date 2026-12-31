// 送模型前把文字整理成合法 Unicode（11/23 自動反思提案 2，Grok Bot 准離線寫，未部署）。
// 起因：11/22 22:08 Claude 回「request body is not valid JSON: unexpected end of hex escape」，
// 推測是文字被 .slice() 截在 emoji 的半個代理對上，JSON 送出後對方解析失敗。
// - wellFormedText：移除落單的代理字元（高位後面沒接低位、或低位前面沒有高位）；其餘字元一律不動。
// - truncateText：最多 max 個 UTF-16 code unit，但不切開代理對，也不切開 emoji 組合（ZWJ、膚色、國旗、keycap、VS16）。
// 純函式；非字串原樣回傳，方便呼叫端直接包。

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** 移除落單的代理字元，回傳合法（well-formed）的字串。非字串原樣回傳。 */
export function wellFormedText(value) {
  if (typeof value !== "string") return value;
  if (typeof value.isWellFormed === "function" && value.isWellFormed()) return value;
  return value.replace(LONE_SURROGATE, "");
}

let segmenter;
function graphemes(s) {
  if (segmenter === undefined) {
    try { segmenter = typeof Intl?.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null; } catch { segmenter = null; }
  }
  return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
}

/**
 * 截斷到最多 max 個 UTF-16 code unit（和原本 .slice(0, max) 的上限一樣），
 * 但只在字元／字素邊界切：不留半個代理對、不把 emoji 組合切一半。結果一定是合法 Unicode。
 */
export function truncateText(value, max) {
  const s = wellFormedText(String(value ?? ""));
  const limit = Math.max(0, Math.floor(Number(max)));
  if (!Number.isFinite(limit) || s.length <= limit) return s;
  let out = "";
  for (const g of graphemes(s)) {
    if (out.length + g.length > limit) break;
    out += g;
  }
  return out;
}
