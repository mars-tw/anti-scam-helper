import { isPlainAntiScamBotAlert, containsNameToken, looksLike, differentFamilies, strongFirstLayer } from "./policy.mjs";
import { FRIEND_ADD, GROUP_INVITE } from "./kick-scope.mjs";
import { BANDAN_LINE_OA, hasBandanLure, hasLineOaForm, isBandanLineOa as isBandanLineOaMatch } from "./line-oa-bandan.mjs";
const INVITE_RE = /line\.me\/(?:R\/)?ti\/g2?\/|openchat\.line\.me\/|line\.me\/(?:R\/)?square\//i;
export const CROSS_INVITE = "同群組邀請跨群出現";
/** 踢人群（per-chat kickMode:kick，維護者 10/22 15:51）可刪踢的通知層理由；其他群一律只通知。 */
export const MINER_KICKABLE = new Set([CROSS_INVITE, "冒充負責人問帳戶／指定匯款", "同群多個帳號頭像相同", "同群多個帳號暱稱相同且像真管理員"]);
/**
 * 踢人群刪踢判斷：沿用 decideChatKick 規則。第一層是 Claude 或官方 GPT 判 SCAM：覆核 SCAM／空／逾時→踢，OK／UNSURE→通知；
 * 12/4（士軒「修好能自動切換就好」）第一層落到 Grok／Meta：覆核由不同家族模型明確判 SCAM 才踢，否則通知。
 */
export function minerAction({ perChatKick, reasons = [], verdict, model, review, reviewModel, protectedMember }) {
  if (!perChatKick || protectedMember || !reasons.some((r) => MINER_KICKABLE.has(r))) return "notice";
  if (verdict !== "SCAM") return "notice";
  if (strongFirstLayer(model)) return review === "SCAM" || review === undefined || review === "UNAVAILABLE" || review === "TIMEOUT" ? "kick" : "notice";
  return review === "SCAM" && differentFamilies(model, reviewModel) ? "kick" : "notice";
}
// 通知層（10/22 誤判審查／情資分析）：只決定「要不要通知管理員」，分數只算通知分，絕不計入踢人分數，也不刪文。
import { createHash } from "node:crypto";
import { ANTI_SCAM_WARNING, MAINSTREAM_CONTENT_DOMAINS, PLATFORM_SHORTENERS, SHORTENERS as RULE_SHORTENERS, STOCK_LIST_LURE } from "./rules.mjs";
import { unlinkListNumbers } from "./list-number.mjs";
import { quietMoveText } from "./quiet-move.mjs";

const URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?/gi;
const INVEST = /投資|帶單|跟單|老師|獲利|報酬|收益|配息|股票|虛擬貨幣|幣圈|合約|USDT|期貨|黃金/i;

