import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary, CustomModel } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/** The keys of custom models in the Vault: who waits for the unlock, and who does not. */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const passphrase = 'correct horse battery staple';
const MODEL: CustomModel = { id: 'm1', name: 'Work gateway', provider: 'compatible-api', baseUrl: 'https://llm.example.invalid/v1', model: 'coder', hasKey: false, extraEnv: {} };
const KEY = 'made-up-key-of-the-gateway';

async function start(userData?: string): Promise<Harness> {
  const h = await startHarness({ confirm: 'accept', ...(userData ? { userData } : {}) });
  open.push(h);
  if (!userData) dirs.push(h.userData);
  return h;
}

/** One agent may run at a time, and the key of the only custom model is in the Vault, which is locked. */
async function withMovedKey() {
  const h = await start();
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const { id: projectId } = (await h.call('projects.open', { path: repo }))!;
  const record = join(h.userData, 'starts.jsonl');
  await h.call('settings.update', { patch: { agents: { maxRunning: 1 }, claude: { extraFlags: `--fake-scenario basic --fake-record ${JSON.stringify(record)}` } } });
  await h.call('settings.saveCustomModel', { model: MODEL, apiKey: KEY });
  await h.call('vault.create', { passphrase });
  expect(await h.call('vault.moveIn', { kind: 'model-keys' })).toEqual({ moved: 1 });
  await h.call('vault.lock', undefined);
  return { h, projectId, record };
}

const spawn = async (h: Harness, projectId: string, title: string, custom = false): Promise<string> => {
  const [a] = await h.call('agents.spawn', { projectId, title, goal: 'Say hello', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } }, ...(custom ? { customModel: { id: 'm1' } } : {}) });
  return a!.id;
};
const get = (h: Harness, id: string): AgentSummary => h.services.agents.supervisor.get(id)!;
const until = (h: Harness, id: string, status: AgentSummary['status']) => waitFor(() => get(h, id).status === status, `${id} is ${status}`);
const waits = (h: Harness, id: string) => waitFor(() => get(h, id).vaultWait?.modelKey, `${id} waits for its key`);
const WAIT = { status: 'queued', vaultWait: { since: expect.any(Number), locked: true, modelKey: true } };

