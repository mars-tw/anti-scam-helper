// 維護者 11/13：高風險語境（股票帶單／名人新聞／旅遊／購物團購／贈點）＋加好友聯絡方式＋暗號。連結不是必要條件。
// 純函式，不呼叫模型、不碰網路。處置由 guard.mjs 的 handleStockLure 負責（刪文、標注，kickChats 內踢人）。
//  - 比對前先把輸入「簡轉繁」（內建小型對照表，只收關鍵字用得到的字；只用於本模組比對）。
//  - 語境分強弱：強＝股票／名人新聞；弱＝旅行社／購物團購／點數（「免費領」單獨出現不算語境）。
//  - strong ＝ ok &&（強語境 &&（暗號 || 強帶單承諾＋LINE@／@帳號））||（弱語境 && 暗號 && 承諾字（保證獲利、穩賺、20%、月賺、翻倍…））。
//  - review ＝ ok && 弱語境 && 暗號 && 沒有承諾字：不直接處置，由 guard.mjs 交雙模型覆核，兩層都 SCAM 才處置。
//  - soft ＝ topic && contact && link && !code && 其餘同上 && !strong；只用來擋 friendNote 的軟放行，改走既有短網址展開＋模型＋handleShortLineOa。
//  - 比對用「壓縮版」：NFKC 後只留文字、數字、@ : + 與括號，其餘（空白、零寬、符號、emoji、底線）全部去掉。
import { ASK_SCAM, RULES, SHORTENERS } from "./rules.mjs";
import { GROUP_INVITE, WARNING } from "./kick-scope.mjs";
import { OFFICIAL_EXCHANGE_LINE_OA, isOfficialExchangeLineOa } from "./line-oa-bandan.mjs";

export const STOCK_LURE_NAME = "股票／名人新聞引流＋加賴暗號";

// 簡轉繁小對照表（簡體字＋繁體字，兩字一組）。
const SIMP_PAIRS = "赖賴 传傳 领領 飙飆 关關 讯訊 团團 购購 机機 点點 数數 黄黃 勋勳 辉輝 达達 积積 电電 稳穩 赚賺 证證 获獲 价價 个個 选選 权權 绩績 优優 潜潛 强強 龙龍 头頭 涨漲 筹籌 码碼 当當 冲沖 盘盤 马馬 苏蘇 丰豐 张張 谋謀 铭銘 库庫 贾賈 盖蓋 茨茲 尔爾 辞辭 职職 惊驚 闪閃 请請 离離 弹彈 号號 语語 复覆 输輸 发發 报報 赠贈 礼禮 费費 游遊 时時 抢搶 带帶 单單 师師 周週";
const SIMP = new Map(SIMP_PAIRS.split(" ").map((p) => [p[0], p[1]]));
const toTrad = (s) => Array.from(s, (ch) => SIMP.get(ch) ?? ch).join("");

