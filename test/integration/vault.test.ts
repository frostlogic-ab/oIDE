import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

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

  it("an agent's session access ends when it is archived, and a project's access with the project", async () => {
    vi.stubEnv('OIDE_VAULT_PREVIEW', '1');
    const h = await harness();
    const repo = makeRepo();
    dirs.push(repo);
    h.allowOpen(repo);
    const project = (await h.call('projects.open', { path: repo }))!;
    const [agent] = await h.call('agents.spawn', { projectId: project.id, title: 'Push', goal: 'Say hello', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    await waitFor(async () => (await h.call('agents.list', undefined)).find((a) => a.id === agent!.id)?.status === 'turn-ended', 'its turn ended');
    await h.call('vault.create', { passphrase });
    const entry = (await h.call('vault.addEntry', { name: 'Deploy', hosts: ['github.com'], value: { kind: 'token', token: 'x' } })).id;

    h.services.vaultAccess.request({ agent: agent!.id, entry, use: { host: 'github.com' }, reason: 'To push' });
    const [request] = await h.call('vault.listRequests', undefined);
    expect(request).toMatchObject({ agent: { id: agent!.id, name: 'Push' }, project: { id: project.id, name: project.name }, startedBy: { kind: 'person' }, unattended: false });
    await h.call('vault.answerRequest', { id: request!.id, decision: 'session' });
    await h.call('vault.giveAccess', { how: 'always', entry, to: { kind: 'project', id: project.id }, passphrase });
    expect((await h.call('vault.listAccess', undefined)).access.map((a) => a.how)).toEqual(['session', 'always']);

    await h.call('agents.archive', { agentId: agent!.id });
    expect((await h.call('vault.listAccess', undefined)).access.map((a) => a.how)).toEqual(['always']);
    await h.call('projects.remove', { projectId: project.id });
    expect(h.services.store.vault.listGrants().grants).toEqual([]);
    expect(h.emitErrors).toEqual([]);
  });
});
