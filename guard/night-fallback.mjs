// 夜間備援（2026-12-24，維護者）：主模型額度確定用完、其他模型也都確定不能用時，把訊息交給雲端判讀，當場等答案。
// 第一層問 claude（Claude 雲端任務，主機上的觸發服務負責叫它），覆核問 dot（GPT）。答案只當成模型的判定，處置照守衛原本的規則，備援沒有任何管理權。
//   放件：<dir>/inbox/<編號>.json，入口程式（dot-gateway）收走後排進佇列。
//   收判定：<dir>/ready-verdicts.jsonl，入口程式往後附加，這裡只讀新增的部分。
// 文字由呼叫端先去識別化，聊天室和發言者只給短雜湊。等不到就回 undefined，守衛照原本「模型不可用」處理；晚到的判定只記錄。
import { createHash, randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERDICTS = new Set(["SCAM", "UNSURE", "OK"]);
/** 判定的模型名稱：給守衛判斷是哪一家、是不是強模型（policy.mjs modelFamily）。 */
const MODELS = { claude: "claude-sonnet-5-6", dot: "gpt-dot" };
const LATE_MS = 6 * 3_600_000; // 晚到的判定最多記這麼久
const hash = (value) => createHash("sha256").update(String(value ?? "")).digest("hex").slice(0, 16);

export class NightFallback {
  /** timeoutMs 等答案的上限；reuseMs 內同一段文字沿用答案；連續 missLimit 次等不到，暫停 pauseMs 不再等。 */
  constructor({ dir, timeoutMs = 45_000, pollMs = 250, reuseMs = 30 * 60_000, pauseMs = 10 * 60_000, missLimit = 2, now = Date.now, onLate = () => {} }) {
    Object.assign(this, { timeoutMs, reuseMs, pauseMs, missLimit, now, onLate });
    this.inbox = join(dir, "inbox");
    this.verdictFile = join(dir, "ready-verdicts.jsonl");
    this.waiting = new Map(); // 編號 → { judge, key, at, done }；done＝還在等的人，晚到的沒有
    this.recent = new Map(); // 判讀者＋文字雜湊 → { at, answer }
    this.misses = {};
    this.pausedUntil = {};
    mkdirSync(this.inbox, { recursive: true, mode: 0o700 });
    this.offset = this.#size(); // 啟動前的判定不看
    this.timer = setInterval(() => { if (this.waiting.size) this.poll(); }, pollMs);
    this.timer.unref?.();
  }

  close() { clearInterval(this.timer); }

  /** 問一次，回傳 { verdict, model, ms }；等不到、暫停中回 undefined。同一段文字洗版到好幾個群只問一次。 */
  ask(judge, { text, hosts = [], chatId, senderId, score }) {
    const at = this.now(), key = `${judge} ${hash(text)}`, known = this.recent.get(key);
    if (known && at - known.at < this.reuseMs) return known.answer;
    if (at < (this.pausedUntil[judge] ?? 0)) return Promise.resolve(undefined);
    const itemId = `gf-${at}-${randomBytes(4).toString("hex")}`;
    this.#put(itemId, {
      itemId, judge, createdAt: new Date(at).toISOString(), chatPrefix: `c-${hash(chatId).slice(0, 8)}`, senderPrefix: `u-${hash(senderId).slice(0, 8)}`,
      messageType: hosts.length ? "link" : "text", snippet: String(text ?? "").slice(0, 1500), urls: hosts.slice(0, 5), ruleScore: score,
      triggerReason: "quota_exhausted_all_fallbacks_unavailable", testMode: false, status: "pending",
    });
    const answer = new Promise((resolve) => {
      const timer = setTimeout(() => this.#miss(itemId, resolve), this.timeoutMs);
      this.waiting.set(itemId, { judge, key, at, done: (got) => { clearTimeout(timer); resolve(got); } });
    });
    this.recent.set(key, { at, answer });
    if (this.recent.size > 500) this.recent.delete(this.recent.keys().next().value);
    return answer;
  }

  /** 讀新的判定，交給還在等的人；晚到的只通知 onLate。 */
  poll() {
    for (const [id, job] of this.waiting) if (!job.done && this.now() - job.at > LATE_MS) this.waiting.delete(id);
    const size = this.#size();
    if (size < this.offset) this.offset = 0; // 檔案被換掉：從頭讀，處理過的編號已不在 waiting，不會重複
    if (size <= this.offset) return;
    const buffer = Buffer.alloc(size - this.offset), fd = openSync(this.verdictFile, "r");
    try { readSync(fd, buffer, 0, buffer.length, this.offset); } finally { closeSync(fd); }
    const end = buffer.lastIndexOf(10) + 1; // 只讀到最後一個換行，還沒寫完的那行下次再讀
    this.offset += end;
    for (const line of buffer.subarray(0, end).toString("utf8").split("\n")) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const job = this.waiting.get(row?.itemId);
      if (!job || !VERDICTS.has(row.verdict)) continue;
      this.waiting.delete(row.itemId);
      const got = { verdict: row.verdict, model: MODELS[job.judge] ?? "none", ms: this.now() - job.at };
      this.misses[job.judge] = 0;
      this.pausedUntil[job.judge] = 0;
      if (job.done) job.done(got);
      else { this.recent.set(job.key, { at: this.now(), answer: Promise.resolve(got) }); this.onLate({ itemId: row.itemId, judge: job.judge, ...got }); }
    }
  }

  #miss(itemId, resolve) {
    const job = this.waiting.get(itemId);
    job.done = undefined;
    this.recent.delete(job.key);
    this.misses[job.judge] = (this.misses[job.judge] ?? 0) + 1;
    if (this.misses[job.judge] >= this.missLimit) this.pausedUntil[job.judge] = this.now() + this.pauseMs;
    resolve(undefined);
  }

  #put(itemId, item) { // 先寫暫存檔再改名，入口程式不會讀到寫一半的
    const temp = join(this.inbox, `.${itemId}.tmp`);
    writeFileSync(temp, JSON.stringify(item), { mode: 0o600 });
    renameSync(temp, join(this.inbox, `${itemId}.json`));
  }

  #size() { try { return statSync(this.verdictFile).size; } catch { return 0; } }
}