/** 通知分規則（e／f／g）。f 直接通知；e、g 各 +2，e 跟投資字眼一起再 +2。 */
export const WORK_MONEY = "工作指示要匯款／問帳戶餘額";
export const FAKE_VERIFY = "假認證／運費＋加 LINE";
export const WITHDRAW_FEE = "出金要先繳費＋聯絡方式";
export const CODE_COUPON = "領券／贈品要回傳驗證碼";
export const LOAN_LURE = "代償／債務整合借貸＋私下聯絡";
export const ADVISOR_LURE = "投顧／分析師一對一引流＋外部連結";
export const SHIP_VERIFY = "賣貨便／實名認證假客服";
export const SEX_PLATFORM = "色情應召轉假平台收費";
export const LUXURY_URL = "一頁式精品網址樣式＋名牌／出清";
export const MODA_VOTE_CODE = "投票／領券騙 LINE 認證碼";
// 10/31 情資：只通知，不進踢人分數、不在 MINER_KICKABLE、不刪不踢。
export const VOTE_APK = "幫忙投票／票選＋APK／非商店安裝";
export const CAMPAIGN_GIFT = "競選小物贈送＋驗證話術";
export const FAKE_BILLING_CS = "假消費異常／冒名客服";
// 11/5 情資：只通知，不進 rules.mjs 踢人分數、不在 MINER_KICKABLE、不是踢人類別、不刪不踢。
export const STOCK_LIST_OA = "潛力股／飆股名單＋LINE 官方帳號連結";
export const FAKE_LOGISTICS_URL = "多層子網域仿物流／超商品牌網址";
export const FAKE_LOGISTICS_VERIFY = "仿物流網址＋實名認證／解凍";
const OA_LINK_ID = /line\.me\/(?:R\/)?ti\/p\/(?:@|%40)([\w.-]+)/gi;
// 交易所官方 LINE 帳號（ID 完全相同才算；@binance_vip 這類不算）。
const EXCHANGE_OA_IDS = new Set(["binance", "bybit", "okx", "pionex"]);
// 物流／超商品牌字樣（出現在網域的某一段，段落完全相同或以 - 分隔）。
const LOGI_BRAND = /^(?:[\w]+-)*(?:t-?cat|blackcat|kuroneko|takkyubin|7-?11|7-?eleven|seven-?eleven|ibon|myship(?:711)?|famiport|famimart|hct|kerrytj)(?:-[\w]+)*$/i;
// 官方網域：網域尾端精確比對（host === d 或 host 以 ".d" 結尾）。
export const LOGISTICS_OFFICIAL = ["t-cat.com.tw", "7-11.com.tw", "ibon.com.tw", "family.com.tw", "famiport.com.tw", "post.gov.tw", "hct.com.tw", "kerrytj.com"];
const LOGI_VERIFY = /實名(?:制)?(?:認證|驗證)|解凍|金流驗證/;
function fakeLogisticsHost(t) {
  return (t.match(URL_RE) ?? []).some((u) => {
    const h = hostOf(u).split(":")[0];
    if (LOGISTICS_OFFICIAL.some((d) => h === d || h.endsWith(`.${d}`))) return false;
    const labels = h.split(".");
    if (labels.length < 3) return false; // 多層子網域才算
    return labels.slice(0, -2).some((l) => LOGI_BRAND.test(l));
  });
}
export const NOTIFY_RULES = [
  { name: "福利／簽到／贈品／合資話術", score: 2, investBonus: 2, pattern: /福利群|每日簽到|免費(?:贈品|送|領).{0,12}(?:加|line|LINE|賴)|合資|每月配息|月月配息|黃金(?:交付|交割)|繳(?:稅金|保證金).{0,8}(?:領回|出金|提領)/ },
  { name: "冒充負責人問帳戶／指定匯款", score: 4, direct: true, pattern: /(?:帳戶|戶頭).{0,6}餘額|匯(?:款|錢)?到.{0,6}(?:指定|這個|以下).{0,4}(?:帳戶|帳號)|指定帳戶|匯款單.{0,6}(?:拍照|拍給|截圖)|(?:拍|傳).{0,4}匯款單/ },
  { name: "+1／抓圖／先付運費話術", score: 2, pattern: /[+＋]\s*1.{0,10}(?:加我|私訊|line|LINE|賴)|抓圖給我|先付運費|運費先付/ },
  // 10/23 自動反思：收購門號／SIM 卡（人頭門號）話術被兩個模型判詐卻因規則只有 2 分沒通知。只通知，不進踢人分數。
  // 要同時有「收購＋門號／卡」和「付款／卡商／私下聯絡」字眼，避免一般電信討論誤報。
  { name: "收購門號／SIM 卡（人頭門號）", score: 4, direct: true, pattern: /^(?=[\s\S]*(?:(?:收購|高價收|回收|收)(?:各大|各家)?\s*(?:電信)?\s*(?:門號|預付卡|SIM\s*卡|實體卡|易付卡|月租卡|電信卡|人頭卡|月租\s*[|｜/、])|(?:收購|高價收|收)(?:各大|各家)\s*電信))(?=[\s\S]*(?:結款|結帳|付款|付現|現金|高價|卡商|工作室|line|賴|私訊|私我|密我))/i },
  // 10/23 自動反思：仿 LINE 官方「已被邀請加入…請點選以下連結加入社群」文字，連結卻不是 line.me。只通知。
  { name: "仿 LINE 社群邀請文字但連結不是 LINE", score: 4, direct: true, pattern: /^(?=[\s\S]*(?:已\s*被\s*邀\s*請\s*加\s*入|點\s*選\s*以\s*下\s*連\s*結\s*加\s*入\s*社\s*群))(?=[\s\S]*(?:https?:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/))(?![\s\S]*line\.me\/)/i },
  // 10/23 晨會：假投票／假活動騙手機號碼與 LINE 認證碼。只通知，不進踢人分數。
  // 要有投票字眼，再加「非主流平台的外部連結」或「叫人輸入認證碼／驗證碼／手機號碼」；正常投票討論、YouTube／b23.tv 等官方網址不單獨觸發。
  // 10/30 日報：第一層模型已判 OK 時，只有「投票＋非主流網址」不夠（常見活動連結誤報）；必須真的有騙認證碼才通知。雙模型都 OK 一律不通知。
  { name: "假投票／活動騙認證碼", score: 4, direct: true, match: (t, ctx = {}) => {
    if (!VOTE.test(t)) return false;
    const hasAsk = ASK_CODE.test(t);
    const hasOffUrl = (t.match(URL_RE) ?? []).some((u) => !isMainstreamMediaHost(hostOf(u)) && !OFFICIAL_HOST.test(hostOf(u)));
    if (!hasAsk && !hasOffUrl) return false;
    if (ctx.verdict === "OK" && ctx.review === "OK") return false;
    if (ctx.verdict === "OK" && !hasAsk) return false;
    return true;
  } },
  // 10/23 晨會：假管理員「群裡有機器人洗版／開新群／搬群」話術。只通知（踢人分數仍只看 rules.mjs 的假群組公告）。
  // 10/24 自動反思：群友的防詐提醒文字（「疑似詐騙提醒…不要加入新群」）被這條觸發、兩個模型都判 OK 仍通知。
  // 沒有任何網址／邀請時，若文字是防詐提醒語氣，或第一層與覆核都判 OK，就不算（只會更少通知）。
  // 12/7：換說法、不寫「群」字的搬家文（另外準備了一個備用的地方…）也算（quiet-move.mjs）。
  { name: "假管理員搬群話術", score: 4, direct: true, match: (t, ctx = {}) => (MOVE_GROUP.test(t) || quietMoveText(t)) && !(!hasLinkOrInvite(t) && (ANTI_SCAM_WARNING.test(t) || (ctx.verdict === "OK" && ctx.review === "OK"))) },
  // 10/24 情資：工作指示口吻要匯款／問帳戶餘額（假老闆、假主管）。只通知，不進踢人分數，不在 MINER_KICKABLE。
  // 白名單／管理員／受保護成員發的不算；防詐提醒語氣不算。
  { name: WORK_MONEY, score: 4, direct: true, match: (t, ctx = {}) => !ctx.protectedSender && WORK_MONEY_RE.test(t) && WORK_TONE.test(t) && !ANTI_SCAM_WARNING.test(t) },
  // 10/24 情資：假金流認證／實名認證／帳戶驗證失敗／支付運費＋叫人加 LINE／私訊；免費餐券、合資訂單要配加群／加 LINE 才算。只通知。
  { name: FAKE_VERIFY, score: 4, direct: true, match: (t, ctx = {}) => !ctx.protectedSender && !ANTI_SCAM_WARNING.test(t) && ((FAKE_VERIFY_RE.test(t) && ADD_LINE.test(t)) || (FREE_LURE.test(t) && (ADD_LINE.test(t) || JOIN_GROUP.test(t)))) },
  // 10/24 情資：出金要先繳／補繳保證金、稅金、解凍費，再加網址／QR／私訊／加 LINE。只通知。
  { name: WITHDRAW_FEE, score: 4, direct: true, match: (t, ctx = {}) => !ctx.protectedSender && !ANTI_SCAM_WARNING.test(t) && /出金/.test(t) && WITHDRAW_FEE_RE.test(t) && (hasLinkOrInvite(t) || /QR|ＱＲ|條碼/i.test(t) || ADD_LINE.test(t)) },
  // 10/24 情資：領券／折價券／送東西要人回傳驗證碼。假投票規則已命中時不重複。只通知。
  { name: CODE_COUPON, score: 4, direct: true, match: (t, ctx = {}) => !ctx.protectedSender && !ANTI_SCAM_WARNING.test(t) && SEND_CODE.test(t) && COUPON.test(t) && !(VOTE.test(t) && ASK_CODE.test(t)) },
  // 10/26 自動反思：「代償高利小額、整合週轉…留個訊息 賴:數字-數字（去掉-）」借貸詐騙，規則 0 分、兩個模型都判詐卻只記錄。只通知，不進踢人分數，不在 MINER_KICKABLE。
  // 要「代償／債務整合／小額借款」字眼＋私下聯絡。寫出具體聯絡方式（LINE ID、電話、去掉-拆字、連結）時，夾防詐字眼也照算（防繞過）；
  // 只有「私訊／加我」這種沒具體聯絡方式的，防詐提醒語氣與「這是詐騙嗎」不算。第一層與覆核都判 OK 不算；提到派網沒附連結不算。
  // 10/29：收錄「貸款廣告」話術（1-10萬線上申請、N萬分M期、免碰面、名額有限、有工作即可＋手機／人名／可加好友）。加好友本身不計分，須與貸款話術同現；仍只通知／計分，不刪不踢。
  { name: LOAN_LURE, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = String(t).normalize("NFKC").replace(SPACES, "");
    if (ctx.protectedSender || !LOAN_RE.test(c) || (ctx.verdict === "OK" && ctx.review === "OK")) return false;
    if (/派網|pionex/i.test(c) && !hasLinkOrInvite(c) && !LOAN_CONCRETE.test(c)) return false;
    if (LOAN_CONCRETE.test(c)) return true;
    return LOAN_SOFT.test(c) && !ANTI_SCAM_WARNING.test(c) && !ASK_IF_SCAM.test(c) && !WARN_EXTRA.test(c);
  } },
  // 士軒 11/4：帶單老師 LINE@／官方帳號引流。規則層列名＋通知；刪文由 guard handleBandanLineOa（永不踢）。
  { name: BANDAN_LINE_OA, score: 4, direct: true, match: (t, ctx = {}) => {
    if (ctx.protectedSender || (ctx.verdict === "OK" && ctx.review === "OK")) return false;
    return isBandanLineOaMatch(t);
  } },
  // 10/27 自動反思：投顧／分析師一對一帶當沖、號稱新手也能跟的引流文＋外部短網址，兩個模型都判詐，規則只有 1 分沒通知（漏抓）。
  // 只通知，不進 rules.mjs 踢人分數，不在 MINER_KICKABLE，也不是踢人類別。
  // 要同時有「投顧／分析師／操盤手」＋「一對一／免費諮詢／新手也能跟／解套…」引流字眼＋非主流網站連結或私下聯絡。
  // 只有 YouTube、新聞、交易所等主流網址不算；一般投資分享（沒引流字眼）不算；白名單／真管理員不算；第一層與覆核都判 OK 不算。
  // 防繞過：防詐提醒語氣只在第一層「沒」判 SCAM 時才排除（詐騙者加「小心詐騙」字樣、模型仍判 SCAM 時照通知）。
  { name: ADVISOR_LURE, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = String(t).normalize("NFKC").replace(SPACES, "");
    if (ctx.protectedSender || (ctx.verdict === "OK" && ctx.review === "OK")) return false;
    if (!ADVISOR_RE.test(c) || !ADVISOR_PULL.test(c)) return false;
    const offLink = (c.match(URL_RE) ?? []).some((u) => { const h = hostOf(u).split(":")[0]; return !isMainstreamMediaHost(h) && !OFFICIAL_HOST.test(h); });
    if (!offLink && !INVITE_RE.test(c) && !ADD_LINE.test(c) && !ADVISOR_CONTACT.test(c)) return false;
    if (ctx.verdict !== "SCAM" && (ANTI_SCAM_WARNING.test(c) || ASK_IF_SCAM.test(c) || WARN_EXTRA.test(c))) return false;
    return true;
  } },
  // 10/27 情資分析：以下三條只通知，不進 rules.mjs 踢人分數、不在 MINER_KICKABLE、不是踢人類別。
  // 共同排除：白名單／真管理員、第一層與覆核都判 OK；防詐提醒語氣／「這是詐騙嗎」只在第一層沒判 SCAM 時排除（防繞過）。
  // 1) 賣貨便實名認證假客服：五個字眼任兩個（不同的）同時出現。
  { name: SHIP_VERIFY, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = intelText(t);
    if (!intelGate(c, ctx)) return false;
    return SHIP_TERMS.filter((re) => re.test(c)).length >= 2;
  } },
  // 2) 色情應召轉假平台：收費字眼＋（情色暗示或加 Telegram／LINE 私聊）。「保證金」不能單獨當收費字眼（要配情色暗示才算）。
  { name: SEX_PLATFORM, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = intelText(t);
    if (!intelGate(c, ctx)) return false;
    const sexy = SEXY.test(c);
    const fee = SEX_FEE.test(c) || (/保證金/.test(c) && sexy);
    if (!fee) return false;
    if (/派網|pionex/i.test(c) && !hasLinkOrInvite(c) && !sexy) return false;
    return sexy || SEX_CONTACT.test(c);
  } },
  // 11/5 情資 a) 潛力股／飆股名單＋直接貼 LINE 官方帳號連結。交易所官方帳號、單純聊股票、商家促銷用語單獨都不算。
  { name: STOCK_LIST_OA, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = intelText(t);
    if (!intelGate(c, ctx) || !STOCK_LIST_LURE.test(c)) return false;
    const ids = [...c.matchAll(OA_LINK_ID)].map((m) => m[1].toLowerCase());
    return ids.some((id) => !EXCHANGE_OA_IDS.has(id));
  } },
  // 11/5 情資 b) 多層子網域仿物流／超商品牌，主網域不是官方 → 只通知；再出現實名認證／解凍 → 加分（另一條理由）。
  { name: FAKE_LOGISTICS_URL, score: 4, direct: true, match: (t, ctx = {}) => { const c = intelText(t); return intelGate(c, ctx) && fakeLogisticsHost(c); } },
  { name: FAKE_LOGISTICS_VERIFY, score: 2, match: (t, ctx = {}) => { const c = intelText(t); return intelGate(c, ctx) && LOGI_VERIFY.test(c) && fakeLogisticsHost(c); } },
  // 3) 一頁式精品網址樣式：主網域含 outlet/supplier/wholesale/retailer/express/forum 且結尾 .shop/.store/.cam/.top，同訊息要有名牌或出清字眼。主流網址不算。
  { name: LUXURY_URL, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = intelText(t);
    if (!intelGate(c, ctx) || !LUX_WORD.test(c)) return false;
    return (c.match(URL_RE) ?? []).some((u) => {
      const h = hostOf(u).split(":")[0];
      if (isMainstreamMediaHost(h)) return false;
      const parts = h.split(".");
      return parts.length >= 2 && LUX_TLD.test(parts.at(-1)) && LUX_KEY.test(parts.at(-2));
    });
  } },
  // 10/29：數發部 10/16 公告 — 「幫忙投票／送折價券」騙 LINE 認證碼盜帳號。只通知，不進踢人分數、不在 MINER_KICKABLE、不刪不踢。
  // 命中：同時有（投票／折價券／優惠券／領券）＋（認證碼／驗證碼／簡訊碼／手機驗證／分享畫面）；
  // 或叫人把認證碼提供／回傳／輸入到連結裡。
  // 排除：白名單、雙模型 OK；防詐宣導／「這是詐騙嗎」／否定認證碼語氣只在第一層沒判 SCAM 時排除（防「假提醒帶連結」繞過）。
  { name: MODA_VOTE_CODE, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = intelText(t);
    if (!intelGate(c, ctx)) return false;
    if (ctx.verdict !== "SCAM" && MODA_CODE_NEG.test(c)) return false;
    if (MODA_LURE.test(c) && MODA_CODE.test(c)) return true;
    return MODA_CODE_INTO_LINK.test(c);
  } },
  // 10/31 情資 1：幫忙投票／模特兒票選 → 連結或 APK（木馬攔截 OTP）。只通知。
  // 命中：投票／票選／模特兒投票／網美投票＋（APK／.apk／非商店安裝／未知來源／下載投票 App）或短網址／外部下載。
  // 反例：防詐轉貼、商店內官方投票、善意詢問、「這是詐騙嗎」。
  { name: VOTE_APK, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = intelText(t);
    if (!intelGate(c, ctx)) return false;
    if (!VOTE_APK_LURE.test(c)) return false;
    if (VOTE_APK_PAYLOAD.test(c)) return true;
    // 短網址／外部下載；商店內官方投票頁不算
    if (VOTE_STORE.test(c)) return false;
    return VOTE_APK_SHORT.test(c);
  } },
  // 10/31 情資 2：假贈送競選小物 → 加 LINE → 實名／金流／物流驗證。只通知。純加好友不計。
  // 反例：真競選團隊公告、一般選情討論、防詐轉貼。
  { name: CAMPAIGN_GIFT, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = intelText(t);
    if (!intelGate(c, ctx)) return false;
    if (!CAMPAIGN_GIFT_LURE.test(c)) return false;
    if (!CAMPAIGN_VERIFY.test(c)) return false;
    return hasLinkOrInvite(c) || ADD_LINE.test(c);
  } },
  // 10/31 情資 3：假消費異常／冒名業者客服 → 操作 ATM／網銀／買點數。只通知。
  // 反例：防詐宣導、自述接到這種電話、沒有連結的善意提醒。
  { name: FAKE_BILLING_CS, score: 4, direct: true, match: (t, ctx = {}) => {
    const c = intelText(t);
    if (!intelGate(c, ctx)) return false;
    if (!BILLING_HOOK.test(c)) return false;
    return BILLING_ACT.test(c) || hasLinkOrInvite(c);
  } },
];
function intelText(t) { return String(t ?? "").normalize("NFKC").replace(SPACES, ""); }
function intelGate(c, ctx) {
  if (ctx.protectedSender || (ctx.verdict === "OK" && ctx.review === "OK")) return false;
  if (ctx.verdict !== "SCAM" && (ANTI_SCAM_WARNING.test(c) || ASK_IF_SCAM.test(c) || WARN_EXTRA.test(c))) return false;
  return true;
}
const MODA_LURE = /投票|折價券|優惠券|領券/;
const MODA_CODE = /認證碼|驗證碼|簡訊碼|手機驗證|分享畫面/;
const MODA_CODE_NEG = /(?:不(?:會|要|用|需|必)|勿|別|請勿|千萬別|切勿|禁止).{0,16}(?:認證碼|驗證碼|簡訊碼)|(?:認證碼|驗證碼|簡訊碼).{0,10}(?:不要|別|請勿|勿|不該|不可).{0,6}(?:給|提供|回傳|交出|輸入)/;
const MODA_CODE_INTO_LINK = /(?:提供|回傳|輸入|填(?:寫|入)?|傳給?).{0,12}(?:認證碼|驗證碼|簡訊碼).{0,16}(?:連結|網址|網站|頁面|http)|(?:認證碼|驗證碼|簡訊碼).{0,12}(?:提供|回傳|輸入|填).{0,12}(?:到|至|進|入)?(?:這個|該|下列|以下)?(?:的)?(?:連結|網址|網站|頁面|http)|(?:到|至|在|於).{0,6}(?:連結|網址|網站|頁面).{0,10}(?:輸入|填|提供|回傳).{0,8}(?:認證碼|驗證碼|簡訊碼)/;
const VOTE_APK_LURE = /幫忙投票|票選|模特兒投票|網美投票|幫.{0,4}投(?:票|一票)|投票活動|投票App|投票軟體/;
const VOTE_APK_PAYLOAD = /\.apk\b|\bAPK\b|PHOTO\s*APK|非商店(?:安裝|下載)|未知來源|開未知來源|安裝未知|下載(?:投票)?App|下載安裝包|側載|sideload/i;
const VOTE_APK_SHORT = /(?:bit\.ly|reurl\.cc|pse\.is|lihi\d?\.(?:cc|com|me)|tinyurl|shorturl|supr\.link)|下載(?:連結|網址|投票)|https?:\/\/\S{6,}/i;
const VOTE_STORE = /(?:play\.google\.com|apps\.apple\.com|App\s*Store|Google\s*Play)/i;
const CAMPAIGN_GIFT_LURE = /競選小物|選戰周邊|免費贈送小物|同溫層小物|選舉小物|贈送.{0,6}(?:小物|周邊)|免費.{0,4}(?:小物|競選)/;
const CAMPAIGN_VERIFY = /實名(?:制)?認證|金流驗證|物流驗證|無卡提款|操作網銀|網銀驗證|帳戶驗證|身份驗證/;
const BILLING_HOOK = /解除分期|重複扣款|金流驗證|升級\s*VIP|消費異常|誤設分期|連續扣款|誠信簽署|誤刷|多扣款/;
const BILLING_ACT = /操作\s*ATM|操作網銀|買點數|虛擬貨幣|解除設定|客服(?:請|叫|要)|撥打客服|點數卡/;
const SHIP_TERMS = [/賣貨便/, /實名制?認證/, /郵(?:政|局)客服/, /開(?:通|啟|設)?網(?:路)?銀(?:行)?/, /截圖.{0,4}(?:帳戶|帳號|戶頭)|(?:帳戶|帳號|戶頭).{0,6}截圖/];
const SEX_FEE = /會員費|約會卡|解凍金|認證金|車馬費|解鎖(?:照片|相片|私照|私密照)|遊戲點數/;
const SEXY = /約砲|約炮|外約|應召|援交|兼職妹|定點服務|魚訊|私密照|裸照|裸聊|一夜情|約妹|全套|半套|色色|成人(?:服務|交友)|18禁|激情|性感(?:妹|美女)|找(?:妹|小姐)|叫小姐|伴遊|包養/;
const SEX_CONTACT = /telegram|飛機(?:號|聯繫|聯絡|私聊)|\btg[:：@]|t\.me\/|加(?:我)?(?:的)?(?:line|賴)|私聊|私訊我|lin\.ee\//i;
const LUX_KEY = /outlet|supplier|wholesale|retailer|express|forum/i;
const LUX_TLD = /^(?:shop|store|cam|top)$/i;
const LUX_WORD = /名牌|精品|專櫃|出清|清倉|\b(?:LV|Gucci|Chanel|Hermes|Prada|Dior|Rolex|Cartier|Celine|YSL|Burberry|Balenciaga|Fendi|Coach)\b|LouisVuitton|香奈兒|愛馬仕|迪奧|勞力士|卡地亞|巴黎世家|古馳/i;
const ADVISOR_CONTACT = /(?:賴|line)(?:id)?[:：]@?[\w.-]{3,}|(?<!\d)(?:\+?886-?|0)9\d{2}[-.]?\d{3}[-.]?\d{3}(?!\d)|lin\.ee\//i;
const ADVISOR_RE = /投顧|分析師|操盤手|股市(?:老師|專家|達人)|財經(?:老師|專家)|資深(?:操盤|交易員)/;
const ADVISOR_PULL = /一對一|1對1|1v1|一對1|免費(?:分享|諮詢|指導|診股|領取|加入|體驗)|新手也(?:能|可以)|輕鬆跟(?:隨|上|單)|跟隨|解套|診股|精品當沖|當沖.{0,4}(?:分享|指導|帶)|盤前.{0,6}(?:佈局|布局|規劃)|名額有限/i;
const LOAN_RE = /代償|債務整合|整合(?:負債|債務|貸款|信貸|卡債|週轉|周轉)|借錢不是丟臉|(?:小額|快速|免審核?|低利|無息|當日)(?:借款|貸款|借貸|撥款)|高利.{0,4}(?:小額|代償|整合)|免聯徵|保證過件|美化(?:帳戶|存摺|金流)|寄(?:出|送)?(?:存摺|提款卡|金融卡)|(?:存摺|提款卡|金融卡).{0,4}寄(?:給|來|過來|出)|(?:貸|借).{0,12}約定轉帳|約定轉帳.{0,12}(?:貸|借|撥款)|(?:\d{1,3}[-~～到至]\d{1,3}|\d{1,3})萬.{0,12}(?:線上)?申請|\d{1,3}萬?分\d{1,3}期|(?:小額|分期)(?:貸款|借款|借貸)|線上(?:貸款|借款)/;  // 10/26 情資：免聯徵、保證過件、美化帳戶、寄存摺／提款卡、借貸＋約定轉帳；10/29：小額／分期貸款廣告（額度區間＋線上申請、N萬分M期）
const LOAN_CONCRETE = /(?:賴|line)(?:id)?[:：]@?[\w.-]{3,}|(?<!\d)(?:\+?886-?|0)9\d{2}[-.]?\d{3}[-.]?\d{3}(?!\d)|去掉|lin\.ee|line\.me|https?:\/\//i;
const LOAN_SOFT = /加(?:我)?(?:的)?(?:line|賴|好友)|私訊|私我|密我|留(?:個)?(?:訊息|言)|聯[繫絡]我|找我/i;

