import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLaunch } from '@oide/agent-core';
import { AgentSpec, CliInfo, type VaultHostKey } from '@oide/protocol';
import { defaultSettings, openDatabase, VaultStore } from '@oide/store';
import type { InvokeMeta } from '../../../ipc/router.js';
import { VaultAccess, type VaultAgent } from '../access.js';
import { VaultAsks } from '../ask.js';
import { VaultEntries } from '../entries.js';
import { VaultPerson } from '../person.js';
import { VaultService } from '../vault.js';
import { AgentSockets, type AgentSocketsOptions, type MainSsh, type SshLoginOutcome } from './agent-sockets.js';
import { findHostKeys } from './host-keys.js';
import { generateSshKey } from './keys.js';
import { sshProcesses } from './processes.js';
import { NO_SSHD, openssh, run, startSshd, type Ran, type Sshd } from './openssh.fixtures.js';

const windows = process.platform === 'win32';
const PASS = 'correct horse battery staple';
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const home = mkdtempSync(join(tmpdir(), 'oide-sockets-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (cleanups.length) await cleanups.pop()!();
});

const spec = (patch: Partial<AgentSpec> = {}) => AgentSpec.parse({ projectId: 'p1', title: 'Fix login', goal: 'Fix it.', strategy: { kind: 'single', lead: { model: 'opus', effort: 'high' } }, ...patch });
const KEY: VaultHostKey = { host: 'github.com', type: 'ssh-ed25519', key: 'AAAA', fingerprint: 'SHA256:github', known: false };

