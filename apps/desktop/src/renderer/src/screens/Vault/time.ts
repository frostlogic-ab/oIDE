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

/** "Today", "Yesterday", "9 Dec", or "9 Dec 2025" when that was another year. */
function dayName(d: Date, now: number): string {
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
}

/** The heading of a day in the log. */
export const dayHeading = (ts: number, now = Date.now()): string => dayName(new Date(ts), now);
/** "13:48". */
export const clockTime = (ts: number): string => clock(new Date(ts));

/** "at 13:48", "yesterday at 09:02" or "on 9 Dec 2025 at 16:20". */
export function whenText(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const day = dayName(d, now);
  return `${day === 'Today' ? '' : day === 'Yesterday' ? 'yesterday ' : `on ${day} `}at ${clock(d)}`;
}

/** "13:20" today, else "yesterday", "12 Dec" or "12 Dec 2025": for "since …". */
export function sinceDay(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const day = dayName(d, now);
  return day === 'Today' ? clock(d) : day === 'Yesterday' ? 'yesterday' : day;
}

/** In the list: "Used 13:48", "Used yesterday", "Used 9 Dec" or "Never used". */
export const usedText = (ts: number | undefined, now = Date.now()): string => (ts === undefined ? 'Never used' : `Used ${sinceDay(ts, now)}`);

/** "Today 13:48", "Yesterday 09:02" or "9 Dec 16:20". */
export function dayAndTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  return `${dayName(d, now)} ${clock(d)}`;
}

/** In a sentence: "today 13:48", "yesterday 09:02" or "9 Dec 16:20". */
export const usedWhen = (ts: number, now = Date.now()): string => dayAndTime(ts, now).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase());