const NFKC = (s) => toTrad(String(s ?? "").normalize("NFKC"));
// 輕壓縮：只去空白與零寬字元（警告／群邀請判斷沿用）。
const lightCompact = (s) => s.replace(/[\s\u200b-\u200f\u2060\ufeff\u3000\u2800\u3164]+/g, "");
// 壓縮版：保留文字、數字、@、冒號、+、括號；其餘全部去掉。
const strongCompact = (s) => s.replace(/[^\p{L}\p{N}@:+【】「」『』\[\]〔〕]/gu, "");
/** 維護者 11/26：stock-lure9 共用同一套正規化（NFKC＋簡轉繁、壓縮版、輕壓縮版）；只新增匯出，本模組行為不變。 */
export const stockLureNormalize = (text = "") => { const t = NFKC(text); return { t, c: strongCompact(t), light: lightCompact(t) }; };
const esc = (d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hit = (re, s) => { if (!re) return false; re.lastIndex = 0; return re.test(s); };

const SHORT_URL_RE = new RegExp(`(?:https?:\\/\\/)?(?<![\\w.-])(?:[a-z0-9-]+\\.)*(?:${SHORTENERS.map(esc).join("|")})\\/[\\w\\/?=&%.~-]+`, "i");
const SUSPECT_SHORT_RE = RULES.find((r) => r.name === "疑似短網址")?.pattern;
const LINE_ACCOUNT_LINK = /line\.me\/(?:R\/)?ti\/p\/|lin\.ee\/|page\.line\.me\//i;

// 語境。強：股票／名人新聞。弱：旅行社／團購／點數（「免費領」單獨不算）。
const STOCK_TOPIC = /股票|股市|股價|股民|股海|股友|台股|美股|陸股|港股|飆股|妖股|個股|選股|存股|概念股|權值股|績優股|潛力股|強勢股|龍頭股|AI股|漲停|跌停|主力|ETF|大盤|當沖|操盤|籌碼|多空/i;
export const CELEB_NAME = /黃仁勳|馬斯克|巴菲特|川普|輝達|NVIDIA|台積電|魏哲家|蘇姿丰|張忠謀|郭台銘|庫克|賈伯斯|比爾蓋茲|特斯拉/i;
const CELEB_HOOK = /卸任|辭職|下台|退休|震撼彈|驚爆|爆雷|崩盤|閃辭|請辭|交棒|接班|離職/;
const TRAVEL_TOPIC = /旅行社|旅遊團|機票|包團/;
const SHOPPING_TOPIC = /購物|團購|代購|特價|限時搶購/;
const POINTS_TOPIC = /贈點|送點|點數|集點|超商點數|禮券/;

// 聯絡方式（壓縮版比對）。
const CONTACT_STRONG = /加(?:我)?(?:的)?(?:賴|line|好友)|加入(?:line|賴|好友)|\+(?:賴|line)|(?<![a-z])(?:賴|line(?:id)?):|line@|賴我/i;
const CONTACT_DM = /私訊|私我|密我/;
const LINE_AT_ID = /(?:加|\+|id:|line:?|賴:?)@[a-z0-9]{3,}/i;
const LINE_AT = /line@/i;

// 暗號：動詞後 12 個壓縮字元內出現括號（任一半邊）並帶 1～8 個英數或中文；或「暗號／口令／密語」。
const OPEN = "【「『\\[〔";
const CLOSE = "】」』\\]〕";
const VERB = "(?:傳訊|傳|回覆|回|輸入|私訊|留言|打|發|報)";
const codeRe = (body) => new RegExp(`${VERB}.{0,12}?(?:[${OPEN}]${body}{1,8}|${body}{1,8}[${CLOSE}])`, "iu");
const CODE_ANY = codeRe("[\\p{L}\\p{N}]");
const CODE_ALNUM = codeRe("[A-Za-z0-9]");
const CODE_WORD = /暗號|口令|密語/;

// 股票語境下，LINE@／@帳號搭配的強帶單承諾。
const PROMISE = /飆股|每(?:週|周|日|天)\d{1,3}|保證獲利|穩賺|帶單|老師帶|漲停名單|領.{0,6}(?:飆股|名單)/;
// 弱語境要再有承諾字才算 strong（輕壓縮版比對，保留 %）。
const PROMISE_WEAK = /保證獲利|保證賺|穩賺|月賺|日賺|翻倍|每(?:週|周|日|天|月)\d{1,3}|(?:賺|獲利|報酬|收益|回報|利潤|每[週周日天月]|月).{0,6}\d{1,4}%|\d{1,4}%.{0,6}(?:賺|獲利|報酬|收益|回報|利潤)/;

const OFFICIAL_IDS = new Set(OFFICIAL_EXCHANGE_LINE_OA.flatMap((e) => e.ids.map((id) => id.toLowerCase())));

/**
 * 回傳 { topic, context, celeb, contact, lineAtId, link, code, warning, official, strong, review, soft }。
 * @param {string} text 訊息文字（內部會先 NFKC＋簡轉繁）
 */
export function stockLureSignals(text = "") {
  const t = NFKC(text);
  const c = strongCompact(t);
  const light = lightCompact(t);
  const celeb = hit(CELEB_NAME, c) && hit(CELEB_HOOK, c);
  const stock = hit(STOCK_TOPIC, c) || (c.includes("名單") && c.includes("股"));
  const travel = hit(TRAVEL_TOPIC, c);
  const shopping = hit(SHOPPING_TOPIC, c);
  const points = hit(POINTS_TOPIC, c);
  const topic = stock || celeb || travel || shopping || points;
  const context = stock ? "stock" : celeb ? "celeb" : travel ? "travel" : shopping ? "shopping" : points ? "points" : null;
  const strongCtx = stock || celeb;
  const weakCtx = !strongCtx && (travel || shopping || points);
  const lineAtId = hit(LINE_AT_ID, c) || hit(LINE_AT, c);
  const contactStrong = hit(CONTACT_STRONG, c) || lineAtId;
  const contactDm = hit(CONTACT_DM, c);
  const contact = contactStrong || contactDm;
  const link = hit(SHORT_URL_RE, t) || hit(SUSPECT_SHORT_RE, t) || hit(LINE_ACCOUNT_LINK, t);
  // 只有「私訊」這種最寬的聯絡方式時，暗號必須是英數或「暗號／口令」字樣。
  const code = hit(CODE_WORD, c) || (contactStrong ? hit(CODE_ANY, c) : hit(CODE_ALNUM, c));
  const warning = hit(WARNING, t) || hit(WARNING, light) || hit(ASK_SCAM, t) || hit(ASK_SCAM, light);
  const groupInvite = hit(GROUP_INVITE, t) || hit(GROUP_INVITE, light);
  const official = isOfficialExchangeLineOa(t) || [...c.matchAll(/@([a-z0-9]{3,})/gi)].some((m) => OFFICIAL_IDS.has(m[1].toLowerCase()));
  const ok = topic && contact && !warning && !groupInvite && !official;
  const promiseStrong = ok && stock && lineAtId && hit(PROMISE, c);
  const promiseWeak = hit(PROMISE_WEAK, light);
  const strong = Boolean(ok && ((strongCtx && (code || promiseStrong)) || (weakCtx && code && promiseWeak)));
  const review = Boolean(ok && weakCtx && code && !promiseWeak);
  const soft = Boolean(ok && link && !code && !strong);
  return { topic, context, celeb, contact, lineAtId, link, code, warning, official, strong, review, soft };
}
