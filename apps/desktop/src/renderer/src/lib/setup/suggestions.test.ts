import { describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNT, Settings, poolMemberKey, poolMembers, type CliInfo, type PoolMember, type SetupAnswers } from '@oide/protocol';
import { poolFound, type PoolInfo } from '../autopilotPool';
import { seedLibrarySettings } from '../mock/library';
import { patchOf, suggestions, type SuggestionId } from './suggestions';

type Tree = Record<string, unknown>;
const isTree = (v: unknown): v is Tree => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Main's deep merge: objects merge, everything else replaces. */
const merge = (a: Tree, b: Tree): Tree => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isTree(v) && isTree(a[k]) ? merge(a[k], v) : v;
  return out;
};
const given = (patch: Tree = {}): Settings => Settings.parse(merge(seedLibrarySettings(Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} })), patch));

const cli = (p: Partial<CliInfo> = {}): CliInfo => ({ found: true, inTestedRange: true, signedIn: 'yes', features: {}, ...p });
/** Only Claude Code, on one account. */
const ONE: PoolInfo = { usage: [], claude: cli(), codex: null, antigravity: null, now: 0 };
const WITH_CODEX: PoolInfo = { ...ONE, codex: cli({ provider: 'codex' }) };

const list = (answers: SetupAnswers, settings = given(), info = ONE) => suggestions(answers, settings, info);
const ids = (...args: Parameters<typeof list>) => list(...args).map((s) => s.id);
const find = (id: SuggestionId, ...args: Parameters<typeof list>) => list(...args).find((s) => s.id === id);

/** Answers that suggest nothing. */
const NONE: SetupAnswers = { subs: ['claude'], multi: false, work: 'one', land: 'manual', care: 'balance' };

describe('each answer and what it suggests', () => {
  it('answers that match the defaults suggest nothing', () => {
    expect(list(NONE, given(), WITH_CODEX)).toEqual([]);
  });

  it.each([
    [['codex'], 'Codex', 'codex'],
    [['antigravity'], 'Antigravity', 'antigravity'],
    [['antigravity', 'codex'], 'Antigravity', 'antigravity'],
  ] as const)('subscriptions %j without Claude: the first one as the CLI for new agents', (subs, want, provider) => {
    expect(list({ ...NONE, subs: [...subs] })).toMatchObject([{ id: 'provider', want, on: false, patch: { spawn: { defaultProvider: provider } } }]);
  });

  it.each([[['claude']], [['claude', 'codex']], [[]], [undefined]] as const)('subscriptions %j: no CLI suggested', (subs) => {
    expect(ids({ ...NONE, subs: subs && [...subs] })).toEqual([]);
  });

  it.each([
    ['auto', 'balance', true, true],
    ['auto', 'mistakes', true, true],
    ['auto', undefined, true, true],
    ['auto', 'plan', false, false],
    ['many', 'balance', true, false],
    ['many', 'plan', false, false],
    ['one', 'balance', false, false],
    ['one', 'mistakes', false, false],
    [undefined, 'plan', false, false],
  ] as const)('work %s, care %s: reviewer %s, four agents %s', (work, care, reviewer, four) => {
    const got = list({ ...NONE, work, care });
    expect(got.some((s) => s.id === 'reviewer')).toBe(reviewer);
    expect(got.some((s) => s.id === 'max_running')).toBe(four);
  });

  it('says what the reviewer and the fourth agent save', () => {
    expect(find('reviewer', { ...NONE, work: 'many' })).toMatchObject({ want: 'on', on: false, why: expect.stringContaining('You run several agents at once'), patch: { agents: { verification: { reviewer: true } } } });
    expect(find('reviewer', { ...NONE, work: 'auto' })?.why).toContain('Autopilot works while you are away');
    expect(find('max_running', { ...NONE, work: 'auto' })).toMatchObject({ want: '4', on: false, patch: { agents: { maxRunning: 4 } } });
  });

  it.each([
    ['pull_request', true],
    ['merge_main', true],
    ['manual', false],
    [undefined, false],
  ] as const)('work lands %s: keep branches current %s', (land, suggested) => {
    expect(list({ ...NONE, land })).toMatchObject(suggested ? [{ id: 'keep_current', want: 'on', on: false, patch: { agents: { landing: { keepCurrent: true } } } }] : []);
  });

  it('catching mistakes: Quality, and Bypass off', () => {
    expect(list({ ...NONE, care: 'mistakes' })).toMatchObject([
      { id: 'focus', want: 'Quality', on: false, patch: { models: { defaultPresetId: 'quality' } } },
      { id: 'bypass', want: 'off', on: false, patch: { claude: { allowBypass: false } } },
    ]);
  });

  it('making the plan last: Cheap, and nothing that uses more of it', () => {
    expect(list({ ...NONE, work: 'auto', care: 'plan' })).toMatchObject([{ id: 'focus', want: 'Cheap', on: false, patch: { models: { defaultPresetId: 'cheap' } } }]);
  });

  it('Bypass off takes a Bypass default mode back to Auto', () => {
    expect(find('bypass', { ...NONE, care: 'mistakes' }, given({ claude: { defaultMode: 'bypassPermissions' } }))?.patch).toEqual({ claude: { allowBypass: false, defaultMode: 'auto' } });
  });
});

describe('skipped questions', () => {
  it('all of them: as for agents on their own', () => {
    expect(ids({})).toEqual(['reviewer', 'max_running']);
    expect(ids({}, given(), WITH_CODEX)).toEqual(['reviewer', 'max_running', 'autopilot_pick']);
  });

  it('only how agents work: the other answers still count', () => {
    expect(ids({ subs: ['codex'], land: 'merge_main', care: 'mistakes' })).toEqual(['provider', 'reviewer', 'max_running', 'keep_current', 'focus', 'bypass']);
  });
});

