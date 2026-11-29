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
