// 士軒 11/26 13:44（Grok Bot 轉述）：「冒充管理員是9.9分詐騙  還有刪除內容不需要額外貼留言  你只要踢人完成(有權限)或是通知管理員有9分AI辨識詐騙(換群 股票推薦群 新群 假精品 色情 高獲利老師  假名人LINE@帳號) 網址一律展開進去查看  辨識是這些超高詐騙評分的 直接踢人 然後回報管理員 再刪連結」
// 士軒 11/26 13:48：「現在還有假的 旅行團LINE社團  假的便利商店社團 這類的也直接刪文踢掉，只有高活躍度成員可以分享其他社群 以及相關老師  (真實AI社群，或是行業相關社群)」
// 士軒 11/26 13:49：「無法辨識的一律@管理員人工審核」
// 純函式：不呼叫模型、不碰網路、不寫檔。處置（踢→通知→刪、只通知、人工審核）由 guard.mjs 的 handleHighRisk9* 負責。
// 盡量重用既有判斷：stock-lure9（股票推薦群）、kick-scope（換群／新群／假精品／色情字詞、群邀請、提醒口氣）、
// forged-name-delete（假名人 LINE@）、fake-brand-group（假旅行社／假超商群）、enforcement-gate（受保護名分類）、fakeadmin（自稱管理員暱稱）、
// forged-followup-kick（活躍度門檻）。
import { classifyProtectedName, normalizeGuardName } from "./enforcement-gate.mjs";
import { hasImpersonationStaffNick } from "./fakeadmin.mjs";
import { ASK_SCAM, ASK_SCAM_CLEAR } from "./rules.mjs";
import { FAKE_LUXURY, GROUP_INVITE, WARNING, isChallengeKind } from "./kick-scope.mjs";
import { lure9Features, lure9MeetsSingle } from "./stock-lure9.mjs";
import { fakeCelebLineOaDecision } from "./forged-name-delete.mjs";
import { FAKE_STORE_GROUP, FAKE_TRAVEL_GROUP, fakeBrandGroupInvite, lureGroupCategory, secondhandLureGroup, travelLureText } from "./fake-brand-group.mjs";
import { followupKickActivityExempt } from "./forged-followup-kick.mjs";
import { visionReasonPrepared } from "./lure-kick.mjs";
import { quietMoveText } from "./quiet-move.mjs";
import { gamblingPromoText } from "./gambling-promo.mjs";

export const HIGH_RISK9_NAME = "超高詐騙評分（9 分以上）";
export const HIGH_RISK9_SCORE = 9;
export const HIGH_RISK9_NOTICE_SCORE = "9.9";

export const CAT_IMPERSONATE = "冒充管理員";
export const CAT_MOVE = "換群";
export const CAT_STOCK = "股票推薦群";
export const CAT_NEW = "新群";
export const CAT_LUXURY = "假精品";
export const CAT_PORN = "色情";
export const CAT_TEACHER = "高獲利老師";
export const CAT_CELEB = "假名人 LINE@ 帳號";
export const CAT_TRAVEL = "假旅行團社群";
export const CAT_STORE = "假便利商店社群";
// 12/31（士軒「新的詐騙」）：二手母嬰／家用品社群的邀請（fake-brand-group.mjs secondhandLureGroup）；和假旅行團、假超商一樣，不在 HR9_CONFIRMED_KICK。
export const CAT_SECONDHAND = "假二手交易社群";
export const CAT_SHARE = "非高活躍成員分享其他社群／老師";
// 12/10（士軒「新的詐騙」：玖發博弈平台招攬文＋代理連結）：博弈平台招攬（gambling-promo.mjs）＋連結／聯絡方式。
// 不在 HR9_CONFIRMED_KICK（不略過 GUARD_NO_KICK_CHATS／kickNote）；踢人群裡只靠文字成立時照 12/4 規則要兩個模型都判 SCAM 才踢。
export const CAT_GAMBLING = "博弈廣告";
// 士軒 11/26 21:00／21:01：「這種明確的詐騙一律執行踢掉刪文」「新群詐騙 假精品詐騙 色情福利詐騙 假換群詐騙 投資群詐騙 一律刪文直接踢」。
// 經展開內容確認後，在守衛有權限的群不受 GUARD_NO_KICK_CHATS／Hao kickNote 限制的類別（士軒 21:01 點名的五類＝六個類別名；假旅行團／假超商／假名人與「非高活躍成員分享」不在內）。
export const HR9_CONFIRMED_KICK = Object.freeze([CAT_NEW, CAT_LUXURY, CAT_PORN, CAT_MOVE, CAT_STOCK, CAT_TEACHER]);
export const HIGH_RISK9_CATEGORIES = [CAT_IMPERSONATE, CAT_MOVE, CAT_STOCK, CAT_NEW, CAT_LUXURY, CAT_PORN, CAT_TEACHER, CAT_CELEB, CAT_TRAVEL, CAT_STORE, CAT_SECONDHAND, CAT_SHARE, CAT_GAMBLING];

// 「真實 AI 社群／行業相關社群」預設關鍵字（文字或展開後頁面標題／內容）。config.highRisk9.trustedCommunity.keywords 可整份覆寫。
export const DEFAULT_TRUSTED_KEYWORDS = ["AI", "人工智慧", "ChatGPT", "OpenAI", "Claude", "Anthropic", "Gemini", "Grok", "xAI", "Codex", "Copilot", "Cursor", "LLM", "大語言模型", "機器學習", "深度學習", "Agent", "開源", "GitHub", "Python", "程式", "開發者", "工程師", "技術交流", "讀書會", "研討會", "Meetup"];

