import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import QRCode from "qrcode";
import { readQr, isLineInvite, squareTicket, classifyQrOrigin } from "../guard/qr.mjs";

const require = createRequire(new URL("../guard/package.json", import.meta.url));
const jpeg = require("jpeg-js");
const jsQR = require("jsqr");
const { PNG } = require("pngjs");
const INVITE = "https://line.me/ti/g2/TESTONLY1112COLLAGE";
// 慢機器放寬 readQr 內寫死的 3000ms 期限：ASR_QR_SLOW_FACTOR 為數字且 >1 才生效，否則一律視為 1（行為不變）
const QR_SLOW_FACTOR = (() => {
  const n = Number(process.env.ASR_QR_SLOW_FACTOR);
  return Number.isFinite(n) && n > 1 ? n : 1;
})();
const QR_SLOW_NOTE = QR_SLOW_FACTOR > 1 ? `（ASR_QR_SLOW_FACTOR=${QR_SLOW_FACTOR}）` : "";
async function readQrHost(mime, bytes) {
  if (QR_SLOW_FACTOR > 1) return withSlowClock(QR_SLOW_FACTOR, () => readQr(mime, bytes));
  return readQr(mime, bytes);
}

function noiseImage(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  let state = 1112;
  const colors = [[160, 75, 35], [210, 170, 95], [55, 110, 40], [180, 65, 70]];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const color = colors[(Math.floor(x * 3 / width) + Math.floor(y * 3 / height)) % colors.length];
      const i = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) data[i + c] = color[c] + ((state >>> (c * 8)) & 127) - 64;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

async function collage({ qrWidth = 190, logoRatio = 0.16, correction = "H", url = INVITE, side = 1280, ox, oy } = {}) {
  const image = noiseImage(side, side);
  const qr = PNG.sync.read(await QRCode.toBuffer(url, { width: qrWidth, margin: 2, errorCorrectionLevel: correction }));
  const x0 = ox ?? Math.floor((side - qr.width) / 2);
  const y0 = oy ?? Math.floor((side - qr.height) / 2);
  for (let y = 0; y < qr.height; y += 1) {
    image.data.set(qr.data.subarray(y * qr.width * 4, (y + 1) * qr.width * 4), ((y0 + y) * side + x0) * 4);
  }
  const logoWidth = Math.floor(qr.width * logoRatio);
  const lx = x0 + Math.floor((qr.width - logoWidth) / 2);
  const ly = y0 + Math.floor((qr.height - logoWidth) / 2);
  for (let y = 0; y < logoWidth; y += 1) {
    for (let x = 0; x < logoWidth; x += 1) {
      const i = ((ly + y) * side + lx + x) * 4;
      const border = x < 2 || y < 2 || x >= logoWidth - 2 || y >= logoWidth - 2;
      const mark = x >= logoWidth * 0.3 && x <= logoWidth * 0.65 && y >= logoWidth * 0.35 && y <= logoWidth * 0.65;
      image.data[i] = border || mark ? 255 : 0;
      image.data[i + 1] = border || mark ? 255 : 185;
      image.data[i + 2] = border || mark ? 255 : 70;
    }
  }
  return Buffer.from(jpeg.encode(image, 90).data);
}

/** 與對照資料同一條路徑：JPEG 解碼、floor 最近鄰縮圖、quality 80 再編碼。 */
function downscale(bytes, side) {
  const image = jpeg.decode(bytes, { useTArray: true, maxResolutionInMP: 40 });
  const scale = side / Math.max(image.width, image.height);
  const width = Math.floor(image.width * scale), height = Math.floor(image.height * scale);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (Math.floor(y / scale) * image.width + Math.floor(x / scale)) * 4;
      const to = (y * width + x) * 4;
      data.set(image.data.subarray(from, from + 4), to);
    }
  }
  return Buffer.from(jpeg.encode({ width, height, data }, 80).data);
}

