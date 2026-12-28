import { describe, expect, it } from 'vitest';
import { make, useObserverClock } from './testing.js';

useObserverClock();

const unlocked = (unlockedSince: number) => ({ state: 'unlocked', unlockedSince, runningSince: 1 });

describe('vault observers', () => {
  it('reports a new Vault and each opening with how, and nothing else', () => {
    const { o, events } = make();
    o.command('vault.create', { passphrase: 'MARKER-PASS' }, { recoveryCode: 'MARKER-CODE', status: unlocked(10) });
    // The passphrase given again while it is open is not another unlock.
    o.command('vault.unlock', { passphrase: 'MARKER-PASS' }, unlocked(10));
    o.command('vault.lock', undefined, { state: 'locked', runningSince: 1 });
    o.command('vault.unlock', { passphrase: 'MARKER-PASS' }, unlocked(20));
    o.command('vault.recover', { code: 'MARKER-CODE', passphrase: 'MARKER-PASS' }, unlocked(30));
    o.command('vault.replaceRecoveryCode', { passphrase: 'MARKER-PASS' }, { recoveryCode: 'MARKER-CODE' });
    expect(events).toEqual([
      { name: 'vault_created', props: {} },
      { name: 'vault_unlocked', props: { how: 'passphrase' } },
      { name: 'vault_unlocked', props: { how: 'code' } },
    ]);
  });
});
