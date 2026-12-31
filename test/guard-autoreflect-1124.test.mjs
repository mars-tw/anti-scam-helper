// 11/24 自動反思（只放寬已確認的正規新聞／研究機構網站，不動刪踢門檻、白名單、kickMode）：
// 長英文單字的正規網域（新聞站、研究機構官網）不再因「亂碼網域」湊到一頁式可疑分數。全部假資料。
import { test } from "node:test";
import assert from "node:assert/strict";
import { allLinksLegit, isLegitShop, scoreScamShop, shopLinks } from "../guard/shop.mjs";

test("新加入的正規網站：isLegitShop 為真（含子網域）", () => {
  for (const h of ["channelnewsasia.com", "www.channelnewsasia.com", "technode.com", "cn.technode.com", "thinkingmachines.ai", "www.thinkingmachines.ai"]) {
    assert.equal(isLegitShop(h), true, h);
  }
});

test("對抗：仿冒寫法不算正規", () => {
  for (const h of ["channelnewsasia.com.evil-example.tld", "fake-channelnewsasia.com", "technode.com-sale.example.net", "thinkingmachines.ai.example.shop", "thinkingmachinesai.com", "mytechnode.com"]) {
    assert.equal(isLegitShop(h), false, h);
  }
});

test("新聞整理貼文（多個正規連結＋文章頁名牌字樣）不再到一頁式可疑分數", () => {
  const text = "今日 AI 新聞整理 https://www.channelnewsasia.com/business/example-1 https://technode.com/2026/11/23/example/ https://thinkingmachines.ai/blog/example/ https://openai.com/index/example/";
  const links = shopLinks(text);
  assert.deepEqual(links.map((l) => l.host), ["openai.com"]);
  const r = scoreScamShop({ text, links, page: ["頁面：名牌低價"] });
  assert.ok(r.score < 2, JSON.stringify(r));
  assert.equal(r.level, "none");
});

test("對抗：真正的一頁式特徵仍照抓（亂碼網域、名牌低價、貨到付款）", () => {
  const text = "LV 包包快閃清倉只要 399 元 貨到付款 https://lvbagsoutletsale.example.shop/p";
  const r = scoreScamShop({ text, links: shopLinks(text), page: ["頁面：單頁訂購表單"] });
  assert.ok(r.signals.includes("亂碼網域"));
  assert.ok(r.signals.includes("可疑網域"));
  assert.ok(r.score >= 5);
  // 混貼正規網站與怪網域：怪網域照算
  const mixed = "參考 https://technode.com/x 下單 https://brandsale-outlet-shop.example.top/a";
  const m = scoreScamShop({ text: mixed, links: shopLinks(mixed) });
  assert.ok(m.signals.includes("亂碼網域") && m.signals.includes("可疑網域"));
});

test("allLinksLegit：全部是新加入網站才算；混一般網址不算", () => {
  assert.equal(allLinksLegit("https://technode.com/a https://www.channelnewsasia.com/b"), true);
  assert.equal(allLinksLegit("https://technode.com/a https://promo.example.net/x"), false);
  assert.equal(allLinksLegit("https://channelnewsasia.com.evil-example.tld/x"), false);
});
