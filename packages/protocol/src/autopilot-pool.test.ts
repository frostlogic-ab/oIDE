import { describe, expect, it } from 'vitest';
import { AUTOPILOT_POOL_MAX, chooseAccount, poolMemberAccount, poolMemberKey, poolMembers, type PoolMember, type PoolVerdict } from './autopilot-pool.js';
import { Settings } from './settings.js';

const base = { claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} };
const ALL = { codex: true, antigravity: true };
const NONE = { codex: false, antigravity: false };

function settings(o: { pool?: PoolMember[]; pick?: string; defaultProvider?: string; spawnDefault?: string; list?: string[] } = {}): Settings {
  return Settings.parse({
    ...base,
    agents: { notifications: {}, autopilot: { ...(o.pool ? { pool: o.pool } : {}), ...(o.pick ? { pick: o.pick } : {}) } },
    accounts: { list: (o.list ?? ['acc-second1', 'acc-third11']).map((id) => ({ id, label: id })), ...(o.spawnDefault ? { spawnDefault: o.spawnDefault } : {}) },
    spawn: { defaultProvider: o.defaultProvider ?? 'claude' },
  });
}

const A: PoolMember = { provider: 'claude', account: 'default' };
const B: PoolMember = { provider: 'claude', account: 'acc-second1' };
const C: PoolMember = { provider: 'codex' };
const G: PoolMember = { provider: 'antigravity' };

describe('Settings › agents.autopilot pool and pick', () => {
  it('a settings file without pool or pick parses to spawn_default and no pool', () => {
    const a = Settings.parse(base).agents.autopilot;
    expect(a.pick).toBe('spawn_default');
    expect(a.pool).toBeUndefined();
    const saved = Settings.parse({ ...base, agents: { notifications: {}, autopilot: { usageCeiling: 0.5, fixMain: {} } } }).agents.autopilot;
    expect(saved).toMatchObject({ usageCeiling: 0.5, pick: 'spawn_default' });
    expect(saved.pool).toBeUndefined();
  });

  it('keeps a pool and a pick', () => {
    const a = settings({ pool: [A, B, C, G], pick: 'round_robin' }).agents.autopilot;
    expect(a.pool).toEqual([A, B, C, G]);
    expect(a.pick).toBe('round_robin');
  });

  it('refuses duplicates, an account on a non-Claude member, an unknown pick and too many members', () => {
    const parse = (autopilot: unknown) => Settings.safeParse({ ...base, agents: { notifications: {}, autopilot } }).success;
    expect(parse({ pool: [A, B] })).toBe(true);
    expect(parse({ pool: [A, { provider: 'claude' }] })).toBe(false);
    expect(parse({ pool: [C, C] })).toBe(false);
    expect(parse({ pool: [{ provider: 'codex', account: 'default' }] })).toBe(false);
    expect(parse({ pool: [{ provider: 'claude', account: 'someone' }] })).toBe(false);
    expect(parse({ pick: 'random' })).toBe(false);
    const many = Array.from({ length: AUTOPILOT_POOL_MAX + 1 }, (_, i) => ({ provider: 'claude', account: `acc-x${String(i).padStart(6, '0')}` }));
    expect(parse({ pool: many })).toBe(false);
    expect(parse({ pool: many.slice(0, AUTOPILOT_POOL_MAX) })).toBe(true);
  });
});

describe('poolMemberKey / poolMemberAccount', () => {
  it('gives stable keys, and the governor account keys for the non-Claude CLIs', () => {
    expect([A, B, C, G, { provider: 'claude' } as PoolMember].map(poolMemberKey)).toEqual(['claude:default', 'claude:acc-second1', 'codex', 'antigravity', 'claude:default']);
    expect([A, B, C, G].map(poolMemberAccount)).toEqual(['default', 'acc-second1', 'codex', 'antigravity']);
  });
});