/** The Vault with one SSH key, put together as core.ts does, and two agents of one project. */
async function setup(hosts: string[], over: Partial<AgentSocketsOptions> = {}) {
  const db = openDatabase(':memory:');
  cleanups.push(() => db.close());
  const store = new VaultStore(db, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const log = { warn: () => {} };
  const agents = new Map<string, VaultAgent>(['a', 'b'].map((id) => [id, { title: `Agent ${id}`, live: true, spec: { projectId: 'p1' } }]));
  const vault: VaultService = new VaultService({ store, changed: () => asks.vaultChanged(), log });
  const person = new VaultPerson({ vault, web: false });
  const access = new VaultAccess({ store, person, agent: (id) => agents.get(id), projectName: () => 'Project', scheduleName: () => undefined, changed: () => {}, log });
  const entries = new VaultEntries({ store, person, changed: () => {} });
  const outcomes: SshLoginOutcome[] = [];
  const sockets = new AgentSockets({
    store,
    access,
    available: () => vault.status().state !== 'none',
    agent: (id) => agents.get(id),
    // Linux tells which socket an `ssh` was given. Elsewhere it has to be below the agent's CLI: here this process starts it.
    pid: () => (process.platform === 'linux' ? undefined : process.pid),
    changed: () => {},
    login: (_id, outcome) => void outcomes.push(outcome),
    log,
    hostKeys: async (host) => [{ ...KEY, host }],
    requireOpenSsh: async () => {},
    ...over,
  });
  cleanups.push(() => sockets.dispose());
  entries.onRemoved((id) => access.entryRemoved(id));
  access.onEnd((end) => sockets.accessEnded(end));
  vault.onLock(() => sockets.locked());
  const asks: VaultAsks = new VaultAsks({ store, vault, access, agent: (id) => agents.get(id), prepareSsh: (...a) => sockets.prepare(...a), setWait: () => {}, wake: () => undefined, log: { warn: () => {} } });

  await vault.create(PASS);
  const entry = entries.makeSshKey({ name: 'Deploy key', note: '', hosts });
  const allow = async (how: 'session' | 'once', host = hosts[0]!, agent = 'a') => {
    const asked = asks.ask({ agentId: agent }, { entry: 'deploy key', use: { host }, reason: 'To push the branch' });
    // Reading the server's key can take a while. When it fails there is no request, and `asked` says why.
    await Promise.race([asked, expect.poll(() => access.listRequests(desktop).length, { timeout: 10_000 }).toBe(1)]);
    const [request] = access.listRequests(desktop);
    await access.answer({ id: request!.id, decision: how }, desktop);
    return { request: request!, answer: await asked };
  };
  const logged = () => store.log.list({ limit: 200 }).rows.map((r) => r.event).reverse();
  return { store, vault, access, entries, sockets, asks, agents, entry, allow, logged, outcomes, open: (id: string, patch?: Partial<AgentSpec>) => sockets.open(spec(patch), id, home) };
}

const listed = async (socket: string) => (await run(openssh.add!, ['-L'], { env: { SSH_AUTH_SOCK: socket } })).stdout.replaceAll('\r\n', '\n').replace('The agent has no identities.\n', '');

describe('a socket for each agent', () => {
  it('is the same at each start, only this user can open its folder, and it goes when the agent is archived', async (ctx) => {
    ctx.skip(windows, 'a named pipe has no folder');
    const t = await setup(['github.com']);
    const { socket } = (await t.open('a'))!;
    expect((await t.open('a'))!.socket).toBe(socket);
    expect((await t.open('b'))!.socket).not.toBe(socket);
    expect(statSync(dirname(socket)).mode & 0o777).toBe(0o700);
    expect(statSync(socket).mode & 0o777).toBe(0o600);
    await t.sockets.close('a');
    expect(existsSync(dirname(socket))).toBe(false);
  });

  it('has a short path also when the temp folder has a long one', async (ctx) => {
    ctx.skip(windows, 'a named pipe has no such limit');
    const long = join(home, 'x'.repeat(100));
    mkdirSync(long);
    vi.stubEnv('TMPDIR', long);
    const { socket } = (await (await setup(['github.com'])).open('a'))!;
    expect(Buffer.byteLength(socket)).toBeLessThanOrEqual(103);
    expect(existsSync(socket)).toBe(true);
  });

  it('is not made for agents that never use the Vault, for a planning agent, for an archived one, or without a Vault', async () => {
    const t = await setup(['github.com']);
    for (const patch of [{ kind: 'orchestrator' }, { reviewOf: 'b' }, { boardPlan: true, artifactId: 'art' }, { boardTriage: true, artifactId: 'art' }, { purpose: 'video-export', artifactId: 'art' }] as const) {
      expect(await t.open('a', patch), JSON.stringify(patch)).toBeUndefined();
    }
    t.agents.set('b', { ...t.agents.get('b')!, live: false });
    expect(await t.open('b')).toBeUndefined();
    expect(await (await setup(['github.com'], { available: () => false })).open('a')).toBeUndefined();
    const retrieval = await setup(['github.com'], { isRetrievalAgent: (id) => id === 'a' });
    expect(await retrieval.open('a', { artifactId: 'art' })).toBeUndefined();
    expect(await retrieval.open('b', { artifactId: 'art' })).toBeDefined();
  });

  it('is made for a planning agent when main needs it, not when its CLI starts, and not once it is archived', async () => {
    const t = await setup(['github.com']);
    const planner: VaultAgent = { ...t.agents.get('a')!, spec: { projectId: 'p1', boardPlan: true } };
    t.agents.set('a', planner);
    const socket = await t.sockets.socketFor('a');
    expect(await t.sockets.socketFor('a')).toBe(socket);
    expect(await t.open('a', { boardPlan: true, artifactId: 'art' })).toBeUndefined();
    await t.sockets.close('a');
    t.agents.set('a', { ...planner, live: false });
    await expect(t.sockets.socketFor('a')).rejects.toMatchObject({ code: 'no_ssh_agent' });
  });

  it('is made for a research agent, also while the Vault is locked', async () => {
    const t = await setup(['github.com']);
    const research = { purpose: 'research', artifactId: 'rec', workIn: 'artifact-folder' } as const;
    t.vault.lock();
    const { socket } = (await t.open('a', research))!;
    await t.vault.unlock(PASS);
    expect((await t.open('a', research))!.socket).toBe(socket);
    expect((await t.open('b'))!.socket).not.toBe(socket);
  });

  it('gives git an SSH command without shared connections, unless the project has its own', async () => {
    const t = await setup(['github.com']);
    const repo = join(home, 'own-command');
    await run('git', ['init', '-q', repo]);
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'none'));
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    expect((await t.sockets.open(spec(), 'a', repo))!.gitSshCommand).toMatch(/ -o ControlMaster=no -o ControlPath=none$/);
    await run('git', ['-C', repo, 'config', 'core.sshCommand', 'ssh -i mine']);
    expect((await t.sockets.open(spec(), 'a', repo))!.gitSshCommand).toBeUndefined();
  });

  it('offers a key to the agent that has access to it, not to another one, and to nobody while locked', async (ctx) => {
    ctx.skip(!openssh.add, 'ssh-add is not installed');
    const t = await setup(['github.com']);
    const [a, b] = [(await t.open('a'))!.socket, (await t.open('b'))!.socket];
    expect(await listed(a)).toBe('');
    await t.allow('session');
    expect(await listed(a)).toBe(`${t.entry.publicKey}\n`);
    expect(await listed(b)).toBe('');
    t.vault.lock();
    expect(await listed(a)).toBe('');
  });
});

