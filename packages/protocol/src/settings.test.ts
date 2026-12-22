import { describe, expect, it } from 'vitest';
import { type AutopilotModels, GATE_BATCH_AUTO_CAP, LANDING_BATCH_DEFAULT, LANDING_MODES, Settings, autopilotExtensionsFor, autopilotExtensionsValue, autopilotModelsValue, forgeAutoMergeOn, gateBatchCap, gateBatchOf, landingBatchOf, landingModeOf, migrateLandingModes, notificationsPausedUntil } from './settings.js';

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

describe('notificationsPausedUntil (Do not disturb)', () => {
  it('is the end of the pause while it is in the future, else undefined', () => {
    expect(notificationsPausedUntil({ snoozedUntil: 2000 }, 1000)).toBe(2000);
    expect(notificationsPausedUntil({ snoozedUntil: 1000 }, 1000)).toBeUndefined();
    expect(notificationsPausedUntil({ snoozedUntil: 0 }, 1000)).toBeUndefined();
    expect(notificationsPausedUntil({}, 1000)).toBeUndefined();
    expect(notificationsPausedUntil(undefined)).toBeUndefined();
    expect(notificationsPausedUntil(Settings.parse(base).agents.notifications)).toBeUndefined();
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

describe('Settings › agents.verification.gateBatch (gate batches, ADR 0050)', () => {
  it('is auto for a project with no entry, also for settings saved before it existed', () => {
    expect(Settings.parse(base).agents.verification.gateBatch).toEqual({});
    expect(gateBatchOf(Settings.parse(base), 'p1')).toBe('auto');
    expect(gateBatchCap(gateBatchOf(Settings.parse(base), 'p1'))).toBe(GATE_BATCH_AUTO_CAP);
    expect(GATE_BATCH_AUTO_CAP).toBe(6);
  });

  it('returns the stored value otherwise, and 1 turns batching off', () => {
    const s = Settings.parse({ ...base, agents: { notifications: {}, verification: { gateBatch: { p1: 1, p2: 10, p3: 'auto' } } } });
    expect([gateBatchOf(s, 'p1'), gateBatchOf(s, 'p2'), gateBatchOf(s, 'p3'), gateBatchOf(s, 'p4')]).toEqual([1, 10, 'auto', 'auto']);
    expect([gateBatchCap(1), gateBatchCap(10), gateBatchCap('auto')]).toEqual([1, 10, 6]);
  });

  it('refuses anything but auto or a whole number from 1 to 10', () => {
    for (const bad of [0, 1.5, 11, '4', 'off', null]) expect(Settings.safeParse({ ...base, agents: { notifications: {}, verification: { gateBatch: { p1: bad } } } }).success).toBe(false);
  });
});

describe('Settings › agents.landing (Open pull requests on their own, ADR 0038)', () => {
  it('is off by default, also for settings saved before it existed', () => {
    expect(Settings.parse(base).agents.landing).toEqual({ mode: {}, openPr: 'never', autoMerge: {}, keepCurrent: false, localMerge: {}, batch: {}, keepBoth: {} });
    expect(Settings.parse({ ...base, agents: { notifications: {}, landing: { openPr: 'verified' } } }).agents.landing.autoMerge).toEqual({});
    expect(Settings.parse({ ...base, agents: { notifications: {}, landing: { openPr: 'verified' } } }).agents.landing.localMerge).toEqual({});
  });

  it('keeping both sides of add/add conflicts: on for every project not listed, false turns it off', () => {
    const s = Settings.parse({ ...base, agents: { notifications: {}, landing: { keepBoth: { p1: false } } } });
    expect(s.agents.landing.keepBoth).toEqual({ p1: false });
    expect(Settings.parse({ ...base, agents: { notifications: {}, landing: { openPr: 'verified' } } }).agents.landing.keepBoth).toEqual({});
    expect(Settings.safeParse({ ...base, agents: { notifications: {}, landing: { keepBoth: { p1: 'off' } } } }).success).toBe(false);
  });

  it('local landing: how many Verified changes are checked together, per project, 4 unless chosen', () => {
    expect(landingBatchOf(Settings.parse(base), 'p1')).toBe(LANDING_BATCH_DEFAULT);
    expect(LANDING_BATCH_DEFAULT).toBe(4);
    const s = Settings.parse({ ...base, agents: { notifications: {}, landing: { batch: { p1: 1 } } } });
    expect([landingBatchOf(s, 'p1'), landingBatchOf(s, 'p2')]).toEqual([1, 4]);
    for (const bad of [0, 1.5, 11, '4']) expect(Settings.safeParse({ ...base, agents: { notifications: {}, landing: { batch: { p1: bad } } } }).success).toBe(false);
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

describe('Settings › agents.landing.mode (How work lands, ADR 0038 amendment "One choice per project")', () => {
  const parse = (landing: Record<string, unknown>) => Settings.parse({ ...base, agents: { notifications: {}, landing } });

  it('is Manual for every project by default, and only the three modes are accepted', () => {
    const s = Settings.parse(base);
    expect(s.agents.landing.mode).toEqual({});
    expect(landingModeOf(s, 'p1')).toBe('manual');
    expect(landingModeOf(parse({ mode: { p1: 'merge_main' } }), 'p1')).toBe('merge_main');
    expect(Settings.safeParse({ ...base, agents: { notifications: {}, landing: { mode: { p1: 'both' } } } }).success).toBe(false);
    // One value per project: the two landing paths can never both be on.
    expect(LANDING_MODES).toEqual(['manual', 'pull_request', 'merge_main']);
  });

  it('forge auto-merge applies unless the project merges into main itself', () => {
    const am = { p1: { on: true } };
    expect(forgeAutoMergeOn(parse({ mode: { p1: 'pull_request' }, autoMerge: am }), 'p1')).toBe(true);
    // A switch left on from before still asks for PRs a person opens under Manual, as it did.
    expect(forgeAutoMergeOn(parse({ autoMerge: am }), 'p1')).toBe(true);
    expect(forgeAutoMergeOn(parse({ mode: { p1: 'merge_main' }, autoMerge: am }), 'p1')).toBe(false);
    expect(forgeAutoMergeOn(parse({ mode: { p1: 'pull_request' } }), 'p1')).toBe(false);
  });

  describe('migrateLandingModes', () => {
    const migrate = (landing: Record<string, unknown>, ids: string[]) => {
      const s = parse(landing);
      const patch = migrateLandingModes(s, ids);
      return patch ? Settings.parse({ ...s, agents: { ...s.agents, landing: { ...s.agents.landing, ...patch.agents.landing, mode: { ...s.agents.landing.mode, ...(patch.agents.landing.mode as object) }, localMerge: { ...s.agents.landing.localMerge, ...Object.fromEntries(Object.entries(patch.agents.landing.localMerge as object).map(([k, v]) => [k, { ...s.agents.landing.localMerge[k], ...v }])) } } } }) : s;
    };

    it('nothing to migrate: nothing changes', () => {
      expect(migrateLandingModes(parse({}), ['p1'])).toBeUndefined();
      expect(migrateLandingModes(parse({ localMerge: { p1: { push: true } } }), ['p1'])).toBeUndefined();
    });

    it('global Open pull requests on, queue off: Pull request; queue on: Merge into main; else Manual', () => {
      const s = migrate({ openPr: 'verified', localMerge: { p2: { on: true, push: false }, p3: { on: false, push: true } } }, ['p1', 'p2', 'p3']);
      expect(landingModeOf(s, 'p1')).toBe('pull_request');
      expect(landingModeOf(s, 'p2')).toBe('merge_main');
      expect(landingModeOf(s, 'p3')).toBe('pull_request');
      // "and push" is kept as it was: no project changes behaviour on upgrade.
      expect(s.agents.landing.localMerge.p2).toEqual({ on: false, push: false });
      expect(s.agents.landing.localMerge.p3).toEqual({ on: false, push: true });
      // The old switches are off now: a project opened later starts on Manual, and running it again changes nothing.
      expect(s.agents.landing.openPr).toBe('never');
      expect(landingModeOf(s, 'later')).toBe('manual');
      expect(migrateLandingModes(s, ['p1', 'p2', 'p3', 'later'])).toBeUndefined();
    });

    it('without the global switch, only projects with the queue on move; the rest stay Manual', () => {
      const s = migrate({ localMerge: { p1: { on: true, push: true }, closed: { on: true } } }, ['p1', 'p2']);
      expect(s.agents.landing.mode).toEqual({ p1: 'merge_main', closed: 'merge_main' });
      expect(landingModeOf(s, 'p2')).toBe('manual');
      expect(s.agents.landing.localMerge.p1).toEqual({ on: false, push: true });
    });

    it('a mode a person already chose wins', () => {
      const s = migrate({ openPr: 'verified', mode: { p1: 'manual' }, localMerge: { p2: { on: true } } }, ['p1', 'p2']);
      expect(landingModeOf(s, 'p1')).toBe('manual');
      expect(landingModeOf(s, 'p2')).toBe('merge_main');
    });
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

describe('Settings › artifacts.keepVersions (Versions kept per artifact, ADR 0051)', () => {
  it('is 50 for settings saved before it existed, with or without an artifacts object', () => {
    expect(Settings.parse(base).artifacts.keepVersions).toBe(50);
    expect(Settings.parse({ ...base, artifacts: { allowedHosts: ['fonts.example.com'] } }).artifacts).toEqual({ allowedHosts: ['fonts.example.com'], keepVersions: 50 });
  });

  it("keeps 'all' and whole numbers from 5 to 1000", () => {
    for (const keepVersions of ['all', 5, 10, 50, 1000] as const)
      expect(Settings.parse({ ...base, artifacts: { keepVersions } }).artifacts.keepVersions).toBe(keepVersions);
  });

  it('refuses anything else', () => {
    for (const keepVersions of [4, 0, -1, 1001, 10.5, '50', 'none', null, Number.POSITIVE_INFINITY, Number.NaN])
      expect(Settings.safeParse({ ...base, artifacts: { keepVersions } }).success, String(keepVersions)).toBe(false);
  });
});

describe("Settings › agents.autopilot.models (the model Autopilot's builders start with)", () => {
  const withModels = (models: unknown) => ({ ...base, agents: { notifications: {}, autopilot: { models } } });

  it('is empty by default, also for settings saved before it existed', () => {
    expect(Settings.parse(base).agents.autopilot.models).toEqual({});
    expect(Settings.parse({ ...base, agents: { notifications: {}, autopilot: { triage: false } } }).agents.autopilot).toMatchObject({ triage: false, models: {} });
  });

  it('keeps each value, and refuses a null, an empty slug and an unknown effort', () => {
    const own: AutopilotModels = { presetId: 'cheap', model: { model: 'opus', effort: 'max' }, codex: 'gpt-5.5', antigravity: 'gemini-3-pro' };
    expect(Settings.parse(withModels({ p1: own })).agents.autopilot.models).toEqual({ p1: own });
    for (const bad of [{ presetId: null }, { codex: '' }, { antigravity: 'x'.repeat(201) }, { model: { model: 'opus', effort: 'huge' } }]) expect(Settings.safeParse(withModels({ p1: bad })).success).toBe(false);
  });

  it('is recorded as an enum value: the default, a built-in preset, or own', () => {
    const value = (own: AutopilotModels) => autopilotModelsValue(Settings.parse(withModels({ p1: own })), 'p1');
    expect([value({}), value({ presetId: 'quality' }), value({ presetId: 'mine' }), value({ presetId: 'cheap', model: { model: 'opus' } }), value({ codex: 'gpt-5.5' })]).toEqual(['project_default', 'quality', 'own', 'own', 'own']);
    expect(autopilotModelsValue(Settings.parse(base), 'p1')).toBe('project_default');
  });
});

describe("Settings › agents.autopilot.extensions (the extensions Autopilot's builders may use)", () => {
  const withExtensions = (extensions: unknown) => ({ ...base, agents: { notifications: {}, autopilot: { extensions } } });

  it('is empty by default, also for settings saved before it existed: every extension on for the project', () => {
    expect(Settings.parse(base).agents.autopilot.extensions).toEqual({});
    const old = Settings.parse({ ...base, agents: { notifications: {}, autopilot: { triage: false } } });
    expect(old.agents.autopilot).toMatchObject({ triage: false, extensions: {} });
    expect(autopilotExtensionsFor(old, 'p1')).toBeUndefined();
    expect(autopilotExtensionsValue(old, 'p1')).toBe('all');
  });

  it('keeps an empty list apart from no list, and refuses anything but ids', () => {
    const s = Settings.parse(withExtensions({ p1: [], p2: ['a', 'b'] }));
    expect([autopilotExtensionsFor(s, 'p1'), autopilotExtensionsFor(s, 'p2'), autopilotExtensionsFor(s, 'p3')]).toEqual([[], ['a', 'b'], undefined]);
    expect([autopilotExtensionsValue(s, 'p1'), autopilotExtensionsValue(s, 'p2')]).toEqual([0, 2]);
    for (const bad of [null, 'a', [''], [1]]) expect(Settings.safeParse(withExtensions({ p1: bad })).success).toBe(false);
  });
});