const WORK_MONEY_RE = /(?:帳戶|戶頭)\s*(?:的\s*)?餘額|(?:匯|轉)(?:款|錢)?\s*(?:到|至)\s*.{0,6}指定(?:的)?\s*(?:帳戶|帳號)/;
const WORK_TONE = /幫我|馬上|立刻|立即|今天先|先幫|先匯|先轉|老闆(?:交代|說|要|吩咐)|主管(?:交代|說|要)|趕快|盡快|急/;
const FAKE_VERIFY_RE = /金流認證|實名制?\s*認證|帳戶驗證失敗|支付運費/;
const ADD_LINE = /加\s*(?:我\s*)?(?:的\s*)?(?:LINE|line|ＬＩＮＥ|賴)|私訊|加\s*(?:我\s*)?好友/;
const JOIN_GROUP = /(?:加入|進|入)\s*.{0,6}群|群組邀請/;
const FREE_LURE = /免費餐券|合資訂單/;
const WITHDRAW_FEE_RE = /(?:先|補)\s*繳?\s*(?:保證金|稅金|解凍費)|繳\s*(?:解凍費)/;
const SEND_CODE = /回傳\s*(?:簡訊)?\s*驗證碼|(?:傳|給)\s*(?:簡訊)?\s*驗證碼\s*給我|驗證碼\s*(?:傳|給|回傳)\s*(?:給)?\s*我/;
const COUPON = /領券|折價券|優惠券|送/;
const MOVE_GROUP = /(?:機器人|廣告|外掛).{0,6}(?:洗版|洗頻|刷屏)|開(?:了)?新群|搬群|換新群|移到新群|加入新群/;
function hasLinkOrInvite(t) { return INVITE_RE.test(t) || (String(t).match(URL_RE) ?? []).length > 0; }
const VOTE = /投票|票選|比賽|幫.{0,4}投(?:票|一票|一下|給)|拉票/;
const ASK_CODE = /(?:輸入|填(?:寫|入)?|提供|傳|給|回覆|告訴).{0,8}(?:認證碼|驗證碼|手機號碼|手機號|門號|簡訊碼)|(?:認證碼|驗證碼|簡訊碼).{0,6}(?:給我|傳給|回傳|截圖|告訴)/;
const OFFICIAL_HOST = /(?:^|\.)(?:gov\.tw|edu\.tw|line\.me|google\.com|forms\.gle)$/i;
function hostOf(u) { return (String(u).replace(/^https?:\/\//i, "").split(/[/?#]/)[0] || "").toLowerCase(); }

/** 通知文字的補充教學（只加說明，不改處置）。 */
export function noticeTips(names = []) {
  const tips = [];
  if (names.some((n) => n === "假管理員搬群話術" || n === "假群組公告")) tips.push("真管理員的皇冠是 LINE 介面在名字旁的標示，畫在頭像圖裡的皇冠不算；社群不會叫大家搬到新群，這類是假群組。");
  if (names.includes("假投票／活動騙認證碼")) tips.push("投票不需要輸入手機號碼或 LINE 認證碼，輸入了帳號可能被盜。");
  if (names.includes(WORK_MONEY)) tips.push("說要匯款或問帳戶餘額，請先打電話給本人確認（用你原本存的號碼，不要用訊息裡給的）。");
  if (names.includes(FAKE_VERIFY)) tips.push("銀行、賣場不會叫你加 LINE 做金流認證、實名認證或先付運費。");
  if (names.includes(WITHDRAW_FEE)) tips.push("正規平台出金不會要你先繳保證金、稅金或解凍費。");
  if (names.includes(CODE_COUPON)) tips.push("驗證碼不要給任何人，給了帳號可能被盜。");
  if (names.includes(LOAN_LURE)) tips.push("正規銀行不會在群裡貼小額／分期貸款廣告叫人私下加好友辦貸；先收費、要存摺或提款卡、免碰面保證過件的都是詐騙。");
  if (names.includes(ADVISOR_LURE)) tips.push("合法投顧不會在群裡貼外部連結找人一對一帶當沖；點進去加 LINE 的「老師」多半是投資詐騙。");
  if (names.includes(BANDAN_LINE_OA)) tips.push("沒認證或好友很少的 LINE 官方帳號，若對話在推帶單／跟單／保證賺錢，多半是詐騙帶單老師，請勿加好友或匯款。");
  if (names.includes(SHIP_VERIFY)) tips.push("賣貨便、郵局不會叫你加客服做實名認證、開網銀或截圖帳戶。");
  if (names.includes(SEX_PLATFORM)) tips.push("交友約會要先繳會員費、認證金、解凍金的都是詐騙，繳了只會被要更多。");
  if (names.includes(STOCK_LIST_OA)) tips.push("免費送潛力股、飆股名單叫你加 LINE 官方帳號的，多半是投資詐騙帶單老師，請勿加入或匯款。");
  if (names.includes(FAKE_LOGISTICS_URL)) tips.push("黑貓、7-11、賣貨便的官方網址不會是一長串子網域；查包裹請自己打開官方網站或 App。");
  if (names.includes(FAKE_LOGISTICS_VERIFY)) tips.push("物流與超商不會叫你做實名認證或解凍帳戶，這是假客服詐騙。");
  if (names.includes(LUXURY_URL)) tips.push("名牌超低價出清的一頁式網站多是詐騙，買到假貨或收不到貨。");
  if (names.includes(MODA_VOTE_CODE)) tips.push("正常投票或領券不會要 LINE 認證碼，請勿提供");
  if (names.includes(VOTE_APK)) tips.push("幫忙投票不會要你裝 APK 或開未知來源，裝了可能被盜簡訊驗證碼。");
  if (names.includes(CAMPAIGN_GIFT)) tips.push("競選小物不會要你做實名／金流／物流驗證或操作網銀，那是詐騙。");
  if (names.includes(FAKE_BILLING_CS)) tips.push("商家不會用私人訊息叫你解除分期或操作 ATM／網銀；接到請掛電話打官方客服查證。");
  if (names.includes(INTEL_DARK_NICK_SHORT)) tips.push("暱稱看起來像群管卻夾短網址／記事本連結時，先對一下真管理員的 LINE 介面皇冠標示，別點短鏈。");
  if (names.includes(INTEL_AT_ADMIN_NICK)) tips.push("暱稱寫成＠群管名是常見冒名手法；真管理員名字旁有 LINE 介面標示，請管理員確認。");
  if (names.includes(INTEL_INVITE_AND_FRIEND)) tips.push("同一則同時貼群組邀請又叫人加好友，多半是引流詐騙，兩邊都不要點。");
  return tips;
}

export function notifyScore(text, ctx = {}) {
  const t = String(text ?? "");
  let score = 0; const names = []; let direct = false;
  for (const rule of NOTIFY_RULES) {
    if (!(rule.match ? rule.match(t, ctx) : rule.pattern.test(t))) continue;
    score += rule.score; names.push(rule.name);
    if (rule.investBonus && INVEST.test(t)) { score += rule.investBonus; names.push("話術＋投資字眼"); }
    if (rule.direct) direct = true;
  }
  return { score, names, notify: direct || score >= 2 };
}

/** 10/26：只學習＋判斷通知群用：只看「直接通知」的文字規則（不含要累積分數的福利／合資這類），回命中理由。 */
export function directNotifyNames(text, ctx = {}) {
  const t = String(text ?? "");
  if (isPlainAntiScamBotAlert(t)) return [];
  return NOTIFY_RULES.filter((rule) => rule.direct && (rule.match ? rule.match(t, ctx) : rule.pattern.test(t))).map((rule) => rule.name);
}

const KNOWLEDGE = /(?:^|\.)(?:github\.com|gitlab\.com|youtube\.com|youtu\.be|medium\.com|wikipedia\.org|notion\.site|docs\.[a-z0-9-]+\.[a-z]+|readthedocs\.io|stackoverflow\.com|arxiv\.org|hackmd\.io|vocus\.cc|substack\.com|dev\.to|npmjs\.com|huggingface\.co)$/i;
const SHOP_HOST = /(?:^|\.)(?:shopee\.|momoshop\.|pchome\.|ruten\.|amazon\.|taobao\.|tmall\.|shopline\.|cyberbiz\.|91app\.|easystore\.)|shop|store|mall/i;
/** 網址類型：短網址／知識／購物／群組邀請／其他。 */
export function urlKind(url, { shorteners = [], shopping = false } = {}) {
  const u = String(url ?? "");
  if (/line\.me\/(?:R\/)?ti\/g2?\/|openchat\.line\.me\//i.test(u)) return "群組邀請";
  const host = (u.replace(/^https?:\/\//i, "").split(/[/?#]/)[0] || "").toLowerCase();
  if (shorteners.some((d) => host === d || host.endsWith(`.${d}`))) return "短網址";
  if (KNOWLEDGE.test(host)) return "知識";
  if (shopping || SHOP_HOST.test(host)) return "購物";
  return "其他";
}
export const firstUrl = (text) => String(text ?? "").match(URL_RE)?.[0];
export const isKnowledgeUrl = (url) => urlKind(url) === "知識";

/** 圖片通知（a／c／b 的單張判斷、1 的 UNSURE 例外）。回 { notify, names, profitOnly, loss }。
 * 10/30：UNSURE 時「釣魚彈窗連結帳號領額度」「ClickFix 終端貼指令」只通知、不計踢分。
 * 「催促安裝／印鈔機」口號單獨不通知；同時帶短網址或 QR 才只通知（不計踢分）。 */
export function imageNotify(verdict, reason) {
  const r = String(reason ?? "");
  const hasUrl = /網址|網站|水印|浮水印|\.com|\.net|\.io|\.cc|連結|URL/i.test(r) && !/無(?:LINE|引流|網址|連結)|沒有(?:網址|連結)/i.test(r.replace(/無QR(?:碼|code)?/gi, ""));
  const hasQr = /QR/i.test(r) && !/無\s*QR|沒有\s*QR/i.test(r);
  const hasShortHost = /bit\.ly|reurl\.cc|pse\.is|lihi\d?\.(?:cc|com|me)|tinyurl|is\.gd|cutt\.ly|supr\.link|urlr\.me|ppt\.cc|t\.ly|rb\.gy|shorturl\.(?:at|asia|gg)/i.test(r);
  const hasShortWord = /短網址|縮網址/i.test(r) && !/無\s*(?:短網址|縮網址)|沒有\s*(?:短網址|縮網址)/i.test(r);
  const hasShort = hasShortHost || hasShortWord;
  const names = [];
  if (verdict === "SCAM") names.push("圖片判詐騙");
  if (/老師|直播|帶單|帶大家|跟單/.test(r) && hasUrl) names.push("老師直播／帶單獲利圖＋網址水印");
  // 士軒 11/4：看圖理由同時有帶單語意＋LINE 官方帳號／OA／lin.ee／@帳號 → 帶單老師 LINE@（只通知名；刪文由 guard 主路徑／combo 處理）。
  if (hasBandanLure(r) && (hasLineOaForm(r) || /LINE\s*官方|官方帳號|lin\.ee|page\.line\.me|加\s*@|好友\s*QR/i.test(r))) {
    names.push(BANDAN_LINE_OA);
  }
  const apy = Math.max(0, ...[...r.matchAll(/(?:年化|APY|APR)[^0-9+]{0,6}\+?([0-9][0-9,]*)\s*%/gi)].map((m) => Number(m[1].replace(/,/g, ""))));
  if ((apy >= 500 || /秒合約|猜漲跌|賭(?:價格|漲跌)/.test(r)) && (hasQr || hasUrl)) names.push("高年化／秒合約＋QR或網址");
  if (verdict === "UNSURE" && /多個.{0,6}(?:同頭像|同暱稱|帳號).{0,10}(?:冒充|假冒).{0,4}管理|冒充管理/.test(r)) names.push("多帳號冒充管理員");
  // 10/30：窄規則，只通知不計踢分。反例見 test/guard-daily-review-1030.test.mjs。
  if (verdict === "UNSURE") {
    if (/(?:彈窗|視窗|對話框).{0,24}(?:連結|綁定|連接).{0,10}帳號.{0,24}(?:領取|領).{0,10}(?:額度|獎勵|紅包|禮物)|(?:連結|綁定|連接).{0,10}帳號.{0,16}(?:領取|領).{0,10}(?:額度|獎勵)/.test(r)) {
      names.push("釣魚彈窗連結帳號領額度");
    }
    if (/(?:終端機|命令提示字元|PowerShell|CMD|終端|命令列).{0,28}(?:貼上|貼入|複製後執行).{0,16}(?:指令|命令|程式碼|代碼)|(?:要求|叫|讓).{0,10}(?:在|於).{0,8}(?:終端機|終端|命令提示|PowerShell|CMD).{0,20}(?:貼上|貼入|執行).{0,12}(?:指令|命令)/i.test(r)) {
      names.push("ClickFix 終端貼指令");
    }
    // 催促安裝／印鈔機：單獨不通知；同時有短網址或 QR 才通知（不計踢分）。
    const urgeInstall = /催促.{0,8}安裝|快(?:去|點)?.{0,6}安裝|保證獲利.{0,20}安裝|安裝.{0,12}(?:賺錢|獲利|印鈔)|印鈔機|蝦爆/.test(r);
    if (urgeInstall && (hasQr || hasShort)) names.push("催促安裝＋短網址或QR");
  }
  const loss = /虧損|賠|負報酬|-\d/.test(r) && !/獲利|盈利|\+\d/.test(r);
  // 11/23 自動反思：社群貼文／創作者後台數據（觀看、互動、「收益」）不是投資獲利截圖，不記進獲利追蹤；
  // 同時出現交易字眼（合約、K 線、USDT、帶單…）照舊算獲利圖。只影響通知層，不動刪踢。
  const socialStats = SOCIAL_STATS_RE.test(r) && !TRADE_WORDS_RE.test(r);
  const profitOnly = !names.length && !loss && !socialStats && /獲利|盈利|收益|報酬|\+[0-9]/.test(r);
  return { notify: names.length > 0, names, profitOnly, loss };
}

const SOCIAL_STATS_RE = /貼文|創作者|粉專|粉絲專頁|頻道|觀看|瀏覽|觸及|互動數|追蹤者|主控板|後台數據|洞察報告|insights/i;
const TRADE_WORDS_RE = /交易|合約|K\s*線|持倉|倉位|盈虧|損益|USDT|BTC|ETH|幣|股票|股價|投資|帶單|跟單|當沖|報酬率|槓桿|做多|做空|入金|出金|網格|派網|交易所/i;
// 11/23 自動反思：獲利截圖後「只貼主流知識／影音平台連結」不算接著貼網址（10/22：AI 與一般知識連結放行）。
// 刻意不用 KNOWLEDGE 的 docs.* 寬鬆寫法，只列平台主網域；子網域仿冒（github.com.evil.tld）照算。
const PROFIT_FOLLOW_SAFE_HOSTS = ["github.com", "gitlab.com", "youtube.com", "youtu.be", "wikipedia.org", "arxiv.org", "huggingface.co", "stackoverflow.com", "npmjs.com"];
const profitFollowSafe = (u) => {
  const host = (String(u).replace(/^https?:\/\//i, "").split(/[/?#:]/)[0] || "").toLowerCase().replace(/\.$/, "");
  return PROFIT_FOLLOW_SAFE_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
};

/** 依發訊者／內容雜湊的 24h 狀態（b、3 的 SCAM≥2、跨群同內容）。只在記憶體，不存檔。 */
export function makeNotifyTracker({ windowMs = 24 * 3_600_000, max = 5000 } = {}) {
  const profit = new Map(); // chat sender → [time]
  const scams = new Map();  // sender → [time]
  const hashes = new Map(); // hash → Map(chatId → time)
  const prune = (list, now) => list.filter((t) => now - t < windowMs);
  const cap = (map) => { if (map.size > max) map.delete(map.keys().next().value); };
  return {
    /** 純獲利截圖：回 true＝同一人 24h 內第 2 次以上。 */
    profitImage(chatId, senderId, now = Date.now()) {
      const key = `${chatId} ${senderId}`; const list = [...prune(profit.get(key) ?? [], now), now];
      profit.set(key, list); cap(profit); return list.length >= 2;
    },
    /** 最近 24h 貼過獲利截圖，現在接著貼網址或叫人私訊。 */
    followsProfit(chatId, senderId, text, now = Date.now()) {
      const list = prune(profit.get(`${chatId} ${senderId}`) ?? [], now);
      if (!list.length) return false;
      const t = String(text ?? "");
      if (/私訊|私聊|密我|加我|加賴|加line/i.test(t)) return true;
      return (t.match(URL_RE) ?? []).some((u) => !profitFollowSafe(u));
    },
    /** 記一次 SCAM 判定：回 true＝同一發訊者 24h 內 ≥2 次。 */
    scam(senderId, now = Date.now()) {
      const list = [...prune(scams.get(senderId) ?? [], now), now];
      scams.set(senderId, list); cap(scams); return list.length >= 2;
    },
    /** 同內容雜湊跨群：回出現的群數。 */
    crossChat(text, chatId, now = Date.now()) {
      const norm = String(text ?? "").normalize("NFKC").replace(/\s+/g, "");
      if (norm.length < 8) return 1;
      const h = createHash("sha256").update(norm).digest("hex").slice(0, 16);
      const seen = hashes.get(h) ?? new Map();
      for (const [c, t] of seen) if (now - t >= windowMs) seen.delete(c);
      seen.set(chatId, now); hashes.set(h, seen); cap(hashes);
      return seen.size;
    },
  };
}

// 明確招攬投資（祈使／邀約語氣）：叫人入金／出金、帶你賺、保證獲利、招收跟單、報明牌給你。單純提到「入金」「帶單」不算。
const INVEST_SOLICIT = new RegExp([
  String.raw`(?:叫|請|讓|帶|教|幫)\s*(?:你|妳|您|大家|各位|你們|妳們|新手|朋友)?\s*(?:先|快|趕快|馬上|立即|一起)?\s*(?:去)?\s*(?:入金|儲值|出金)`,
  String.raw`(?<![我俺])(?<!我們)(?<!我也)(?<!我就)(?:先|快|趕快|馬上|立即|立刻|趕緊|一起|現在就?)\s*(?:去)?\s*(?:入金|儲值)(?!\s*[了嗎嘛吧？?])`,
  String.raw`(?:入金|儲值)\s*(?:就|即|立即|馬上)?\s*(?:送|贈|返|領|拿|翻倍|保證|穩賺|有獎|加碼)`,
  String.raw`(?:入金|儲值)\s*(?:\d+|[一二三五十百千萬]+)\s*(?:U|USDT|元|塊|萬)?\s*(?:起|以上|即可|就能|就可)`,
  String.raw`(?:最低|最少|只要|僅需)\s*(?:入金|儲值)`,
  String.raw`(?:找|私|密|加|聯繫|聯絡)\s*(?:我|老師|助理|客服).{0,8}(?:入金|出金|帶單|跟單)`,
  String.raw`(?:入金|出金|帶單|跟單).{0,8}(?:找|私|密|加|聯繫|聯絡)\s*(?:我|老師|助理|客服)`,
  String.raw`穩賺|保證\s*(?:獲利|賺|收益|回本)|勝率\s*\d|獲利\s*\d+\s*[%％]`,
  String.raw`老師帶|投顧老師|帶(?:你|妳|您|大家|各位|你們)\s*(?:賺|飛|翻倍|上車|入金|操作|跟單|做單)`,
  String.raw`(?:招(?:收|募)?|收|徵|找)\s*(?:學員|會員|跟單|新人)|(?:跟單|帶單)\s*(?:群|名額|請|歡迎|加|私)`,
  String.raw`報(?:明)?牌\s*(?:給|群|加|私)|(?:加|進|入)\s*(?:群|LINE|line|賴).{0,8}(?:飆股|明牌|帶單|內線)`,
].join("|"), "i");
/** 是否為「明確招攬投資」的文字（給 UNSURE 通知判斷用）。 */
export function investSolicit(text) { return INVEST_SOLICIT.test(String(text ?? "").normalize("NFKC")); }

export const REPEAT_SCAM = "同一人 24 小時內第 2 次判詐騙";
/** 文字訊息的通知層判斷（呼叫端只在原本沒有處置時呼叫）。回 names（空陣列＝不通知）。 */
export function textNotifyReasons({ text, chatId, senderId, result, tracker, shorteners = [], inviteExpanded = false, protectedSender = false, log, senderName, adminNames = [] }) {
  const names = [];
  text = unlinkListNumbers(text); // 12/5：編號清單裡的「5.Austin/台北」不是網址（見 list-number.mjs）
  if (isPlainAntiScamBotAlert(text)) return names; // 其他防詐機器人的提醒且沒有任何連結訊號：不通知（有連結照一般流程）

  const ns = notifyScore(text, { verdict: result.verdict, review: result.review, protectedSender });
  if (ns.notify) names.push(...ns.names);
  // 10/23 誤判（交易群只說「有入金一點」也被通知）：投資字眼單獨出現（入金、出金、翻倍、內線、帶單…）是交易群日常用語。
  // 只有第一層判 SCAM，或第一層 UNSURE 且文字是「明確招攬」（叫人入金、帶你賺、保證獲利、招收跟單…）才通知；單純提到＋不確定只記錄。
  // 10/24 自動反思：第一層 SCAM 但雲端覆核明確判 OK、沒網址、也不是明確招攬（交易群閒聊）時不通知，只會更少通知。
  const investSolicited = investSolicit(text);
  const reviewCleared = result.review === "OK" && !investSolicited && !hasLinkOrInvite(String(text ?? ""));
  if ((result.names ?? []).includes("投資帶單") && ((result.verdict === "SCAM" && !reviewCleared) || (result.verdict === "UNSURE" && investSolicited))) names.push("投資帶單＋第一層非 OK");
  // 10/23 誤判：0 分＋覆核 UNSURE 只因「第 2 次判詐騙」就通知。10/22 規則：0 分不可只因模型判詐騙就警告。
  // 0 分時這條只有「覆核也 SCAM 且帶確定特徵」才算；否則照樣計次、只記錄（zeroScoreRepeatLogged）。
  if (result.verdict === "SCAM" && tracker.scam(senderId)) {
    const zero = !(Number(result.score) > 0);
    if (!zero || (result.review === "SCAM" && zeroScoreShouldNotify(result.names))) names.push(REPEAT_SCAM);
    else if (log) log({ zeroScoreRepeatLogged: true });
  }
  // 跨群同內容：只有含群組邀請（line.me/ti/g、ti/g2、社群邀請、或短網址展開後是群組邀請）才算（維護者 10/22 15:51 修正）。
  // 一般網址跨群重複可能只是推廣：不因「跨群」單獨通知，只回 crossChatPlain 給呼叫端記錄。
  const hasInvite = inviteExpanded || INVITE_RE.test(String(text ?? ""));
  const chats = (hasInvite || firstUrl(text)) ? tracker.crossChat(text, chatId) : 1;
  if (hasInvite && chats >= 2) names.push(CROSS_INVITE);
  else if (chats >= 2 && log) log({ crossChatPlain: chats });
  // h：帶子網域的短網址寫法（例如 xx.supr.link）：只通知（踢人規則不變）。
  for (const u of String(text ?? "").match(URL_RE) ?? []) {
    const host = (u.replace(/^https?:\/\//i, "").split(/[/?#]/)[0] || "").toLowerCase();
    // 11/5：群友提醒／詢問（「這是不是詐騙？…別點」）不算；第一層判 SCAM 時照算（防詐騙者加提醒字樣繞過）。
    const tw = String(text ?? "").normalize("NFKC").replace(SPACES, "");
    if (result.verdict !== "SCAM" && (ANTI_SCAM_WARNING.test(tw) || ASK_IF_SCAM.test(tw) || WARN_EXTRA.test(tw))) break;
    if (shorteners.some((d) => host.endsWith(`.${d}`) && host !== `www.${d}`)) { names.push("子網域短網址"); break; }
  }
  names.push(...intelNotify1025(text, { protectedSender, shorteners }));
  names.push(...intelNotify1026(text, { protectedSender }));
  names.push(...intelNotify1030(text, { protectedSender }));
  // A／B（暗稱／＠群管暱稱）由 guard.mjs 早段呼叫 darkNickNotifyReasons 通知，這裡不重複；D 走 intelNotify1030。
  if (tracker.followsProfit(chatId, senderId, text)) names.push("獲利截圖後接著貼網址／叫人私訊");
  // 10/22 20:51 誤判後：0 分只靠模型判詐不通知；要有確定特徵（群組邀請、未知短網址、已知詐騙網域）才通知。
  if (result.zeroScoreScamReviewed && zeroScoreShouldNotify(result.names)) names.push("0 分但第一層與雲端覆核都判詐騙");
  return [...new Set(names)];
}

/** d：同群 ≥2 個非管理員帳號頭像相同，或暱稱 NFKC 相同且像真管理員。 */
export function makeLookalikeTracker({ max = 5000 } = {}) {
  const byAvatar = new Map(); // chat avatarKey → Set(sender)
  const byName = new Map();   // chat nfkcName → Set(sender)
  const norm = (n) => String(n ?? "").normalize("NFKC").replace(/[\s\u200B-\u200F\u2060\uFEFF]/g, "").toLowerCase();
  const add = (map, key, id) => { const s = map.get(key) ?? new Set(); s.add(id); map.set(key, s); if (map.size > max) map.delete(map.keys().next().value); return s.size; };
  return {
    norm,
    /** adminNames：這群真管理員暱稱（NFKC 後）。回觸發的理由。 */
    see({ chatId, senderId, avatarKey, senderName, adminNames = [] }) {
      const names = [];
      if (avatarKey && add(byAvatar, `${chatId} ${avatarKey}`, senderId) >= 2) names.push("同群多個帳號頭像相同");
      const n = norm(senderName);
      if (n && add(byName, `${chatId} ${n}`, senderId) >= 2 && adminNames.map(norm).some((a) => a && (a === n || containsNameToken(n, a) || containsNameToken(a, n)))) names.push("同群多個帳號暱稱相同且像真管理員");
      return names;
    },
  };
}

// ── 仿冒群主／管理員（踢人群直接刪踢，維護者 10/22 15:53）────────────
const HOMOGLYPH = { "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y", "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ɡ": "g", "ⅼ": "l", "Ӏ": "l", "ο": "o", "α": "a", "ν": "v", "ρ": "p", "τ": "t", "κ": "k", "ι": "i", "Ꭺ": "a" };
const INVIS = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0]/gu;
const CROWN = /[👑♔♕♚♛🤴👸]/u;
/** NFKC＋去零寬／特殊符號／同形字。 */
export function canonName(raw) {
  return [...String(raw ?? "").normalize("NFKC").replace(INVIS, "").toLowerCase()].map((c) => HOMOGLYPH[c] ?? c).join("").replace(/[^\p{L}\p{N}]/gu, "");
}
function nearlySame(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 3 || Math.abs(a.length - b.length) > 1) return false;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length] <= 1;
}
/** 回 { kick, signals, victim }。只有暱稱仿冒＋（同頭像 ID／皇冠符號／特殊符號偽裝）才 kick；頭像模型判皇冠不在這裡用。 */
export function impersonatorKick({ perChatKick, protectedMember, senderName, avatarKey, admins = [] }) {
  if (!perChatKick || protectedMember) return { kick: false, signals: [] };
  const me = canonName(senderName);
  if (me.length < 2) return { kick: false, signals: [] };
  for (const admin of admins) {
    const target = canonName(admin?.name);
    if (!nearlySame(me, target)) continue;
    const signals = [];
    if (avatarKey && admin.avatarKey && avatarKey === admin.avatarKey) signals.push("頭像 ID 與真管理員相同");
    if (CROWN.test(String(senderName)) && !CROWN.test(String(admin.name ?? ""))) signals.push("暱稱含皇冠符號");
    const raw = String(senderName ?? "").normalize("NFKC");
    const disguised = new RegExp(INVIS.source, "u").test(String(senderName ?? "")) || [...raw.toLowerCase()].some((c) => HOMOGLYPH[c]) || (raw.replace(/[\p{L}\p{N}\s]/gu, "").replace(CROWN, "") !== String(admin.name ?? "").normalize("NFKC").replace(/[\p{L}\p{N}\s]/gu, "") && raw !== String(admin.name ?? "").normalize("NFKC"));
    if (disguised) signals.push("特殊符號偽裝暱稱");
    if (signals.length) return { kick: true, signals, victim: admin.name };
  }
  return { kick: false, signals: [] };
}

// ── 16:31 誤判修正：知識／社群網站放行、只有覆核判 SCAM 不通知 ─────────────
const KNOWLEDGE_PAGE = /<title[^>]*>[^<]{0,200}(?:社群|社區|community|技術|開源|open\s*source|docs?|documentation|文件|教學|tutorial|conference|研討會|年會|meetup|聚會|開發者|developer|blog|部落格|wiki)[^<]{0,200}<\/title>|<meta[^>]+(?:og:type"[^>]+content="(?:article|website)"[^>]*>[\s\S]{0,400}(?:社群|community|技術|開源|docs|教學)|name="description"[^>]+content="[^"]{0,300}(?:社群|社區|community|技術|開源|open source|開發者|developer|教學|文件))/i;
const SHOP_PAGE = /加入購物車|立即購買|add to cart|buy now|結帳|checkout|信用卡/i;
/** 展開／抓到的頁面是不是知識／社群／技術文件（購物頁不算）。 */
export function isKnowledgePage(url, html = "") {
  if (SHOP_PAGE.test(String(html))) return false;
  return urlKind(url) === "知識" || KNOWLEDGE_PAGE.test(String(html).slice(0, 20000));
}
/** 確定特徵：有這些就不因「只有覆核判 SCAM」而降級。 */
export const CERTAIN_FEATURES = new Set(["群組邀請連結", "短網址導向群組邀請", "已知詐騙群組邀請", "疑似短網址", "短網址", "已知詐騙網域", "催促加入新群", "假群組公告", "假群組連結"]);
/** 第一層 Claude（12/4 起官方 GPT 也算）判 OK、只有覆核判 SCAM、沒有確定特徵 → true＝只記錄不通知不標記。 */
export function reviewOnlyScam({ verdict, model, review, names = [] }) {
  return verdict === "OK" && strongFirstLayer(model) && review === "SCAM" && !names.some((n) => CERTAIN_FEATURES.has(n));
}

/** 10/28 誤通知：一般成員的文字只命中「假群組公告」（無任何連結、QR、LINE ID 或私下聯絡方式、也不是自稱管理員），
 * 第一層與覆核都明確判 OK → true＝只記錄不通知（通知路徑適用全部守護群，含踢人群；踢人／刪文條件與分數不變）。 */
const FAKE_NOTICE_CONTACT = /(?:line|ＬＩＮＥ|賴)\s*(?:id|ＩＤ)?\s*[:：=]|加\s*(?:我|好友|賴|line|ＬＩＮＥ)|私\s*(?:訊|聊|密|我)|qr|ＱＲ|二維碼|掃\s*(?:碼|描|一下)|@[a-z0-9._-]{3,}|\b(?:tg|telegram|wechat|whatsapp|discord|dc)\b|微信|飛機|搜尋.{0,8}(?:群|社群|id|ＩＤ)|https?:|www\.|\.[a-z]{2,6}\//i;
const IMPERSONATION_NAME = /冒|管理員|群管|版主|群主/;
export function fakeNoticeModelsOk({ forced, names = [], link, verdict, review } = {}, text = "") {
  if (forced !== true || link !== false) return false;
  const forcedNames = names.filter((n) => CERTAIN_FEATURES.has(n));
  if (!forcedNames.length || forcedNames.some((n) => n !== "假群組公告")) return false;
  if (names.some((n) => IMPERSONATION_NAME.test(n))) return false;
  if (verdict !== "OK" || review !== "OK") return false;
  return !FAKE_NOTICE_CONTACT.test(String(text ?? "").normalize("NFKC"));
}

// ── 主流影音／社群網址：本身不能當詐騙依據 ─────────────────────────────
export const MAINSTREAM_MEDIA_DOMAINS = ["youtube.com", "youtu.be", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "vimeo.com", "bilibili.com", "b23.tv", "twitch.tv", "tiktok.com", "instagram.com", "facebook.com", "fb.watch", "threads.net", "threads.com", "x.com", "twitter.com", "reddit.com", "podcasts.apple.com", "open.spotify.com",
  // 主流交易所與看盤工具：網址本身不是詐騙依據（邀請碼、帶單、私訊等仍由規則計分）。
  "tradingview.com", "pionex.com", "pionexapp.com", "binance.com", "okx.com", "bybit.com", "bitget.com", "coinmarketcap.com", "coingecko.com", "max.maicoin.com", "bitopro.com", "investing.com", "cnyes.com"];
// 加上平台官方短網址與主流內容網站（新聞、論壇、電商、交易所）。帶路徑的項目（goo.gl/maps）只比主機。
const ALL_MEDIA = [...new Set([...MAINSTREAM_MEDIA_DOMAINS, ...MAINSTREAM_CONTENT_DOMAINS, ...PLATFORM_SHORTENERS.filter((d) => !d.includes("/"))])];
const MEDIA_HOST = (host) => ALL_MEDIA.some((d) => host === d || host.endsWith(`.${d}`));
/** 主機名稱是主流影音／社群網站（含子網域，例如 m.youtube.com）。仿冒網域（youtube.com.evil.xyz、fakeyoutube.com）不算。 */
export function isMainstreamMediaHost(host) {
  return MEDIA_HOST(String(host ?? "").toLowerCase().replace(/^www\./, ""));
}
/** 訊息裡有網址，而且全部都是主流影音／社群網址。 */
export function onlyMainstreamMediaLinks(text) {
  const hosts = (String(text ?? "").match(URL_RE) ?? []).map((u) => (u.replace(/^https?:\/\//i, "").split(/[/?#:]/)[0] || "").toLowerCase());
  return hosts.length > 0 && hosts.every(isMainstreamMediaHost);
}
/** 規則 0 分、模型判詐：只有帶確定特徵時才通知，否則只記錄。 */
export function zeroScoreShouldNotify(names = []) {
  return (names ?? []).some((n) => CERTAIN_FEATURES.has(n));
}

// ── 10/25 情資（只通知，絕不進 rules.mjs 踢人計分、不在 MINER_KICKABLE）─────────────
// 共同排除：白名單／真管理員（protectedSender）、防詐提醒語氣（含「這是詐騙嗎」）、提到派網但沒附連結。
// YouTube 與主流平台官方短網址不算短網址／非官方網域。
export const INTEL_MOVE3 = "換群三段式（舊群刪除＋加新群＋連結）";
export const INTEL_SUBSHORT = "短網址前加子網域＋短代碼";
export const INTEL_VOTE_COUPON = "投票／領券＋非官方連結或回傳驗證碼";
const ASK_IF_SCAM = /(?:這|此|這個|這是|是不是|是否).{0,6}詐騙(?:嗎|吗|\?|？)|詐騙嗎/;
const WARN_EXTRA = /(?:是|為)(?:詐騙|假群|假的)|(?:別|不要|勿|千萬別)上當|防詐(?:提醒|宣導)/;
const SPACES = /[\s\u3000\u200B-\u200D\u2060\uFEFF]/g;
const OLD_GROUP_GONE = /(?:舊|本|此|這個|原|目前的?|現在的?)?(?:群|群組|社群|社團)(?:即將|將|會|明天|今天|明日|今日|已經?|要)?.{0,6}(?:刪除|解散|關閉|停用|收掉)|(?:刪除|解散|關閉)(?:本|此|舊|這個)?(?:群|群組|社群)/;
const JOIN_NEW = /(?:加入|進入?|移到|移至|轉到|搬到|前往|點擊?加入).{0,6}新(?:的)?(?:群|群組|社群|社團|族群)|新(?:的)?(?:群|群組|社群|社團|族群).{0,8}(?:加入|連結|入口)/;
const VOTE_COUPON = /投票|拉票|票選|幫.{0,4}投(?:票|一票)|領(?:取)?.{0,4}(?:飲料券|折價券|優惠券|禮券)|(?:飲料券|折價券|優惠券).{0,6}(?:領|送)/;
const CODE_BACK = /(?:回傳|傳|給|提供|輸入|告訴).{0,6}(?:簡訊)?(?:驗證碼|認證碼)|(?:驗證碼|認證碼).{0,6}(?:傳|給|回傳|截圖|告訴)/;
const SHORTCODE_PATH = /^\/[A-Za-z0-9_-]{3,12}\/?$/;
function urlsOf(t) { return String(t).match(URL_RE) ?? []; }
function pathOf(u) { const m = String(u).replace(/^https?:\/\//i, "").match(/^[^/?#]+(\/[^?#\s]*)?/); return m?.[1] ?? ""; }
function isShortHost(host, shorteners) { return !isMainstreamMediaHost(host) && shorteners.some((d) => host === d || host.endsWith(`.${d}`)); }
/** 回 10/25 三條只通知規則的命中理由。 */
export function intelNotify1025(text, { protectedSender = false, shorteners = RULE_SHORTENERS } = {}) {
  if (protectedSender) return [];
  const raw = String(text ?? "");
  const t = raw.replace(SPACES, "").normalize("NFKC");
  const urls = urlsOf(raw.normalize("NFKC"));
  const invite = INVITE_RE.test(t);
  if (ANTI_SCAM_WARNING.test(t) || ASK_IF_SCAM.test(t) || WARN_EXTRA.test(t)) return [];
  if (/派網|pionex/i.test(t) && !urls.length && !invite) return [];
  const hosts = urls.map(hostOf).map((h) => h.split(":")[0]);
  const names = [];
  const shortUrl = hosts.some((h) => isShortHost(h, shorteners));
  if (OLD_GROUP_GONE.test(t) && JOIN_NEW.test(t) && (invite || shortUrl)) names.push(INTEL_MOVE3);
  if (urls.some((u) => { const h = hostOf(u).split(":")[0]; return shorteners.some((d) => h.endsWith(`.${d}`) && h !== `www.${d}`) && !isMainstreamMediaHost(h) && SHORTCODE_PATH.test(pathOf(u)); })) names.push(INTEL_SUBSHORT);
  const offHost = hosts.some((h) => !isMainstreamMediaHost(h) && !OFFICIAL_HOST.test(h));
  if (VOTE_COUPON.test(t) && (offHost || shortUrl || CODE_BACK.test(t))) names.push(INTEL_VOTE_COUPON);
  return names;
}

// ── 10/26 情資（只通知，絕不進 rules.mjs 踢人計分、不在 MINER_KICKABLE）─────────────
// 1) 一般成員模仿守衛／防詐機器人警示樣式，又附連結、QR 或叫人「到新群驗證」。沒附連結／QR／新群驗證不通知。
//    警示樣式本身就是防詐語氣，所以這條不套用防詐提醒排除；真管理員／白名單排除；只有 YouTube 等主流平台連結不算。
// 2) 叫人「回傳群組 QR」（假主管叫人建群並回傳群組 QR）。防詐提醒語氣、「這是詐騙嗎」不算。
export const INTEL_FAKE_GUARD = "模仿防詐警示樣式＋連結／QR／新群驗證";
export const INTEL_SEND_GROUP_QR = "叫人回傳群組 QR";
const GUARD_STYLE = /反詐提醒|防詐提醒|已移除(?:可疑|詐騙)?成員|本群已(?:啟用|開啟|加入)(?:防詐|反詐)|(?:防詐|反詐)(?:機器人|系統|守衛)(?:已|提醒|通知)/;
const NEW_GROUP_VERIFY = /(?:到|去|進|加入|前往|移至)(?:新|備用|驗證)?(?:的)?(?:群|群組|社群).{0,8}(?:驗證|認證)|(?:驗證|認證).{0,6}(?:新群|新的群)/;
const WARN_NEG = /(?:不要|勿|別|切勿|請勿|千萬別|千萬不要|不可|避免).{0,6}(?:掃|加入|加|點|驗證|相信|理會|上當)/;
const QR_RE = /QR|ＱＲ|二維碼|條碼/i;
const SEND_GROUP_QR = /(?:回傳|傳|發|給|提供|截圖).{0,6}(?:群組|群|社群)(?:的)?(?:QR|二維碼|條碼)|(?:群組|群|社群)(?:的)?(?:QR|二維碼|條碼).{0,8}(?:回傳|傳給|發給|給我|截圖給|私訊給)/i;
export function intelNotify1026(text, { protectedSender = false } = {}) {
  if (protectedSender) return [];
  const t = String(text ?? "").replace(SPACES, "").normalize("NFKC");
  const names = [];
  const urls = urlsOf(t).filter((u) => !isMainstreamMediaHost(hostOf(u).split(":")[0]));
  // 群友轉貼警告（「防詐提醒：不要掃這個 QR／這個網址是詐騙」）不算；但有「到新群驗證」這種叫人行動的照算。
  const realWarn = (WARN_NEG.test(t) || WARN_EXTRA.test(t) || ASK_IF_SCAM.test(t)) && !NEW_GROUP_VERIFY.test(t);
  if (GUARD_STYLE.test(t) && !realWarn && (urls.length || INVITE_RE.test(t) || QR_RE.test(t) || NEW_GROUP_VERIFY.test(t))) names.push(INTEL_FAKE_GUARD);
  if (SEND_GROUP_QR.test(t) && !/小心|當心|謹防|慎防|注意|提醒大家|有人(?:叫|要)|被(?:叫|要求)/.test(t) && !WARN_NEG.test(t) && !ANTI_SCAM_WARNING.test(t) && !ASK_IF_SCAM.test(t) && !WARN_EXTRA.test(t)) names.push(INTEL_SEND_GROUP_QR);
  return names;
}

// ── 10/30 情資（只通知，絕不進 rules.mjs 踢人計分、不在 MINER_KICKABLE、不刪不踢）─────────
// A) 暱稱經 NFKC 正規化後 looksLike 同群群管，且同則含短網址或記事本連結（即使沒有 invisible）。
// B) 暱稱以 @／＠ 開頭，去掉前綴後 looksLike 群管（訊息內「@群管」提問不算，只看發言者暱稱）。
// D) 同則同時出現群組邀請＋加好友；單邊不加權。
export const INTEL_DARK_NICK_SHORT = "暗稱冒名＋短網址／記事本";
export const INTEL_AT_ADMIN_NICK = "暱稱＠群管冒名";
export const INTEL_INVITE_AND_FRIEND = "同則群組邀請＋加好友";

/** 與 guard.mjs normalizeName 相同：NFKC＋小寫＋剝空白／標點／符號／控制／組合字與韓文填充。 */
export function normalizeNickKey(name) {
  return String(name ?? "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}\p{C}\p{M}\u115F\u1160\u3164\uFFA0]/gu, "");
}

const NOTE_HINT = /記事本|note\s*pad|群組筆記/i;
const ASK_OR_WARN = /(?:這是|是不是|會不會是|好像是)?詐騙|小心|當心|謹防|慎防|不要點|別點|勿點|請勿點|防詐|反詐|冒名|假的嗎|真的嗎/i;

function hasShortOrNoteLink(text, shorteners = RULE_SHORTENERS) {
  const raw = String(text ?? "");
  const urls = urlsOf(raw.normalize("NFKC"));
  const short = urls.some((u) => isShortHost(hostOf(u).split(":")[0], shorteners));
  if (short) return true;
  // 記事本語境＋任一網址（記事本短鏈常見寫法）
  if (NOTE_HINT.test(raw) && urls.length > 0) return true;
  return false;
}

function nickLooksLikeAdmin(senderName, adminNames = []) {
  const key = normalizeNickKey(senderName);
  if (key.length < 2) return undefined;
  for (const admin of adminNames) {
    const a = normalizeNickKey(admin);
    if (a && looksLike(key, a)) return admin;
  }
  return undefined;
}

function nickHasAtPrefix(senderName) {
  const s = String(senderName ?? "").normalize("NFKC").trimStart();
  return s.startsWith("@") || s.startsWith("＠");
}

/**
 * A／B：依發言者暱稱＋同群管理員名單判斷是否只通知。
 * protectedSender（真群管／白名單）一律不算；訊息內寫「@群管」提問不算 B（只看暱稱前綴）。
 */
export function darkNickNotifyReasons({ senderName, adminNames = [], text = "", protectedSender = false, shorteners = RULE_SHORTENERS } = {}) {
  if (protectedSender) return [];
  const victim = nickLooksLikeAdmin(senderName, adminNames);
  if (!victim) return [];
  const names = [];
  const body = String(text ?? "");
  // A：暗稱（含尾端空白等，已由 normalizeNickKey 對上）＋短網址／記事本連結
  if (hasShortOrNoteLink(body, shorteners)) {
    const urgeClick = /(?:請|快|立刻|馬上).{0,4}(?:點|加入|打開|進入).{0,8}(?:連結|網址|短網址|記事本)|點(?:此|這|擊).{0,6}(?:連結|網址)/.test(body);
    const discussOnly = ASK_OR_WARN.test(body) && !urgeClick;
    if (!discussOnly) names.push(INTEL_DARK_NICK_SHORT);
  }
  // B：暱稱以 @／＠ 開頭
  if (nickHasAtPrefix(senderName)) names.push(INTEL_AT_ADMIN_NICK);
  return [...new Set(names)];
}

/** D：同則群組邀請＋加好友才通知；單邊不加這條。 */
export function intelNotify1030(text, { protectedSender = false } = {}) {
  if (protectedSender) return [];
  const raw = String(text ?? "");
  const t = raw.normalize("NFKC");
  if (ANTI_SCAM_WARNING.test(t) || ASK_IF_SCAM.test(t) || WARN_EXTRA.test(t)) return [];
  const hasGroup = GROUP_INVITE.test(t) || INVITE_RE.test(t);
  const hasFriend = FRIEND_ADD.test(t) || /line\.me\/(?:R\/)?ti\/p\//i.test(t);
  if (hasGroup && hasFriend) return [INTEL_INVITE_AND_FRIEND];
  return [];
}
