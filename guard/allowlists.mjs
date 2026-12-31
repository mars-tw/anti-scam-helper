// 放行名單：預設全部是空的，守衛不會因為「知名網站」「官方邀請碼」「行業社群」自動放行任何東西。
// 要加自己的名單：把 guard/allowlists.example.json 複製成 guard/allowlists.json 再填（這個檔不進 git），重啟守衛生效。
// 也可以用環境變數 GUARD_ALLOWLISTS 指定別的路徑。檔案讀不到或格式不對，一律當成空的（寧可多問，不可錯放）。
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = process.env.GUARD_ALLOWLISTS || fileURLToPath(new URL("./allowlists.json", import.meta.url));
let data = {};
if (existsSync(path)) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed;
  } catch (error) {
    console.error(`放行名單讀取失敗，當成空的：${error?.message ?? error}`);
  }
}

/** 某一份放行名單；沒填就是空陣列。 */
export function allow(name) {
  const list = data[name];
  return Object.freeze(Array.isArray(list) ? list.filter((v) => (typeof v === "string" ? v.trim() !== "" : v && typeof v === "object")) : []);
}

/** 用名單裡的字組成不分大小寫的正規式；名單是空的就永遠不會命中。 */
export function allowRegex(name) {
  const words = allow(name).filter((w) => typeof w === "string").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return words.length ? new RegExp(words.join("|"), "i") : /(?!)/;
}

/** 給模型看的「這些算正常」說明，每行一句；沒填就不加。 */
export function allowNotes(name) {
  return allow(name).map((line) => `${line}\n`).join("");
}
