import { describe, expect, it } from 'vitest';
import { AgentSpec, CliInfo, Settings, type InstalledExtension } from '@oide/protocol';
import { projects } from '../../lib/mock/fixtures';
import {
  FALLBACK_PRESETS,
  applyVersions,
  availableEfforts,
  availableModes,
  availableStrategies,
  buildSpec,
  defaultExtensions,
  initialForm,
  matchPreset,
  modelFor,
  slotVersion,
  slotsFromStrategy,
  strategySummary,
  accountOptions,
  accountResetHint,
  titleFromGoal,
  type SpawnForm,
} from './spawnModel';

const settings = Settings.parse({
  claude: { allowBypass: true },
  models: { presets: FALLBACK_PRESETS },
  agents: { notifications: {} },
  techniques: [
    { id: 'review', name: 'Adversarial review', text: 'Review.', placement: 'first-message', enabledByDefault: true },
    { id: 'docs', name: 'Docs', text: 'Docs.', placement: 'first-message', enabledByDefault: false },
    { id: 'gates', name: 'Gates', text: 'Gates.', placement: 'system-prompt', enabledByDefault: true },
  ],
  permissions: {},
  ui: {},
});

function form(patch: Partial<SpawnForm> = {}): SpawnForm {
  return { ...initialForm({ settings, projects, scope: 'all', params: {}, cli: null }), goal: 'Add a usage panel. It opens from the status bar.', ...patch };
}

describe('initialForm', () => {
  it('starts on Balanced (routed), Auto, the first project, techniques on by default', () => {
    const f = initialForm({ settings, projects, scope: 'billing-api', params: {}, cli: null });
    expect(f.kind).toBe('routed');
    expect(f.mode).toBe('auto');
    expect(f.projectId).toBe('billing-api');
    expect(f.techniques).toEqual({ review: true, docs: false, gates: true });
    expect(matchPreset(f.kind, f.slots, FALLBACK_PRESETS)).toBe('balanced');
  });

  it('pre-fills project and context chips from route params', () => {
    const f = initialForm({ settings, projects, scope: 'all', params: { projectId: 'docs-site', context: [{ kind: 'artifact', id: 'art-1', title: 'Main window v2' }] }, cli: null });
    expect(f.projectId).toBe('docs-site');
    expect(f.context).toEqual([{ kind: 'artifact', id: 'art-1', title: 'Main window v2' }]);
  });
});

describe('modelFor', () => {
  it('turns a version into its exact id and back, and Latest into the family alias', () => {
    expect(modelFor('opus', '5.6')).toBe('claude-opus-5-6');
    expect(modelFor('sonnet', '5.6')).toBe('claude-sonnet-5-6');
    expect(modelFor('sonnet', '5.5')).toBe('claude-sonnet-5-5');
    expect(modelFor('opus', 'latest')).toBe('opus');
    expect(slotVersion('claude-opus-5-6')).toBe('5.6');
  });
});

