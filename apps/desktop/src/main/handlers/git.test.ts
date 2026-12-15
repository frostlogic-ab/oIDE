import { describe, expect, it } from 'vitest';
import type { AgentSpec } from '@oide/protocol';
import { openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { registerGitHandlers } from './git.js';

const invokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };

/** git.resolveDiverged and git.reconcile through the real router and settings store; git and agents are stand-ins. */
function setup() {
  const db = openStore(':memory:');
  const project = db.projects.open('/repo/oide', { name: 'oide' });
  const spawned: AgentSpec[] = [];
  const agents = [
    { id: 'agt-a', projectId: project.id, branch: 'oide/a', title: 'A' },
    { id: 'agt-b', projectId: project.id, branch: 'oide/b', title: 'B' },
  ];
  const s = {
    store: db,
    git: {
      sync: async () => ({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1 }),
      overlaps: async () => [{ agentIds: ['agt-a', 'agt-b'], files: ['src/x.ts'], conflicts: true }],
    },
    projects: { require: () => project },
    agents: {
      require: (id: string) => agents.find((a) => a.id === id)!,
      spawn: async (spec: AgentSpec) => {
        spawned.push(spec);
        return [];
      },
    },
  } as unknown as Services;
  const ctx = { log: { debug() {}, warn() {}, error() {} } } as unknown as MainContext;
  const router = new IpcRouter({ validateOutput: false });
  registerGitHandlers(router, s, ctx);
  const call = (command: string, input: unknown) => router.dispatch({ command, input }, invokeMeta);
  const both = async () => {
    spawned.length = 0;
    const r1 = await call('git.resolveDiverged', { projectId: project.id, conflicts: ['src/x.ts'] });
    const r2 = await call('git.reconcile', { projectId: project.id, agentIds: ['agt-a', 'agt-b'] });
    expect(r1).toMatchObject({ ok: true });
    expect(r2).toMatchObject({ ok: true });
    expect(spawned).toHaveLength(2);
    return [...spawned];
  };
  return { db, both };
}

const second = { id: 'acc-second', label: 'Second' };

describe('git.resolveDiverged and git.reconcile: the account', () => {
  it('start on the default for new agents when it is an extra account that still exists', async () => {
    const { db, both } = setup();
    db.settings.update({ accounts: { defaultLabel: 'Default', list: [second], spawnDefault: second.id } });
    for (const spec of await both()) expect(spec.accountId).toBe('acc-second');
  });

  it('start without an account when the default for new agents is the CLI own account', async () => {
    const { db, both } = setup();
    db.settings.update({ accounts: { defaultLabel: 'Default', list: [second], spawnDefault: 'default' } });
    for (const spec of await both()) expect(spec).not.toHaveProperty('accountId');
  });

  it('start without an account when the default for new agents was removed', async () => {
    const { db, both } = setup();
    db.settings.update({ accounts: { defaultLabel: 'Default', list: [], spawnDefault: second.id } });
    for (const spec of await both()) expect(spec).not.toHaveProperty('accountId');
  });

  it('start without an account when the default strategy leads with a custom model (no Claude plan)', async () => {
    const { db, both } = setup();
    db.settings.update({
      accounts: { defaultLabel: 'Default', list: [second], spawnDefault: second.id },
      models: { defaultPresetId: 'custom', lastUsedStrategy: { kind: 'single', lead: { model: 'custom:mine' } } },
    });
    for (const spec of await both()) {
      expect(spec.strategy.lead.model).toBe('custom:mine');
      expect(spec).not.toHaveProperty('accountId');
    }
  });
});