describe('poolMembers', () => {
  it('is Spawn’s default member when no pool is saved, or the pick is spawn_default', () => {
    expect(poolMembers(settings(), ALL)).toEqual([A]);
    expect(poolMembers(settings({ spawnDefault: 'acc-second1' }), ALL)).toEqual([B]);
    expect(poolMembers(settings({ defaultProvider: 'codex' }), ALL)).toEqual([C]);
    expect(poolMembers(settings({ defaultProvider: 'antigravity' }), ALL)).toEqual([G]);
    expect(poolMembers(settings({ pool: [B, C], pick: 'spawn_default' }), ALL)).toEqual([A]);
    expect(poolMembers(settings({ pool: [], pick: 'round_robin' }), ALL)).toEqual([A]);
  });

  it('keeps the saved order, and names the default account on a Claude Code member without one', () => {
    expect(poolMembers(settings({ pool: [G, C, { provider: 'claude' }, B], pick: 'round_robin' }), ALL)).toEqual([G, C, A, B]);
  });

  it('drops a Claude Code account removed from settings.accounts', () => {
    const s = settings({ pool: [A, { provider: 'claude', account: 'acc-gone000' }, B], pick: 'least_usage' });
    expect(poolMembers(s, ALL)).toEqual([A, B]);
  });

  it('drops Codex and Antigravity when they were not found', () => {
    const s = settings({ pool: [C, B, G], pick: 'round_robin' });
    expect(poolMembers(s, { codex: false, antigravity: true })).toEqual([B, G]);
    expect(poolMembers(s, { codex: true, antigravity: false })).toEqual([C, B]);
    expect(poolMembers(s, NONE)).toEqual([B]);
  });

  it('falls back to Spawn’s default member when nothing is left', () => {
    const s = settings({ pool: [C, G, { provider: 'claude', account: 'acc-gone000' }], pick: 'round_robin', spawnDefault: 'acc-third11' });
    expect(poolMembers(s, NONE)).toEqual([{ provider: 'claude', account: 'acc-third11' }]);
    // Spawn's default CLI not found either: Claude Code on Spawn's default account, as Autopilot does today.
    const codexDefault = settings({ pool: [G], pick: 'least_usage', defaultProvider: 'codex' });
    expect(poolMembers(codexDefault, NONE)).toEqual([A]);
    expect(poolMembers(codexDefault, { codex: true, antigravity: false })).toEqual([C]);
  });
});

const held = (hold: PoolVerdict['hold'], extra: Omit<PoolVerdict, 'hold'> = {}): PoolVerdict => ({ hold, ...extra });

describe('chooseAccount › round robin', () => {
  const members = [A, B, C];

  it('cycles A → B → C → A', () => {
    let last: string | undefined;
    const picked: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = chooseAccount({ members, pick: 'round_robin', verdicts: {}, usage: {}, lastPicked: last });
      if (!r.member) throw new Error('held');
      picked.push(r.key);
      last = r.key;
    }
    expect(picked).toEqual(['claude:default', 'claude:acc-second1', 'codex', 'claude:default']);
  });

  it('skips a member whose verdict holds, wrapping around the end', () => {
    const r = chooseAccount({ members, pick: 'round_robin', verdicts: { 'claude:acc-second1': held('no_slot') }, usage: {}, lastPicked: 'claude:default' });
    expect(r.member).toEqual(C);
    const wrap = chooseAccount({ members, pick: 'round_robin', verdicts: { 'claude:default': held('rate_limited') }, usage: {}, lastPicked: 'codex' });
    expect(wrap.member).toEqual(B);
  });

  it('starts at the first member when the last one is unknown or left the pool', () => {
    expect(chooseAccount({ members, pick: 'round_robin', verdicts: {}, usage: {} }).member).toEqual(A);
    expect(chooseAccount({ members, pick: 'round_robin', verdicts: {}, usage: {}, lastPicked: 'antigravity' }).member).toEqual(A);
  });

  it('comes back to the last member when it is the only one free', () => {
    const r = chooseAccount({ members, pick: 'round_robin', verdicts: { 'claude:default': held('no_slot'), codex: held('signed_out') }, usage: {}, lastPicked: 'claude:acc-second1' });
    expect(r.member).toEqual(B);
  });
});

