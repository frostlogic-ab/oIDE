/** "14m", "1h 05m", "2d". */
export function formatDuration(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d`;
}

/** "12s", "1m 12s", "1h 05m": a running command's elapsed or remaining time. */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** "980", "18k", "1.3M", "19B". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  if (n < 999_950_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
}

/**
 * "4:00 PM" when the reset is less than 24 hours away (a plan's session window always is),
 * otherwise "Mon 30 Nov, 9:00 AM". Keeps the status bar and the tile short.
 */
export function formatResetTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const soon = Math.abs(ts - now) < 24 * 60 * 60_000;
  return soon ? time : `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

/** "Today", "Yesterday", "Monday, 21 December" (with the year when it is another one): a day in a long thread. */
export function formatDay(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
}

/** "in 45 min", "in 2 h 10 min", "in 3 d 4 h": how long until a plan window resets. */
export function formatResetIn(ts: number, now = Date.now()): string {
  const m = Math.max(0, Math.ceil((ts - now) / 60_000));
  if (m < 1) return 'in under a minute';
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `in ${h} h ${m % 60} min` : `in ${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `in ${d} d ${h % 24} h` : `in ${d} d`;
}

/** "4:00 PM (in 2 h 10 min)": the reset time with how far away it is. */
export function formatResetWhen(ts: number, now = Date.now()): string {
  return `${formatResetTime(ts, now)} (${formatResetIn(ts, now)})`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "45m", "5 h", "2.5 d": a lead or waiting time at a glance (Usage › Flow, the board header). */
export function flowDuration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = ms / 3_600_000;
  if (h < 48) return `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)} h`;
  const d = h / 24;
  return `${d < 10 ? Math.round(d * 10) / 10 : Math.round(d)} d`;
}

/** "40 s", "6 min", "1 h 10 min": how long a setup takes (readiness panel, Usage › Flow). Shared with main's readiness. */
export { setupDuration } from '@oide/protocol';

/** The board header's flow line: "Last 30 days: 14 shipped · median 5 h from approval to merge". Undefined with nothing shipped. */
export function boardFlowLine(f: { shipped: number; medianLeadMs?: number; leadFrom?: 'approval' | 'start' | 'mixed' }): string | undefined {
  if (f.shipped <= 0) return undefined;
  const from = f.leadFrom === 'approval' ? 'approval' : f.leadFrom === 'start' ? 'start' : 'approval or start';
  const lead = f.medianLeadMs !== undefined ? ` · median ${flowDuration(f.medianLeadMs)} from ${from} to merge` : '';
  return `Last 30 days: ${f.shipped} shipped${lead}`;
}