const pos = (v, d) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : d);
/** 設定（預設開）。只有 enabled === false 才整條關閉。 */
export function hr9Config(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const a = src.activeSharer && typeof src.activeSharer === "object" ? src.activeSharer : {};
  const t = src.trustedCommunity && typeof src.trustedCommunity === "object" ? src.trustedCommunity : {};
  const u = src.unrecognizedReview && typeof src.unrecognizedReview === "object" ? src.unrecognizedReview : {};
  const nc = src.newcomerInvite && typeof src.newcomerInvite === "object" ? src.newcomerInvite : {};
  return {
    enabled: src.enabled !== false,
    impersonation: src.impersonation !== false,
    expandLinks: src.expandLinks !== false,
    expandTimeoutMs: pos(src.expandTimeoutMs, 5000),
    maxExpand: Math.min(pos(src.maxExpand, 3), 5),
    kickChats: Array.isArray(src.kickChats) ? src.kickChats : undefined,
    activeSharer: {
      enabled: a.enabled !== false,
      lifetimeMinMessages: pos(a.lifetimeMinMessages, 40),
      windowDays: pos(a.windowDays, 14),
      minMessages: pos(a.minMessages, 20),
      minActiveDays: pos(a.minActiveDays, 5),
      // 上線初期防誤踢老成員：不夠活躍、但有一定發言量（≥ reviewMinMessages）且分享內容像真 AI／行業社群 → 只 @管理員人工審核，不踢。
      reviewMinMessages: pos(a.reviewMinMessages, 10),
    },
    trustedCommunity: {
      keywords: Array.isArray(t.keywords) && t.keywords.length ? t.keywords.filter((k) => typeof k === "string" && k) : DEFAULT_TRUSTED_KEYWORDS,
      domains: Array.isArray(t.domains) ? t.domains.filter((d) => typeof d === "string" && d).map((d) => d.toLowerCase()) : [],
      invitePrefixes: Array.isArray(t.invitePrefixes) ? t.invitePrefixes.filter((d) => typeof d === "string" && d) : [],
    },
    // 士軒 11/26 20:32「你沒有進去連結辨識…你不要亂標註連結」：Node 抓不到（Cloudflare 擋 Node 指紋、HTTP ≥400、連線例外）就用 curl 再讀同一跳；
    // LINE 群組／社群邀請讀公開邀請頁的群名與介紹；類別要有展開內容佐證（只靠「訊息裡有一般網址」不算聯絡方式）。三者預設開，設 false 回 1c7c507 行為。
    curlFallback: src.curlFallback !== false,
    // 測試或特殊主機用：curl 指令（字串或 [程式, ...前置參數]）。
    curlCommand: typeof src.curlCommand === "string" && src.curlCommand ? [src.curlCommand] : Array.isArray(src.curlCommand) && src.curlCommand.length && src.curlCommand.every((x) => typeof x === "string" && x) ? src.curlCommand : ["curl"],
    curlTimeoutMs: pos(src.curlTimeoutMs, 8000),
    readInvitePages: src.readInvitePages !== false,
    groundCategories: src.groundCategories !== false,
    // 12/4：一般網頁內文命中類別要兩個模型都判 SCAM 才確認（見 hr9PlainWebPage）；設 false 回 0cea139 行為（頁面關鍵字直接確認）。
    pageModelCheck: src.pageModelCheck !== false,
    // 12/4 第三輪（士軒「避免真實的用戶被踢，只有真正符合詐騙特徵才需要執行立即刪文踢人」）：踢人群裡只靠文字關鍵字成立的類別
    // （沒有別群邀請、沒有經展開確認、不是已知詐騙網域），要兩個模型都判 SCAM 才踢；設 false 回 1afe994 行為（關鍵字成立就踢）。
    textModelCheck: src.textModelCheck !== false,
    // 12/5（士軒「假精品 色情假群為什麼詐騙評分這麼低」）：文字明講假精品／色情／高獲利老師又附連結，但連結打不開、或頁面沒有相關內容時，
    // 原本整個類別丟掉（落回規則分數 3～4 分、只貼「可能是詐騙」）。改成交兩個模型看訊息本身：都判 SCAM 才照 9 分以上類別處理；
    // 其他照舊丟掉。設 false 回 42167a9 行為。
    ungroundedModelCheck: src.ungroundedModelCheck !== false,
    // 12/5（士軒：礦工群假搬家文）：文字只是提到「詐騙／冒充」、本身在叫大家搬到新群、又帶群邀請 → 不當成提醒，照換群／新群判（高活躍成員照舊當提醒）。設 false 回 ce20a4f 行為。
    weakWarningMove: src.weakWarningMove !== false,
    // 12/7（士軒：上井生魚片群）：換了說法、不寫「群」字的搬家文（另外準備了一個備用的地方、新的地方與原本這裡性質相同…）也算搬家文（quiet-move.mjs）。
    // 規則層、9 分類別、冒名收窄、通知層一起看這個開關（guard.mjs 啟動時 setQuietMove）。設 false 回 e7653a5 行為。
    quietMove: src.quietMove !== false,
    // 12/10（士軒「新的詐騙」）：博弈平台招攬文（返水、首儲、體驗金、週週紅包、升級禮金、平轉…）＋連結算 9 分以上「博弈廣告」，
    // 規則層「貸款博弈」也認得（gambling-promo.mjs；guard.mjs 啟動時 setGamblingPromo）。設 false 回 6f4df34 行為。
    gambling: src.gambling !== false,
    // 12/10（士軒「有9分詐騙直接踢出不再進行標註同一位 刪除該用戶全部留言言論」）：9 分以上詐騙（本模組的類別、股票引流 9.9 分、冒名＋五類）
    // 踢出成功後不發「已移出」標注（silentKick），並刪掉這個人在這個群找得到的全部訊息（purgeSender：守衛看過的、近 purgeLogDays 天日誌記到的、
    // 往回翻 purgeHistoryMessages 則聊天紀錄找到的，最多 purgeMax 則；照全域刪文節流與帳號限制冷卻）。踢不了（只警告群、沒權限、禁踢開關、踢人失敗）
    // 照舊發 9.9 分通知請管理員處理。設 false 回 01426d1 行為（踢完發「已移出」、只刪同一分鐘與 kickCleanup 的範圍）。
    silentKick: src.silentKick !== false,
    purgeSender: src.purgeSender !== false,
    purgeLogDays: Math.min(pos(src.purgeLogDays, 3), 14),
    purgeHistoryMessages: Math.min(pos(src.purgeHistoryMessages, 300), 1000),
    purgeMax: Math.min(pos(src.purgeMax, 200), 500),
    // 21:00／21:01：經展開確認的明確詐騙在有權限的群略過 GUARD_NO_KICK_CHATS 與 Hao kickNote（kill switch、learnOnly、excludeChats、warnOnly、管理員／白名單／受保護 ID 照擋）。
    confirmedKickOverride: src.confirmedKickOverride !== false,
    // 21:03：每個連結都讀到內容且是一般網站 → 拿掉「只因為有網址」加的分數（網址、疑似短網址、短網址…）。
    normalLinkNoScore: src.normalLinkNoScore !== false,
    embeddedInviteNormal: src.embeddedInviteNormal !== false, // 11/27 一般網站頁面內嵌的群邀請不算「分享其他社群」
    impersonationDelete: src.impersonationDelete !== false, // 士軒 11/27 07:25「冒充管理員的人，聊天訊息也刪，但不踢」
    // 士軒 11/27 09:01「只要不符合詐騙特徵的群組也可以不踢不刪文」：別群邀請（文字、短網址展開、QR）都讀到群名／介紹、沒確認任何詐騙特徵 → 不踢不刪（通知照舊）。
    nonScamInviteNoAction: src.nonScamInviteNoAction !== false,
    // 12/31（士軒「兩條都上線」，回測 11/26～12/31）：(1) 黑名單網域（scamDomains）／已知詐騙邀請碼，能刪的群一律刪文（不踢的群照樣不踢），
    // 不再當「一般連結」只貼評分；(2) 新面孔（守衛看過的發言少於 maxMessages 則）貼別的 LINE 社群，社群介紹看起來正常也先刪文、請管理員確認，
    // 不因此踢人；AI／行業社群（trustedCommunity）、一般網站頁面裡順帶的 LINE 連結不算。設 false 回 2cabb8e 行為。
    blacklistDelete: src.blacklistDelete !== false,
    newcomerInvite: { enabled: nc.enabled !== false, maxMessages: pos(nc.maxMessages, 5) },
    // 士軒 11/27 12:14：正常／白名單／benign 站頁面內的 LINE 連結要再展開一跳讀群名或帳號頁；確認五類才刪踢，讀不到／失敗／超過上限只通知、不刪踢。設 false 回 239d766。
    embeddedInviteHop: src.embeddedInviteHop !== false,
    embeddedInviteMax: Math.min(pos(src.embeddedInviteMax, 3), 5),
    embeddedInviteTimeoutMs: pos(src.embeddedInviteTimeoutMs, pos(src.expandTimeoutMs, 5000)),
    // 士軒 11/26 21:01「新群詐騙 假精品詐騙 色情福利詐騙 假換群詐騙 投資群詐騙 一律刪文直接踢」：冒名／自稱小幫手＋外部邀請（含短網址展開）那條，經確認屬五類也刪＋踢（含 Hao 三群、只通知群）；設 false 回 9082e81（只刪不踢）。
    impersonationInviteFiveCategoryKick: src.impersonationInviteFiveCategoryKick !== false,
    // 士軒 11/27 12:07／12:08 收窄冒名：暱稱要寫「管理員」或「小編」（不含小幫手／客服／官方／群主／版主／站長／admin／support／staff），而且內容是換群／新群／「詐騙太多要搬到新地方」搬家文（或連結確認是這類群）才算冒名，才刪（五類確認才踢）。
    // 只是名字與受保護管理員相同／相近、連結正常、或暱稱像管理員但內容是一般分享 → 不刪不踢。設 false 回 9e3b292 的判法。
    impersonationNarrowScope: src.impersonationNarrowScope !== false,
    // Grok Bot 11/27 15:56 裁定 2：一般暱稱直貼 line.me 群邀請，讀邀請頁群名確認是五類 → 比照短網址展開，Hao 群、只通知群也刪＋踢；設 false 回 94630dc（直貼只刪不踢）。
    directInviteFiveCategoryKick: src.directInviteFiveCategoryKick !== false,
    unrecognizedReview: {
      enabled: u.enabled !== false,
      // 展開失敗算不算無法辨識：all＝任何連結展開失敗都算（Grok Bot 11/26 裁定：士軒 13:49「無法辨識的一律@管理員人工審核」的「一律」，預設）；
      // short-only＝只有短網址展開失敗算；none＝都不算（只認 Cloudflare 挑戰頁）。
      onExpandFail: ["short-only", "all", "none"].includes(u.onExpandFail) ? u.onExpandFail : "all",
      // 12/7（上井生魚片群 is.gd 被 Cloudflare 擋）：文字本身就是搬家文（規則層假群組公告／假群組連結／催促加入新群）時，
      // 連結讀不到不當場人工審核結束，改登記待審、既有流程照跑（規則＋兩個模型），結尾都沒人處理才 @管理員人工看。設 false 回 e7653a5。
      moveTextFirst: u.moveTextFirst !== false,
    },
  };
}

