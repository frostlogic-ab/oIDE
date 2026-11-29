import { describe, expect, it } from 'vitest';
import { Settings } from './settings.js';

const base = { claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} };

describe('Settings › agents.notifications', () => {
  it('defaults the new switches on, and Do not disturb off', () => {
    const n = Settings.parse(base).agents.notifications;
    expect(n).toMatchObject({ needsPermission: true, hasQuestion: true, readyForReview: true, error: true, badge: true, snoozedUntil: 0 });
  });

  it('keeps question notifications off for settings saved when one switch covered both', () => {
    const old = { ...base, agents: { notifications: { needsPermission: false, readyForReview: true, error: true } } };
    expect(Settings.parse(old).agents.notifications.hasQuestion).toBe(false);
  });

  it('a stored hasQuestion wins over that migration', () => {
    const saved = { ...base, agents: { notifications: { needsPermission: false, hasQuestion: true } } };
    expect(Settings.parse(saved).agents.notifications.hasQuestion).toBe(true);
  });
});

describe('Settings › agents.autoFixPrs (Fix pull requests on their own)', () => {
  it('is on for conflicts and CI by default, also for settings saved before it existed', () => {
    expect(Settings.parse(base).agents.autoFixPrs).toEqual({ conflicts: true, ci: true });
  });

  it('keeps a switch turned off', () => {
    expect(Settings.parse({ ...base, agents: { notifications: {}, autoFixPrs: { ci: false } } }).agents.autoFixPrs).toEqual({ conflicts: true, ci: false });
  });
});
