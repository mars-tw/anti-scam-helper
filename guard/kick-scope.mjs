// 踢人範圍（維護者 10/26 22:59、23:01、23:02）：守衛「只有」下面兩類可以踢人，其他一律只刪文或只通知。
//   (a) 明確貼出換群／假新群／假二群的群組連結或 QR（含冒用群主＋外部群組邀請 QR）。
//   (b) 確認是詐騙群組、假精品，或假色情 PDF。
// 單看規則計分到門檻、短網址、一頁式購物、假管理員暱稱、跨群相同內容、冒充負責人要匯款……都不踢。
// 不踢的群：設定 kickScope.excludeChats（例：維護者指定的群）、只學習（learnOnly）、只警告（warnOnly）。
// 真管理員、群主、白名單、受保護成員由呼叫端排除（excluded=true），這裡再擋一次。
// 純函式，方便測試（test/guard-kick-scope.test.mjs）。

export const KICK_FAKE_GROUP = "換群／假新群／假二群的群組連結或 QR";
export const KICK_SCAM_GROUP = "確認是詐騙群組";
export const KICK_FAKE_LUXURY = "確認是假精品";
export const KICK_FAKE_PORN_PDF = "確認是假色情 PDF";
// 維護者 11/5 19:57：帶單老師 LINE@ 引流過 strong-gate 時可踢（只由 handleBandanLineOa 帶 bandanKick 進來，不進一般內容分類）。
export const KICK_BANDAN = "帶單老師 LINE@ 引流（強特徵）";
// 維護者 11/5 21:13：看圖判 SCAM（不是不確定）且圖中文字有帶單／加 LINE／進群引流 → 可踢（只由看圖流程帶 visionLureKick 進來）。
export const KICK_VISION_LURE = "圖片判詐騙＋帶單／加 LINE／進群引流（強特徵）";
// 維護者 11/12：短網址落地 LINE 官方帳號＋雙模型 SCAM，只在 shortUrlLineOa.kickChats 指定的群、由 handleShortLineOa 帶 shortLineOaKick 進來。
export const KICK_SHORT_LINE_OA = "短網址導向 LINE 官方帳號（雙模型詐騙，限指定群）";
// 維護者 11/13：短網址落地別群邀請＋高風險拉人入群文＋雙模型 SCAM，警告後再犯；只由 handleShortGroupInvite 帶 shortGroupInviteKick 進來，且限 shortUrlGroupInvite.kickChats。
export const KICK_SHORT_GROUP_INVITE_REPEAT = "短網址導向別群邀請＋高風險拉人入群文（雙模型詐騙，警告後再犯，限指定群）";
// 維護者 11/13 16:58：股票／名人新聞引流＋加賴暗號（強特徵），只由 handleStockLure 帶 stockLureKick 進來，且限 stockLure.kickChats（未設則沿用 shortUrlLineOa.kickChats）。
export const KICK_STOCK_LURE = "股票／名人新聞引流＋加賴暗號（強特徵，限指定群）";
// 維護者 11/14 11:45–11:50：看圖引流或詐騙 QR（雙模型）刪文踢人，只由 handleLureKick 帶 lureKick 進來（不限 kickChats，需有管理權限）。
export const KICK_VISION_QR_LURE = "看圖算力租賃／當沖跟單引流或詐騙 QR（雙模型）";
// 維護者 11/22 18:03：冒名刪文後再貼連結／QR，只由後續踢人路徑帶 forgedFollowupKick 進來，且限 followupKickChats。
export const KICK_FORGED_FOLLOWUP = "冒名刪後再貼連結／QR（限指定群）";
export const KICK_CATEGORIES = [KICK_FAKE_GROUP, KICK_SCAM_GROUP, KICK_FAKE_LUXURY, KICK_FAKE_PORN_PDF];

const norm = (s) => String(s ?? "").normalize("NFKC").replace(/[\s\u200b-\u200f\u2060\ufeff\u3000\u2800\u3164]+/g, "");

