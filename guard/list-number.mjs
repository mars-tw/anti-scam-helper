// 維護者 12/5「長文案沒有連結，也沒有引流為什麼被標示可疑」：
// 線上 12/4 同一位成員的三則長名單（339～509 字）裡有「5.Austin/…」「7.LJ/…」這種「編號.英文名字/…」，
// 被當成沒寫 http 的網址（5.austin、7.lj）去打開，打不開 → 回了「這則內容 AI 無法辨識，請管理員人工審核」。
// 那三則規則分數只有「網址」1 分（就是這個假網址給的），第一層模型也判 OK。
//
// 編號清單（接龍、名單、步驟）裡的「5.Austin/台北」不是網址。全部成立才不當網址（只會少認，不會多認）：
//   1. 在一行的開頭（前面只有空白、項目符號、左括號）；
//   2. 剛好是「1～3 位數字 . 一段英文」（點後面可以有空白）：沒有 http、沒有 www、沒有第二個點（6786.xxx.net/ck3 這類不受影響）；
//   3. 那段英文不是常見的網域結尾（「2.cc/abc」「8.com/x」照舊當網址）；
//   4. 真的在編號清單裡：同一則訊息別行開頭有相鄰的編號（N-1 或 N+1），或至少三行都是編號開頭。
// 做法：把編號後面的點換成頓號（「5、Austin/台北」）。頓號不會被 NFKC 或「去空白」變回點，之後所有網址判斷都看不到它。
// 「2. Amy/2」（點後面有空白）本來不像網址，但規則另外會比對「去掉所有空白」的版本，去掉空白就變成「2.Amy/2」，所以一樣要換。
// 純函式，沒有相依；測試見 test/guard-list-number-20261205.test.mjs。

// 常見網域結尾（不分大小寫）：編號後面接的是這些就照舊當網址（寧可多看一個連結，也不讓「2.CC/abc」這種寫法躲過檢查）。
// 常被當英文名字用的結尾（Kim、Love、Art…）不列，免得名單裡的人名又被當網址。
const COMMON_TLDS = new Set(("com net org cc co io me tw cn hk jp kr us uk vip xyz top shop app site online club info biz ly gg gd is to im pw link live fun icu store"
  + " tech pro asia win bid work ltd wang ren ink cyou sbs cfd lol one tv ws at be sh su ru de fr in id my sg th vn ph au ca eu mx br nz es it nl pl se ch"
  + " ai dev page web life world today news blog bio run best bet buzz cam click cloud email fit fyi games guru host mobi name network ooo bond quest"
  + " plus press rest rocks space team tips tokyo zone la li lu ma mk ms mu nu ps re sc so st sx tk tl tf ml ga cf gq").split(/\s+/).filter(Boolean));

const LEAD = "[ \\t\\u3000]*(?:[-*•‧·●○◆◇■□▪▶►☑✅][ \\t\\u3000]*)?[（(\\[【]?";
// 行首的編號（1. 1、 1) (1) 1： …）。
const LINE_NUMBER = new RegExp(`^${LEAD}(\\d{1,3})[)）\\]】]?[ \\t\\u3000]*[.、．:：)）]`, "gm");
// 行首「數字.英文」，後面不再接英數字、點、@、連字號（接了就是多層網域或別的東西，不動）。
const NUMBER_DOT_WORD = new RegExp(`^(${LEAD})(\\d{1,3})\\.([ \\t\\u3000]*)([A-Za-z][A-Za-z0-9-]{0,30})(?![A-Za-z0-9.@-])`, "gm");
const PRECHECK = /\d\.[ \t　]*[A-Za-z]/;

/** 把編號清單裡「N.英文」的點換成頓號，讓它不被當成網址。不是清單、或英文是常見網域結尾時原樣回傳。 */
export function unlinkListNumbers(text) {
  const raw = String(text ?? "");
  if (!raw.includes(".") || !PRECHECK.test(raw)) return raw;
  const numbers = new Set();
  LINE_NUMBER.lastIndex = 0;
  for (const m of raw.matchAll(LINE_NUMBER)) numbers.add(Number(m[1]));
  if (numbers.size < 2) return raw;
  NUMBER_DOT_WORD.lastIndex = 0;
  return raw.replace(NUMBER_DOT_WORD, (whole, lead, digits, gap, word) => {
    if (COMMON_TLDS.has(word.toLowerCase())) return whole;
    const n = Number(digits);
    const inList = numbers.has(n - 1) || numbers.has(n + 1) || numbers.size >= 3;
    return inList ? `${lead}${digits}、${gap}${word}` : whole;
  });
}

/** 這段文字有沒有被 unlinkListNumbers 改過（測試與日誌用）。 */
export function hasListNumberWord(text) {
  const raw = String(text ?? "");
  return unlinkListNumbers(raw) !== raw;
}
