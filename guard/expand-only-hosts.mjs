// 只展開、不加分的網域（維護者 2026-11-13）：訊息裡有這些網域（含子網域）的網址時，只借用短網址唯讀展開流程看落地內容。
// 這裡的比對一律用主機名嚴格比對（=== 網域 或以 ".網域" 結尾），不沿用 scamDomainPattern 的寬鬆寫法。
export const EXPAND_ONLY_DOMAINS = ["psce.pw"];
const norm = (value) => String(value ?? "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
/** 主機名嚴格比對：host === domain 或 host 以 ".domain" 結尾（不分大小寫）。 */
export function hostMatchesDomain(host, domain) {
  const h = norm(host);
  const d = norm(domain);
  return Boolean(h && d) && (h === d || h.endsWith(`.${d}`));
}
const URL_RE = /(https?:\/\/)?(?<![\w.@-])((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(\/[^\s<>"'，。）)」』]*)?/gi;
/** 回傳第一個要展開的網址（原文片段，可直接拿來 replace）；沒有則 undefined。已列在 scamDomains 的主機（或其子網域）不展開。 */
export function expandOnlyUrl(text, { scamDomains = [], domains = EXPAND_ONLY_DOMAINS } = {}) {
  const targets = (domains ?? EXPAND_ONLY_DOMAINS).map(norm).filter(Boolean);
  const listed = (scamDomains ?? []).map(norm).filter(Boolean);
  for (const m of String(text ?? "").matchAll(URL_RE)) {
    if (!m[1] && !m[3]) continue; // 沒有 http(s):// 也沒有路徑的單純字串不算網址
    const host = m[2].toLowerCase();
    if (!targets.some((d) => hostMatchesDomain(host, d))) continue;
    if (listed.some((d) => hostMatchesDomain(host, d))) continue;
    return m[0].replace(/[.,;:!?]+$/, "");
  }
  return undefined;
}
