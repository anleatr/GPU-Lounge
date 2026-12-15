const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const BEIJING = 8 * 60 * MINUTE;
const CHECK_INTERVAL = 15_000;

// 与 Cost 日历统一使用北京时间。按当前时间重新计算，唤醒或重启后只补一次最新账单。
export function scheduleDailyBills({ account, cached, busy, sync }) {
  let timer, stopped = false, retry = null;

  async function check() {
    const now = Date.now();
    const due = Math.floor((now + BEIJING) / DAY) * DAY - BEIJING + 5 * MINUTE;
    if (now < due || busy()) return;
    const owner = account();
    if (!owner) return;
    const snapshot = cached();
    if (snapshot?.owner === owner && snapshot.checkedAt >= due) return;
    if (retry?.owner === owner && retry.due === due && now < retry.at) return;
    try {
      await sync();
      retry = null;
    } catch {
      // 不打断用户或覆盖旧账单。首次失败等 15 分钟，持续失败时每小时重试。
      const delay = retry?.owner === owner && retry.due === due ? 60 : 15;
      retry = { owner, due, at: Date.now() + delay * MINUTE };
    }
  }

  function arm() {
    if (stopped) return;
    timer = setTimeout(async () => {
      try { await check(); } finally { arm(); }
    }, CHECK_INTERVAL - Date.now() % CHECK_INTERVAL);
    timer.unref?.();
  }
  arm();
  return () => { stopped = true; clearTimeout(timer); };
}