describe('buildSpec', () => {
  it('builds a valid routed AgentSpec with parallel attempts', () => {
    const res = buildSpec(form({ attempts: 3, context: [{ kind: 'file', path: 'src/shell/StatusBar.tsx' }] }), { allowBypass: true, techniqueOrder: ['review', 'docs', 'gates'], newId: () => 'grp-1' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(AgentSpec.parse(res.spec)).toEqual(res.spec);
    expect(res.spec).toMatchObject({
      projectId: 'oide',
      title: 'Add a usage panel',
      // The title is a stand-in from the goal: the agent is asked to name the task.
      autoTitle: true,
      goal: 'Add a usage panel. It opens from the status bar.',
      workIn: 'worktree-from-main',
      mode: 'auto',
      attempts: 3,
      attemptGroup: 'grp-1',
      techniques: ['review', 'gates'],
      context: [{ kind: 'file', path: 'src/shell/StatusBar.tsx' }],
      strategy: {
        kind: 'routed',
        lead: { model: 'opus', effort: 'high' },
        simple: { model: 'haiku', effort: 'low' },
        standard: { model: 'sonnet', effort: 'medium' },
        complex: { model: 'opus', effort: 'high' },
      },
    });
  });

  it('has no attempt group for a single attempt', () => {
    const res = buildSpec(form(), { allowBypass: false });
    expect(res.ok && res.spec.attemptGroup).toBe(undefined);
  });

  it('accepts Bypass in the project folder when Settings allow Bypass (ADR 0043)', () => {
    const res = buildSpec(form({ mode: 'bypassPermissions', workIn: 'project-folder' }), { allowBypass: true });
    expect(res.ok && res.spec.workIn).toBe('project-folder');
    expect(res.ok && res.spec.mode).toBe('bypassPermissions');
  });

  it('refuses Bypass when Settings › Allow Bypass is off', () => {
    const res = buildSpec(form({ mode: 'bypassPermissions' }), { allowBypass: false });
    expect(!res.ok && res.errors.mode).toMatch(/Allow Bypass/);
  });

  it('allows Bypass in a worktree when enabled', () => {
    const res = buildSpec(form({ mode: 'bypassPermissions', workIn: 'worktree-from-current' }), { allowBypass: true });
    expect(res.ok && res.spec.mode).toBe('bypassPermissions');
  });

  it('requires a goal and a project', () => {
    const res = buildSpec(form({ goal: '  ', projectId: '' }), { allowBypass: false });
    expect(!res.ok && Object.keys(res.errors).sort()).toEqual(['goal', 'projectId']);
  });

  it('puts a custom model on the lead as customModel', () => {
    const f = form({ kind: 'single' });
    f.slots = { ...f.slots, lead: { model: 'custom:m1', effort: 'high' } };
    const res = buildSpec(f, { allowBypass: false, customModels: [{ id: 'm1', name: 'local-coder', provider: 'local', model: 'qwen3-coder', hasKey: false, extraEnv: {} }] });
    expect(res.ok && res.spec).toMatchObject({ customModel: { id: 'm1' }, strategy: { kind: 'single', lead: { model: 'qwen3-coder' } } });
  });
});

describe('presets and summary', () => {
  it('switches to Custom when slots stop matching', () => {
    const slots = slotsFromStrategy(FALLBACK_PRESETS[1]!.strategy);
    expect(matchPreset('routed', slots, FALLBACK_PRESETS)).toBe('balanced');
    expect(matchPreset('routed', { ...slots, simple: { model: 'sonnet', effort: 'low' } }, FALLBACK_PRESETS)).toBe('custom');
    expect(matchPreset('single', slotsFromStrategy(FALLBACK_PRESETS[2]!.strategy), FALLBACK_PRESETS)).toBe('quality');
  });

  it('pinned versions still match their preset, and go to the spec as exact ids', () => {
    const slots = applyVersions(slotsFromStrategy(FALLBACK_PRESETS[1]!.strategy), { opus: '4.8' });
    expect(slots.lead.model).toBe('claude-opus-4-8');
    expect(slots.simple.model).toBe('haiku');
    expect(matchPreset('routed', slots, FALLBACK_PRESETS)).toBe('balanced');
  });

  it('summarizes like the canvas', () => {
    const slots = slotsFromStrategy(FALLBACK_PRESETS[1]!.strategy);
    expect(strategySummary('routed', slots)).toBe('Orchestrator Opus (high) · subagents routed Haiku / Sonnet / Opus');
    expect(strategySummary('single', slotsFromStrategy(FALLBACK_PRESETS[2]!.strategy))).toBe('Opus (max) for everything');
  });

  it('titles come from the first sentence of the goal', () => {
    expect(titleFromGoal('Fix the flaky invoice test. It fails at midnight.')).toBe('Fix the flaky invoice test');
    expect(titleFromGoal('x'.repeat(120))).toHaveLength(80);
  });
});

describe('CLI feature gating', () => {
  const cli = (features: Record<string, boolean>) => CliInfo.parse({ found: true, features });
  it('shows everything when the CLI is unknown', () => {
    expect(availableModes(null, true)).toEqual(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
    expect(availableEfforts(null)).toHaveLength(5);
    expect(availableStrategies(null)).toContain('routed');
  });
  it('hides Bypass unless allowed, and modes / efforts / routing the CLI lacks', () => {
    const c = cli({ effort: true, 'effort:low': true, 'effort:high': true, agents: false, 'mode:default': true, 'mode:plan': true, 'mode:auto': false, 'mode:bypassPermissions': true });
    expect(availableModes(c, false)).toEqual(['default', 'plan']);
    expect(availableModes(c, true)).toEqual(['default', 'plan', 'bypassPermissions']);
    expect(availableEfforts(c)).toEqual(['low', 'high']);
    expect(availableEfforts(cli({ effort: false, agents: true }))).toEqual([]);
    expect(availableStrategies(c)).not.toContain('routed');
    expect(initialForm({ settings, projects, scope: 'all', params: {}, cli: c }).mode).toBe('default');
  });
});

describe('defaultExtensions', () => {
  const ext = (id: string, o: Partial<InstalledExtension> = {}) =>
    ({
      id,
      disabledTools: [],
      manifest: { oide: { mcpServers: { s: { tools: { t: { risk: 'read' } } } } } },
      ...o,
    }) as unknown as InstalledExtension;
  const list = [ext('a'), ext('b'), ext('none', { manifest: { oide: { mcpServers: {} } } } as Partial<InstalledExtension>)];

  const on = new Set(['a', 'none']);

  it('offers extensions with tools, on when main says they are on for the project', () => {
    expect(defaultExtensions(list, on)).toEqual({ a: true, b: false });
  });

  it('starts from the last selection, falling back to the project default for new ones', () => {
    expect(defaultExtensions(list, on, { a: false, b: true, gone: true })).toEqual({ a: false, b: true });
    expect(defaultExtensions(list, on, { b: true })).toEqual({ a: true, b: true });
  });

  it('every offered one unticked is an exact, empty list', () => {
    const res = buildSpec(form({ extensions: { a: false, b: false } }), { allowBypass: false });
    expect(res.ok && res.spec).toMatchObject({ extensions: [], extensionsOnly: true });
  });

  it('none offered, or the list not known, leaves the project to decide', () => {
    const res = buildSpec(form({ extensions: {} }), { allowBypass: false });
    expect(res.ok && res.spec.extensions).toEqual([]);
    expect(res.ok && res.spec).not.toHaveProperty('extensionsOnly');
  });

  it('one ticked is that id alone', () => {
    const res = buildSpec(form({ extensions: { a: true, b: false } }), { allowBypass: false });
    expect(res.ok && res.spec.extensions).toEqual(['a']);
    expect(res.ok && res.spec).not.toHaveProperty('extensionsOnly');
  });
});

describe('accounts', () => {
  const accounts = { defaultLabel: 'Personal', list: [{ id: 'acc-work01', label: 'Work' }] };

  it('starts on the default account, or the Settings default while it exists', () => {
    expect(form().account).toBe('default');
    const withDefault = Settings.parse({ ...settings, accounts: { ...accounts, spawnDefault: 'acc-work01' } });
    expect(initialForm({ settings: withDefault, projects, scope: 'all', params: {}, cli: null }).account).toBe('acc-work01');
    const gone = Settings.parse({ ...settings, accounts: { ...accounts, list: [], spawnDefault: 'acc-work01' } });
    expect(initialForm({ settings: gone, projects, scope: 'all', params: {}, cli: null }).account).toBe('default');
  });

  it('sets accountId for an extra account only, never for a custom model, and refuses a removed one', () => {
    const ok = buildSpec(form({ account: 'acc-work01' }), { allowBypass: true, accounts });
    expect(ok.ok && ok.spec.accountId).toBe('acc-work01');
    const def = buildSpec(form(), { allowBypass: true, accounts });
    expect(def.ok && def.spec.accountId).toBeUndefined();
    const custom = form({ account: 'acc-work01' });
    custom.slots = { ...custom.slots, lead: { model: 'custom:cm' } };
    const cm = buildSpec(custom, { allowBypass: true, accounts, customModels: [{ id: 'cm', name: 'Local', provider: 'local', model: 'qwen', hasKey: false, extraEnv: {} }] });
    expect(cm.ok && cm.spec.accountId).toBeUndefined();
    const gone = buildSpec(form({ account: 'acc-gone01' }), { allowBypass: true, accounts });
    expect(gone.ok).toBe(false);
    expect(!gone.ok && gone.errors.account).toMatch(/removed/);
    // The Account select is hidden for a custom model, so a removed account must not block it.
    const customGone = form({ account: 'acc-gone01' });
    customGone.slots = { ...customGone.slots, lead: { model: 'custom:cm' } };
    const cg = buildSpec(customGone, { allowBypass: true, accounts, customModels: [{ id: 'cm', name: 'Local', provider: 'local', model: 'qwen', hasKey: false, extraEnv: {} }] });
    expect(cg.ok).toBe(true);
    expect(cg.ok && cg.spec.accountId).toBeUndefined();
    expect(cg.ok && cg.spec.customModel).toEqual({ id: 'cm' });
  });

  it('runs on the default account when the last extra account was removed (Spawn hides the picker then)', () => {
    const none = { defaultLabel: 'Personal', list: [] };
    const res = buildSpec(form({ account: 'acc-work01' }), { allowBypass: true, accounts: none });
    expect(res.ok).toBe(true);
    expect(res.ok && res.spec.accountId).toBeUndefined();
  });

  it('labels options with sign-in state, rate limits and the tightest live window', () => {
    const now = 1_000_000;
    const opts = accountOptions(accounts, [
      { accountId: 'default', label: 'Personal', signedIn: 'yes', windows: [{ window: 'seven_day', status: 'allowed', utilization: 0.3, resetsAt: now + 1, seenAt: now }, { window: 'five_hour', status: 'allowed', utilization: 0.9, resetsAt: now - 1, seenAt: now }], tokensToday: 0 },
      { accountId: 'acc-work01', label: 'Work', signedIn: 'yes', windows: [], rateLimitedUntil: now + 10, tokensToday: 0 },
    ], now);
    expect(opts).toEqual([
      { value: 'default', label: 'Personal · Week 30%' },
      { value: 'acc-work01', label: 'Work · rate limited' },
    ]);
  });

  it('shows both the session and the week when the CLI reported both, and their reset times as a hint', () => {
    const now = 1_000_000;
    const usage = [
      {
        accountId: 'default' as const,
        label: 'Personal',
        signedIn: 'yes' as const,
        windows: [
          { window: 'seven_day', status: 'allowed', utilization: 0.3, resetsAt: now + 3 * 86_400_000, seenAt: now },
          { window: 'seven_day_opus', status: 'allowed', utilization: 0.95, resetsAt: now + 3 * 86_400_000, seenAt: now },
          { window: 'five_hour', status: 'allowed', utilization: 0.01, resetsAt: now + 3_600_000, seenAt: now },
        ],
        tokensToday: 0,
      },
      { accountId: 'acc-work01' as const, label: 'Work', signedIn: 'yes' as const, windows: [], rateLimitedUntil: now + 10, tokensToday: 0 },
    ];
    // A per-model week closer to its limit than both gets its own entry; a lower one would not.
    expect(accountOptions(accounts, usage, now)[0]).toEqual({ value: 'default', label: 'Personal · Session 1% · Week 30% · Week (Opus) 95%' });
    const calmer = [{ ...usage[0]!, windows: usage[0]!.windows.map((w) => (w.window === 'seven_day_opus' ? { ...w, utilization: 0.2 } : w)) }];
    expect(accountOptions(accounts, calmer, now)[0]).toEqual({ value: 'default', label: 'Personal · Session 1% · Week 30%' });
    const hint = accountResetHint(usage, 'default', now);
    expect(hint).toMatch(/^Session resets .+ · Week resets .+, .+ · Week \(Opus\) resets /);
    expect(accountResetHint(usage, 'acc-work01', now)).toMatch(/^Rate limited · resets /);
    expect(accountResetHint(usage, 'acc-gone01' as never, now)).toBe('');
  });
});