describe('asking for an SSH key', () => {
  it('shows the key of a host nobody knows with the request, and trusts it only after a yes', async () => {
    const t = await setup(['github.com']);
    await t.open('a');
    const asked = t.asks.ask({ agentId: 'a' }, { entry: t.entry.id, use: { host: 'github.com' }, reason: 'To push' });
    await expect.poll(() => t.access.listRequests(desktop)).toHaveLength(1);
    const [request] = t.access.listRequests(desktop);
    expect(request!.hostKeys).toEqual([KEY]);
    await t.access.answer({ id: request!.id, decision: 'denied' }, desktop);
    expect((await asked).outcome).toBe('denied');
    expect(t.entries.read(t.entry.id).hostKeys).toBeUndefined();

    expect((await t.allow('session')).answer).toMatchObject({ outcome: 'allowed', how: 'session', newHost: { fingerprints: [KEY.fingerprint] } });
    expect(t.entries.read(t.entry.id).hostKeys).toEqual([KEY]);
    expect(t.logged()).toContainEqual({ kind: 'oide', action: 'host-keys-saved', entry: { id: t.entry.id, name: 'Deploy key' }, host: 'github.com', fingerprints: [KEY.fingerprint] });
  });

  it('asks also with access, while the key of the host is not known', async () => {
    const t = await setup(['github.com', 'gitlab.com']);
    await t.open('a');
    await t.allow('session', 'github.com');
    expect((await t.asks.ask({ agentId: 'a' }, { entry: t.entry.id, use: { host: 'github.com' }, reason: 'Again' })).outcome).toBe('allowed');
    expect((await t.allow('session', 'gitlab.com')).request.hostKeys).toEqual([{ ...KEY, host: 'gitlab.com' }]);
  });

  it('reads the keys when the entry is saved, never replaces them, and drops those of a host that is taken away', async () => {
    const t = await setup(['github.com']);
    await t.sockets.learn(t.entry);
    expect(t.entries.read(t.entry.id)).toMatchObject({ hostKeys: [KEY], updatedAt: t.entry.updatedAt });
    t.access.saveHostKeys(t.entry.id, [{ ...KEY, key: 'BBBB', fingerprint: 'SHA256:other' }]);
    expect(t.entries.read(t.entry.id).hostKeys).toEqual([KEY]);
    await t.entries.edit({ id: t.entry.id, hosts: ['gitlab.com'], passphrase: PASS }, desktop);
    expect(t.entries.read(t.entry.id).hostKeys).toBeUndefined();
  });

  it.each<[string, Partial<AgentSocketsOptions>, boolean, string]>([
    ['the server cannot be read', { hostKeys: async () => [] }, true, 'no_host_key'],
    ['ssh is too old', { requireOpenSsh: () => Promise.reject(Object.assign(new Error('8.9'), { code: 'old_openssh' })) }, true, 'old_openssh'],
    ['the agent has no socket', {}, false, 'no_ssh_agent'],
  ])('does not bother the person when %s', async (_why, over, opened, code) => {
    const t = await setup(['github.com'], over);
    if (opened) await t.open('a');
    await expect(t.asks.ask({ agentId: 'a' }, { entry: t.entry.id, use: { host: 'github.com' }, reason: 'To push' })).rejects.toMatchObject({ code });
    expect(t.access.listRequests(desktop)).toEqual([]);
  });
});

