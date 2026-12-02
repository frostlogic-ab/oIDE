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

describe('Settings › agents.landing (Open pull requests on their own, ADR 0038)', () => {
  it('is off by default, also for settings saved before it existed', () => {
    expect(Settings.parse(base).agents.landing).toEqual({ openPr: 'never', autoMerge: {}, keepCurrent: false, localMerge: {}, keepBoth: {} });
    expect(Settings.parse({ ...base, agents: { notifications: {}, landing: { openPr: 'verified' } } }).agents.landing.autoMerge).toEqual({});
    expect(Settings.parse({ ...base, agents: { notifications: {}, landing: { openPr: 'verified' } } }).agents.landing.localMerge).toEqual({});
  });

  it('keeping both sides of add/add conflicts: on for every project not listed, false turns it off', () => {
    const s = Settings.parse({ ...base, agents: { notifications: {}, landing: { keepBoth: { p1: false } } } });
    expect(s.agents.landing.keepBoth).toEqual({ p1: false });
    expect(Settings.parse({ ...base, agents: { notifications: {}, landing: { openPr: 'verified' } } }).agents.landing.keepBoth).toEqual({});
    expect(Settings.safeParse({ ...base, agents: { notifications: {}, landing: { keepBoth: { p1: 'off' } } } }).success).toBe(false);
  });

  it('local landing: per project, merge and push both off by default', () => {
    const s = Settings.parse({ ...base, agents: { notifications: {}, landing: { localMerge: { p1: { on: true } } } } });
    expect(s.agents.landing.localMerge).toEqual({ p1: { on: true, push: false } });
    expect(Settings.safeParse({ ...base, agents: { notifications: {}, landing: { localMerge: { p1: { on: 'yes' } } } } }).success).toBe(false);
  });

  it('auto-merge through the forge: per project, off, squash and guarded by default', () => {
    const s = Settings.parse({ ...base, agents: { notifications: {}, landing: { autoMerge: { p1: { on: true } } } } });
    expect(s.agents.landing.autoMerge).toEqual({ p1: { on: true, method: 'squash', withoutRequiredChecks: false, holdWhileMainRed: true } });
    expect(Settings.safeParse({ ...base, agents: { notifications: {}, landing: { autoMerge: { p1: { on: true, method: 'octopus' } } } } }).success).toBe(false);
  });

  it('keeps "verified" and refuses anything else', () => {
    expect(Settings.parse({ ...base, agents: { notifications: {}, landing: { openPr: 'verified' } } }).agents.landing.openPr).toBe('verified');
    expect(Settings.safeParse({ ...base, agents: { notifications: {}, landing: { openPr: 'always' } } }).success).toBe(false);
  });
});

describe('Settings › ui.tipsSeen (one-time teaching tips)', () => {
  it('is empty by default, also for settings saved before it existed', () => {
    expect(Settings.parse(base).ui.tipsSeen).toEqual([]);
  });

  it('keeps ids it does not know (a newer build) and drops bad entries and duplicates', () => {
    const ui = { tipsSeen: ['spawn.minimized', 'future.tip', 'spawn.minimized', 42, 'Bad Id', ''] };
    expect(Settings.parse({ ...base, ui }).ui.tipsSeen).toEqual(['spawn.minimized', 'future.tip']);
  });

  it('does not fail the rest of ui when the list is malformed', () => {
    const s = Settings.parse({ ...base, ui: { accent: '#7FC8A9', tipsSeen: 'nope' } });
    expect(s.ui).toMatchObject({ accent: '#7FC8A9', tipsSeen: [] });
  });
});
