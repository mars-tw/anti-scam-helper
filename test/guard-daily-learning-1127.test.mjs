// 11/27 每日學習回歸樣本（全部附合假資料：假暱稱、假網域 *.test、假 ID）。
// 只鎖住「現行規定已經做對」的行為；漏擋候選（圖嵌 LINE ID＋博弈、假中獎領現金、假 AI 品牌站）只斷言「不會變成踢人類別」，不新增處置。
import assert from "node:assert/strict";
import test from "node:test";
import { HR9_CONFIRMED_KICK, hr9Impersonation, hr9MoveText, hr9VisionCategories } from "../guard/high-risk9.mjs";
import { lureChainDeleteAllowed, visionEventAllow } from "../guard/lure-kick.mjs";

const ADMINS = ["測試甲乙丙", "ZetaHost01"];

test("S1 月語型：名字像受保護管理員、貼正常 AI 網站 → 不算冒名（12:07／12:08 收窄）", () => {
  const r = hr9Impersonation({ senderName: "測試甲乙丙", text: "生圖教學在這 https://wiki.example-ai.test/guide", names: ADMINS, risk: true, narrow: true });
  assert.equal(r.hit, false);
});
test("S1b 偽造名（盲文空白）＋一般連結 → 不算冒名", () => {
  const r = hr9Impersonation({ senderName: "測試甲乙丙\u2800\u2800\u2800", text: "新工具 https://tool.example.test", names: ADMINS, risk: true, narrow: true });
  assert.equal(r.hit, false);
});
test("S2 暱稱寫管理員＋搬家文 → 算冒名（刪文規則仍由 hr9Dispose 決定，不踢）", () => {
  const r = hr9Impersonation({ senderName: "群管理員小美", text: "本群詐騙太多，大家移到新的地方 https://line.me/ti/g2/FAKEFAKEFAKE", names: ADMINS, narrow: true });
  assert.equal(r.hit, true);
  assert.equal(r.reason, "staff-nick-with-move");
});
test("S2 對抗：暱稱寫小編、內容是一般分享 → 不算冒名", () => {
  const r = hr9Impersonation({ senderName: "小編阿花", text: "分享一篇文章 https://blog.example.test/a", names: ADMINS, narrow: true });
  assert.equal(r.hit, false);
});
test("S2 對抗：一般暱稱貼搬家文 → 不算冒名（暱稱是前提）", () => {
  const r = hr9Impersonation({ senderName: "阿明", text: "本群即將解散，請大家加入新群 https://line.me/ti/g2/FAKEFAKEFAKE", names: ADMINS, narrow: true });
  assert.equal(r.hit, false);
});
test("S2 真管理員（ID 受保護）一律不判", () => {
  const r = hr9Impersonation({ senderName: "群管理員小美", text: "本群詐騙太多，大家移到新的地方", names: ADMINS, idProtected: true, narrow: true });
  assert.equal(r.hit, false);
});
test("S2 搬家文判斷", () => {
  assert.equal(hr9MoveText("詐騙太多了，我們搬到新的平台"), true);
  assert.equal(hr9MoveText("今天大家午餐吃什麼"), false);
});
test("S3 Hi 型：看圖一般引流不連刪；確定詐騙才連刪（10:13）", () => {
  assert.equal(lureChainDeleteAllowed({ lureNoKick: true }, {}), false);
  assert.equal(lureChainDeleteAllowed({ lureNoKick: true }, undefined), false);
  assert.equal(lureChainDeleteAllowed({ lureNoKick: false }, {}), true);
});
test("S3 活動報名截圖放行只限列名的群，且有強引流字就不放行", () => {
  const reason = "AI工作流茶會報名完成頁，按鈕加入LINE群";
  assert.equal(visionEventAllow({ chatId: "mFAKE00000001", reason, extraChats: ["mFAKE00000001"] }), true);
  assert.equal(visionEventAllow({ chatId: "mFAKE00000002", reason }), false);
  assert.equal(visionEventAllow({ chatId: "mFAKE00000001", reason: "茶會報名，加LINE領飆股", extraChats: ["mFAKE00000001"] }), false);
});
for (const [label, reason] of [
  ["圖嵌 LINE ID＋博弈名稱", "圖片底部嵌入LINE ID與娛樂城名稱"],
  ["假中獎領現金", "假中獎通知，審核中，可領取3000元現金"],
  ["假 AI 品牌中國站", "仿冒Codex與Claude的中國網站，按鈕要下載並諮詢帳號"],
]) {
  test(`漏擋候選（只列建議）：${label} 不會被看圖歸成五類踢人類別`, () => {
    const cats = hr9VisionCategories(reason);
    assert.equal(cats.some((c) => HR9_CONFIRMED_KICK.includes(c)), false);
  });
}
