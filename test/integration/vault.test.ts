import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { isAllowedEnvKey } from '../../packages/agent-core/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness, type HarnessOptions } from './harness.js';

/** The Vault as `createCoreServices` makes it: locked at every start and at quit. */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  vi.unstubAllEnvs();
  cleanup(...dirs.splice(0));
});

async function harness(userData?: string, opts: HarnessOptions = {}): Promise<Harness> {
  const h = await startHarness({ ...opts, ...(userData ? { userData } : {}) });
  open.push(h);
  if (!userData) dirs.push(h.userData);
  return h;
}

const passphrase = 'correct horse battery staple';

describe('the Vault in the main services', { timeout: 60_000 }, () => {
  it('is there from the start with no vault in it, tells the windows, locks at quit and is locked at the next start', async () => {
    const h = await harness();
    expect((await h.call('vault.status', undefined)).state).toBe('none');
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

  it('an agent gets the environment and tools it always had while there is no vault, and the SSH agent and vault tools once there is one', async () => {
    // The person's own SSH agent: with or without a vault, no agent gets it.
    vi.stubEnv('SSH_AUTH_SOCK', '/tmp/the-persons-own.sock');
    const h = await harness(undefined, { confirm: 'accept' });
    const repo = makeRepo();
    dirs.push(repo);
    h.allowOpen(repo);
    const { id: projectId } = (await h.call('projects.open', { path: repo }))!;
    const run = async (title: string) => {
      const record = join(h.userData, `${title}.jsonl`);
      await h.call('settings.update', { patch: { claude: { extraFlags: `--fake-scenario basic --fake-record ${JSON.stringify(record)}` } } });
      const [agent] = await h.call('agents.spawn', { projectId, title, goal: 'Say hello', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
      await waitFor(async () => (await h.call('agents.list', undefined)).find((a) => a.id === agent!.id)?.status === 'turn-ended', 'its turn ended');
      const { envKeys } = JSON.parse(readFileSync(record, 'utf8').split('\n')[0]!) as { envKeys: string[] };
      const { url, secret } = await h.services.mcp.registerAgent(agent!.id, { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} }, {}, { projectId });
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { 'X-Oide-Secret': secret } } }));
      const tools = (await client.listTools()).tools.map((t) => t.name);
      await client.close();
      return { env: envKeys, tools };
    };

    const without = await run('without');
    // Besides the allow-list only what oIDE sets for every agent. On Windows libuv adds these two to every process it starts;
    // on macOS the system's CoreFoundation, which Node loads, sets this one in its own process.
    const fromSystem = { win32: ['LOGONSERVER', 'USERDOMAIN'], darwin: ['__CF_USER_TEXT_ENCODING'] }[process.platform as string] ?? [];
    const own = without.env.filter((k) => !isAllowedEnvKey(k) && !fromSystem.includes(k));
    expect(own.filter((k) => !/^(?:OIDE_|CLAUDE_|NoDefaultCurrentDirectoryInExePath$)/.test(k))).toEqual([]);
    expect(without.tools).toContain('submit_for_review');
    expect(without.tools.filter((t) => t.startsWith('vault_'))).toEqual([]);

    await h.call('vault.create', { passphrase });
    const withOne = await run('with');
    expect(withOne.env.filter((k) => !without.env.includes(k)).sort()).toEqual(['GIT_SSH_COMMAND', 'SSH_AUTH_SOCK']);
    expect(without.env.filter((k) => !withOne.env.includes(k))).toEqual([]);
    expect(withOne.tools.filter((t) => !without.tools.includes(t)).sort()).toEqual(['vault_ask', 'vault_fetch', 'vault_list', 'vault_run']);
    expect(h.emitErrors).toEqual([]);
  });
});
