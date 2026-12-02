import { cpus as osCpus, type CpuInfo } from 'node:os';

/**
 * How busy the machine's CPUs are, for ChecksService's capacity check (wiki verification.md ›
 * Overloaded machine). `os.loadavg()` is always 0 on Windows, so this compares the CPU time counters of
 * `os.cpus()` between two calls: the share of time not idle since the last sample, 0..1 across all
 * cores.
 *
 * - Calls closer together than `minIntervalMs` return the last value (a too-short window is noise).
 * - A window longer than `maxWindowMs` would average a quiet hour with the last busy seconds, so the
 *   sampler starts a new window instead and returns `undefined` (not known yet): the caller looks again
 *   a few seconds later, on a fresh window.
 */
export function cpuLoadSampler(opts: { cpus?: () => CpuInfo[]; now?: () => number; minIntervalMs?: number; maxWindowMs?: number } = {}): () => number | undefined {
  const read = opts.cpus ?? osCpus;
  const now = opts.now ?? Date.now;
  const minInterval = opts.minIntervalMs ?? 1000;
  const maxWindow = opts.maxWindowMs ?? 15_000;
  const totals = () => {
    let busy = 0;
    let all = 0;
    for (const c of read()) {
      const t = c.times;
      const sum = t.user + t.nice + t.sys + t.idle + t.irq;
      all += sum;
      busy += sum - t.idle;
    }
    return { busy, all };
  };
  let prev = totals();
  let prevAt = now();
  let last: number | undefined;
  return () => {
    const at = now();
    const window = at - prevAt;
    if (window < minInterval) return last;
    const cur = totals();
    const all = cur.all - prev.all;
    const busy = cur.busy - prev.busy;
    prev = cur;
    prevAt = at;
    // Too long since the last sample: what it would say is stale. A new window starts now.
    if (window > maxWindow) {
      last = undefined;
      return undefined;
    }
    if (all > 0) last = Math.min(1, Math.max(0, busy / all));
    return last;
  };
}
