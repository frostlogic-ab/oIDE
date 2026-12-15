import { describe, expect, it } from 'vitest';
import { StartupTimer } from './startup-timing.js';

const clock = (...times: number[]) => {
  let i = 0;
  return () => times[Math.min(i++, times.length - 1)]!;
};

describe('StartupTimer', () => {
  it('gives each phase the time since the previous mark, adding up to the total', () => {
    const timer = new StartupTimer({ start: 0, now: clock(100, 130, 1130, 1500) });
    expect(timer.mark('whenReady')).toBe(100);
    timer.mark('hardenApp');
    timer.mark('createServices');
    timer.mark('window');
    const s = timer.summary();
    expect(s.phases).toEqual([
      { phase: 'whenReady', ms: 100 },
      { phase: 'hardenApp', ms: 30 },
      { phase: 'createServices', ms: 1000 },
      { phase: 'window', ms: 370 },
    ]);
    expect(s.totalMs).toBe(1500);
    expect(s.phases.reduce((n, p) => n + p.ms, 0)).toBe(s.totalMs);
  });

  it('keeps a repeated mark name', () => {
    const timer = new StartupTimer({ start: 10, now: clock(20, 50, 60) });
    timer.mark('worktrees.prune/orphans');
    timer.mark('worktrees.prune/orphans');
    timer.mark('agents.restore');
    expect(timer.summary().phases).toEqual([
      { phase: 'worktrees.prune/orphans', ms: 10 },
      { phase: 'worktrees.prune/orphans', ms: 30 },
      { phase: 'agents.restore', ms: 10 },
    ]);
    expect(timer.summary().totalMs).toBe(50);
  });

  it('measures a span between two marks and writes a line of names and whole ms', () => {
    const timer = new StartupTimer({ start: 0, now: clock(5.4, 205.6, 905.2) });
    timer.mark('shellPath.apply');
    timer.mark('services.finish');
    timer.mark('window');
    expect(timer.between('shellPath.apply', 'window')).toBeCloseTo(899.8);
    expect(timer.between('shellPath.apply', 'missing')).toBeUndefined();
    expect(timer.line()).toBe('shellPath.apply 5 · services.finish 200 · window 700');
  });

  it('starts with an empty summary', () => {
    expect(new StartupTimer({ start: 0, now: () => 0 }).summary()).toEqual({ phases: [], totalMs: 0 });
  });
});
