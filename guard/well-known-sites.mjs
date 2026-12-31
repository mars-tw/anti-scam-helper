// 士軒 11/27 22:20「高知名度的不檔」：高知名度網站（新聞、財經、大型平台）不因頁面內文被標／刪／踢。
// 轉址（share.google、g.co、goo.gl、maps.app.goo.gl）一律展開，只依最終落地判斷。
// 頁面裡的 LINE 邀請仍走既有規則。短網址服務當最終落地、以及 scammers 常用的使用者內容主機，不放行。
// 網域比對用嚴格後綴（host === domain 或 host 以 ".domain" 結尾），cnyes.com.evil.xyz、fakecnyes.com 不算。
import { MAINSTREAM_CONTENT_DOMAINS, SHORTENERS } from "./rules.mjs";
import { hostMatchesDomain } from "./expand-only-hosts.mjs";

/** 知名轉址：目的地不一定在同一平台，必須展開後看落地。不可當成最終放行主機。 */
export const WELL_KNOWN_REDIRECTORS = Object.freeze(["share.google", "g.co", "goo.gl", "maps.app.goo.gl"]);

/** 使用者內容／表單／短鏈落地：即使上層網域在允許名單（例如 google.com）也不放行。 */
export const WELL_KNOWN_SITE_EXCLUSIONS = Object.freeze([
  "sites.google.com",
  "docs.google.com",
  "drive.google.com",
  "forms.gle",
  "linktr.ee",
  "notion.site",
  "tally.so",
]);

/** LINE 邀請／官方帳號主機：不因「高知名度」放行，仍走既有邀請規則。 */
export const WELL_KNOWN_LINE_HOSTS = Object.freeze(["line.me", "lin.ee", "liff.line.me", "line.naver.jp"]);

// 士軒點名的台灣／國際新聞、財經與大型平台；再併入既有主流內容網站（去重）。
const NAMED_SITES = [
  "cnyes.com",
  "yahoo.com", "google.com", "youtube.com", "wikipedia.org",
  "udn.com", "ltn.com.tw", "chinatimes.com", "ettoday.net", "setn.com", "cna.com.tw", "storm.mg",
  "businessweekly.com.tw", "cw.com.tw", "moneydj.com", "wantgoo.com",
  "investing.com", "tradingview.com", "bloomberg.com", "reuters.com", "cnbc.com", "wsj.com", "ft.com", "nytimes.com", "bbc.com",
  "apple.com", "microsoft.com", "github.com", "openai.com", "anthropic.com",
  "x.com", "facebook.com",
];

// 12/3 誤判（11:19）：券商行銷短網域 307 轉到群益金鼎證券官網，首頁內文被抓成「股票推薦群」並發「這是詐騙」。
// 依 10/26 23:02「一般投資訊息不列入詐騙評分」與 11/27 22:20「高知名度的不擋」，台灣持牌大型證券商官網比照財經站：
// 只看「最終落地主機」，嚴格後綴比對（capital.com.tw.evil.xyz、fakecapital.com.tw、capital-com.tw 都不算）；
// 落地是 LINE 邀請／官方帳號、或頁內有 LINE 邀請時照舊走邀請規則。清單只收已核對官網標題的證券商（2026-12-03）。
export const TW_LICENSED_BROKER_SITES = Object.freeze([
  "capital.com.tw",    // 群益金鼎證券
  "yuanta.com.tw",     // 元大證券
  "sinotrade.com.tw",  // 永豐金證券
  "kgi.com.tw",        // 凱基證券
  "cathaysec.com.tw",  // 國泰綜合證券
  "pscnet.com.tw",     // 統一綜合證券
  "emega.com.tw",      // 兆豐證券
]);

export const WELL_KNOWN_SITES = Object.freeze([...new Set([...NAMED_SITES, ...TW_LICENSED_BROKER_SITES, ...MAINSTREAM_CONTENT_DOMAINS])]);

