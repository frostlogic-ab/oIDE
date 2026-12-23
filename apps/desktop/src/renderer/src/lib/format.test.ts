import { describe, expect, it } from 'vitest';
import { formatDay, formatResetIn, formatResetTime, formatResetWhen } from './format';

describe('formatResetTime', () => {
  const now = new Date(2026, 10, 24, 23, 30).getTime();
  it('shows only the time when the reset is less than 24 hours away, even past midnight', () => {
    const soon = new Date(2026, 10, 25, 0, 2).getTime();
    const text = formatResetTime(soon, now);
    expect(text).toBe(new Date(soon).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
    expect(text).not.toMatch(/Nov|Wed/);
  });
  it('adds the day when the reset is further away', () => {
    const later = new Date(2026, 10, 27, 9, 0).getTime();
    expect(formatResetTime(later, now)).toContain(',');
    expect(formatResetTime(later, now).length).toBeGreaterThan(formatResetTime(later - 3 * 86_400_000 + 3_600_000, now).length);
  });
});

describe('formatDay', () => {
  it('names today and yesterday (across a month), else the date, with the year when it is another', () => {
    const now = new Date(2026, 11, 1, 0, 5).getTime();
    expect(formatDay(new Date(2026, 11, 1, 23, 59).getTime(), now)).toBe('Today');
    expect(formatDay(new Date(2026, 10, 30, 0, 0).getTime(), now)).toBe('Yesterday');
    expect(formatDay(new Date(2026, 10, 29, 23, 59).getTime(), now)).not.toMatch(/Yesterday|2026/);
    expect(formatDay(new Date(2025, 11, 1).getTime(), now)).toContain('2025');
  });
});

describe('formatResetIn / formatResetWhen', () => {
  const now = new Date(2026, 10, 24, 12, 0).getTime();
  const MIN = 60_000;
  it('counts minutes, hours and days until the reset', () => {
    expect(formatResetIn(now + 20_000, now)).toBe('in 1 min');
    expect(formatResetIn(now - MIN, now)).toBe('in under a minute');
    expect(formatResetIn(now + 45 * MIN, now)).toBe('in 45 min');
    expect(formatResetIn(now + 130 * MIN, now)).toBe('in 2 h 10 min');
    expect(formatResetIn(now + 120 * MIN, now)).toBe('in 2 h');
    expect(formatResetIn(now + (3 * 24 + 4) * 60 * MIN, now)).toBe('in 3 d 4 h');
    expect(formatResetIn(now + 6 * 24 * 60 * MIN, now)).toBe('in 6 d');
  });
  it('puts the clock time first', () => {
    const at = now + 90 * MIN;
    expect(formatResetWhen(at, now)).toBe(`${formatResetTime(at, now)} (in 1 h 30 min)`);
  });
});
