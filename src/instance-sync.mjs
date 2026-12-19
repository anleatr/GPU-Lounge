const INTERVAL = 10 * 60_000;
const CHECK = 15_000;

// UI polling may be suspended while the window is hidden. The service owns this timer.
// Read the latest successful snapshot on every check, including manual and clone reads.
export function scheduleInstanceSync({ session, latest, busy, sync }) {
  let timer, stopped = false, retry = null;
  function arm(delay = CHECK) {
    if (stopped) return;
    timer = setTimeout(tick, delay);
    timer.unref?.();
  }
  async function tick() {
    let delay = CHECK;
    try {
      const key = session();
      if (!key) { retry = null; return; }
      const now = Date.now();
      const last = latest();
      const next = last != null && last <= now ? last + INTERVAL : now;
      const due = retry?.key === key ? Math.max(next, retry.at) : next;
      if (due > now) { delay = Math.min(CHECK, due - now); return; }
      // Check between monitoring rounds instead of repeatedly hitting the same busy interval.
      if (busy()) { delay = 1250; return; }
      try {
        await sync();
        retry = null;
      } catch {
        // Keep the last known rows. A transient failure must not cause a request per UI poll.
        retry = { key, at: Date.now() + 60_000 };
      }
    } finally { arm(delay); }
  }
  arm();
  return () => { stopped = true; clearTimeout(timer); };
}
