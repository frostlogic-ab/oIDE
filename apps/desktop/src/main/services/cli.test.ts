import { describe, expect, it, vi } from 'vitest';
import type { CliInfo } from '@oide/protocol';
import { defaultSettings, openStore } from '@oide/store';
import { CliService } from './cli.js';

/** Claude Code's own sign-in as oIDE knows it: `claude` never says it, so only agents and the person change it. */
async function setup(kv = openStore(':memory:').ui.kv) {
  const settings = defaultSettings();
  const emit = vi.fn();
  const pending: Array<() => void> = [];
  const detect = () =>
    new Promise<CliInfo>((resolve) => pending.push(() => resolve({ found: true, path: '/claude', version: '2.1.354', inTestedRange: true, signedIn: 'unknown', features: {} })));
  const svc = new CliService({ settings: { get: () => settings, onChange: () => () => {} } as never, kv, emit, detect });
  const atStart = svc.current().signedIn;
  const answer = () => pending.shift()!();
  const first = svc.ensure();
  answer();
  await first;
  return { svc, emit, answer, atStart };
}

describe('CliService sign-in', () => {
  it('a plain detection keeps "not signed in"', async () => {
    const { svc, answer } = await setup();
    svc.noteSignedIn('no');
    const again = svc.detect();
    answer();
    expect((await again).signedIn).toBe('no');
  });

  it('a re-check sets "not signed in" back to unknown and tells the windows', async () => {
    const { svc, emit, answer } = await setup();
    svc.noteSignedIn('no');
    const recheck = svc.recheck();
    answer();
    expect(await recheck).toMatchObject({ found: true, signedIn: 'unknown' });
    expect(emit).toHaveBeenLastCalledWith('cli.changed', expect.objectContaining({ signedIn: 'unknown' }));
    // It stays unknown through later plain detections, until an agent reports.
    const again = svc.detect();
    answer();
    expect((await again).signedIn).toBe('unknown');
  });

  it('an auth error during or after the re-check wins', async () => {
    const { svc, emit, answer } = await setup();
    svc.noteSignedIn('no');
    const during = svc.recheck();
    svc.noteSignedIn('no');
    answer();
    expect((await during).signedIn).toBe('no');

    const after = svc.recheck();
    answer();
    expect((await after).signedIn).toBe('unknown');
    svc.noteSignedIn('no');
    expect(svc.current().signedIn).toBe('no');
    expect(emit).toHaveBeenLastCalledWith('cli.changed', expect.objectContaining({ signedIn: 'no' }));
  });

  it('a known sign-in stays through a re-check', async () => {
    const { svc, answer } = await setup();
    svc.noteSignedIn('yes');
    const recheck = svc.recheck();
    expect(svc.current().signedIn).toBe('yes');
    answer();
    expect((await recheck).signedIn).toBe('yes');
  });
});

describe('CliService sign-in after a restart', () => {
  const stored = (accounts: Record<string, { signedIn: 'yes' | 'no' }>) => {
    const { kv } = openStore(':memory:').ui;
    kv.set('accounts:usage', accounts);
    return kv;
  };

  it.each(['yes', 'no'] as const)('starts from the "%s" stored for the default account, and its first detection keeps it', async (signedIn) => {
    const { svc, atStart, emit } = await setup(stored({ default: { signedIn } }));
    expect(atStart).toBe(signedIn);
    expect(svc.current()).toMatchObject({ found: true, signedIn });
    expect(emit).toHaveBeenLastCalledWith('cli.changed', expect.objectContaining({ signedIn }));
  });

  it('is unknown with nothing stored', async () => {
    const { svc, atStart } = await setup();
    expect(atStart).toBe('unknown');
    expect(svc.current().signedIn).toBe('unknown');
  });

  it.each(['yes', 'no'] as const)('is unknown when "%s" is stored only for another account', async (signedIn) => {
    const { svc, atStart } = await setup(stored({ 'acc-work01': { signedIn } }));
    expect(atStart).toBe('unknown');
    expect(svc.current().signedIn).toBe('unknown');
  });
});
