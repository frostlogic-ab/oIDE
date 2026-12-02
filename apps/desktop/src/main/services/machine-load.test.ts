import type { CpuInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { cpuLoadSampler } from './machine-load.js';

const cpu = (busy: number, idle: number): CpuInfo => ({ model: 'x', speed: 1, times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } });

describe('cpuLoadSampler', () => {
  it('is the share of CPU time not idle since the last sample, across cores', () => {
    let now = 0;
    let times = [cpu(0, 0), cpu(0, 0)];
    const load = cpuLoadSampler({ cpus: () => times, now: () => now, minIntervalMs: 1000 });
    times = [cpu(900, 100), cpu(500, 500)];
    now = 1000;
    expect(load()).toBeCloseTo(0.7);
    // Too soon after the last sample: the last value.
    times = [cpu(900, 1100), cpu(500, 1500)];
    now = 1500;
    expect(load()).toBeCloseTo(0.7);
    now = 2000;
    expect(load()).toBe(0);
  });

  it('after a long quiet spell it does not average it in: unknown, then the fresh window', () => {
    let now = 0;
    let times = [cpu(0, 0)];
    const load = cpuLoadSampler({ cpus: () => times, now: () => now, maxWindowMs: 15_000 });
    // An idle hour, then 30 s at full load: over the whole hour that would read about 0.01.
    times = [cpu(30_000, 3_570_000)];
    now = 3_600_000;
    expect(load()).toBeUndefined();
    times = [cpu(35_000, 3_570_000)];
    now = 3_605_000;
    expect(load()).toBe(1);
  });
});
