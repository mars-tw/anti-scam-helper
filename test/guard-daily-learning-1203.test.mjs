// 12/3 每日學習回歸樣本（全部假資料：假暱稱、假群名、假專案名、假網域 *.test／*.xyz 或公開短網址服務名、假邀請碼）。
// 只鎖住「現行規定已經做對」的行為，不新增處置、不改刪踢門檻與通知閘：
//  - 維護者 12/3 12:34 交來的推廣文反例（熱鬧語氣＋github.com 開源頁）→ 0 分、不標、不算五類；仿冒 github 網域照抓。
//  - 盲文空白字元（U+2800）開頭、仿受保護管理員名但沒寫「管理員／小編」→ 11/27 收窄：不算冒名；看不見的字元藏不住「管理員」。
//  - 群名前綴暱稱（沒有管理員／小編）＋搬家文 → 現行不算冒名（提案2 等維護者，不做）。
//  - shorturl.at、pse.is 輪換子網域仍算短網址。
//  - 看圖「掃碼／跟單」：維持現行（掃碼、跟單不在具體訊號表）；是否調整等維護者點選，只留 todo，不改行為。
import assert from "node:assert/strict";
import test from "node:test";
import { hr9Impersonation, hr9Categories } from "../guard/high-risk9.mjs";
import { makeRuleScorer, SHORTENERS, benignUrlPattern, DEFAULT_BENIGN_DOMAINS } from "../guard/rules.mjs";
import { visionVerdict } from "../guard/policy.mjs";

const ruleScore = makeRuleScorer();
const benign = benignUrlPattern(DEFAULT_BENIGN_DOMAINS);
const PROMO = "各位夥伴！！AI自動剪輯 FakeKit❇️！！完全免費！！永久商用！！真的太香了！！省好多時間！！ 留言連結";
const GH = "https://github.com/someone-test/FakeKit/";

test("E1 維護者反例：熱鬧推廣語氣＋github.com 開源頁 → 0 分、無規則名、無超高分類別", () => {
  const r = ruleScore({}, `${PROMO}${GH}`);
  assert.equal(r.score, 0, JSON.stringify(r));
  assert.deepEqual(r.names, []);
  assert.deepEqual(hr9Categories(`${PROMO}${GH}`, { senderName: "一般成員", nonBenignLink: false }), []);
  assert.ok(benign.test(GH));
});

test("E1 對抗：仿冒 github 網域（尾端不符）不算放行網站，至少記『網址』", () => {
  for (const url of ["https://github.com.evil-test.xyz/someone/FakeKit", "https://githuub-test.xyz/someone/FakeKit", "https://evilgithub.com.test/FakeKit"]) {
    assert.ok(!benign.test(url), url);
    const r = ruleScore({}, `${PROMO}${url}`);
    assert.ok(r.score >= 1 && r.names.includes("網址"), `${url} ${JSON.stringify(r)}`);
  }
});

test("E1 對照：同文案改附 LINE 群邀 → 照原流程記群組邀請（不因熱鬧語氣或 github 放行而略過）", () => {
  const r = ruleScore({}, `${PROMO}${GH} https://line.me/ti/g2/FAKEFAKEFAKE01`);
  assert.ok(r.names.includes("群組邀請連結"), JSON.stringify(r));
  assert.ok(r.score >= 6, JSON.stringify(r));
});

const ADMINS = ["測試管理Robin", "測試美食館小編A"];
const MOVE = "本群廣告太多，要搬家到新群，請大家儘快加入 https://shorturl.at/FAKE01";
const BL = "\u2800";

test("I1 盲文空白字元開頭＋仿管理員名（無管理員／小編字樣）＋新群文 → 不算冒名（11/27 12:07／12:08 兩件都要成立）", () => {
  for (const name of [`${BL}測試管理Robin`, `${BL}測試Robin`, `${BL}${BL}測試管理Robin`]) {
    assert.equal(hr9Impersonation({ senderName: name, text: MOVE, names: ADMINS, narrow: true }).hit, false, JSON.stringify(name));
  }
});

test("I1 對抗：看不見的字元藏不住「管理員／小編」——暱稱有字樣＋搬家文仍算冒名；只有字樣沒搬家文不算", () => {
  for (const name of [`${BL}管理員`, `${BL}測試群|管理員`, `@Fake小编`, `${BL}測試美食館小編 Amy`]) {
    assert.equal(hr9Impersonation({ senderName: name, text: MOVE, names: ADMINS, narrow: true }).hit, true, `${JSON.stringify(name)} with move`);
    assert.equal(hr9Impersonation({ senderName: name, text: "大家早安，今天也加油", names: ADMINS, narrow: true }).hit, false, `${JSON.stringify(name)} no move`);
  }
});

test("I2 群名前綴暱稱（沒有管理員／小編）＋搬家文 → 現行不算冒名（提案2 等維護者，不做）", () => {
  assert.equal(hr9Impersonation({ senderName: "測試美食館 Amy", text: MOVE, names: ADMINS, narrow: true }).hit, false);
});

