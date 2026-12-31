// 11/28 每日學習回歸樣本（全部附合假資料：假暱稱、假網域 *.test、假 ID，不含真實成員 ID、群 ID、邀請碼）。
// 1) 19:27 PDF 掃描逾時：只補「逾時在哪一段、QR 掃了幾頁、連結有沒有被 50 個上限截掉」的紀錄，不改任何處置。
// 2) 鎖住今天已經做對的判斷：11/27 冒充管理員收窄（暱稱有管理員／小編＋搬家文才算）、店家廣告圖不會變成踢人類別。
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { scanFile } from "../guard/file-scan.mjs";
import { HR9_CONFIRMED_KICK, hr9Impersonation, hr9NonScamInvite, hr9VisionCategories } from "../guard/high-risk9.mjs";
import { makePdf } from "./fake-pdf.mjs";

const ADMINS = ["測試甲乙丙", "ZetaHost01"];

function slowTool(dir, name, seconds) {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\nsleep ${seconds}\n`);
  chmodSync(p, 0o755);
  return p;
}

test("F1 抽文字就逾時：error=TIMEOUT 且 timeoutStage=text（以前會默默當成沒有文字）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dl1128-"));
  try {
    const pdf = await makePdf({ text: "see https://ok.example.test/a" });
    const r = await scanFile(pdf, { pdftotext: slowTool(dir, "pdftotext", 5), timeoutMs: 1200 });
    assert.equal(r.error, "TIMEOUT");
    assert.equal(r.timeoutStage, "text");
    assert.equal(r.text, "");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("F2 轉圖逾時：連結照樣抽到，timeoutStage=render、QR 掃 0 頁（19:27 那種）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dl1128-"));
  try {
    const pdf = await makePdf({ text: "source https://ref.example.test/paper" });
    const r = await scanFile(pdf, { pdftoppm: slowTool(dir, "pdftoppm", 5), timeoutMs: 2500 });
    assert.equal(r.error, "TIMEOUT");
    assert.equal(r.timeoutStage, "render");
    assert.deepEqual(r.urls, ["https://ref.example.test/paper"]);
    assert.equal(r.qrPagesScanned, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("F3 連結超過 50 個：只看前 50，另記 urlsTotal", async () => {
  const base = await makePdf({ text: "list" });
  const extra = Array.from({ length: 60 }, (_, i) => `/URI (https://u${i}.example.test/p)`).join("\n");
  const r = await scanFile(Buffer.concat([base, Buffer.from(`\n%${extra.replace(/\n/g, "\n%")}\n`)]));
  assert.equal(r.urls.length, 50);
  assert.equal(r.urlsTotal, 60);
});

test("F3 對抗：正常小 PDF 沒逾時、不記 timeoutStage／urlsTotal，每頁都掃 QR", async () => {
  const r = await scanFile(await makePdf({ text: "see https://ok.example.test/a" }));
  assert.equal(r.error, undefined);
  assert.equal(r.timeoutStage, undefined);
  assert.equal(r.urlsTotal, undefined);
  assert.equal(r.qrPagesScanned, r.pages);
  assert.ok(r.pages >= 1);
});

test("F4 QR 仍照常解出（補紀錄不影響群邀請 QR 判斷）", async () => {
  const G = "https://line.me/ti/g2/FAKEFAKEFAKE1128";
  const r = await scanFile(await makePdf({ text: "hello", qr: G }));
  assert.deepEqual(r.qrs, [G]);
  assert.equal(r.qrPagesScanned, r.pages);
});

test("I1 暱稱寫管理員＋新群搬家文 → 算冒名（07:12 那種；SAMPLE 群 只標不刪由群設定決定）", () => {
  const r = hr9Impersonation({ senderName: "@測試管理員 【新二群入群有福利】", text: "新二群已開，大家移到新群 https://line.me/ti/g2/FAKEFAKE", names: ADMINS, narrow: true });
  assert.equal(r.hit, true);
  assert.equal(r.reason, "staff-nick-with-move");
});
test("I1 對抗：同樣內容、一般暱稱 → 不算冒名（暱稱是前提）", () => {
  const r = hr9Impersonation({ senderName: "阿明", text: "新二群已開，大家移到新群 https://line.me/ti/g2/FAKEFAKE", names: ADMINS, narrow: true });
  assert.equal(r.hit, false);
});
test("I2 暱稱模仿店家／群名（不含管理員、小編）＋新群短網址 → 不算冒名（03:43 那種，只能走五類或只通知）", () => {
  const r = hr9Impersonation({ senderName: "測試魚店🍣ab1@", text: "新群在這 https://tiny.example.test/x", names: ["測試魚店🍣"], narrow: true, risk: true });
  assert.equal(r.hit, false);
});
test("I3 受保護名字＋盲文空白偽造（10:46 那種）→ 冒名路徑不動作（記事本另有雙模型刪文規則）", () => {
  const r = hr9Impersonation({ senderName: "ZetaHost01\u2800\u2800\u2800", text: "群組公告 https://short.example.test/abc", names: ADMINS, narrow: true, risk: true });
  assert.equal(r.hit, false);
});

test("V1 店家／餐車廣告圖（15:57 那種）不會被看圖歸成五類踢人類別", () => {
  for (const reason of ["餐車廣告附聯絡用 QR code", "炒飯攤招牌寫免費看程式碼，無引流資訊", "未來科技趨勢資訊圖表"]) {
    const cats = hr9VisionCategories(reason);
    assert.equal(cats.some((c) => HR9_CONFIRMED_KICK.includes(c)), false, reason);
  }
});

test("N1 已列名詐騙網域＋群邀請、邀請頁沒分類（00:00 那種）→ 不算「沒有詐騙特徵的一般群」（維持只通知，不放行也不加重）", () => {
  const r = hr9NonScamInvite({ inviteUrls: ["https://line.me/ti/g2/FAKE1128"], reads: [{ domain: "line-invite", invite: true, kind: "ok" }], categories: [], scamDomain: true });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "scam-domain");
});
test("N1 對抗：沒列名、邀請頁讀到且沒分類 → 一般群（11/27 09:01 不踢不刪）", () => {
  const r = hr9NonScamInvite({ inviteUrls: ["https://line.me/ti/g2/FAKE1128"], reads: [{ domain: "line-invite", invite: true, kind: "ok" }], categories: [], scamDomain: false });
  assert.equal(r.ok, true);
});
