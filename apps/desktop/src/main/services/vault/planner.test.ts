import { describe, expect, it } from 'vitest';
import { ToolUseOrigins } from '@oide/agent-core';
import type { VaultCall } from '@oide/mcp-server';
import type { AgentEvent, VaultUse } from '@oide/protocol';
import { openDatabase, VaultStore } from '@oide/store';
import type { InvokeMeta } from '../../ipc/router.js';
import { VaultAccess } from './access.js';
import { VaultAsks } from './ask.js';
import { VaultEntries } from './entries.js';
import { VaultPerson } from './person.js';
import { noVaultForPlannerSubagents, PLANNER_SUBAGENT_NO_VAULT, RESEARCH_SUBAGENT_NO_VAULT } from './planner.js';
import { VaultService } from './vault.js';

const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const HOST = 'api.example.test';

/** The real Vault, access and origins behind the check, as core.ts wires them; only the web request and the command are stand-ins. */
async function setup() {
  const store = new VaultStore(openDatabase(':memory:'), { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const log = { warn: () => {} };
  const specs: Record<string, Record<string, unknown>> = { research: { purpose: 'research' }, planner: { boardPlan: true }, coder: {} };
  const agent = (id: string) => (specs[id] ? { title: id, live: true, spec: { projectId: 'p1', ...specs[id] } } : undefined);
  const vault: VaultService = new VaultService({ store, changed: () => asks.vaultChanged(), log });
  const person = new VaultPerson({ vault, web: false });
  const access = new VaultAccess({ store, person, agent, projectName: () => 'Project', scheduleName: () => undefined, changed: () => {}, log });
  const entries = new VaultEntries({ store, person, changed: () => {} });
  const asks: VaultAsks = new VaultAsks({ store, vault, access, agent, setWait: () => {}, wake: () => undefined, log });
  await vault.create('correct horse battery staple');
  const entry = entries.add({ name: 'npm', note: '', hosts: [HOST], commands: [], value: { kind: 'token', token: 'MARKER-VALUE' } }).id;

  const used: string[] = [];
  const origins = new ToolUseOrigins();
  const guarded = noVaultForPlannerSubagents(
    {
      vault: {
        available: (c) => asks.available(c),
        list: () => (used.push('list'), asks.list()),
        ask: (c, input, signal) => asks.ask(c, input, signal),
        fetch: async () => (used.push('fetch'), undefined as never),
      },
      vaultRun: { run: async () => (used.push('run'), undefined as never) },
      vaultSsh: { available: () => true, run: async () => (used.push('ssh'), undefined as never) },
    },
    {
      isPlanner: (id) => specs[id]?.boardPlan === true,
      fromSubagent: (id, t) => origins.fromSubagent(id, t, 20),
      isResearch: (id) => specs[id]?.purpose === 'research',
      originOf: (id, t) => origins.originOf(id, t, 20),
    },
  );
  let n = 0;
  /** The tool_use line as the CLI prints it, and the id its MCP call then carries. */
  const callOf = (agentId: string, by: 'lead' | 'subagent' | 'unknown'): VaultCall => {
    const toolUseId = `toolu_${++n}`;
    if (by !== 'unknown') origins.observe({ agentId, seq: n, ts: n, type: 'tool-use', toolUseId, name: 'mcp__oide__vault_ask', input: {}, ...(by === 'subagent' ? { parentToolUseId: 'toolu_agent' } : {}) } as AgentEvent);
    return { toolUseId };
  };
  const all = (agentId: string, call: () => VaultCall | undefined): Array<[string, () => Promise<unknown>]> => {
    const c = { agentId, projectId: 'p1' };
    const use: VaultUse = { host: HOST };
    return [
      ['list', async () => guarded.vault.list(c, call())],
      ['ask', async () => guarded.vault.ask(c, { entry: 'npm', use, reason: 'x' } as never, undefined, call())],
      ['fetch', async () => guarded.vault.fetch(c, { entry: 'npm' } as never, undefined, call())],
      ['run', async () => guarded.vaultRun.run(c, { entry: 'npm' } as never, undefined, call())],
      ['ssh', async () => guarded.vaultSsh.run(c, { entry: 'npm' } as never, undefined, call())],
    ];
  };
  return { access, entry, guarded, callOf, all, used, requests: () => access.listRequests(desktop) };
}

describe('the Vault and the subagents of a research agent', () => {
  it("refuses all five tools to a subagent and to a call of unknown origin, also with access, and opens no request", async () => {
    const t = await setup();
    const refused = async () => {
      for (const call of [() => t.callOf('research', 'subagent'), () => t.callOf('research', 'unknown'), () => ({}), () => undefined]) {
        for (const [name, run] of t.all('research', call)) await expect(run(), name).rejects.toMatchObject({ code: 'subagent', message: RESEARCH_SUBAGENT_NO_VAULT });
      }
      expect(t.requests()).toEqual([]);
      expect(t.used).toEqual([]);
    };
    await refused();
    t.access.give({ how: 'session', entry: t.entry, agent: 'research' }, desktop);
    await refused();
    expect(RESEARCH_SUBAGENT_NO_VAULT).toMatch(/calls the Vault's tools itself/);
  });

  it("the research agent's own call still asks the person", async () => {
    const t = await setup();
    const asked = t.guarded.vault.ask({ agentId: 'research', projectId: 'p1' }, { entry: 'npm', use: { host: HOST }, reason: 'To read the API.' } as never, undefined, t.callOf('research', 'lead'));
    await expect.poll(() => t.requests()).toMatchObject([{ agent: { id: 'research' }, reason: 'To read the API.' }]);
    t.access.answer({ id: t.requests()[0]!.id, decision: 'denied' }, desktop);
    await asked;
    for (const [name, run] of t.all('research', () => t.callOf('research', 'lead'))) if (name !== 'ask') await run();
    expect(t.used).toEqual(['list', 'fetch', 'run', 'ssh']);
  });
});

describe('the other agents are as before', () => {
  it("a planner's subagent is refused with its own text; the planner, and a coding agent's subagent, are not", async () => {
    const t = await setup();
    for (const [name, run] of t.all('planner', () => t.callOf('planner', 'subagent'))) await expect(run(), name).rejects.toMatchObject({ code: 'subagent', message: PLANNER_SUBAGENT_NO_VAULT });
    expect(t.used).toEqual([]);
    await t.guarded.vault.list({ agentId: 'planner', projectId: 'p1' }, t.callOf('planner', 'lead'));
    // No tool use id and no subagent in the foreground: the planner's own.
    await t.guarded.vault.list({ agentId: 'planner', projectId: 'p1' }, {});
    await t.guarded.vault.list({ agentId: 'coder', projectId: 'p1' }, t.callOf('coder', 'subagent'));
    await t.guarded.vault.list({ agentId: 'coder', projectId: 'p1' });
    expect(t.used).toEqual(['list', 'list', 'list', 'list']);
  });
});