test("S1 shorturl.at 在短網址清單；pse.is 輪換子網域都記短網址類", () => {
  assert.ok(SHORTENERS.includes("shorturl.at"));
  for (const sub of ["aa1bb", "wwwzz", "qqx"]) {
    const names = ruleScore({}, `加入 https://${sub}.pse.is/9zzzzz`).names;
    assert.ok(names.some((n) => /短網址/.test(n)), `${sub} ${JSON.stringify(names)}`);
  }
});

test("V1 看圖理由只有「掃碼／跟單／招攬開戶送獎品」→ 維持 SCAM_WEAK（只記錄）；規則未改，等維護者點選", () => {
  assert.equal(visionVerdict("SCAM", "圖片要求掃碼立即跟單"), "SCAM_WEAK");
  assert.equal(visionVerdict("SCAM", "招攬開戶交易美股並送獎品"), "SCAM_WEAK");
  assert.equal(visionVerdict("SCAM", "圖片要求加 LINE 好友領飆股"), "SCAM");
});

test.todo("V2 待維護者決定：Pionex官方跟單分享卡（QR 解出 share.pionexapp.com，或 QR 解不出但理由寫「QR 碼旁寫掃碼立即跟單」）是否不升 SCAM；目前理由含「QR」就會升 SCAM 走一般引流（12/3 22:40 交易群因此發了『這是詐騙…無法刪除』）。維護者點選前不改行為。");

// ── 12/3 誤判審查確證誤判（11:19）：券商行銷短網域轉到持牌證券商官網，首頁內文被抓成「股票推薦群」→ 修：持牌證券商官網比照財經知名站 ──
import { knownSiteLandingMeta, categoriesAfterBenignLanding, skipKnownSiteLanding, isWellKnownSite, TW_LICENSED_BROKER_SITES } from "../guard/well-known-sites.mjs";

test("B1 落地是持牌證券商官網（含 www 與路徑、#hash）→ knownSite，不用首頁內文確認『股票推薦群』", () => {
  for (const url of ["https://www.capital.com.tw/web/#/home", "https://capital.com.tw/", "https://www.yuanta.com.tw/eYuanta/", "https://www.kgi.com.tw/zh-tw/"]) {
    const meta = knownSiteLandingMeta(url);
    assert.equal(meta.knownSite, true, url);
    assert.equal(skipKnownSiteLanding({ ...meta, invitePage: false }), true, url);
  }
  const after = categoriesAfterBenignLanding({ cats: ["股票推薦群"], confirmed: ["股票推薦群"], textOnly: [], landings: [{ knownSite: true }] });
  assert.equal(after.cleared, true);
  assert.deepEqual(after.confirmed, []);
  assert.deepEqual(after.cats, []);
});

test("B1 對抗：仿冒券商網域（尾端不符、前綴黏字、換點為槓）一律不算知名站", () => {
  for (const host of ["capital.com.tw.evil-test.xyz", "fakecapital.com.tw", "capital-com.tw", "capital.com.tw.test", "www.capital.com.tw-login.test", "yuanta.com.tw.verify-test.xyz", "my-kgi.com.tw", "capital0000-test.com"]) {
    assert.equal(isWellKnownSite(host), false, host);
    assert.equal(knownSiteLandingMeta(`https://${host}/`).knownSite, false, host);
  }
});

test("B1 對抗：落地是 LINE 邀請／官方帳號，或同一則還有群邀落地、已知詐騙網域、讀不到的連結 → 類別不清", () => {
  assert.equal(knownSiteLandingMeta("https://www.capital.com.tw/", { invite: true }).knownSite, false);
  assert.equal(knownSiteLandingMeta("https://www.capital.com.tw/", { lineOa: true }).knownSite, false);
  assert.equal(skipKnownSiteLanding({ knownSite: true, invitePage: true }), false);
  const base = { cats: ["股票推薦群"], confirmed: ["股票推薦群"], textOnly: [] };
  assert.equal(categoriesAfterBenignLanding({ ...base, landings: [{ knownSite: true }, { finalInvite: true }] }).cleared, false);
  assert.equal(categoriesAfterBenignLanding({ ...base, landings: [{ knownSite: true }], scamDomain: true }).cleared, false);
  assert.equal(categoriesAfterBenignLanding({ ...base, landings: [{ knownSite: true }], unrecognized: 1 }).cleared, false);
  assert.equal(categoriesAfterBenignLanding({ ...base, landings: [{ knownSite: true }, { knownSite: false }] }).cleared, false);
});

test("B1 文字本身成立的類別照留（官網只清落地內文帶來的類別）", () => {
  const after = categoriesAfterBenignLanding({ cats: ["股票推薦群"], confirmed: ["股票推薦群"], textOnly: ["股票推薦群"], landings: [{ knownSite: true }] });
  assert.deepEqual(after.confirmed, ["股票推薦群"]);
});

test("B1 清單只放證券商官網本身，不放短網址、LINE、使用者內容主機", () => {
  for (const d of TW_LICENSED_BROKER_SITES) {
    assert.match(d, /^[a-z0-9-]+\.com\.tw$/);
    assert.ok(!/line|lin\.ee|pse\.is|shorturl|reurl|lihi/.test(d), d);
  }
});
