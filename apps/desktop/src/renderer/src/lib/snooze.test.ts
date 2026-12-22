import { describe, expect, it } from 'vitest';
import { nextMorning, snoozeEnd } from '@oide/protocol';
import { snoozedUntilOf } from './snooze';

const at = (h: number, m = 0, day = 15) => new Date(2026, 10, day, h, m, 0, 0).getTime();

describe('Do not disturb times', () => {
  it('1 and 4 hours from now', () => {
    expect(snoozeEnd('1h', at(10))).toBe(at(11));
    expect(snoozeEnd('4h', at(10, 30))).toBe(at(14, 30));
  });

  it('a length in minutes, as the orchestrator gives it', () => {
    expect(snoozeEnd({ minutes: 45 }, at(10))).toBe(at(10, 45));
    expect(snoozeEnd({ minutes: 60 }, at(10))).toBe(snoozeEnd('1h', at(10)));
  });

  it('"until tomorrow" is 08:00 local time on the next calendar day', () => {
    expect(nextMorning(at(14))).toBe(at(8, 0, 16));
    expect(nextMorning(at(23, 59))).toBe(at(8, 0, 16));
    // Also before 08:00 (tomorrow, not this morning) and at exactly 08:00.
    expect(nextMorning(at(2))).toBe(at(8, 0, 16));
    expect(nextMorning(at(8))).toBe(at(8, 0, 16));
    // Month end and a daylight saving change (the day is 23 or 25 hours long) still land on 08:00.
    expect(nextMorning(new Date(2026, 9, 31, 20).getTime())).toBe(new Date(2026, 10, 1, 8).getTime());
    expect(nextMorning(new Date(2026, 2, 28, 22).getTime())).toBe(new Date(2026, 2, 29, 8).getTime());
    expect(nextMorning(new Date(2026, 9, 24, 22).getTime())).toBe(new Date(2026, 9, 25, 8).getTime());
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
