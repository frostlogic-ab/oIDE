import { describe, expect, it, vi } from 'vitest';
import { Settings, type CliInfo } from '@oide/protocol';
import type { SettingsService } from '@oide/store';
import { signInCommand } from '../handlers/projects.js';
import { AgyCliService, CodexCliService } from './cli.js';

/** The Antigravity CLI service and its sign-in command (ADR 0030). */

function settingsService(initial: Partial<Settings['antigravity']> = {}) {
  let s = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, antigravity: { defaultMode: 'auto', allowBypass: false, extraFlags: '', ...initial } });
  const listeners: Array<(s: Settings) => void> = [];
  return {
    svc: { get: () => s, onChange: (fn: (s: Settings) => void) => void listeners.push(fn) } as unknown as SettingsService,
    set(patch: Partial<Settings['antigravity']>) {
      s = { ...s, antigravity: { ...s.antigravity, ...patch } };
      for (const fn of listeners) fn(s);
    },
  };
}

const found = (path = '/agy'): CliInfo => ({ provider: 'antigravity', found: true, path, version: '1.5.20', inTestedRange: true, signedIn: 'unknown', features: {} });

describe('AgyCliService', () => {
  it('detects once, emits providers.cliChanged, and keeps the sign-in learned from agents', async () => {
    const st = settingsService();
    const emit = vi.fn();
    const detect = vi.fn(async (p?: string) => found(p ?? '/agy'));
    const svc = new AgyCliService({ settings: st.svc, emit, detect });
    await svc.ensure();
    await svc.ensure();
    expect(detect).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenLastCalledWith('providers.cliChanged', expect.objectContaining({ provider: 'antigravity', found: true }));
    svc.noteSignedIn('yes');
    expect(svc.current().signedIn).toBe('yes');
    await svc.detect();
    expect(svc.current().signedIn).toBe('yes');
  });

  it('re-detects when Settings › Antigravity › CLI path changes, and the override wins', async () => {
    const st = settingsService({ cliPath: '/a/agy' });
    const detect = vi.fn(async (p?: string) => found(p));
    const svc = new AgyCliService({ settings: st.svc, emit: vi.fn(), detect });
    await svc.ensure();
    expect(detect).toHaveBeenLastCalledWith('/a/agy');
    st.set({ cliPath: '/b/agy' });
    await vi.waitFor(() => expect(detect).toHaveBeenLastCalledWith('/b/agy'));
    const pinned = new AgyCliService({ settings: st.svc, emit: vi.fn(), detect, override: '/test/agy' });
    await pinned.ensure();
    expect(detect).toHaveBeenLastCalledWith('/test/agy');
  });

  it('keeps the newest detection when an older one answers after it', async () => {
    const st = settingsService({ cliPath: '/a/agy' });
    const pending: Array<{ path: string | undefined; resolve: (i: CliInfo) => void }> = [];
    const detect = vi.fn((p?: string) => new Promise<CliInfo>((resolve) => pending.push({ path: p, resolve })));
    const emit = vi.fn();
    const svc = new AgyCliService({ settings: st.svc, emit, detect });
    const first = svc.ensure();
    st.set({ cliPath: '/b/agy' });
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1]!.resolve(found('/b/agy'));
    // The old path's slow answer (agy models) comes in last: it neither replaces nor is announced.
    pending[0]!.resolve(found('/a/agy'));
    expect((await first).path).toBe('/b/agy');
    expect(svc.current().path).toBe('/b/agy');
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenLastCalledWith('providers.cliChanged', expect.objectContaining({ path: '/b/agy' }));
  });

  it('a re-check by the user clears an agent’s "not signed in" until an agent reports again', async () => {
    const st = settingsService();
    let release: (() => void) | undefined;
    const svc = new AgyCliService({
      settings: st.svc,
      emit: vi.fn(),
      detect: () => new Promise<CliInfo>((r) => (release = () => r(found()))),
    });
    const first = svc.ensure();
    release!();
    await first;
    svc.noteSignedIn('no');
    // A plain detection (the CLI path changed) keeps it.
    const again = svc.detect();
    release!();
    await again;
    expect(svc.current().signedIn).toBe('no');
    // Check again after signing in: unknown, not "sign in" any more.
    const recheck = svc.recheck();
    expect(svc.current().signedIn).toBe('unknown');
    // An agent's auth error while that detection runs still wins.
    svc.noteSignedIn('no');
    release!();
    await recheck;
    expect(svc.current().signedIn).toBe('no');
  });

  it('keeps the plan and a used-up quota learned from agents, across a re-detect, until a turn goes through', async () => {
    const st = settingsService();
    const emit = vi.fn();
    const svc = new AgyCliService({ settings: st.svc, emit, detect: async () => found() });
    await svc.ensure();
    svc.notePlan('Antigravity Starter Quota');
    expect(emit).toHaveBeenLastCalledWith('providers.cliChanged', expect.objectContaining({ planName: 'Antigravity Starter Quota' }));
    emit.mockClear();
    svc.notePlan('Antigravity Starter Quota');
    expect(emit).not.toHaveBeenCalled();
    svc.noteRateLimit(5_000, 1_000);
    expect(svc.current().rateLimitedUntil).toBe(5_000);
    // A reset time already past is clamped to now (never in the past while it is reported).
    svc.noteRateLimit(500, 1_000);
    expect(svc.current().rateLimitedUntil).toBe(1_000);
    await svc.detect();
    expect(svc.current()).toMatchObject({ planName: 'Antigravity Starter Quota', rateLimitedUntil: 1_000, found: true });
    svc.noteRateLimit(undefined);
    expect(svc.current().rateLimitedUntil).toBeUndefined();
    expect(svc.current().planName).toBe('Antigravity Starter Quota');
    expect(emit).toHaveBeenLastCalledWith('providers.cliChanged', expect.not.objectContaining({ rateLimitedUntil: expect.anything() }));
  });
});

