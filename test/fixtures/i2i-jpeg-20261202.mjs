// 測試用假 JPEG（程式產生，非真人照片）：smooth＝平滑漸層（壓得下去）、noise＝雜訊（壓不下去）。
import jpeg from '../../guard/node_modules/jpeg-js/index.js';
export function makeJpeg(kind, side = 600) {
  const data = Buffer.alloc(side * side * 4);
  let seed = 12345;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const o = (y * side + x) * 4;
    if (kind === 'noise') { seed = (seed * 1103515245 + 12345) & 0x7fffffff; data[o] = seed & 255; data[o + 1] = (seed >> 8) & 255; data[o + 2] = (seed >> 16) & 255; }
    else { data[o] = (x * 255) / side; data[o + 1] = (y * 255) / side; data[o + 2] = 128; }
    data[o + 3] = 255;
  }
  return Buffer.from(jpeg.encode({ data, width: side, height: side }, kind === 'noise' ? 95 : 98).data);
}