// LINE 群組／社群邀請（不是加個人好友 ti/p、也不是官方帳號 @）。
export const GROUP_INVITE = /line\.me\/(?:R\/)?ti\/g2?\/|openchat\.line\.me\/|line\.me\/ti\/g2\//i;
// 換群、新群、二群、備用群、搬家、舊群解散……（叫人「轉移到另一個群」的意思）。
export const MOVE_GROUP = /(新|二|2|副|備用|分|另一?個)(的)?(群|社團|社群|群組)|(換|搬|移|轉|遷)(到|至|去|往)?(新)?(的)?(群|社團|社群|群組)|(群|社群|群組)(搬家|遷移)|舊群.{0,6}(解散|關閉|停用|刪除)|(本|此|這個?|原)(群|社群|群組).{0,8}(刪除|解散|關閉|停用)|重新(加入|➕|\+|進群|入群)|統一(核准|核準|審核)/;
// 規則層已經判到的「換群」類命中名稱（rules.mjs）。
const MOVE_RULE_NAMES = new Set(["假群組公告", "假群組連結", "催促加入新群", "疑似假群組"]);
// 在提醒／詢問（引用別人的詐騙訊息來警告大家）：不踢，照舊通知。
export const WARNING = /(?:疑似|可能是?|小心|注意|提醒|警告|防範|謹防|當心).{0,10}(?:詐騙|假群|假冒|冒充|冒用|被騙)|(?:不要|勿|別|切勿|請勿|千萬別|千萬不要)\s*(?:隨便|亂)?\s*(?:加入|點|加|相信|理會|上當|掃)|是詐騙嗎|是不是(詐騙|假的)|這.{0,4}(可信|能信)(嗎|不)|165/;

// 假精品：1:1／複刻／高仿／原單／尾單／AAA／名牌超低價。
// 10/26 23:47：「確認假精品」的字眼只認高仿／1:1（一比一）；低價、折扣、名牌字眼不算（那些走一般連結只評分）。
export const FAKE_LUXURY = /1\s*[:：比]\s*1|一比一|高仿/i;
// 假色情 PDF：檔名或文字是 PDF＋色情／外流／偷拍字眼。
export const PDF = /\.pdf\b|PDF|pdf檔|電子書/i;
export const PORN = /色情|成人|18禁|十八禁|裸|露點|外流|偷拍|私密|自拍|約炮|約砲|性愛|無碼|av女優|AV|寫真|全套|福利(片|影片|圖)|老司機|小黃片|情色/i;

/**
 * 判斷這次處置屬於哪一類可以踢的情況；不屬於回 undefined（不踢）。
 * @param {object} input
 * @param {string} [input.text] 訊息、記事本或檔名文字
 * @param {string[]} [input.names] 規則命中名稱
 * @param {string} [input.verdict] 第一層判定
 * @param {string} [input.review] 覆核判定
 * @param {string} [input.qrContent] QR 解碼內容（截圖）
 * @param {string} [input.qrOrigin] "own" | "other" | ...
 * @param {boolean} [input.inviteExpanded] 短網址展開後是群組邀請
 * @param {string} [input.impersonating] 冒用的群主／管理員名字（冒名＋邀請那條）
 * @param {string} [input.shopLevel] 一頁式購物判定等級
 */