describe('Least usage and its pool', () => {
  const AUTO: SetupAnswers = { ...NONE, work: 'auto' };
  const accounts = { accounts: { list: [{ id: 'acc-work01', label: 'Work' }] } };
  const keys = (pool: readonly PoolMember[]) => pool.map(poolMemberKey);
  /** The pool Autopilot has once the suggestion is used. */
  const after = (settings: Settings, info: PoolInfo) => {
    const s = find('autopilot_pick', AUTO, settings, info)!;
    const next = Settings.parse(merge(settings, s.patch));
    expect(next.agents.autopilot.pick).toBe('least_usage');
    expect(find('autopilot_pick', AUTO, next, info)?.on).toBe(true);
    return keys(poolMembers(next, poolFound(info)));
  };

  it('comes with every sign-in, so Autopilot has two or more to pick from', () => {
    expect(find('autopilot_pick', AUTO, given(), WITH_CODEX)).toMatchObject({ want: 'Least usage', on: false, why: expect.stringContaining('You have 2 sign-ins') });
    expect(after(given(), WITH_CODEX)).toEqual([`claude:${DEFAULT_ACCOUNT}`, 'codex']);
    expect(after(given(accounts), { ...WITH_CODEX, antigravity: cli({ provider: 'antigravity' }) })).toEqual([`claude:${DEFAULT_ACCOUNT}`, 'claude:acc-work01', 'codex', 'antigravity']);
  });

  it('the pick alone would leave Autopilot with one', () => {
    expect(poolMembers(given({ agents: { autopilot: { pick: 'least_usage' } } }), poolFound(WITH_CODEX))).toHaveLength(1);
    expect(find('autopilot_pick', AUTO, given({ agents: { autopilot: { pick: 'least_usage' } } }), WITH_CODEX)?.on).toBe(false);
  });

  it.each([
    ['one sign-in', AUTO, ONE],
    ['a second CLI that is signed out', AUTO, { ...ONE, codex: cli({ signedIn: 'no' }) }],
    ['a second CLI while Claude Code is not installed', AUTO, { ...WITH_CODEX, claude: cli({ found: false }) }],
    ['a CLI that has not answered yet', AUTO, { ...WITH_CODEX, antigravity: undefined }],
    ['agents side by side', { ...NONE, work: 'many' }, WITH_CODEX],
  ] as Array<[string, SetupAnswers, PoolInfo]>)('is not suggested with %s', (_, answers, info) => {
    expect(ids(answers, given(), info)).not.toContain('autopilot_pick');
  });

  it('also when the plan has to last: it only spreads the work', () => {
    expect(ids({ ...AUTO, care: 'plan' }, given(), WITH_CODEX)).toEqual(['autopilot_pick', 'focus']);
  });

  it('keeps the two or more sign-ins the person chose before', () => {
    const chosen = given({ ...accounts, agents: { autopilot: { pick: 'round_robin', pool: [{ provider: 'claude', account: 'acc-work01' }, { provider: 'codex' }] } } });
    expect(after(chosen, WITH_CODEX)).toEqual(['claude:acc-work01', 'codex']);
    expect(find('autopilot_pick', AUTO, chosen, WITH_CODEX)?.why).toContain('You chose 2 sign-ins');
  });
});

describe('settings that are there already or go further', () => {
  const EVERY: SetupAnswers = { subs: ['codex'], work: 'auto', land: 'pull_request', care: 'mistakes' };

  it('one patch with every suggestion puts all of them in use', () => {
    const before = given({ claude: { defaultMode: 'bypassPermissions' } });
    const all = list(EVERY, before, WITH_CODEX);
    expect(all.map((s) => [s.id, s.on])).toEqual((['provider', 'reviewer', 'max_running', 'autopilot_pick', 'keep_current', 'focus', 'bypass'] as const).map((id) => [id, false]));
    expect(patchOf(all)).toEqual({
      spawn: { defaultProvider: 'codex' },
      agents: { verification: { reviewer: true }, maxRunning: 4, autopilot: { pick: 'least_usage', pool: [{ provider: 'claude', account: DEFAULT_ACCOUNT }, { provider: 'codex' }] }, landing: { keepCurrent: true } },
      models: { defaultPresetId: 'quality' },
      claude: { allowBypass: false, defaultMode: 'auto' },
    });
    expect(list(EVERY, Settings.parse(merge(before, patchOf(all))), WITH_CODEX).every((s) => s.on)).toBe(true);
  });

  it('a stricter person is never moved down or loosened', () => {
    const strict = given({ claude: { allowBypass: false }, agents: { maxRunning: 6, verification: { reviewer: true }, landing: { keepCurrent: true } }, models: { defaultPresetId: 'quality' } });
    const all = list({ ...EVERY, subs: ['claude'] }, strict);
    expect(all).toHaveLength(5);
    expect(all.filter((s) => !s.on)).toEqual([]);
    // Nor is what they switched on taken back when the plan has to last.
    expect(ids({ ...NONE, work: 'auto', care: 'plan' }, strict)).toEqual(['focus']);
  });

  it.each([
    [2, false],
    [3, false],
    [4, true],
    [6, true],
  ])('Max running %i: in use %s', (maxRunning, on) => {
    expect(find('max_running', EVERY, given({ agents: { maxRunning } }))?.on).toBe(on);
  });

  it('a default CLI they have a subscription for stays', () => {
    expect(find('provider', { subs: ['antigravity', 'codex'] }, given({ spawn: { defaultProvider: 'codex' } }))?.on).toBe(true);
  });
});