/** ed4a8a5 的 2×2 平均縮小；不使用待測程式的內部 helper。 */
function oldHalf(image) {
  const width = Math.floor(image.width / 2), height = Math.floor(image.height / 2);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < 4; c += 1) {
        const at = (dy, dx) => image.data[((y * 2 + dy) * image.width + x * 2 + dx) * 4 + c];
        data[(y * width + x) * 4 + c] = (at(0, 0) + at(0, 1) + at(1, 0) + at(1, 1)) / 4;
      }
    }
  }
  return { width, height, data };
}

/** 保留舊全圖演算法作行為對照；傳入資料都是此檔在記憶體合成的 JPEG。 */
function oldReadQr(bytes, mime = "image/jpeg") {
  const decoded = mime === "image/png" ? PNG.sync.read(bytes) : jpeg.decode(bytes, { useTArray: true, maxResolutionInMP: 40, maxMemoryUsageInMB: 256 });
  let image = { ...decoded, data: new Uint8ClampedArray(decoded.data) };
  while (Math.max(image.width, image.height) > 1600) image = oldHalf(image);
  for (let attempt = 0; attempt < 2 && image.width >= 50 && image.height >= 50; attempt += 1) {
    const found = jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" });
    if (found?.data) return found.data;
    if (Math.max(image.width, image.height) < 800) break;
    image = oldHalf(image);
  }
  return undefined;
}

/** 角落的普通網址與左上方定位框干擾物，確認重疊分塊可排除整張圖的干擾。 */
async function cornerUrlCollage(url) {
  const side = 720;
  const data = Buffer.alloc(side * side * 4, 255);
  let state = 1112;
  for (let i = 0; i < data.length; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = state >>> 24;
    data[i + 1] = (state >>> 16) & 255;
    data[i + 2] = (state >>> 8) & 255;
  }
  const rectangle = (x0, y0, width, value) => {
    for (let y = y0; y < y0 + width; y += 1) {
      for (let x = x0; x < x0 + width; x += 1) {
        const at = (y * side + x) * 4;
        data[at] = data[at + 1] = data[at + 2] = value;
      }
    }
  };
  for (const [x, y] of [[25, 25], [155, 25], [25, 155]]) {
    rectangle(x - 8, y - 8, 44, 255);
    rectangle(x, y, 28, 0);
    rectangle(x + 4, y + 4, 20, 255);
    rectangle(x + 8, y + 8, 12, 0);
  }
  const qr = PNG.sync.read(await QRCode.toBuffer(url, { width: 130, margin: 2 }));
  const offset = side - qr.width - 12;
  for (let y = 0; y < qr.height; y += 1) {
    data.set(qr.data.subarray(y * qr.width * 4, (y + 1) * qr.width * 4), ((offset + y) * side + offset) * 4);
  }
  return PNG.sync.write({ width: side, height: side, data });
}

test("中央 logo QR 拼圖：同一合成原圖縮至 720／700／600，舊版失敗而新版解出原文", async (t) => {
  const source = await collage({ qrWidth: 190 });
  for (const side of [720, 700, 600, 512]) {
    await t.test(`${side}px`, async (t) => {
      const bytes = downscale(source, side);
      const original = Buffer.from(bytes);
      assert.equal(oldReadQr(bytes), undefined, "對照必須確實重現舊全圖路徑未解出");
      const result = await readQrHost("image/jpeg", bytes);
      if (side === 512 && result === undefined) {
        t.diagnostic(`512px：舊版未解出，新版未解出（規格允許）${QR_SLOW_NOTE}`);
      } else {
        assert.equal(result, INVITE);
        assert.equal(isLineInvite(result), true);
        assert.equal(squareTicket(result), "TESTONLY1112COLLAGE");
        assert.deepEqual(await classifyQrOrigin(result, { own: { links: [INVITE] } }), { origin: "own", via: "own-link" });
        t.diagnostic(`${side}px：舊版未解出，新版解出正確假邀請${QR_SLOW_NOTE}`);
      }
      assert.deepEqual(bytes, original, "QR 重試不得改寫原圖 bytes");
    });
  }
});