describe('an agent whose model key is in the locked vault', { timeout: 60_000 }, () => {
  it('waits without a slot while one on the normal sign-in starts, and starts after the unlock', async () => {
    const { h, projectId, record } = await withMovedKey();
    const custom = await spawn(h, projectId, 'On the gateway', true);
    await waits(h, custom);
    expect(get(h, custom)).toMatchObject(WAIT);
    expect(h.services.agents.supervisor.runningCount()).toBe(0);

    const normal = await spawn(h, projectId, 'On the plan');
    await until(h, normal, 'turn-ended');
    expect(get(h, custom)).toMatchObject(WAIT);
    expect(readFileSync(record, 'utf8')).not.toContain('ANTHROPIC_AUTH_TOKEN');
    expect(h.eventsOf('notify').filter((n) => n.message.startsWith('Vault locked'))).toHaveLength(1);

    expect((await h.call('vault.unlock', { passphrase })).agents).toEqual({ carryOn: 1, needAnswer: 0 });
    await until(h, custom, 'turn-ended');
    expect(get(h, custom).vaultWait).toBeUndefined();
    expect(readFileSync(record, 'utf8')).toMatch(/ANTHROPIC_(?:AUTH_TOKEN|API_KEY)/);
    const { rows } = h.services.store.vault.log.list({ entryId: 'model:m1' });
    expect(rows[0]!.event).toEqual({ kind: 'system', action: 'used', entry: { id: 'model:m1', name: 'Work gateway' }, agent: { id: custom, name: 'On the gateway' } });
    expect(JSON.stringify(h.events)).not.toContain(KEY);
    expect(h.emitErrors).toEqual([]);
  });

  it('still waits after a restart of oIDE, and starts after the unlock', async () => {
    const { h, projectId } = await withMovedKey();
    const custom = await spawn(h, projectId, 'On the gateway', true);
    await waits(h, custom);
    await open.pop()!.close();

    const again = await start(h.userData);
    await waits(again, custom);
    expect(get(again, custom)).toMatchObject(WAIT);
    expect((await again.call('settings.get', undefined)).models.custom[0]!.hasKey).toBe(true);
    expect((await again.call('vault.unlock', { passphrase })).agents).toEqual({ carryOn: 1, needAnswer: 0 });
    await until(again, custom, 'turn-ended');
  });

  it('one that worked goes on with its session, also after a second restart before the unlock', async () => {
    const { h, projectId, record } = await withMovedKey();
    await h.call('vault.unlock', { passphrase });
    const custom = await spawn(h, projectId, 'On the gateway', true);
    await until(h, custom, 'turn-ended');
    await h.call('vault.lock', undefined);
    await h.call('agents.stop', { agentId: custom });
    await h.call('agents.resume', { agentId: custom });
    await waits(h, custom);
    const { sessionId } = get(h, custom);
    await open.pop()!.close();
    const again = await start(h.userData);
    await waits(again, custom);
    await open.pop()!.close();

    const third = await start(h.userData);
    await waits(third, custom);
    const before = readFileSync(record, 'utf8').length;
    await third.call('vault.unlock', { passphrase });
    await until(third, custom, 'turn-ended');
    const started = await waitFor(() => readFileSync(record, 'utf8').slice(before), 'the CLI started');
    expect(started).toContain('--resume');
    expect(started).toContain(sessionId);
    expect(started).not.toContain('--session-id');
    const goals = third.services.store.events.list(custom, { limit: 5000 }).filter((e) => e.type === 'user-text');
    expect(goals).toHaveLength(1);
  });

  it('works on when the vault is locked while its process lives, and waits when it has to start again', async () => {
    const { h, projectId } = await withMovedKey();
    await h.call('vault.unlock', { passphrase });
    const custom = await spawn(h, projectId, 'On the gateway', true);
    await until(h, custom, 'turn-ended');
    await h.call('vault.lock', undefined);
    await h.call('agents.send', { agentId: custom, message: { kind: 'text', text: 'And again' } });
    await waitFor(() => get(h, custom).status !== 'turn-ended', 'it took the message');
    await until(h, custom, 'turn-ended');

    await h.call('agents.stop', { agentId: custom });
    await h.call('agents.resume', { agentId: custom });
    await waits(h, custom);
    expect(get(h, custom)).toMatchObject(WAIT);
    // Stopped, it waits for nothing.
    await h.call('agents.stop', { agentId: custom });
    expect(get(h, custom)).toMatchObject({ status: 'stopped' });
    expect(get(h, custom).vaultWait).toBeUndefined();
    expect((await h.call('vault.unlock', { passphrase })).agents).toEqual({ carryOn: 0, needAnswer: 0 });
  });

  it('does not start without a key when the whole vault is removed, and starts once the key is entered again', async () => {
    const { h, projectId, record } = await withMovedKey();
    const custom = await spawn(h, projectId, 'On the gateway', true);
    await waits(h, custom);
    await h.call('vault.remove', { confirm: 'remove' });
    await until(h, custom, 'error');
    expect(get(h, custom).error).toContain('Enter the key in Settings > Models');
    expect(get(h, custom).vaultWait).toBeUndefined();
    expect(existsSync(record)).toBe(false);
    expect((await h.call('settings.get', undefined)).models.custom[0]!.hasKey).toBe(false);
    expect(h.eventsOf('settings.changed').at(-1)!.models.custom[0]!.hasKey).toBe(false);
    expect(await h.call('settings.modelKeys', undefined)).toEqual({ place: 'keychain', inVault: [] });

    expect((await h.call('settings.saveCustomModel', { model: MODEL, apiKey: KEY })).hasKey).toBe(true);
    await h.call('agents.resume', { agentId: custom });
    await until(h, custom, 'turn-ended');
    expect(readFileSync(record, 'utf8')).toMatch(/ANTHROPIC_(?:AUTH_TOKEN|API_KEY)/);
    expect(h.emitErrors).toEqual([]);
  });

  it('a new key needs the vault unlocked, and the settings say where the keys are', async () => {
    const { h } = await withMovedKey();
    expect(await h.call('settings.modelKeys', undefined)).toEqual({ place: 'vault', inVault: ['m1'] });
    const second = { ...MODEL, id: 'm2', name: 'Second' };
    expect(await h.fails('settings.saveCustomModel', { model: second, apiKey: 'made-up-2' })).toBe('locked');
    expect(await h.fails('settings.testCustomModel', { id: 'm1' })).toBe('locked');
    await h.call('vault.unlock', { passphrase });
    expect((await h.call('settings.saveCustomModel', { model: second, apiKey: 'made-up-2' })).hasKey).toBe(true);
    expect((await h.call('settings.modelKeys', undefined)).inVault.sort()).toEqual(['m1', 'm2']);
    expect(h.services.secrets.keys('model:')).toEqual([]);

    await h.call('vault.removeSystem', { id: 'model:m1' });
    expect((await h.call('settings.get', undefined)).models.custom.map((m) => [m.id, m.hasKey])).toEqual(expect.arrayContaining([['m1', false], ['m2', true]]));
  });
});
