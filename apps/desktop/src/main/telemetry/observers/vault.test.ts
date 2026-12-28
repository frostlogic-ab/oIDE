import { describe, expect, it } from 'vitest';
import { make, useObserverClock } from './testing.js';

useObserverClock();

const unlocked = (unlockedSince: number) => ({ state: 'unlocked', unlockedSince, runningSince: 1 });

describe('vault observers', () => {
  it('reports the kind of a new entry and whether oIDE made it, and nothing else of it', () => {
    const { o, events } = make();
    const entry = (kind: string) => ({ id: 'MARKER', kind, name: 'MARKER', note: 'MARKER', hosts: ['MARKER'], commands: [], createdAt: 1, updatedAt: 1 });
    o.command('vault.addEntry', { value: { kind: 'token', token: 'MARKER' } }, entry('token'));
    o.command('vault.makeSshKey', { name: 'MARKER' }, entry('ssh-key'));
    expect(events).toEqual([
      { name: 'vault_entry_added', props: { kind: 'token', made: false } },
      { name: 'vault_entry_added', props: { kind: 'ssh-key', made: true } },
    ]);
  });

  it('reports what is done with an entry, and nothing else of it', () => {
    const { o, events } = make();
    for (const command of ['vault.editEntry', 'vault.replaceValue', 'vault.replaceSshKey', 'vault.removeEntry']) o.command(command as 'vault.editEntry', { id: 'MARKER' }, { id: 'MARKER', name: 'MARKER' });
    for (const how of ['show', 'copy']) o.command('vault.reveal', { id: 'MARKER', how, passphrase: 'MARKER' }, { kind: 'token', token: 'MARKER' });
    o.command('vault.clearCopied', { text: 'MARKER' }, { clears: true });
    expect(events).toEqual(['edit', 'replace', 'new-key', 'remove', 'show', 'copy'].map((action) => ({ name: 'vault_entry_managed', props: { action } })));
  });

  it('reports that the log was opened and whether it is damaged, and nothing of its rows', () => {
    const { o, events } = make();
    o.command('vault.checkLog', undefined, { problems: [] });
    o.command('vault.checkLog', undefined, { problems: [{ from: 1, to: 2 }, { from: 3 }] });
    o.command('vault.readLog', { agentId: 'MARKER' }, { rows: [], existing: ['MARKER'], agents: [{ id: 'MARKER', name: 'MARKER' }], projects: [] });
    expect(events).toEqual([
      { name: 'vault_log_checked', props: { damaged: false } },
      { name: 'vault_log_checked', props: { damaged: true } },
    ]);
  });

  it('reports that the model keys or the MCP tokens were moved and about how many, and nothing of them', () => {
    const { o, events } = make();
    o.command('vault.moveIn', { kind: 'model-keys' }, { moved: 3 });
    o.command('vault.moveIn', { kind: 'mcp-tokens' }, { moved: 1 });
    o.command('custom.tokens', undefined, { place: 'vault', inVault: ['MARKER'] });
    o.command('vault.listSystem', undefined, { entries: [{ id: 'model:MARKER', kind: 'model-keys', name: 'MARKER', at: 1 }], damaged: [], movable: [] });
    o.command('vault.removeSystem', { id: 'model:MARKER' }, null);
    expect(events).toEqual([{ name: 'vault_system_moved', props: { what: 'model-keys', moved: '2-5' } }, { name: 'vault_system_moved', props: { what: 'mcp-tokens', moved: '1' } }]);
  });

  it('reports how a request was answered: the kind of entry, the decision and whether someone was watching the agent', () => {
    const { o, events } = make();
    const MARK = { id: 'MARKER', name: 'MARKER' };
    const answered = (kind: string, decision: string, unattended: boolean) => ({
      request: { id: 'MARKER', at: 1, agent: MARK, project: MARK, startedBy: { kind: 'person' }, unattended, entry: { ...MARK, kind }, use: { host: 'MARKER' }, outside: false, reason: 'MARKER' },
      decision,
    });
    o.command('vault.answerRequest', { id: 'MARKER', decision: 'once' }, answered('token', 'once', false));
    o.command('vault.answerRequest', { id: 'MARKER', decision: 'denied' }, answered('ssh-key', 'denied', true));
    expect(events).toEqual([
      { name: 'vault_request_decided', props: { kind: 'token', decision: 'once', attended: true } },
      { name: 'vault_request_decided', props: { kind: 'ssh-key', decision: 'denied', attended: false } },
    ]);
  });

  it('reports access given in advance and revoked: to whom in kind, for how long, and whether it was in use', () => {
    const { o, events } = make();
    const always = (to: object) => ({ how: 'always', entry: 'MARKER', to, passphrase: 'MARKER-PASS' });
    o.command('vault.giveAccess', { how: 'session', entry: 'MARKER', agent: 'MARKER' }, {});
    o.command('vault.giveAccess', always({ kind: 'agent', id: 'MARKER' }), {});
    o.command('vault.giveAccess', always({ kind: 'project', id: 'MARKER', unattended: true }), {});
    o.command('vault.revokeAccess', { id: 'MARKER' }, { closed: 0 });
    o.command('vault.revokeAccess', { id: 'MARKER' }, { closed: 2 });
    expect(events).toEqual([
      { name: 'vault_access_given', props: { to: 'agent', how: 'session', unattended: false } },
      { name: 'vault_access_given', props: { to: 'agent', how: 'always', unattended: false } },
      { name: 'vault_access_given', props: { to: 'project', how: 'always', unattended: true } },
      { name: 'vault_access_revoked', props: { inUse: false } },
      { name: 'vault_access_revoked', props: { inUse: true } },
    ]);
  });

  it('reports a new Vault and each opening with how, and nothing else', () => {
    const { o, events } = make();
    o.command('vault.create', { passphrase: 'MARKER-PASS' }, { recoveryCode: 'MARKER-CODE', status: unlocked(10) });
    // The passphrase given again while it is open is not another unlock.
    o.command('vault.unlock', { passphrase: 'MARKER-PASS' }, unlocked(10));
    o.command('vault.lock', undefined, { state: 'locked', runningSince: 1 });
    o.command('vault.unlock', { passphrase: 'MARKER-PASS' }, unlocked(20));
    o.command('vault.recover', { code: 'MARKER-CODE', passphrase: 'MARKER-PASS' }, unlocked(30));
    o.command('vault.replaceRecoveryCode', { passphrase: 'MARKER-PASS' }, { recoveryCode: 'MARKER-CODE' });
    o.command('vault.remove', { confirm: 'remove' }, { status: { state: 'none', runningSince: 1 }, copy: 'MARKER' });
    expect(events).toEqual([
      { name: 'vault_created', props: {} },
      { name: 'vault_unlocked', props: { how: 'passphrase' } },
      { name: 'vault_unlocked', props: { how: 'code' } },
      { name: 'vault_removed', props: {} },
    ]);
  });
});
