const clock = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Undefined for a time of today. */
const dayOf = (d: Date, now: number) => (d.toDateString() === new Date(now).toDateString() ? undefined : d.toLocaleDateString([], { day: 'numeric', month: 'short' }));

/** "08:31", or "21 Dec, 08:31" when that was not today. */
export function sinceTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const day = dayOf(d, now);
  return day ? `${day}, ${clock(d)}` : clock(d);
}

/** "at 08:12", or "on 21 Dec at 08:12" when that was not today. */
export function atTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const day = dayOf(d, now);
  return day ? `on ${day} at ${clock(d)}` : `at ${clock(d)}`;
}
