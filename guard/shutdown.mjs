// 守衛被 systemd 停止（SIGTERM）或 Ctrl-C（SIGINT）時的關閉流程（11/28 查 WS_CLOSED：舊版直接 process.exit(0)，
// LINE 服務只看到沒有 close frame 的斷線，日誌記成 WS_CLOSED bot code=1006，和真的斷線分不開）。
// 先存社群參考資料（照舊），再對 LINE 服務送正常關閉（1001 "guard restart"），收到對方 close 就結束；
// 最多等 delayMs（預設 300 ms）就一定結束，不會卡住 systemd 停止。只改關閉方式，不改任何判斷流程。
export function installGracefulShutdown({ proc = process, getWs, save, openState = 1, delayMs = 300, exit = (code) => proc.exit(code), signals = ["SIGINT", "SIGTERM"] } = {}) {
  let started = false;
  const handler = () => {
    if (started) return;
    started = true;
    try { save?.(); } catch {}
    let finished = false;
    let timer;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      exit(0);
    };
    let ws;
    try { ws = getWs?.(); } catch {}
    try {
      if (!ws || ws.readyState !== openState) return finish();
      ws.once?.("close", finish);
      ws.close(1001, "guard restart");
    } catch {
      return finish();
    }
    timer = setTimeout(finish, delayMs);
  };
  for (const signal of signals) proc.on(signal, handler);
  return handler;
}
