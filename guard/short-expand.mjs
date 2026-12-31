// 12/3 誤判審查：shorturl.at 在冒名路徑與記事本路徑被 Node 抓不到（Cloudflare 挑戰頁或連線例外）時，守衛記 normal／unresolved，
// 其實超高分路徑用 curl 重讀就拿得到 LINE 邀請（22:42 curl:true、retried:1）。做法比照 12/2 is.gd 那次與超高分路徑（hr9FetchFor）：
// 同一個唯讀展開（expandUrlSafe）只是把 fetch 換成「Node 先、抓不到才用 curl 讀同一跳」的版本。
// 只多一個讀取來源：展開後的判斷（inviteExpandOutcome、shortUrlExpandOutcome、通知、刪踢門檻）一行都沒改；
// SSRF 防護不變（expandUrlSafe 每一跳先解析、擋內網；curl 端另有自己的檢查）。curl 也失敗就維持原本 Node 的結果。
/**
 * 回一個跟 expandUrlSafe 同介面的函式：每次呼叫都用 fetchFor([]) 產生（含 curl 備援的）fetch。
 * expand＝shop.mjs 的 expandUrlSafe；fetchFor＝guard.mjs 的 hr9FetchFor（curlFallback 設 false 時它回原本的 fetch，行為與修改前相同）。
 */
export function curlBackedExpander(expand, fetchFor) {
  if (typeof expand !== "function") throw new TypeError("expand must be a function");
  return (url, opts = {}) => {
    let fetchImpl;
    try { fetchImpl = typeof fetchFor === "function" ? fetchFor([]) : undefined; } catch { fetchImpl = undefined; }
    return expand(url, fetchImpl ? { ...opts, fetchImpl } : opts);
  };
}
