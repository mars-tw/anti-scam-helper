// 11/23 自動反思（只影響通知層，不動刪踢、門檻、白名單）：
//  (1) 「獲利截圖後接著貼網址」：只貼主流知識／影音平台連結（GitHub、YouTube…）不算；私訊字眼、其他網址、仿冒網域照算。
//  (2) 看圖理由是社群貼文／創作者後台數據（觀看、互動、收益）且沒有交易字眼時，不記進獲利追蹤。
// 全部假資料。
import { test } from "node:test";
import assert from "node:assert/strict";
import { imageNotify, makeNotifyTracker, textNotifyReasons } from "../guard/notify-rules.mjs";

const RULE = "獲利截圖後接著貼網址／叫人私訊";
const primed = () => { const tr = makeNotifyTracker(); tr.profitImage("cA", "u1", 1000); return tr; };

test("獲利圖後只貼 GitHub／YouTube 等知識平台連結：不觸發", () => {
  const tr = primed();
  for (const t of [
    "這個工具不錯 https://github.com/example/tool",
    "教學影片 https://www.youtube.com/watch?v=abc123",
    "youtu.be/xyz987 這支講得清楚",
    "參考 https://gist.github.com/someone/1a2b",
    "https://en.wikipedia.org/wiki/Moving_average 和 https://arxiv.org/abs/1234.5678",
  ]) assert.equal(tr.followsProfit("cA", "u1", t, 2000), false, t);
});

test("對抗：私訊字眼、非知識網址、混貼、仿冒網域、短網址仍觸發", () => {
  const tr = primed();
  for (const t of [
    "想要明牌私訊我",
    "加賴拿教學 https://github.com/example/tool",
    "看這裡 https://promo.example.net/a1",
    "https://github.com/example/tool 報名 https://join.example.org/x",
    "https://github.com.evil-example.tld/login",
    "https://youtube.com-live.example.net/v",
    "bit.ly/fake123",
    "https://docs.example-fake.net/guide",
  ]) assert.equal(tr.followsProfit("cA", "u1", t, 2000), true, t);
  // 沒貼過獲利圖的人：照舊不觸發
  assert.equal(tr.followsProfit("cA", "u2", "看這裡 https://promo.example.net/a1", 2000), false);
});

test("textNotifyReasons：知識連結不再帶這條理由，其他網址仍帶", () => {
  const tr = makeNotifyTracker(); tr.profitImage("cA", "u1"); // 用現在時間，textNotifyReasons 內部也用現在時間
  const base = { verdict: "UNSURE", score: 0, names: [] };
  const a = textNotifyReasons({ text: "我寫的小工具 https://github.com/example/tool", chatId: "cA", senderId: "u1", result: base, tracker: tr });
  assert.equal(a.includes(RULE), false);
  const b = textNotifyReasons({ text: "來這裡拿 https://promo.example.net/a1", chatId: "cA", senderId: "u1", result: base, tracker: tr });
  assert.ok(b.includes(RULE));
});

test("社群貼文／創作者後台數據截圖（含「收益」）不算獲利圖", () => {
  for (const r of [
    "截圖為 Facebook 創作者主控板的貼文數據，顯示瀏覽、互動與收益，無引流、招募或要錢內容。",
    "YouTube 頻道後台數據，觀看次數與廣告收益，無引流內容。",
    "IG 貼文洞察報告，觸及與追蹤者成長，收益欄位為 0。",
  ]) {
    const x = imageNotify("OK", r);
    assert.equal(x.profitOnly, false, r);
    assert.equal(x.notify, false, r);
  }
});

test("對抗：交易／投資獲利截圖照舊算獲利圖，即使理由提到貼文或瀏覽", () => {
  for (const r of [
    "截圖為虛擬貨幣帳戶獲利畫面，今日盈利+24%，無QR碼或加入資訊。",
    "貼文附合約收益截圖，USDT 永續 +180%，無連結。",
    "頻道主曬當沖獲利，股票損益 +12 萬。",
    "交易所 App 收益率 +35%，瀏覽者可見推廣碼。",
  ]) assert.equal(imageNotify("UNSURE", r).profitOnly, true, r);
  // 有其他通知理由時本來就不是 profitOnly
  assert.equal(imageNotify("SCAM", "創作者後台收益截圖").profitOnly, false);
  // 虧損圖維持 loss
  const l = imageNotify("UNSURE", "虛擬貨幣網格機器人畫面，顯示虧損，無引流或收款資訊。");
  assert.ok(l.loss && !l.profitOnly);
});