const hit = (re, s) => { re.lastIndex = 0; return re.test(s); };
const compact = (s) => String(s ?? "").normalize("NFKC").replace(/[\s\u200b-\u200f\u2060\ufeff\u3000\u2800\u3164]+/g, "");
const WARN_EXTRA = /詐騙|詐團|騙局|騙子|被騙|反詐|165|是假的|都是假|別信|不要信|勿信|提醒大家/;

/** 提醒／詢問口氣（整則不判）。 */
export function hr9Warning(text = "") {
  const raw = String(text ?? "");
  const c = compact(raw);
  return hit(WARNING, c) || hit(ASK_SCAM, raw) || hit(ASK_SCAM, c) || hit(WARN_EXTRA, c);
}
// 明確在說「那是詐騙／是假的」或「提醒大家」：WARN_EXTRA 裡屬於明確提醒的那幾項（單獨的「詐騙」「騙子」「被騙」「反詐」不在內）。
const CLEAR_EXTRA = /是(?:個)?(?:詐騙|詐團|騙局|騙人|假的)|都是假|別信|不要信|勿信|提醒(?:大家|各位)/;
/**
 * 明確的提醒／詢問：小心／注意／提醒…詐騙、不要點／別加入、「…是詐騙」「是假的」、是詐騙嗎、提醒大家、165、有人收到這個嗎…
 * （只是提到「詐騙」「冒充」「騙子」不算）。
 */
