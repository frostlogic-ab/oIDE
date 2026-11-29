import { describe, expect, it } from 'vitest';
import { nextMorning, snoozeEnd, snoozedUntilOf } from './snooze';

const at = (h: number, m = 0, day = 15) => new Date(2026, 10, day, h, m, 0, 0).getTime();

describe('Do not disturb times', () => {
  it('1 and 4 hours from now', () => {
    expect(snoozeEnd('1h', at(10))).toBe(at(11));
    expect(snoozeEnd('4h', at(10, 30))).toBe(at(14, 30));
  });

  it('"until tomorrow" is the next 08:00 local time', () => {
    expect(nextMorning(at(14))).toBe(at(8, 0, 16));
    expect(nextMorning(at(23, 59))).toBe(at(8, 0, 16));
    // Before 08:00 it is this morning; at exactly 08:00 it is the next one.
    expect(nextMorning(at(2))).toBe(at(8));
    expect(nextMorning(at(8))).toBe(at(8, 0, 16));
    expect(snoozeEnd('tomorrow', at(14))).toBe(at(8, 0, 16));
  });

  it('reads the pause from settings only while it is in the future', () => {
    const s = (snoozedUntil: number) => ({ agents: { notifications: { snoozedUntil } } });
    expect(snoozedUntilOf(s(2000), 1000)).toBe(2000);
    expect(snoozedUntilOf(s(1000), 1000)).toBeUndefined();
    expect(snoozedUntilOf(s(0), 1000)).toBeUndefined();
    expect(snoozedUntilOf(null)).toBeUndefined();
  });
});