describe('chooseAccount › least usage', () => {
  it('chooses the member with the lowest tightest-window usage', () => {
    const r = chooseAccount({ members: [A, B, C], pick: 'least_usage', verdicts: {}, usage: { 'claude:default': 0.6, 'claude:acc-second1': 0.2, codex: 0.4 } });
    expect(r.member).toEqual(B);
  });

  it('skips held members', () => {
    const r = chooseAccount({ members: [A, B, C], pick: 'least_usage', verdicts: { 'claude:acc-second1': held('no_slot') }, usage: { 'claude:default': 0.6, 'claude:acc-second1': 0.2, codex: 0.4 } });
    expect(r.member).toEqual(C);
  });

  it('counts a Claude Code account or Codex that reported no window as 0', () => {
    expect(chooseAccount({ members: [A, B], pick: 'least_usage', verdicts: {}, usage: { 'claude:default': 0.1 } }).member).toEqual(B);
    expect(chooseAccount({ members: [A, C], pick: 'least_usage', verdicts: {}, usage: { 'claude:default': 0.1 } }).member).toEqual(C);
  });

  it('ranks Antigravity after every member with a known usage', () => {
    const r = chooseAccount({ members: [G, A, C], pick: 'least_usage', verdicts: {}, usage: { 'claude:default': 0.79, codex: 0.9 } });
    expect(r.member).toEqual(A);
    // Even a usage Antigravity might report is ignored.
    expect(chooseAccount({ members: [G, A], pick: 'least_usage', verdicts: {}, usage: { antigravity: 0, 'claude:default': 0.5 } }).member).toEqual(A);
    // But Antigravity is chosen when it is the only one free.
    const only = chooseAccount({ members: [G, A, C], pick: 'least_usage', verdicts: { 'claude:default': held('usage_ceiling', { usage: 0.8 }), codex: held('no_slot') }, usage: {} });
    expect(only.member).toEqual(G);
  });

  it('breaks ties by fewer tokensToday, then by pool order', () => {
    const usage = { 'claude:default': 0.3, 'claude:acc-second1': 0.3, codex: 0.3 };
    const byTokens = chooseAccount({ members: [A, B, C], pick: 'least_usage', verdicts: {}, usage, tokensToday: { 'claude:default': 9_000, 'claude:acc-second1': 2_000, codex: 5_000 } });
    expect(byTokens.member).toEqual(B);
    const byOrder = chooseAccount({ members: [C, A, B], pick: 'least_usage', verdicts: {}, usage, tokensToday: { codex: 1_000, 'claude:default': 1_000, 'claude:acc-second1': 1_000 } });
    expect(byOrder.member).toEqual(C);
    expect(chooseAccount({ members: [B, A], pick: 'least_usage', verdicts: {}, usage: {} }).member).toEqual(B);
  });
});

describe('chooseAccount › spawn_default', () => {
  it('uses only the first member, and reports its own hold', () => {
    expect(chooseAccount({ members: [A], pick: 'spawn_default', verdicts: {}, usage: {} }).member).toEqual(A);
    const r = chooseAccount({ members: [A, B], pick: 'spawn_default', verdicts: { 'claude:default': held('signed_out') }, usage: {} });
    expect(r).toEqual({ member: undefined, hold: 'signed_out' });
  });
});

describe('chooseAccount › every member holds', () => {
  const members = [A, B, C, G];
  const all = (vs: Record<string, PoolVerdict>) => ({ members, verdicts: vs, usage: {} });

  it('reports no_slot first, then rate_limited, then usage_ceiling, then signed_out', () => {
    for (const pick of ['round_robin', 'least_usage'] as const) {
      const v1 = { 'claude:default': held('signed_out'), 'claude:acc-second1': held('usage_ceiling', { usage: 0.9 }), codex: held('rate_limited'), antigravity: held('no_slot') };
      expect(chooseAccount({ ...all(v1), pick })).toMatchObject({ member: undefined, hold: 'no_slot' });
      const v2 = { ...v1, antigravity: held('signed_out') };
      expect(chooseAccount({ ...all(v2), pick })).toMatchObject({ member: undefined, hold: 'rate_limited' });
      const v3 = { ...v2, codex: held('signed_out') };
      expect(chooseAccount({ ...all(v3), pick })).toEqual({ member: undefined, hold: 'usage_ceiling', usage: 0.9 });
      const v4 = { ...v3, 'claude:acc-second1': held('signed_out') };
      expect(chooseAccount({ ...all(v4), pick })).toEqual({ member: undefined, hold: 'signed_out' });
    }
  });

  it('gives the lowest usage of the members at the ceiling', () => {
    const vs = { 'claude:default': held('usage_ceiling', { usage: 0.95 }), 'claude:acc-second1': held('usage_ceiling', { usage: 0.82 }), codex: held('usage_ceiling', { usage: 0.88 }), antigravity: held('signed_out') };
    expect(chooseAccount({ ...all(vs), pick: 'least_usage' })).toEqual({ member: undefined, hold: 'usage_ceiling', usage: 0.82 });
  });

  it('returns the earliest retryAt of any member', () => {
    const vs = { 'claude:default': held('rate_limited', { retryAt: 5_000 }), 'claude:acc-second1': held('rate_limited', { retryAt: 2_000 }), codex: held('no_slot'), antigravity: held('signed_out') };
    expect(chooseAccount({ ...all(vs), pick: 'round_robin' })).toEqual({ member: undefined, hold: 'no_slot', retryAt: 2_000 });
    const none = { 'claude:default': held('no_slot'), 'claude:acc-second1': held('no_slot'), codex: held('no_slot'), antigravity: held('no_slot') };
    expect(chooseAccount({ ...all(none), pick: 'round_robin' })).toEqual({ member: undefined, hold: 'no_slot' });
  });
});