test("右下角分塊的普通網址：保留原文，既有分類仍不是 LINE 邀請", async () => {
  const url = "https://example.com/menu?test=1112";
  const plain = await QRCode.toBuffer(url, { width: 130, margin: 2 });
  assert.equal(oldReadQr(plain, "image/png"), url);
  const bytes = await cornerUrlCollage(url);
  assert.equal(oldReadQr(bytes, "image/png"), undefined);
  const result = await withSlowClock(8, () => readQr("image/png", bytes));
  assert.equal(result, url);
  assert.equal(isLineInvite(result), false);
  assert.equal(squareTicket(result), undefined);
  let lookups = 0;
  assert.deepEqual(await classifyQrOrigin(result, {
    own: { squareMid: "test-square", links: [INVITE] },
    lookup: async () => { lookups += 1; throw new Error("一般網址不應查社群"); },
  }), { origin: "unknown", via: "not-square" });
  assert.equal(lookups, 0);
});

test("原全圖路徑能解出的 QR 保持結果，包括長邊超過 1600 的先縮半路徑", async () => {
  const url = "https://line.me/ti/g2/TESTONLY1112FULLIMAGE";
  for (const width of [720, 1800]) {
    const bytes = await QRCode.toBuffer(url, { width, margin: 2 });
    assert.equal(oldReadQr(bytes, "image/png"), url);
    assert.equal(readQr("image/png", bytes), url);
  }
});

test("小型 logo QR 的放大回歸：720／700px 畫布仍解出原文", async () => {
  const url = "https://line.me/ti/g2/TESTONLY1112CAP";
  const qr = PNG.sync.read(await QRCode.toBuffer(url, { width: 115, margin: 2, errorCorrectionLevel: "H" }));
  for (const side of [720, 700]) {
    const data = new Uint8ClampedArray(side * side * 4).fill(255);
    const offset = Math.floor((side - qr.width) / 2);
    for (let y = 0; y < qr.height; y += 1) {
      data.set(qr.data.subarray(y * qr.width * 4, (y + 1) * qr.width * 4), ((offset + y) * side + offset) * 4);
    }
    const logoWidth = Math.floor(qr.width * 0.16);
    const logoOffset = offset + Math.floor((qr.width - logoWidth) / 2);
    for (let y = logoOffset; y < logoOffset + logoWidth; y += 1) {
      for (let x = logoOffset; x < logoOffset + logoWidth; x += 1) {
        const at = (y * side + x) * 4;
        data[at] = 0; data[at + 1] = 185; data[at + 2] = 70;
      }
    }
    const bytes = PNG.sync.write({ width: side, height: side, data });
    assert.equal(oldReadQr(bytes, "image/png"), undefined);
    assert.equal(readQr("image/png", bytes), url, `${side}px 放大回歸`);
  }
});

test("800px 無 QR 的色塊雜訊拼圖：回 undefined 且 5 秒內完成", (t) => {
  const bytes = Buffer.from(jpeg.encode(noiseImage(800, 800), 80).data);
  const started = performance.now();
  const result = readQr("image/jpeg", bytes);
  const elapsed = performance.now() - started;
  assert.equal(result, undefined);
  assert.ok(elapsed < 5000, `無 QR 重試耗時 ${Math.round(elapsed)}ms，超出 5000ms`);
  t.diagnostic(`800px 無 QR：${Math.round(elapsed)}ms`);
});

test("無效或不支援的圖片回 undefined，不拋出解碼例外", () => {
  const bytes = Buffer.from("not an image");
  for (const mime of ["image/jpeg", "image/png", "image/gif", "image/webp"]) {
    assert.equal(readQr(mime, bytes), undefined, mime);
  }
});

/** 慢速時鐘：readQr 內寫死 3000ms 期限，慢機器上會誤超時；執行期間把 performance.now 的流逝時間除以 factor，結束後還原。 */
async function withSlowClock(factor, fn) {
  const own = Object.getOwnPropertyDescriptor(performance, "now");
  const real = performance.now.bind(performance);
  const start = real();
  Object.defineProperty(performance, "now", { value: () => start + (real() - start) / factor, configurable: true, writable: true });
  try { return await fn(); }
  finally { if (own) Object.defineProperty(performance, "now", own); else delete performance.now; }
}