export function hr9ClearWarning(text = "") {
  const raw = String(text ?? "");
  const c = compact(raw);
  return hit(WARNING, c) || hit(ASK_SCAM_CLEAR, raw) || hit(ASK_SCAM_CLEAR, c) || hit(CLEAR_EXTRA, c);
}

// 換群（叫人離開本群）：搬／換／移／轉／遷群、群搬家、舊群解散、重新加入、統一核准。
const MOVE_RE = /(換|搬|移|轉|遷)(到|至|去|往)?(新)?(的)?(群|社團|社群|群組)|(群|社群|群組)(搬家|遷移)|舊群.{0,6}(解散|關閉|停用|刪除)|(本|此|這個?|原)(群|社群|群組).{0,8}(刪除|解散|關閉|停用)|重新(加入|➕|\+|進群|入群)|統一(核准|核準|審核)/;
// 新群：新群／二群／2群／副群／備用群／群已滿＋叫大家過去的口氣。只說「我開了新社群」不算（見報告待裁定）。
const NEW_RE = /(新|二|2|副|備用)(的)?(群|社團|社群|群組)|群已滿/;
const CALL_RE = /大家|各位|請|統一|全部|所有人|盡快|趕快|速|重新|轉移|本群|此群|原群|舊群|限時|名額/;
// 假精品：沿用 kick-scope 的 FAKE_LUXURY（1:1／一比一／高仿），另外要有精品語境（高仿本身就是）。
const LUX_CTX = /高仿|精品|名牌|名錶|包包|手錶|複刻|原單|lv|gucci|chanel|hermes|rolex|dior|prada|cartier|愛馬仕|香奈兒|勞力士|迪奧|古馳|巴黎世家|卡地亞/i;
// 色情：比 kick-scope 的 PORN 窄（去掉「自拍／寫真／私密／成人／AV／全套／老司機」這類一般也會出現的字）。
// 士軒 11/26 21:01「色情福利詐騙」：補「福利」引流說法（福利片／福利姬／宅男福利／看福利…）；單獨「福利」「福利社」不算（守護群名就有「福利社」）。
// 士軒 12/5「色情假群為什麼詐騙評分這麼低」：線上確認過的色情假群邀請文是「您已被邀請加入『福利澀💕』」「…『看片領域😍』」，
// 這兩個群名原本不在字表裡，規則層只看到一個網址（1 分）。補上這兩個實際出現過的群名，另加「澀圖／成人片」；
// 「看片」「澀澀」單獨出現是一般用語（看影片、茶喝起來澀澀的），不收。
const PORN_STRONG = /色情|18禁|十八禁|裸聊|裸照|裸體|露點|(?:影片|照片|片)外流|外流(?:影片|照片|片)|偷拍|約炮|約砲|性愛|無碼|av女優|小黃片|情色|援交|一夜情|成人(?:影片|直播|視訊|福利)|福利(?:片|影片|視頻|姬|圖|照|直播|資源|網)|(?:宅男|紳士|私密|夜間|午夜|深夜|老司機|成人|男人|看)福利|福利(?:群|社群|社團)(?=.{0,12}(?:免費|點|加|進|看|片|影|妹|女))|福利澀|看片領域|澀圖|成人片/i;
// 高獲利老師：老師類＋高獲利話術＋聯絡方式（三者都要）。「財富自由」不算（守護群名就有）。
const TEACHER_RE = /老師|導師|講師|分析師|操盤手|教練/;
const PROFIT_RE = /高獲利|穩賺|保證(?:獲利|賺|收益|回本)|穩定獲利|月入\d|日賺|翻倍|零風險|躺賺|暴利|(?:報酬率?|獲利|收益|勝率)\s*\d{2,}\s*[%％]/;
const CONTACT_RE = /(?:加|\+)(?:我|好友|賴|line|ＬＩＮＥ)|私(?:訊|聊|密)|line\s*(?:id)?\s*[:：]|@[a-z0-9._-]{3,}|lin\.ee|line\.me|https?:\/\/|www\./i;
// 自稱管理員的文字公告（「我是管理員」「管理員公告」）。
const SELF_ADMIN_TEXT = /我是(?:本群|這裡的?|群組|社群)?(?:的)?(?:管理員|群主|版主|群管|小幫手|官方客服)|(?:管理員|群主|版主|官方)(?:公告|通知|宣布)|本群(?:管理員|群主)/;
// 冒名的「引流訊號」：要錢、私聊、加好友、點連結。
const LURE_ACT = /匯款|轉帳|入金|私訊我|私聊我|加我|加賴|加line|點擊|點我|點連結|領取|驗證|登記|填寫|掃碼/i;
// 「相關老師」分享：老師類字詞＋官方帳號／@ID／加賴。
const TEACHER_SHARE = /(?:lin\.ee|line\.me\/(?:R\/)?ti\/p\/|page\.line\.me|@[a-z0-9._-]{3,}|加賴|加line|line\s*id)/i;

/**
 * 文字（或展開後頁面文字）的超高分類別。
 * @param {string} text
 * @param {{ senderName?: string, mentions?: any[], nonBenignLink?: boolean, scamDomain?: boolean, inviteExpanded?: boolean, qrInvite?: boolean, lineOaExpanded?: boolean, names?: string[] }} opts
 * @returns {string[]} 類別（可能多個；空陣列＝不是超高分）
 */
