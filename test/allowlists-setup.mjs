// npm test 用：測試驗的是「使用者有填名單」時的行為，名單在 test/fixtures/allowlists.json（只給測試，不是預設）。
import { fileURLToPath } from "node:url";
process.env.GUARD_ALLOWLISTS ??= fileURLToPath(new URL("./fixtures/allowlists.json", import.meta.url));
