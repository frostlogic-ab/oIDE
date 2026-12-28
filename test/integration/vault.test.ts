import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, startHarness, type Harness } from './harness.js';

/** The Vault as `createCoreServices` makes it: off by default, locked at every start and at quit. */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  vi.unstubAllEnvs();
  cleanup(...dirs.splice(0));
});

async function harness(userData?: string): Promise<Harness> {
  const h = await startHarness(userData ? { userData } : {});
  open.push(h);
  if (!userData) dirs.push(h.userData);
  return h;
}

const passphrase = 'correct horse battery staple';

describe('the Vault in the main services', { timeout: 60_000 }, () => {
  it('is off without OIDE_VAULT_PREVIEW=1: create and unlock are refused', async () => {
    for (const value of [undefined, '0', 'true']) {
      vi.stubEnv('OIDE_VAULT_PREVIEW', value);
      const h = await harness();
      expect((await h.call('vault.status', undefined)).state).toBe('off');
      expect(await h.fails('vault.create', { passphrase })).toBe('unavailable');
      expect(await h.fails('vault.unlock', { passphrase })).toBe('unavailable');
    }
  });

  it('with it, tells the windows, locks at quit and is locked at the next start', async () => {
    vi.stubEnv('OIDE_VAULT_PREVIEW', '1');
    const h = await harness();
    const { recoveryCode } = await h.call('vault.create', { passphrase });
    expect(h.eventsOf('vault.changed').map((s) => s.state)).toEqual(['unlocked']);
    expect(JSON.stringify(h.events)).not.toContain(recoveryCode);
    await open.pop()!.close();

    const again = await harness(h.userData);
    expect((await again.call('vault.status', undefined)).state).toBe('locked');
    expect((await again.call('vault.unlock', { passphrase })).state).toBe('unlocked');
    expect(again.services.store.vault.log.list().rows.map((r) => 'action' in r.event && r.event.action)).toEqual(['unlock', 'restarted', 'create']);
    expect(again.emitErrors).toEqual([]);
  });
});