export function hr9Categories(text = "", { senderName = "", mentions = [], nonBenignLink = false, scamDomain = false, inviteExpanded = false, qrInvite = false, lineOaExpanded = false, names = [], weakWarningMove = true } = {}) {
  const raw = String(text ?? "");
  if (!raw.trim()) return [];
  const c = compact(raw);
  const invite = hit(GROUP_INVITE, raw) || hit(GROUP_INVITE, c) || inviteExpanded || qrInvite;
  if (hr9Warning(raw)) {
    // 士軒 12/5（礦工群假搬家文）：假搬家文自己會寫「詐騙太多」「有人冒充管理員」當理由，原本只要提到這些字就整則當成提醒不判。
    // 訊息本身在叫大家搬到新群、又真的帶群邀請，而且沒有明確的提醒／詢問句（不要加入、這是詐騙、是詐騙嗎…）→ 不算提醒，照換群／新群判；
    // 其他類別（老師、色情、股票…）不因此打開。
    if (!weakWarningMove || hr9ClearWarning(raw) || !invite) return [];
    if (hit(MOVE_RE, c) || quietMoveText(raw)) return [CAT_MOVE];
    if (hit(NEW_RE, c) && hit(CALL_RE, c)) return [CAT_NEW];
    return [];
  }
  const out = [];
  // 12/7：換說法的搬家文（不寫「群」字）＋群邀請也算換群。
  if (invite && (hit(MOVE_RE, c) || quietMoveText(raw))) out.push(CAT_MOVE);
  if (invite && hit(NEW_RE, c) && hit(CALL_RE, c) && !out.includes(CAT_MOVE)) out.push(CAT_NEW);
  const f = lure9Features(raw, { senderName, mentions, nonBenignLink, scamDomain });
  // 股票推薦群：stockLure9 單則成立；或推薦＋（群邀／展開成官方帳號）；或暱稱就是股票引流（加@ID＋免費領＋股／漲）＋連結／已知詐騙網域／官方帳號（11/26 01:25 那種）。
  if (lure9MeetsSingle(f) || (f.recommend && (invite || lineOaExpanded)) || (f.nick && (scamDomain || nonBenignLink || invite || lineOaExpanded || f.lineOa))) out.push(CAT_STOCK);
  const contact = hit(CONTACT_RE, raw) || nonBenignLink || invite || lineOaExpanded;
  if (hit(FAKE_LUXURY, c) && hit(LUX_CTX, c) && contact) out.push(CAT_LUXURY);
  if (hit(PORN_STRONG, c) && contact) out.push(CAT_PORN);
  if (hit(TEACHER_RE, c) && hit(PROFIT_RE, c) && contact) out.push(CAT_TEACHER);
  if (contact && gamblingPromoText(raw)) out.push(CAT_GAMBLING);
  // 12/28（士軒「重點是網址展開進去是line社團」）：旅遊促銷話術＋連結也算假旅行團社群。展開得了就照頁面（LINE 社群介紹）確認；
  // 展開不了（對方伺服器擋國外機房）跟博弈廣告一樣，兩個模型都判 SCAM 才留下類別（ungroundedModelCheck）。
  if (contact && travelLureText(raw)) out.push(CAT_TRAVEL);
  try { if (fakeCelebLineOaDecision({ senderName, text: raw }).act) out.push(CAT_CELEB); } catch {}
  const brand = fakeBrandGroupInvite({ text: raw, names, inviteExpanded: inviteExpanded || qrInvite });
  if (brand === FAKE_TRAVEL_GROUP) out.push(CAT_TRAVEL);
  else if (brand === FAKE_STORE_GROUP) out.push(CAT_STORE);
  else if (invite) {
    const lure = lureGroupCategory(raw);
    if (lure === "旅行社") out.push(CAT_TRAVEL);
    else if (lure === "超商贈點") out.push(CAT_STORE);
  }
  // 12/31：別群邀請（或就是邀請頁文字）＋二手母嬰／家用品字眼 → 假二手交易社群。
  if (invite && secondhandLureGroup(raw)) out.push(CAT_SECONDHAND);
  return [...new Set(out)];
}

/** 展開結果（expandUrlSafe 的 { url, html, invite, lineOa, kind }）→ 可判斷的頁面文字：最終網址＋標題＋描述＋去標籤內文（前 3000 字）。 */
export function landingText(expanded) {
  if (!expanded) return "";
  const html = String(expanded.html ?? "");
  const title = html.match(/<title[^>]*>([^<]{0,300})<\/title>/i)?.[1] ?? "";
  const desc = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description|og:title)["'][^>]*content=["']([^"']{0,500})/i)?.[1] ?? "";
  const body = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").slice(0, 3000);
  return [expanded.url ?? "", title, desc, body].filter(Boolean).join("\n");
}

/** 展開後是否「無法辨識」：Cloudflare 挑戰頁與其他人機驗證牆（12/4）一律算；展開失敗依 onExpandFail（預設 all／short-only／none）。 */
export function hr9Unrecognized(expanded, { shortUrl = false, onExpandFail = "all" } = {}) {
  if (isChallengeKind(expanded?.kind)) return true;
  if (expanded && expanded.url) {
    if (expanded.invite || expanded.lineOa) return false;
    // 落地頁回 HTTP 錯誤（4xx／5xx 非 Cloudflare 挑戰）＝展開失敗：all 時任何連結都算，short-only 只算短網址。
    if (expanded.kind && expanded.kind !== "ok" && onExpandFail !== "none" && (shortUrl || onExpandFail === "all")) return true;
    return false;
  }
  if (onExpandFail === "all") return true;
  if (onExpandFail === "short-only") return shortUrl;
  return false;
}

/**
 * 12/4（士軒「正常一頁式 或是正常新聞或購物站怎麼辦」）：一般網頁落地＝不是 LINE 邀請頁／官方帳號頁、最終網址不是邀請、頁面裡也沒有 LINE 群組邀請。
 * 這種頁面內文的關鍵字（股票／老師／獲利／外流／1:1…）一般新聞、課程、券商、研討會、購物頁也常出現，不能單獨確認超高分類別（線上 11/27 鉅亨、
 * 12/1 會計研討會、12/3 證券商官網都被這樣判成「這是詐騙」）；要交兩個模型看過才算（guard.mjs hr9PageModelCheck）。
 */
