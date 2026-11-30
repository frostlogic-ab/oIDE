import { describe, expect, it, vi } from 'vitest';
import { Settings, type CliInfo } from '@oide/protocol';
import type { SettingsService } from '@oide/store';
import { signInCommand } from '../handlers/projects.js';
import { AgyCliService } from './cli.js';

/** The Antigravity CLI service and its sign-in command (ADR 0029). */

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