describe('signInCommand', () => {
  it('runs the user’s own agy, quoted for the shell, or bare agy when its path is unknown', () => {
    expect(signInCommand(found('C:\\Users\\o\'b\\agy.exe'), 'win32', 'agy')).toBe("& 'C:\\Users\\o''b\\agy.exe'");
    expect(signInCommand(found('/home/u/.local/bin/agy'), 'linux', 'agy')).toBe("'/home/u/.local/bin/agy'");
    expect(signInCommand({ ...found(), found: false, path: undefined }, 'linux', 'agy')).toBe('agy');
    // A script (the test replayer) is never run as the sign-in command.
    expect(signInCommand(found('/x/agy-replay.mjs'), 'linux', 'agy')).toBe('agy');
  });
});
describe('CodexCliService (ADR 0040)', () => {
  const codexFound = (): CliInfo => ({ provider: 'codex', found: true, path: '/codex', version: '0.172.0', inTestedRange: true, signedIn: 'yes', features: {} });

  it('takes the sign-in from codex login status, and keeps each usage window apart', async () => {
    const st = settingsService();
    const emit = vi.fn();
    const svc = new CodexCliService({ settings: st.svc, emit, detect: async () => codexFound() });
    expect((await svc.ensure()).signedIn).toBe('yes');
    svc.noteUsage('300m', 0.95, 1);
    svc.noteUsage('10080m', 0.1, 2);
    svc.noteUsage('300m', 0.96, 3);
    expect(svc.current().usage).toEqual([
      { usedPercent: 96, windowMinutes: 300, resetsAt: 3 },
      { usedPercent: 10, windowMinutes: 10080, resetsAt: 2 },
    ]);
    expect(emit).toHaveBeenLastCalledWith('providers.cliChanged', expect.objectContaining({ provider: 'codex' }));
    // An agent's auth error says signed out: that sign-in's usage goes with it. Check again asks codex again.
    svc.noteSignedIn('no');
    expect(svc.current().signedIn).toBe('no');
    expect(svc.current().usage).toBeUndefined();
    expect(emit).toHaveBeenLastCalledWith('providers.cliChanged', expect.not.objectContaining({ usage: expect.anything() }));
    expect((await svc.recheck()).signedIn).toBe('yes');
    expect(svc.current().usage).toBeUndefined();
  });

  it('drops the usage windows when codex login status says signed out', async () => {
    const st = settingsService();
    let signedIn: CliInfo['signedIn'] = 'yes';
    const svc = new CodexCliService({ settings: st.svc, emit: vi.fn(), detect: async () => ({ ...codexFound(), signedIn }) });
    await svc.ensure();
    svc.noteUsage('300m', 0.2, 5);
    signedIn = 'no';
    expect(await svc.recheck()).toMatchObject({ signedIn: 'no' });
    expect(svc.current().usage).toBeUndefined();
  });

  it('drops the usage windows of a plan the user left; the first plan seen keeps what was reported', async () => {
    const st = settingsService();
    const svc = new CodexCliService({ settings: st.svc, emit: vi.fn(), detect: async () => codexFound() });
    await svc.ensure();
    svc.noteUsage('43200m', 1, 9);
    svc.notePlan('free');
    expect(svc.current()).toMatchObject({ planName: 'free', usage: [{ usedPercent: 100, windowMinutes: 43200, resetsAt: 9 }] });
    svc.notePlan('free');
    expect(svc.current().usage).toHaveLength(1);
    svc.notePlan('plus');
    expect(svc.current().planName).toBe('plus');
    expect(svc.current().usage).toBeUndefined();
    svc.noteUsage('300m', 0.06, 10);
    expect(svc.current().usage).toEqual([{ usedPercent: 6, windowMinutes: 300, resetsAt: 10 }]);
  });
});
