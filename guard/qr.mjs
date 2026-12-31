// 在本機解讀圖片裡的 QR code（免費、不送出圖片），並分辨是不是 LINE 群組／社群邀請或加好友連結。
import jpeg from "jpeg-js";
import jsQR from "jsqr";
import omggif from "omggif";
import pngjs from "pngjs";

const { PNG } = pngjs;

function decodeImage(mime, bytes) {
  if (mime === "image/jpeg") {
    const image = jpeg.decode(bytes, { useTArray: true, maxResolutionInMP: 40, maxMemoryUsageInMB: 256 });
    return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.length) };
  }
  if (mime === "image/png") {
    const image = PNG.sync.read(bytes);
    return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.length) };
  }
  if (mime === "image/gif") {
    const reader = new omggif.GifReader(bytes);
    const data = new Uint8ClampedArray(reader.width * reader.height * 4);
    reader.decodeAndBlitFrameRGBA(0, data);
    return { width: reader.width, height: reader.height, data };
  }
  return undefined;
}

/** 縮成一半（2×2 取平均）：大張照片裡的小 QR code，縮小後反而較容易被找到。 */
function half(image) {
  const width = Math.floor(image.width / 2);
  const height = Math.floor(image.height / 2);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < 4; c += 1) {
        const at = (dy, dx) => image.data[((y * 2 + dy) * image.width + (x * 2 + dx)) * 4 + c];
        data[(y * width + x) * 4 + c] = (at(0, 0) + at(0, 1) + at(1, 0) + at(1, 1)) / 4;
      }
    }
  }
  return { width, height, data };
}

/** 依比例縮小（scale < 1），每個新像素取原圖對應區塊的平均。 */
function resize(image, scale) {
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.floor(y / scale);
    const y1 = Math.max(y0 + 1, Math.min(image.height, Math.floor((y + 1) / scale)));
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.floor(x / scale);
      const x1 = Math.max(x0 + 1, Math.min(image.width, Math.floor((x + 1) / scale)));
      const sum = [0, 0, 0, 0];
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          for (let c = 0; c < 4; c += 1) sum[c] += image.data[(sy * image.width + sx) * 4 + c];
        }
      }
      const count = (y1 - y0) * (x1 - x0);
      for (let c = 0; c < 4; c += 1) data[(y * width + x) * 4 + c] = sum[c] / count;
    }
  }
  return { width, height, data };
}

/** 換一組亮度權重，讓彩色背景下的 QR 有另一種二值化結果。 */
function qrGray(image) {
  const data = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < data.length; i += 4) {
    const gray = Math.round(image.data[i] * 0.299 + image.data[i + 1] * 0.587 + image.data[i + 2] * 0.114);
    data[i] = data[i + 1] = data[i + 2] = gray;
    data[i + 3] = 255;
  }
  return { width: image.width, height: image.height, data };
}

function qrCrop(image, x, y, width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * image.width + x) * 4;
    data.set(image.data.subarray(start, start + width * 4), row * width * 4);
  }
  return { width, height, data };
}

/** 雙線性放大；縮圖用的 resize() 不適用於此。 */
function qrUpscale(image, scale) {
  const width = Math.round(image.width * scale);
  const height = Math.round(image.height * scale);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.max(0, Math.min(image.height - 1, (y + 0.5) * image.height / height - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(image.height - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < width; x += 1) {
      const sx = Math.max(0, Math.min(image.width - 1, (x + 0.5) * image.width / width - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(image.width - 1, x0 + 1), fx = sx - x0;
      const at = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        const top = image.data[(y0 * image.width + x0) * 4 + c] * (1 - fx) + image.data[(y0 * image.width + x1) * 4 + c] * fx;
        const bottom = image.data[(y1 * image.width + x0) * 4 + c] * (1 - fx) + image.data[(y1 * image.width + x1) * 4 + c] * fx;
        data[at + c] = top * (1 - fy) + bottom * fy;
      }
      data[at + 3] = 255;
    }
  }
  return { width, height, data };
}

/** 每次只建立下一張候選圖；找到 QR 後不再裁切或放大。 */
function* qrRetries(image) {
  yield qrGray(image);
  for (const ratio of [0.7, 0.5]) {
    const width = Math.floor(image.width * ratio), height = Math.floor(image.height * ratio);
    yield qrCrop(image, Math.floor((image.width - width) / 2), Math.floor((image.height - height) / 2), width, height);
  }
  // 每塊各佔寬高的 2/3，兼顧角落與跨越中線的小 QR。
  const width = Math.floor(image.width * 2 / 3), height = Math.floor(image.height * 2 / 3);
  for (const y of [0, image.height - height]) {
    for (const x of [0, image.width - width]) yield qrCrop(image, x, y, width, height);
  }
  const long = Math.max(image.width, image.height);
  // 只放大小圖，最多 2 倍且長邊不超過 1024，限制無 QR 時的掃描成本。
  if (long <= 960) {
    const up = qrUpscale(image, Math.min(2, 1024 / long));
    yield up;
    const data = new Uint8ClampedArray(up.data);
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c += 1) data[i + c] = Math.round((data[i + c] - 128) * 1.3 + 128);
    }
    yield { width: up.width, height: up.height, data };
  }
}