export function normalizeHost(host = "") {
  return String(host ?? "").trim().toLowerCase().replace(/\.+$/g, "").split(":")[0];
}

export function isWellKnownRedirector(host = "") {
  const h = normalizeHost(host);
  return Boolean(h) && WELL_KNOWN_REDIRECTORS.some((d) => hostMatchesDomain(h, d));
}

function isShortenerHost(host = "") {
  const h = normalizeHost(host);
  return Boolean(h) && SHORTENERS.some((d) => hostMatchesDomain(h, d));
}

function isLineHost(host = "") {
  const h = normalizeHost(host);
  return Boolean(h) && WELL_KNOWN_LINE_HOSTS.some((d) => hostMatchesDomain(h, d));
}

export function isExcludedWellKnownHost(host = "") {
  const h = normalizeHost(host);
  return Boolean(h) && WELL_KNOWN_SITE_EXCLUSIONS.some((d) => hostMatchesDomain(h, d));
}

/** 最終網址本身是 LINE 群組／社群邀請（不是一般網站頁面裡內嵌的連結）。 */
export function isLineInviteUrl(url = "") {
  try {
    const u = new URL(String(url));
    const h = normalizeHost(u.hostname);
    if (!h) return false;
    if (/^(?:[\w-]+\.)*line\.me$/i.test(h) && /^\/(?:R\/)?ti\/g2?\//i.test(u.pathname)) return true;
    if (/^openchat\.line\.me$/i.test(h) && /^\/[a-z]{2}(?:-[a-z]{2,4})?\/(?:cover|join)\//i.test(u.pathname)) return true;
    return false;
  } catch { return false; }
}

export function isWellKnownSite(host = "") {
  const h = normalizeHost(host);
  if (!h) return false;
  if (isWellKnownRedirector(h) || isShortenerHost(h) || isLineHost(h)) return false;
  if (isExcludedWellKnownHost(h)) return false;
  return WELL_KNOWN_SITES.some((d) => hostMatchesDomain(h, d));
}

/** 落地頁若是高知名度或 benignDomains 一般網站（不是邀請／官方帳號頁），不用頁面內文確認超高分類別。 */
export function skipKnownSiteLanding(landing = {}) {
  // knownSite／benignLanding 只在「最終網址」是放行站且不是 LINE 邀請／官方帳號時為 true；頁面內嵌邀請仍 skip 內文、交給頁內一跳。
  return Boolean((landing?.knownSite || landing?.benignLanding) && !landing.invitePage);
}

/**
 * 所有非邀請落地都是知名站／benignDomains 時，清掉落地內文標上的類別，只留文字本身成立的類別。
 * 最終落地是 LINE 群邀請、已知詐騙網域、或有讀不到的連結時不清。頁內邀請稍後仍可再讀、再加類別。
 */
export function categoriesAfterBenignLanding({
  cats = [], confirmed = [], textOnly = [], landings = [],
  scamDomain = false, unrecognized = 0, notExpanded = 0,
} = {}) {
  const keep = { cats: [...cats], confirmed: [...confirmed], cleared: false };
  if (scamDomain || unrecognized > 0 || notExpanded > 0) return keep;
  const list = landings ?? [];
  if (list.some((l) => l.invitePage || l.finalInvite)) return keep;
  const content = list.filter((l) => !l.invitePage && !l.finalInvite);
  if (!content.length || !content.every((l) => l.knownSite || l.benignLanding)) return keep;
  const allow = new Set(textOnly);
  return {
    cats: cats.filter((c) => allow.has(c)),
    confirmed: confirmed.filter((c) => allow.has(c)),
    cleared: true,
  };
}

export function knownSiteLandingMeta(expandedUrl, { invite = false, lineOa = false } = {}) {
  let host = "";
  try { host = new URL(expandedUrl).hostname; } catch { host = ""; }
  host = normalizeHost(host);
  const knownSite = Boolean(host && !invite && !lineOa && isWellKnownSite(host));
  return { finalHost: host, knownSite };
}