export function kickCategory({ text = "", names = [], verdict, review, qrContent, inviteExpanded = false, impersonating, fileName, fileGroupInvite = false, knownScamInvite = false } = {}) {
  const raw = `${text ?? ""} ${fileName ?? ""}`;
  const t = norm(raw);
  // 23:15：檔案（PDF 等）裡抽出外部 LINE 群組邀請連結或 QR → 詐騙群組；檔名／內文有色情字眼 → 假色情 PDF。
  if (fileGroupInvite) return PORN.test(t) ? KICK_FAKE_PORN_PDF : KICK_SCAM_GROUP;
  if (WARNING.test(t)) return undefined;
  const confirmed = verdict === "SCAM" && review === "SCAM";
  const reviewed = review === "SCAM";
  const qrGroup = Boolean(qrContent) && GROUP_INVITE.test(String(qrContent));
  const groupLink = GROUP_INVITE.test(raw) || inviteExpanded || qrGroup;
  const move = MOVE_GROUP.test(t) || names.some((n) => MOVE_RULE_NAMES.has(n));
  // (a) 換群／新群／二群＋群組連結或 QR。冒用群主／管理員＋外部群組邀請（連結或 QR）也算。
  if (groupLink && (move || impersonating)) return KICK_FAKE_GROUP;
  // 11/5 21:02：群組邀請（連結、QR、短網址展開）命中已確認詐騙邀請碼 → 詐騙群組（不必等覆核）。
  if (groupLink && knownScamInvite) return KICK_SCAM_GROUP;
  // (b) 詐騙群組：外部群組邀請（連結、QR、短網址展開）而且覆核確認 SCAM（文字要兩層都 SCAM；純 QR 截圖只有覆核）。
  if (groupLink && (qrContent && !text ? reviewed : confirmed)) return KICK_SCAM_GROUP;
  // (b) 假精品／假色情 PDF：要有連結或檔案，且兩層都判 SCAM。
  const hasLinkOrFile = /https?:\/\/|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}\//i.test(raw) || Boolean(fileName);
  // 假色情 PDF 以「檔案裡有沒有群組 QR／連結」判定（上面 fileGroupInvite）；只有文字說 PDF 不算。
  if (confirmed && hasLinkOrFile && (FAKE_LUXURY.test(t) || names.includes("仿冒精品連結"))) return KICK_FAKE_LUXURY;
  return undefined;
}

/** 這個群可不可以踢（不看內容）。 */
export function kickScopeChat(chatId, { excludeChats = [], learnOnly = new Set(), warnOnly = new Set() } = {}) {
  if (chatId === undefined) return { ok: false, reason: "no-chat" };
  if (learnOnly.has?.(chatId)) return { ok: false, reason: "learn-only" };
  if (warnOnly.has?.(chatId)) return { ok: false, reason: "warn-only" };
  if ((excludeChats ?? []).includes(chatId)) return { ok: false, reason: "kick-scope-excluded" };
  return { ok: true };
}

/** 綜合判斷：可以踢回 { kick: true, category }；不行回 { kick: false, reason }。 */
export function kickScopeDecision({ chatId, excluded = false, scope = {}, ...content } = {}) {
  if (excluded) return { kick: false, reason: "excluded" };
  const chat = kickScopeChat(chatId, scope);
  if (!chat.ok) return { kick: false, reason: chat.reason };
  const category = kickCategory(content) ?? (content.bandanKick === true ? KICK_BANDAN : content.visionLureKick === true ? KICK_VISION_LURE : content.shortLineOaKick === true ? KICK_SHORT_LINE_OA : content.shortGroupInviteKick === true ? KICK_SHORT_GROUP_INVITE_REPEAT : content.stockLureKick === true ? KICK_STOCK_LURE : content.lureKick === true ? KICK_VISION_QR_LURE : content.forgedFollowupKick === true ? KICK_FORGED_FOLLOWUP : undefined);
  if (!category) return { kick: false, reason: "not-kick-category" };
  return { kick: true, category };
}

// ── 23:01：連結無法辨識（被 Cloudflare 擋住）────────────────────
// 只有「明確是 Cloudflare 挑戰／攔截頁」才算無法辨識：cf-mitigated: challenge 標頭，或 Cloudflare 的 403／503 且頁面是挑戰頁。
// 逾時、DNS 失敗、連線錯誤、一般 403／404／5xx 都「不算」（可能只是暫時連不上），照一般流程只評分。
export const CF_CHALLENGE_HTML = /<title>\s*(Just a moment|Attention Required|請稍候|Un instant)|cf-browser-verification|challenge-platform|cf_chl_|cf-challenge|\/cdn-cgi\/challenge-platform/i;