/** 回傳圖片中 QR code 的文字內容；沒有或無法解讀時回 undefined。 */
export function readQr(mime, bytes) {
  const deadline = performance.now() + 3000;
  let image;
  try { image = decodeImage(mime, bytes); } catch { return undefined; }
  if (!image) return undefined;
  // 原尺寸掃大照片很慢（數十秒），先縮到長邊 1600 以內再掃，找不到再縮一次。
  while (Math.max(image.width, image.height) > 1600) image = half(image);
  const base = image;
  // 包含原路徑最多 2 次、灰階 1 次、裁切 6 次、放大 2 次，總計最多 11 次。
  let attempts = 0;
  const maxAttempts = 11;
  const scan = (candidate) => {
    if (attempts >= maxAttempts || candidate.width < 50 || candidate.height < 50) return undefined;
    attempts += 1;
    return jsQR(candidate.data, candidate.width, candidate.height, { inversionAttempts: "attemptBoth" })?.data;
  };
  for (let attempt = 0; attempt < 2 && image.width >= 50 && image.height >= 50; attempt += 1) {
    const found = scan(image);
    if (found) return found;
    if (Math.max(image.width, image.height) < 800) break;
    image = half(image);
  }
  if (base.width < 50 || base.height < 50) return undefined;
  const retries = qrRetries(base);
  // 原全圖路徑不受時間預算截斷；重試在 3 秒預算內才啟動下一次掃描。
  // jsQR 是同步呼叫，已開始的一次仍須跑完，因此另以次數和尺寸限制成本。
  while (attempts < maxAttempts && performance.now() < deadline) {
    const next = retries.next();
    if (next.done || performance.now() >= deadline) break;
    const found = scan(next.value);
    if (found) return found;
  }
  return undefined;
}

/**
 * 縮成長邊不超過 maxSide 的 JPEG（base64），給看圖模型用：CPU 上的小模型看小圖快很多。
 * 無法解讀時回 undefined。
 */
export function shrinkForModel(mime, bytes, maxSide = 768) {
  let image = decodeImage(mime, bytes);
  if (!image) return undefined;
  // 先對半縮到兩倍以內（快），再精準縮到 maxSide：縮過頭的話，圖中小字模型就讀不出來。
  while (Math.max(image.width, image.height) > maxSide * 2) image = half(image);
  if (Math.max(image.width, image.height) > maxSide) image = resize(image, maxSide / Math.max(image.width, image.height));
  const encoded = jpeg.encode({ data: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.length), width: image.width, height: image.height }, 85);
  return { mime: "image/jpeg", base64: Buffer.from(encoded.data).toString("base64"), width: image.width, height: image.height };
}

// Grok CLI 把圖片 base64 放進 --prompt-json 這一個命令列參數。
// Linux 單一參數上限是 MAX_ARG_STRLEN = 32 * PAGE_SIZE（4 KiB 頁面就是 131072，含結尾 NUL，所以最多 131071 字元）；
// 官方 Image Understanding 雖可到 20MiB，但從 CLI 送圖會先撞上這個參數上限，不是 20MiB。
// 100_000 預留給 JSON 包紙與使用者提示；130_000 是整段 --prompt-json 的安全上限（低於 131071）。
// 768 與現行 vision.maxSide／shrinkForModel 預設一致（xAI 以 448px 圖塊計 token，768 約兩塊，夠讀截圖文字）。
export const GROK_IMAGE_MAX_SIDE = 768;
export const GROK_IMAGE_MAX_BASE64 = 100_000;
export const GROK_IMAGE_MAX_PROMPT_JSON = 130_000;

function encodeJpeg(image, quality) {
  const encoded = jpeg.encode({ data: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.length), width: image.width, height: image.height }, quality);
  const data = Buffer.from(encoded.data);
  return { mime: "image/jpeg", base64: data.toString("base64"), width: image.width, height: image.height, quality, bytes: data.length };
}

/** 長邊縮到 maxSide 以內（先對半再精準縮，與 shrinkForModel 同一作法）。 */
function scaleToMaxSide(image, maxSide) {
  let out = image;
  while (Math.max(out.width, out.height) > maxSide * 2) out = half(out);
  if (Math.max(out.width, out.height) > maxSide) out = resize(out, maxSide / Math.max(out.width, out.height));
  return out;
}

/**
 * 把圖縮到長邊與 base64 長度上限內，轉成 JPEG，給 Grok CLI 用。
 * 先縮到 maxSide，再依品質 80→40、長邊 640／512／384 迴圈壓；品質不低於 40、長邊不小於 minSide（預設 384，再小截圖文字會糊）。
 * 解碼失敗或怎麼壓都超過上限時回 undefined。
 */