describe('with a real sshd', () => {
  const user = userInfo().username;
  const authorized = join(home, 'authorized');
  const known = join(home, 'known');
  const servers: Sshd[] = [];

  async function start(name: string) {
    const server = await startSshd(home, name, authorized);
    writeFileSync(known, `[127.0.0.1]:${server.port} ${readFileSync(server.publicKeyFile, 'utf8')}`, { flag: 'a' });
    servers.push(server);
  }

  beforeAll(async () => {
    if (NO_SSHD) return;
    await Promise.all([start('first'), start('second')]);
  }, 60_000);
  afterAll(() => servers.forEach((s) => s.child.kill()));
  beforeEach((ctx) => ctx.skip(!!NO_SSHD, NO_SSHD));

  /** An agent with a socket, the Vault's only key authorized on both servers, and only the first server in the entry. */
  async function agent(over: Partial<AgentSocketsOptions> = {}) {
    const [first, second] = [servers[0]!, servers[1]!];
    // `known_hosts` of the person does not have them: the keys come from the servers.
    const t = await setup([first.host], { hostKeys: (host) => findHostKeys(host, { files: [] }), ...over });
    writeFileSync(authorized, `${t.entry.publicKey}\n`, { mode: 0o600 });
    const ref = (await t.open('a'))!;
    const options = ['-F', '/dev/null', ...['BatchMode=yes', 'StrictHostKeyChecking=yes', `UserKnownHostsFile=${known}`, 'IdentityFile=/dev/null'].flatMap((o) => ['-o', o])];
    const env = { SSH_AUTH_SOCK: ref.socket, GIT_SSH_COMMAND: `${ref.gitSshCommand ?? 'ssh'} ${options.join(' ')}` };
    const args = (server: { port: number }, ...rest: string[]) => [...options, '-p', String(server.port), `${user}@127.0.0.1`, ...rest];
    const ssh = (server: { port: number }, command: string): Promise<Ran> => run(openssh.ssh!, args(server, command), { env });
    return { ...t, first, second, env, args, ssh, socket: ref.socket };
  }

  it('git pushes with a key that is only in the Vault, and the log has the host and that it was signed', async () => {
    const t = await agent();
    const { request } = await t.allow('session');
    expect(request.hostKeys).toEqual([expect.objectContaining({ host: t.first.host, type: 'ssh-ed25519', known: false })]);

    const [bare, work] = [mkdtempSync(join(home, 'bare-')), mkdtempSync(join(home, 'work-'))];
    const git = (...args: string[]) => run('git', ['-C', work, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { env: t.env });
    await run('git', ['init', '-q', '--bare', bare]);
    await git('init', '-q', '-b', 'main');
    await git('commit', '-q', '--allow-empty', '-m', 'First');
    const pushed = await git('push', `ssh://${user}@${t.first.host}${bare}`, 'main');
    expect(pushed.code, pushed.stderr).toBe(0);
    expect((await run('git', ['-C', bare, 'log', '--format=%s', 'main'])).stdout).toBe('First\n');

    expect(t.logged().at(-1)).toMatchObject({ kind: 'access', agent: { id: 'a' }, target: { host: t.first.host }, reason: 'To push the branch', decision: 'session', result: { ok: true, signed: true } });
    expect(t.outcomes).toEqual(['signed']);
    // Nothing on disk holds the private half.
    const text = t.store.readEntry(t.entry.id) as { secret: { privateKey: string } };
    const line = text.secret.privateKey.split('\n')[2]!;
    for (const f of readdirSync(home, { recursive: true, encoding: 'utf8' })) if (statSync(join(home, f)).isFile()) expect(readFileSync(join(home, f), 'latin1')).not.toContain(line);
  });

  // On 2026-12-31 a research agent could not log in to a server: it had no SSH agent and no way to ask for the key.
  it("a research agent's own launch environment: ssh is refused before the person's yes, and logs in after it", async () => {
    const t = await agent();
    const research = spec({ purpose: 'research', artifactId: 'rec', workIn: 'artifact-folder', title: 'Research: what runs on the server?' });
    const sshAgent = (await t.sockets.open(research, 'a', home))!;
    const { env, command } = buildLaunch(research, {
      agentId: 'a',
      sessionId: '11111111-2222-4333-8444-555555555555',
      cwd: home,
      cli: CliInfo.parse({ found: true, path: '/usr/bin/claude', version: '2.1.333', inTestedRange: true, features: {} }),
      settings: defaultSettings(),
      sshAgent,
      vault: true,
      // An agent of the person's own that is not to be used, and a variable that is not to get through.
      baseEnv: { ...process.env, SSH_AUTH_SOCK: '/nowhere/agent.sock', SOME_TOKEN: 'x' },
    });
    expect(command).toBe('/usr/bin/claude');
    expect(env).toMatchObject({ SSH_AUTH_SOCK: sshAgent.socket });
    expect(env).not.toHaveProperty('SOME_TOKEN');
    /** As its Bash tool does: with this environment and nothing of ours. */
    const ssh = () =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const child = spawn(openssh.ssh!, t.args(t.first, 'echo in'), { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (out += String(d)));
        child.once('close', (code) => resolve({ code, out }));
      });

    expect(await ssh()).toEqual({ code: 255, out: expect.stringContaining('Permission denied (publickey)') });
    const asked = t.asks.ask({ agentId: 'a' }, { entry: t.entry.id, use: { host: t.first.host }, reason: 'To see what runs' });
    await expect.poll(() => t.access.listRequests(desktop).length, { timeout: 10_000 }).toBe(1);
    expect((await ssh()).code, 'while the person has not answered').toBe(255);
    expect(t.outcomes).toEqual([]);
    await t.access.answer({ id: t.access.listRequests(desktop)[0]!.id, decision: 'session' }, desktop);
    expect(await asked).toMatchObject({ outcome: 'allowed', how: 'session' });
    expect(await ssh()).toEqual({ code: 0, out: 'in\n' });
    expect(t.logged().at(-1)).toMatchObject({ kind: 'access', agent: { id: 'a' }, target: { host: t.first.host }, reason: 'To see what runs', result: { ok: true, signed: true } });
  });

  it("a known limit (L12 of the security review): access for the session serves every ssh in a research agent's shell, so a subagent's too", async () => {
    const t = await agent();
    await t.allow('session');
    // A subagent's Bash is the same process tree and has the same environment: nothing tells whose `ssh` it is.
    for (const _by of ['the research agent', 'its code-researcher']) expect(await t.ssh(t.first, 'echo in')).toMatchObject({ code: 0, stdout: 'in\n' });
    expect(t.access.listRequests(desktop)).toEqual([]);
    // Once is for one login, whoever makes it.
    const once = await agent();
    await once.allow('once');
    expect((await once.ssh(once.first, 'echo in')).code).toBe(0);
    expect((await once.ssh(once.first, 'echo in')).code).toBe(255);
  });

  it('is refused at a second server that is not in the entry, though that one would let the key in', async () => {
    const t = await agent();
    await t.allow('session');
    expect((await t.ssh(t.second, 'echo in')).code).toBe(255);
    expect(t.outcomes).toEqual(['host_key']);
    expect(await t.ssh(t.first, 'echo in')).toMatchObject({ code: 0, stdout: 'in\n' });
  });

  it('once is one login, also at a host that is not in the entry, and only there', async () => {
    const t = await agent();
    const { request, answer } = await t.allow('once', t.second.host);
    expect(request).toMatchObject({ outside: true, hostKeys: [{ host: t.second.host }] });
    expect(answer).toMatchObject({ outcome: 'allowed', how: 'once' });
    expect((await t.ssh(t.first, 'echo in')).code).toBe(255);
    expect(await t.ssh(t.second, 'echo in')).toMatchObject({ code: 0, stdout: 'in\n' });
    expect((await t.ssh(t.second, 'echo in')).code).toBe(255);
    expect(t.entries.read(t.entry.id).hostKeys).toBeUndefined();
  });

  it('refuses a server whose key changed', async () => {
    const t = await agent();
    await t.allow('session');
    // The entry has the key of the first server; the second one stands for the same host with another key.
    const keys = t.entries.read(t.entry.id).hostKeys!;
    expect(keys.map((k) => k.key)).not.toEqual((await findHostKeys(t.second.host, { files: [] })).map((k) => k.key));
    writeFileSync(known, `* ${readFileSync(join(home, 'second.pub'), 'utf8')}`, { flag: 'a' });
    expect((await t.ssh(t.second, 'echo in')).code).toBe(255);
    expect(t.outcomes).toEqual(['host_key']);
  });

  it('another agent with the path of the socket gets no signature', async () => {
    // This process starts the `ssh`, so it stands for the CLI of the other agent.
    const t = await agent({ pid: (id) => (id === 'b' ? process.pid : 999_999_999) });
    await t.allow('session');
    const mine = join(home, 'config-b');
    writeFileSync(mine, `IdentityAgent ${t.socket}\n`);
    const other = (await t.open('b'))!.socket;
    const args = t.args(t.first, 'echo in');
    args[1] = mine;
    expect((await run(openssh.ssh!, args, { env: { SSH_AUTH_SOCK: other } })).code).toBe(255);
    expect(t.outcomes).toEqual(['no_process']);
  });

  it('a known limit (L3 of the security review): a program that sets SSH_AUTH_SOCK to the path counts as the agent', async (ctx) => {
    ctx.skip(process.platform !== 'linux', 'only Linux tells the variables of a process');
    // Its own process is known, and this ssh is not below it.
    const t = await agent({ pid: () => 999_999_999 });
    await t.allow('session');
    expect((await t.ssh(t.first, 'echo in')).stdout).toBe('in\n');
  });

  it('signs for an ssh that main started, by its process, on a system that tells neither variables nor its parent; not for another one', async () => {
    const real = sshProcesses();
    const bare = (all: Awaited<ReturnType<typeof real.list>>) => all.map(({ socket: _socket, ...p }) => ({ ...p, parents: [] }));
    const t = await agent({ pid: () => undefined, processes: { ...real, list: async () => bare(await real.list()), listNow: () => bare(real.listNow()) } });
    await t.allow('session');
    /** As main starts it, or as any program with the path of the socket does. */
    const ssh = async (main?: MainSsh) => {
      const child = spawn(openssh.ssh!, t.args(t.first, 'echo in'), { env: { ...process.env, ...t.env }, stdio: ['ignore', 'pipe', 'ignore'] });
      const unfollow = main && t.sockets.follow('a', child.pid!, main);
      const code = await new Promise((resolve) => child.once('close', resolve));
      unfollow?.();
      return code;
    };
    const own: MainSsh = { entry: t.entry.id, host: t.first.host, reason: 'To look' };
    expect(await ssh(own)).toBe(0);
    expect(own).toMatchObject({ signed: true, access: t.access.list(desktop).access[0]!.id });
    expect(await ssh()).toBe(255);
    expect(t.outcomes).toEqual(['signed', 'no_process']);
    // It is for the entry and the host it was started for, though the agent may use the key at this server.
    expect(await ssh({ entry: t.entry.id, host: 'elsewhere.example', reason: 'To look' })).toBe(255);
    expect(await ssh({ entry: 'another', host: t.first.host, reason: 'To look' })).toBe(255);
    expect(t.outcomes.slice(2)).toEqual(['host_key', 'no_access']);
  });

  /** An `ssh` that is logged in and stays so, and a promise of its end. */
  async function session(t: Awaited<ReturnType<typeof agent>>) {
    const child = spawn(openssh.ssh!, t.args(t.first, 'echo in; exec sleep 60'), { env: { ...process.env, ...t.env }, stdio: ['ignore', 'pipe', 'ignore'] });
    cleanups.push(() => child.kill('SIGKILL'));
    const ended = new Promise<string>((resolve) => child.once('exit', () => resolve('ended')));
    await new Promise((resolve) => child.stdout.once('data', resolve));
    return { ended, running: () => child.exitCode === null && child.signalCode === null };
  }

  it('revoke ends an open session and says 1, and leaves one that did not use the key', async () => {
    const t = await agent();
    await t.allow('session');
    const own = join(home, 'own');
    const other = generateSshKey();
    writeFileSync(own, other.privateKeyText, { mode: 0o600 });
    writeFileSync(authorized, `${other.key.publicLine}\n`, { flag: 'a' });
    const file = spawn(openssh.ssh!, ['-i', own, '-o', 'IdentitiesOnly=yes', ...t.args(t.first, 'echo in; exec sleep 60').filter((a, i, all) => a !== 'IdentityFile=/dev/null' && all[i + 1] !== 'IdentityFile=/dev/null')], { env: { ...process.env, ...t.env }, stdio: ['ignore', 'pipe', 'ignore'] });
    cleanups.push(() => file.kill('SIGKILL'));
    await new Promise((resolve) => file.stdout.once('data', resolve));

    const s = await session(t);
    const [given] = t.access.list(desktop).access;
    expect(await t.sockets.openUses()).toEqual([given!.id]);
    expect(t.access.revoke(given!.id, desktop)).toEqual({ closed: 1 });
    expect(await s.ended).toBe('ended');
    expect(await t.sockets.openUses()).toEqual([]);
    expect(file.exitCode ?? file.signalCode).toBeNull();
    expect((await t.ssh(t.first, 'echo in')).code).toBe(255);
  });

  it('revoke ends an ssh that went to the background after its login', async (ctx) => {
    ctx.skip(process.platform !== 'linux', 'only Linux tells which process went on');
    const t = await agent();
    await t.allow('session');
    const control = join(home, 'control');
    const started = await run(openssh.ssh!, ['-f', '-N', '-M', '-S', control, ...t.args(t.first)], { env: t.env });
    expect(started.code, started.stderr).toBe(0);
    const check = () => run(openssh.ssh!, ['-S', control, '-O', 'check', ...t.args(t.first)], { env: t.env });
    expect((await check()).code).toBe(0);
    expect(t.access.revoke(t.access.list(desktop).access[0]!.id, desktop)).toEqual({ closed: 1 });
    await expect.poll(async () => (await check()).code).not.toBe(0);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof agent>>) => unknown]>([
    ['a lock', (t) => t.vault.lock()],
    ['the archive', (t) => t.sockets.close('a')],
    ['removing the entry', (t) => t.entries.remove(t.entry.id)],
  ])('%s ends an open session, also one that was allowed once', async (_what, end) => {
    const t = await agent();
    await t.allow('once');
    const s = await session(t);
    expect(s.running()).toBe(true);
    await end(t);
    expect(await s.ended).toBe('ended');
  });
});