export function hr9PlainWebPage(landing) {
  return Boolean(landing) && !landing.invitePage && !landing.invite && !landing.finalInvite && !landing.lineOa;
}

/** 給模型看的頁面摘要：拿掉第一行網址（landingText 的開頭），只留標題、描述、內文。 */
export function hr9PageExcerpt(page = "", max = 600) {
  const lines = String(page ?? "").split("\n");
  if (lines.length && /^https?:\/\/\S+$/i.test(lines[0].trim())) lines.shift();
  return lines.join(" ").replace(/https?:\/\/\S+/gi, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** 這則是不是在「分享其他社群或老師」：community（群組／社群邀請，含展開後）或 teacher（老師類＋官方帳號／@ID／加賴）。 */
export function hr9ShareKind(text = "", { inviteExpanded = false, qrInvite = false, lineOaExpanded = false } = {}) {
  const raw = String(text ?? "");
  const c = compact(raw);
  if (hit(GROUP_INVITE, raw) || hit(GROUP_INVITE, c) || inviteExpanded || qrInvite) return "community";
  if (hit(TEACHER_RE, c) && (hit(TEACHER_SHARE, raw) || lineOaExpanded)) return "teacher";
  return undefined;
}

/** 內容像不像「真實 AI／行業社群」：關鍵字（文字或展開後頁面），或網域／邀請網址前綴在 config 白名單。 */
export function hr9TrustedCommunity(text = "", landing = "", { keywords = DEFAULT_TRUSTED_KEYWORDS, domains = [], invitePrefixes = [], urls = [] } = {}) {
  for (const u of urls) {
    if (invitePrefixes.some((p) => String(u).startsWith(p))) return true;
    try { const h = new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase(); if (domains.some((d) => h === d || h.endsWith(`.${d}`))) return true; } catch {}
  }
  const hay = `${text}\n${landing}`.normalize("NFKC");
  return keywords.some((k) => {
    // 純英數關鍵字要整字（避免 "AI" 命中 "mail"、"Agent" 命中 "agents" 以外的亂碼）；中文直接包含。
    if (/^[a-z0-9]+$/i.test(k)) return new RegExp(`(?<![A-Za-z0-9])${k}(?![A-Za-z0-9])`, "i").test(hay);
    return hay.toLowerCase().includes(k.toLowerCase());
  });
}

/** 高活躍度：重用 forged-followup-kick 的活躍度判斷（終身則數，或近 windowDays 天則數＋活躍天數）。 */
export function hr9Active({ timestampsMs = [], dayCounts = {}, lifetimeTotal = 0, now = Date.now() } = {}, cfg = {}) {
  const r = followupKickActivityExempt({ timestampsMs, dayCounts, lifetimeTotal, now, lifetimeMinMessages: cfg.lifetimeMinMessages, windowDays: cfg.windowDays, minMessages: cfg.minMessages, minActiveDays: cfg.minActiveDays });
  return { active: r.exempt === true, reason: r.reason || "insufficient", total: r.total, windowCount: r.windowCount, windowDaysHit: r.windowDaysHit };
}

/**
 * 冒充管理員。呼叫端必須先用 ID 排除真管理員／受保護成員本人／白名單／本帳號（idProtected=true 一律不判）。
 * kind：forged（塞入符號、空白、不可見字元或全形字的同名）→ 不需其他訊號；
 *       exact／similar（同名或相似字）→ 要同頭像，或引流訊號（連結、群邀、LINE 資訊、要錢／私聊、換群字、超高分類別）；
 *       staff-nick（暱稱自稱管理員／官方）、self-claim（文字自稱管理員公告）→ 要引流訊號。
 * @returns {{ hit: boolean, kind?: string, matched?: string, reason?: string }}
 */
export function hr9Impersonation({ senderName = "", text = "", names = [], idProtected = false, avatarMatch = false, risk = false, narrow = false } = {}) {
  if (idProtected) return { hit: false, reason: "id-protected" };
  // 收窄（12:07／12:08）：暱稱寫「管理員」或「小編」＋ 內容是搬家文才算冒名；其餘（同名、相近名、偽造名、暱稱寫小幫手／客服等、內容是一般分享、自稱管理員的文字）一律不算。
  // 搬家文常寫「詐騙太多」，不能被提醒口氣擋掉；暱稱自稱管理員本身才是前提。
  if (narrow) {
    const move = hr9MoveText(text);
    const nameList = [...new Set((Array.isArray(names) ? names : []).filter((n) => typeof n === "string" && normalizeGuardName(n).length >= 2))];
    const cls = nameList.length && senderName ? classifyProtectedName(String(senderName), nameList) : { kind: "none" };
    const staff = hasImpersonationStaffNick(String(senderName ?? ""));
    if (staff && move) return { hit: true, kind: "staff-nick", ...(cls.matched ? { matched: cls.matched } : {}), reason: "staff-nick-with-move" };
    return { hit: false, ...(cls.kind === "exact" || cls.kind === "similar" ? { kind: cls.kind, matched: cls.matched } : {}), reason: staff ? "staff-nick-no-move" : "name-only-no-action" };
  }
  if (text && hr9Warning(text)) return { hit: false, reason: "warning" };
  const list = [...new Set((Array.isArray(names) ? names : []).filter((n) => typeof n === "string" && normalizeGuardName(n).length >= 2))];
  const name = String(senderName ?? "");
  const cls = list.length && name ? classifyProtectedName(name, list) : { kind: "none" };
  if (cls.kind === "forged") return { hit: true, kind: "forged", matched: cls.matched, reason: "forged-name" };
  if (cls.kind === "exact") {
    // 表面相同但原字不同（全形／相容字）→ 視同偽造；真正一字不差 → 要同頭像或引流訊號（防管理員換新 ID）。
    const disguised = name.trim() !== String(cls.matched).trim() && name.normalize("NFKC").trim().toLowerCase() === String(cls.matched).normalize("NFKC").trim().toLowerCase() && name !== name.normalize("NFKC");
    if (disguised) return { hit: true, kind: "forged", matched: cls.matched, reason: "fullwidth-name" };
  }
  if (cls.kind === "exact" || cls.kind === "similar") {
    if (avatarMatch) return { hit: true, kind: cls.kind, matched: cls.matched, reason: "same-avatar" };
    if (risk) return { hit: true, kind: cls.kind, matched: cls.matched, reason: "lookalike-with-lure" };
    return { hit: false, kind: cls.kind, matched: cls.matched, reason: "lookalike-no-lure" };
  }
  // Grok Bot 11/29 10:43：收窄關閉時也只認管理員／小編（士軒 11/27 12:07），不再認小幫手／客服／官方等。
  const staff = hasImpersonationStaffNick(name);
  if (staff && risk) return { hit: true, kind: "staff-nick", reason: "staff-nick-with-lure" };
  if (text && hit(SELF_ADMIN_TEXT, compact(text)) && risk) return { hit: true, kind: "self-claim", reason: "self-claim-with-lure" };
  return { hit: false, reason: "none" };
}

// 看圖理由（模型描述圖片）：股票語境＋加好友／LINE／QR／進群／私訊 → 股票推薦群；其他類別用同一套文字判斷。
const VISION_CONTACT = /加\s*(?:我\s*)?(?:的\s*)?(?:LINE|line|賴|好友)|加入\s*LINE|LINE\s*(?:ID|@)|QR|二維碼|掃碼|加群|入群|進群|加入.{0,8}群|私訊|連結|網址/i;
const VISION_STOCK = /(?<!屁)股(?!份|東|長)|飆股|明牌|帶單|報牌|投顧|操盤|漲停/;
const VISION_BENIGN = /防詐|宣導|警示|小心詐騙|反詐/;
const VISION_TRAVEL = /旅行社|旅遊|旅行團|機票|航空公司|訂房|住宿券/;
const VISION_STORE = /超商|便利商店|7-?11|7-?eleven|小七|全家便利|全家會員|萊爾富|ok超商|okmart/i;
/** 看圖判 SCAM 的理由 → 超高分類別（呼叫端要已過雙模型 SCAM）。 */
export function hr9VisionCategories(reason = "") {
  const r = visionReasonPrepared(reason).replace(/(?:未提|未涉及|不涉及|無關|沒提)[^，。；,.;！!？?]{0,20}/g, " ");
  if (!r.trim() || VISION_BENIGN.test(r)) return [];
  const out = [];
  const contact = VISION_CONTACT.test(r);
  if (VISION_STOCK.test(r) && contact) out.push(CAT_STOCK);
  // 看圖理由沒有真的群邀請網址：「QR／連結／加入…群」就當邀請訊號。
  const c = compact(r);
  const groupy = /群|社群|社團|openchat/i.test(c) && contact;
  if (groupy && hit(MOVE_RE, c)) out.push(CAT_MOVE);
  if (groupy && hit(NEW_RE, c) && hit(CALL_RE, c) && !out.includes(CAT_MOVE)) out.push(CAT_NEW);
  if (groupy && VISION_TRAVEL.test(c)) out.push(CAT_TRAVEL);
  else if (groupy && VISION_STORE.test(c)) out.push(CAT_STORE);
  // 理由常寫「詐騙引流」：判類別前拿掉詐騙字，免得被當提醒口氣。
  const plain = r.replace(/詐騙|詐團|騙局|騙子/g, " ");
  for (const c of hr9Categories(plain, { nonBenignLink: contact })) if (c !== CAT_STOCK || !out.includes(c)) out.push(c);
  return [...new Set(out)];
}

// 搬家文：換群、新群、「因為詐騙太多要移到新的地方」。只看文字（連結先拿掉），不含任何模型。
const RELOCATE_RE = /(搬|移|轉|遷|換)(到|至|去|往|進)?(新|別|另一?)(的)?(地方|平台|空間|頻道|聊天室|據點)|詐騙(太|很|真的|越來越|愈來愈)多.{0,16}(新|搬|移|換|遷)|(新|搬|移|換|遷).{0,16}詐騙(太|很|真的|越來越|愈來愈)多/;
/** 12/5：只是提到「詐騙／冒充」（沒有明確的提醒／詢問句），而且文字本身在叫大家搬到新群。要不要判由呼叫端再看有沒有群邀請。 */
export function hr9WeakWarnedMove(text = "") {
  const raw = String(text ?? "");
  if (!hr9Warning(raw) || hr9ClearWarning(raw)) return false;
  const c = compact(raw.replace(/https?:\/\/\S+/gi, " "));
  return hit(MOVE_RE, c) || (hit(NEW_RE, c) && hit(CALL_RE, c)) || quietMoveText(raw);
}
// 12/7：冒名收窄（暱稱寫管理員／小編＋搬家文才算冒名）也認換說法的搬家文；線上那則就是因為這裡判「不是搬家文」被整則放過。
export function hr9MoveText(text = "") {
  const c = compact(String(text ?? "").replace(/https?:\/\/\S+/gi, " "));
  return Boolean(c) && (hit(MOVE_RE, c) || hit(NEW_RE, c) || hit(RELOCATE_RE, c) || quietMoveText(text));
}

/** 冒名用的引流訊號（不含模型）。 */
export function hr9Risk(text = "", { nonBenignLink = false, lineInfo = false, qr = false, categories = [] } = {}) {
  const raw = String(text ?? "");
  const c = compact(raw);
  return Boolean(nonBenignLink || lineInfo || qr || categories.length || hit(GROUP_INVITE, raw) || hit(MOVE_RE, c) || hit(NEW_RE, c) || hit(LURE_ACT, c) || quietMoveText(raw));
}

/** 11/27 09:01：別群邀請是不是「沒有詐騙特徵的一般群」。只有每個邀請都讀到公開邀請頁、沒有任何類別（五類等）、
 *  不是已知詐騙網域／已知詐騙邀請碼、不是冒充管理員、沒有讀不到或沒展開的連結，才回 ok。讀不到一律不算（維持現狀）。 */
export function hr9NonScamInvite({ inviteUrls = [], reads = [], categories = [], scamDomain = false, ownInvite = false, unrecognized = 0, notExpanded = 0, lineOa = false, knownTicket = false, impersonation = false, maxExpand = 3 } = {}) {
  const invites = new Set((inviteUrls ?? []).map((u) => String(u))).size;
  const inviteReads = (reads ?? []).filter((r) => r && r.invite === true && r.domain === "line-invite");
  const read = inviteReads.filter((r) => r.kind === "ok").length;
  const out = (ok, reason) => ({ ok, reason, invites, read });
  if (!invites) return out(false, "no-invite");
  if (ownInvite) return out(false, "own-invite");
  if (categories?.length) return out(false, "categories");
  if (scamDomain) return out(false, "scam-domain");
  if (knownTicket) return out(false, "known-scam-invite");
  if (impersonation) return out(false, "impersonation");
  if (lineOa) return out(false, "line-oa");
  if (unrecognized > 0) return out(false, "unreadable-link");
  if (notExpanded > 0 || invites > maxExpand) return out(false, "not-expanded");
  if (inviteReads.length < invites || read !== inviteReads.length) return out(false, "invite-unreadable");
  return out(true, "ok");
}

/** 把抓到的字串收成 http(s) 網址；壞的回空字串。 */
export function hr9NormalizeHttpUrl(raw = "") {
  let s = String(raw ?? "").trim().replace(/&amp;/gi, "&").replace(/\\+\//g, "/").replace(/[.,，。!！);>\]]+$/g, "");
  if (!s) return "";
  if (!/^https?:/i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!/^https?:$/i.test(u.protocol) || u.username || u.password) return "";
    u.hash = "";
    u.search = "";
    return u.toString();
  } catch { return ""; }
}

/** 這條是不是 LINE 群邀請／社群，或官方帳號（lin.ee、ti/p、page.line.me）。 */
export function hr9LineLinkKind(url) {
  const s = hr9NormalizeHttpUrl(url);
  if (!s) return undefined;
  let host = "", path = "";
  try { const u = new URL(s); host = u.hostname.toLowerCase(); path = u.pathname; } catch { return undefined; }
  if (/^openchat\.line\.me$/i.test(host) && /^\/[a-z]{2}(?:-[a-z]{2,4})?\/(?:cover|join)\//i.test(path)) return "invite";
  if (/(?:^|\.)line\.me$/i.test(host) && /^\/(?:R\/)?ti\/g2?\//i.test(path)) return "invite";
  if (/^lin\.ee$/i.test(host) || /^page\.line\.me$/i.test(host)) return "oa";
  if (/(?:^|\.)line\.me$/i.test(host) && /^\/(?:R\/)?ti\/p\//i.test(path)) return "oa";
  return undefined;
}

/** 從已展開的網頁 HTML／內文抽出 LINE 群邀請與官方帳號（只掃描這一層文字，不遞迴、不入群）。already 裡有的不算。超過 max 的計入 extra。 */
export function hr9ExtractEmbeddedLineLinks(htmlOrText = "", { already = [], max = 3 } = {}) {
  const cap = Math.max(0, Math.min(Number.isFinite(Number(max)) ? Math.floor(Number(max)) : 0, 20));
  const text = String(htmlOrText ?? "").replace(/&amp;/gi, "&").replace(/\\+\//g, "/");
  const seen = new Set();
  const alreadyKeys = new Set((already ?? []).map((u) => hr9NormalizeHttpUrl(u)).filter(Boolean));
  const invites = [], oa = [];
  let extra = 0;
  const consider = (raw) => {
    const url = hr9NormalizeHttpUrl(raw);
    const kind = hr9LineLinkKind(url);
    if (!kind || seen.has(url) || alreadyKeys.has(url)) return;
    seen.add(url);
    if (invites.length + oa.length >= cap) { extra += 1; return; }
    (kind === "invite" ? invites : oa).push(url);
  };
  const lined = /(?:https?:\/\/)?(?:(?:[\w-]+\.)*line\.me\/(?:R\/)?ti\/(?:g2?|p)\/[^\s<>"'）)&]+|openchat\.line\.me\/[a-z]{2}(?:-[a-z]{2,4})?\/(?:cover|join)\/[^\s<>"'）)&]+|lin\.ee\/[^\s<>"'）)&]+|page\.line\.me\/[^\s<>"'）)&]+)/gi;
  for (const m of text.match(lined) ?? []) consider(m);
  return { invites, oa, all: [...invites, ...oa], extra };
}

/** 內嵌一跳：已讀到並確認五類 → 不 hold（照五類刪踢）；讀不到／失敗／超過上限且沒有確認五類 → hold（不刪踢，可通知）。 */
export function hr9EmbeddedHopUnread({ enabled = true, tried = false, unread = 0, skipped = 0, confirmed = [] } = {}) {
  const kick = (confirmed ?? []).filter((c) => HR9_CONFIRMED_KICK.includes(c));
  if (!enabled || !tried) return { hold: false, notify: false, reason: "off", confirmed: kick };
  if (kick.length) return { hold: false, notify: false, reason: "confirmed", confirmed: kick };
  if ((Number(unread) || 0) > 0 || (Number(skipped) || 0) > 0) {
    const unreadN = Number(unread) || 0, skippedN = Number(skipped) || 0;
    const reason = unreadN && skippedN ? "unread-or-limit" : skippedN ? "limit" : "unread";
    return { hold: true, notify: true, reason, confirmed: [] };
  }
  return { hold: false, notify: false, reason: "ok", confirmed: [] };
}