// ── 12/4（維護者「遇到人機驗證的怎麼辦」）：不只 Cloudflare ─────────────────
// 各家防機器人／人機驗證頁（DataDome、PerimeterX、AWS WAF、DDoS-Guard、Imperva、Sucuri、Vercel、阿里／騰訊滑塊、reCAPTCHA／hCaptcha／Turnstile 擋在前面）
// 就算回 200，守衛讀到的也只是驗證頁、不是網站內容：不能當「讀到正常網頁」拿掉網址分數，改走無法辨識（@管理員人工看，不刪不踢）。
// 詐騙站也會故意擋一層驗證躲檢查，所以讀不到＝交給人，不是放行。
// 假的人機驗證（叫人按 Win＋R／⌘＋空白鍵 再貼上指令，或偷偷把 PowerShell／mshta 指令寫進剪貼簿）＝裝惡意程式的手法，另外標 fake-captcha。
// 只看「驗證牆」：頁面有大量正常內容、只是表單裡有驗證元件（報名表、留言表單）不算。
// Cloudflare 挑戰頁只認 Cloudflare 自己的標頭／403・503（classifyFetch 前兩行），這裡不看 CF 字樣：Cloudflare 會在一般 200 頁面注入
// /cdn-cgi/challenge-platform/ 偵測腳本，而且「不是 Cloudflare 的 403 寫 Just a moment」照 10/26 23:01 不算。
export const CHALLENGE_KINDS = Object.freeze(new Set(["cf-challenge", "captcha", "fake-captcha"]));
export const isChallengeKind = (kind) => CHALLENGE_KINDS.has(kind);
const CAPTCHA_INTERSTITIAL = /captcha-delivery\.com|px-captcha|_pxCaptcha|awswaf|aws-waf-token|ddos-guard|_Incapsula_Resource|Incapsula incident|sucuri_cloudproxy|Sucuri WebSite Firewall|Vercel Security Checkpoint|_____tmd_____|aliyun_captcha|TCaptcha\.js|turing\.captcha|wappass\.baidu\.com|geetest|arkoselabs|funcaptcha/i;
const CAPTCHA_PHRASE = /verify(?:ing)? (?:that )?you(?:'re| are)(?: a)? human|are you (?:a )?(?:human|robot)|i'?m not a robot|checking (?:your browser|if the site connection is secure)|complete the security check|human verification|bot verification|press (?:&|and) hold|人機驗證|真人驗證|安全驗證|驗證(?:您|你)(?:是|不是)(?:真人|人類|機器人)|我不是機器人|請(?:先)?(?:完成|進行)(?:安全|人機)?驗證|拖動(?:下方)?滑塊|滑動驗證/i;
const CAPTCHA_WIDGET = /g-recaptcha|recaptcha\/api\.js|google\.com\/recaptcha|h-captcha|hcaptcha\.com\/1\/api\.js|cf-turnstile|challenges\.cloudflare\.com\/turnstile/i;
// 假人機驗證：可見文字要真的在講「驗證你是真人／不是機器人」，再加上「Win＋R（或 ⌘＋空白鍵開終端機）＋貼上」步驟，或「寫剪貼簿＋系統指令」。
const FAKE_CAPTCHA_CONTEXT = /captcha|not a robot|are you (?:a )?human|verify (?:that )?you(?:'re| are)(?: a)? human|human verification|verification (?:steps|id|code)|人機驗證|真人驗證|驗證(?:您|你)(?:是|不是)(?:真人|人類|機器人)|我不是機器人|機器人驗證/i;
const RUN_DIALOG = /(?:win(?:dows)?|⊞|視窗|徽標)\s*(?:鍵|key)?\s*(?:\+|＋|和|與|and)\s*R(?![a-z])/i;
const MAC_TERMINAL = /(?:⌘|command|cmd)\s*(?:\+|＋)\s*(?:space|空白)[\s\S]{0,160}(?:terminal|終端機)/i;
const PASTE_STEP = /ctrl\s*(?:\+|＋)\s*v|(?:⌘|command|cmd)\s*(?:\+|＋)\s*v|貼上|paste/i;
const CLIPBOARD_WRITE = /navigator\.clipboard\.writeText|execCommand\(\s*["']copy["']\s*\)|clipboardData\.setData/i;
const SHELL_COMMAND = /powershell|pwsh|mshta|cmd(?:\.exe)?\s+\/[ck]|\biex\b|invoke-expression|frombase64string|bitsadmin|certutil|rundll32|msiexec|wscript|cscript|\.hta\b|curl\s+[^|\n]{1,200}\|\s*(?:ba|z)?sh\b|osascript/i;
function visibleText(html) {
  return String(html ?? "").replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}
/** 頁面是不是驗證牆：回 "fake-captcha"（假人機驗證）／"captcha"（守衛被擋在驗證頁外）／undefined（一般頁面）。只看 HTML，不執行 JS。 */
export function captchaWallKind(html = "") {
  const h = String(html ?? "");
  if (!h.trim()) return undefined;
  const title = (h.match(/<title[^>]*>([^<]{0,300})<\/title>/i)?.[1] ?? "").trim();
  const text = visibleText(h);
  const seen = `${title} ${text}`;
  if (FAKE_CAPTCHA_CONTEXT.test(seen) && ((PASTE_STEP.test(text) && (RUN_DIALOG.test(text) || MAC_TERMINAL.test(text))) || (CLIPBOARD_WRITE.test(h) && SHELL_COMMAND.test(h)))) return "fake-captcha";
  if (text.length >= 1500) return undefined;
  const head = `${title} ${text.slice(0, 300)}`;
  // 只有驗證元件、沒什麼字（<120 字）才算牆；短的報名表、留言表單有正常內容，不算。
  if (CAPTCHA_INTERSTITIAL.test(h) || CAPTCHA_PHRASE.test(head) || (CAPTCHA_WIDGET.test(h) && text.length < 120)) return "captcha";
  return undefined;
}
export function classifyFetch({ status, headers = {}, html = "", error } = {}) {
  if (error) return /timeout|abort/i.test(String(error)) ? "timeout" : "network";
  const h = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const cloudflare = /cloudflare/i.test(h.server ?? "") || "cf-ray" in h;
  if (/challenge/i.test(h["cf-mitigated"] ?? "")) return "cf-challenge";
  if (cloudflare && (status === 403 || status === 503 || status === 429) && CF_CHALLENGE_HTML.test(html)) return "cf-challenge";
  const wall = (status >= 200 && status < 300) || [401, 403, 405, 429, 503].includes(status) ? captchaWallKind(html) : undefined;
  if (wall) return wall;
  if (status >= 200 && status < 300) return "ok";
  return `http-${status ?? "unknown"}`;
}
/** 要不要走「無法辨識 → 刪文＋引用留言＋私下回報」：只有驗證頁（cf-challenge／captcha／fake-captcha），而且網域不在放行清單、群和發訊者都在範圍內。 */
export function unrecognizedLinkAction({ kind, allowed = false, excluded = false, chatId, scope = {} } = {}) {
  if (!isChallengeKind(kind)) return { act: false, reason: kind ?? "unknown" };
  if (allowed) return { act: false, reason: "allowlisted" };
  if (excluded) return { act: false, reason: "excluded" };
  const chat = kickScopeChat(chatId, scope);
  if (!chat.ok) return { act: false, reason: chat.reason };
  return { act: true };
}
/** 無法辨識連結的私下回報：reportChat 有設才回一個送訊框（連結只發到該聊天）；沒設回 undefined（只寫 log）。 */
export function unrecognizedReport({ reportChat, url, chatId } = {}) {
  if (typeof reportChat !== "string" || !reportChat.trim() || !url || reportChat === chatId) return undefined;
  return { type: "message:send", chatId: reportChat.trim(), text: `反詐小幫手：有一則連結無法辨識（被 Cloudflare 擋住），請人工確認：${url}` };
}
export const UNRECOGNIZED_REPLY = "⚠️ 反詐小幫手：這則訊息裡的連結無法辨識內容，不提供放在群組，已先刪除；需要的話請私下詢問管理員。（AI代理）";

// ── 23:02：一般投資訊息、一般分享不列入詐騙評分 ──────────────────
// 主題是投資／行情／新聞／一般分享，而且「沒有」導流（拉人進群、保證獲利、帶單、招募……）。
// 23:07 起：加好友（賴、LINE ID、加好友連結／QR、私聊）與入金（教入金、談入金）不算導流，也不列入詐騙評分。
const SHARE_TOPIC = /入金|出金|儲值|股|ETF|大盤|台股|美股|指數|殖利率|財報|營收|升息|降息|匯率|通膨|行情|K線|均線|比特幣|BTC|ETH|以太|幣價|黃金|油價|基金|債券|新聞|報導|分享|文章|影片|推薦一?下|看到|心得|整理/i;
const LURE = /群|社群|社團|匯款|轉帳|保證|穩賺|穩定(獲利|收益)|翻倍|帶單|老師|投顧|跟單|報牌|明牌|飆股|內線|邀請碼|錢包地址|借|貸|兼職|日領|月入|名額|免費(領|送|加入)|點擊|點我|諮詢/i;
/** benignOnly：訊息裡的連結都是放行網站（主流影音／新聞／知識），或沒有連結。 */
export function plainInfoShare(text, { ruleNames = [], benignOnly = true } = {}) {
  const t = String(text ?? "").normalize("NFKC");
  if (!benignOnly) return false;
  // 23:07：談入金會中「投資帶單」那條（入金字眼）；文字沒有真的帶單／保證獲利（LURE）就不算。
  const deposit = /入金|出金|儲值/.test(t);
  if (ruleNames.some((n) => !(deposit && n === "投資帶單"))) return false;
  if (!SHARE_TOPIC.test(t)) return false;
  return !LURE.test(t.replace(/https?:\/\/\S+/gi, " "));
}

// ── 23:07：加好友（個人）不列入詐騙；只回一則溫和備註 ───────────────
// 「加好友」只指個人好友：賴：／LINE ID／加我好友／ti/p 加好友連結／lin.ee／私聊。LINE 群組／社群邀請不算（照 22:59 換群規則）。
export const FRIEND_ADD = /加\s*(?:我\s*)?(?:的\s*)?(?:賴|line|好友|LINE)|賴\s*[:：]|line\s*(?:id)?\s*[:：]|\bID\s*[:：]|line\.me\/(?:R\/)?ti\/p\/|lin\.ee\/|私(?:訊|聊|我)|密我/i;
export const FRIEND_NOTE = "網路交友需謹慎，要防止被詐騙，而且交友是個人行為，與群組無關。（AI代理）";
/** 是「只有加好友」的訊息（沒有群組邀請、沒有換群字眼）。qrContent：截圖 QR 內容。 */
export function friendAddOnly(text = "", { qrContent } = {}) {
  const raw = `${text ?? ""} ${qrContent ?? ""}`;
  if (GROUP_INVITE.test(raw) || MOVE_GROUP.test(norm(raw))) return false;
  if (qrContent) return /line\.me\/(?:R\/)?ti\/p\/|lin\.ee\//i.test(qrContent);
  const t = String(text).normalize("NFKC");
  // 夾了保證獲利、帶單、招募這類導流 → 不算單純交友，照一般流程（只通知，不踢）。
  return FRIEND_ADD.test(t) && !LURE.test(t.replace(/https?:\/\/\S+/gi, " "));
}
/** 備註要不要發：只學習的群不發；只警告群可以發；同人同群 cooldownMs 內只發一次。 */
export function makeFriendNoteGate({ cooldownMs = 6 * 3600_000, now = () => Date.now() } = {}) {
  const last = new Map();
  return ({ chatId, senderId, learnOnly = new Set() }) => {
    if (learnOnly.has?.(chatId)) return false;
    const key = `${chatId} ${senderId}`;
    const t = now();
    if (t - (last.get(key) ?? -Infinity) < cooldownMs) return false;
    last.set(key, t);
    if (last.size > 5000) last.delete(last.keys().next().value);
    return true;
  };
}