export function shrinkToBudget(mime, bytes, { maxSide = GROK_IMAGE_MAX_SIDE, maxBase64 = GROK_IMAGE_MAX_BASE64, qualities = [80, 70, 60, 50, 40], minSide = 384 } = {}) {
  let image;
  try { image = decodeImage(mime, bytes); } catch { return undefined; }
  if (!image) return undefined;
  try {
    image = scaleToMaxSide(image, maxSide);
    const long = Math.max(image.width, image.height);
    const sides = [long];
    for (const side of [640, 512, 384]) {
      if (side < long && side >= minSide) sides.push(side);
    }
    let current = image;
    for (const side of sides) {
      if (Math.max(current.width, current.height) > side) current = scaleToMaxSide(current, side);
      for (const quality of qualities) {
        const out = encodeJpeg(current, quality);
        if (out.base64.length <= maxBase64) return out;
      }
    }
  } catch { return undefined; }
  return undefined;
}

/**
 * 送給 Grok CLI 前的壓縮：已在 base64 上限內就原樣回傳（不重編碼）；否則 shrinkToBudget。
 * 沒有圖、解碼失敗或壓不進上限時回 undefined（呼叫端走原本的 IMAGE_TOO_LARGE fallback）。
 */
export function compressImageForGrok(image, { maxSide = GROK_IMAGE_MAX_SIDE, maxBase64 = GROK_IMAGE_MAX_BASE64 } = {}) {
  if (!image?.base64) return undefined;
  if (image.base64.length <= maxBase64) return image;
  let bytes;
  try { bytes = Buffer.from(image.base64, "base64"); } catch { return undefined; }
  return shrinkToBudget(image.mime, bytes, { maxSide, maxBase64 });
}

const LINE_INVITE = /(^|\/\/|\.)(line\.me\/(R\/)?ti\/(g2?|p)\/|line\.me\/R\/(ti|nv|oaMessage)|lin\.ee\/|liff\.line\.me\/|qr-official\.line\.me\/|page\.line\.me\/|openchat\.line\.me\/[a-z]{2}\/(cover|join)|square\.line\.me\/)|^line:\/\/(ti|nv|msg)\//i;

/** QR 內容是 LINE 群組、社群、好友或官方帳號的邀請連結。 */
export function isLineInvite(text) {
  return LINE_INVITE.test(text);
}

// ── 本群／別群 ─────────────────────────────────────────────
const SQUARE_TICKET = /^(?:https?:\/\/)?(?:[\w-]+\.)*line\.me\/(?:R\/)?ti\/g2\/([\w-]{4,100})|^(?:https?:\/\/)?openchat\.line\.me\/[a-z]{2}(?:-[a-z]{2,4})?\/(?:cover|join)\/([\w-]{4,100})/i;

/** 社群（OpenChat）邀請碼：line.me/ti/g2/<碼>、openchat.line.me/<地區>/cover|join/<碼>。一般群組 ti/g/ 與加好友不算（回 undefined）。 */
export function squareTicket(text) {
  const match = String(text ?? "").trim().match(SQUARE_TICKET);
  return match ? match[1] ?? match[2] : undefined;
}

/**
 * QR 連結是不是本群（同一個社群）自己的：
 * 1. 和本群現有邀請連結的邀請碼相同 → own（via: "own-link"）
 * 2. 是社群邀請碼：反查所屬社群，和本群同一個社群 → own（"lookup"）；別的社群 → other（"lookup"）
 * 3. 一般群組 ti/g/、加好友、查不到 → unknown（交給既有白名單與覆核流程）。
 * own：{ squareMid?, links: [] }；lookup(ticket) → { squareMid } | undefined（查無）| 丟錯（無法確認）。
 */
export async function classifyQrOrigin(content, { own, lookup } = {}) {
  const ticket = squareTicket(content);
  if (!ticket) return { origin: "unknown", via: "not-square" };
  const ownTickets = new Set((own?.links ?? []).map(squareTicket).filter(Boolean));
  if (ownTickets.has(ticket)) return { origin: "own", via: "own-link" };
  if (!own?.squareMid || typeof lookup !== "function") return { origin: "unknown", via: "no-own-info" };
  let found;
  try { found = await lookup(ticket); } catch { return { origin: "unknown", via: "lookup-failed" }; }
  if (!found?.squareMid) return { origin: "unknown", via: "lookup-not-found" };
  return found.squareMid === own.squareMid ? { origin: "own", via: "lookup" } : { origin: "other", via: "lookup" };
}

/** 覆核提示：只有確認是別的社群才寫「不是本社群自己的連結」。 */
export function qrReviewContext(origin) {
  if (origin === "other") return "一般成員（非管理員）在本社群貼出一張截圖，截圖裡的 QR code 解碼後是 LINE 社群邀請連結，已向 LINE 查證屬於別的社群（不是本社群）。請判斷這是否為引流詐騙。";
  return "一般成員（非管理員）在本社群貼出一張截圖，截圖裡的 QR code 解碼後是 LINE 群組／社群／加好友邀請連結；無法確認是不是本社群自己的連結（也可能是本群正式邀請）。請判斷這是否為引流詐騙，證據不足時回 UNSURE。";
}
