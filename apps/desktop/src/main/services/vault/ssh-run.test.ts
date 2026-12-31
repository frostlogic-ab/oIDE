import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatVaultSsh, type VaultSshInput, type VaultSshOutcome } from '@oide/mcp-server';
import type { VaultHostKey } from '@oide/protocol';
import { openDatabase, VaultStore } from '@oide/store';
import type { InvokeMeta } from '../../ipc/router.js';
import { VaultAccess, type VaultAgent } from './access.js';
import { VaultAsks } from './ask.js';
import { VaultEntries } from './entries.js';
import { VaultPerson } from './person.js';
import { VaultSshRuns, type VaultSshRunsOptions } from './ssh-run.js';
import { AgentSockets, type SshLoginOutcome } from './ssh/agent-sockets.js';
import { findHostKeys } from './ssh/host-keys.js';
import { NO_SSHD, startSshd, type Sshd } from './ssh/openssh.fixtures.js';
import { VaultService } from './vault.js';

// The real one, which also says what was started.
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, spawn: vi.fn(real.spawn) };
});
/** The `ssh` that were started, by their arguments. */
const started = () => vi.mocked(spawn).mock.calls.filter(([file]) => /^ssh(?:\.exe)?$/.test(basename(file))).map(([, args]) => args);

const PASS = 'correct horse battery staple';
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const user = userInfo().username;
const home = mkdtempSync(join(tmpdir(), 'oide-ssh-run-'));
const authorized = join(home, 'authorized');
afterAll(() => rmSync(home, { recursive: true, force: true }));

const cleanups: Array<() => unknown> = [];
beforeEach(() => void vi.mocked(spawn).mockClear());
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const KEY: VaultHostKey = { host: 'web.example.com', type: 'ssh-ed25519', key: 'AAAA', fingerprint: 'SHA256:web', known: true };

/** The Vault with one SSH key, put together as core.ts does, and a planning agent `p` beside a code agent `a`. */
async function setup(hosts: string[], over: Partial<VaultSshRunsOptions> & { hostKeys?: (host: string) => Promise<VaultHostKey[]> } = {}) {
  const db = openDatabase(':memory:');
  cleanups.push(() => db.close());
  const store = new VaultStore(db, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const log = { warn: () => {} };
  const agents = new Map<string, VaultAgent>([
    ['p', { title: 'Plan: add SSO', live: true, spec: { projectId: 'p1', boardPlan: true } }],
    ['a', { title: 'Agent a', live: true, spec: { projectId: 'p1' } }],
  ]);
  const agent = (id: string) => agents.get(id);
  const vault: VaultService = new VaultService({ store, changed: () => asks.vaultChanged(), log });
  const person = new VaultPerson({ vault, web: false });
  const access = new VaultAccess({ store, person, agent, projectName: () => 'Project one', scheduleName: () => undefined, changed: () => {}, log });
  const entries = new VaultEntries({ store, person, changed: () => {} });
  const outcomes: SshLoginOutcome[] = [];
  const { hostKeys = (host: string) => findHostKeys(host, { files: [] }), ...options } = over;
  const sockets = new AgentSockets({ store, access, available: () => vault.status().state !== 'none', agent, pid: () => undefined, changed: () => {}, login: (_id, o) => void outcomes.push(o), log, hostKeys, requireOpenSsh: async () => {} });
  cleanups.push(() => sockets.dispose());
  entries.onRemoved((id) => access.entryRemoved(id));
  access.onEnd((end) => sockets.accessEnded(end));
  access.countOpen(() => sockets.openUses());
  vault.onLock(() => sockets.locked());
  const asks: VaultAsks = new VaultAsks({ store, vault, access, agent, prepareSsh: (...a) => sockets.prepare(...a), setWait: () => {}, wake: () => undefined, log });
  const dir = join(mkdtempSync(join(home, 'data-')), 'vault-ssh');
  const runs = new VaultSshRuns({ store, vault, access, asks, sockets, isPlanner: (id) => agents.get(id)?.spec.boardPlan === true, dir, log, ...options });
  cleanups.push(() => runs.dispose());

  await vault.create(PASS);
  const entry = entries.makeSshKey({ name: 'Server key', note: '', hosts });
  writeFileSync(authorized, `${entry.publicKey}\n`, { mode: 0o600 });
  const call = (command: string, more: Partial<VaultSshInput> = {}, signal?: AbortSignal, id = 'p') =>
    runs.run({ agentId: id }, { entry: 'server key', host: hosts[0]!, user, command, reason: 'To plan the update', ...more }, signal);
  const requests = () => access.listRequests(desktop);
  const answer = async (decision: 'once' | 'session' | 'denied') => {
    await expect.poll(() => requests().length, { timeout: 10_000 }).toBe(1);
    const [request] = requests();
    await access.answer({ id: request!.id, decision }, desktop);
    return request!;
  };
  const rows = () => store.log.list({ limit: 200 }).rows.flatMap((r) => (r.event.kind === 'access' ? [r.event] : [])).reverse();
  /** As core.ts does when an agent is archived. */
  const archive = async (id: string) => {
    agents.set(id, { ...agents.get(id)!, live: false });
    runs.agentGone(id);
    access.agentArchived(id);
    asks.agentGone(id);
    await sockets.close(id);
  };
  return { vault, access, entries, sockets, runs, entry, call, requests, answer, rows, outcomes, archive, dir };
}

const ranWith = (r: VaultSshOutcome) => {
  if (r.outcome !== 'ran') throw new Error(`It did not run: ${r.outcome}`);
  return r;
};

describe('what the agent may give', () => {
  it.each<[string, Partial<VaultSshInput>]>([
    ['a user that is an option', { user: '-oProxyCommand=touch x' }],
    ['a user that begins with a sign', { user: '-l' }],
    ['a user with a space', { user: 'root -oProxyCommand=x' }],
    ['a user with a space at the end', { user: 'root ' }],
    ['a user with a line break', { user: 'root\n' }],
    ['a user that ssh would expand', { user: '%h' }],
    ['no user', { user: '' }],
    ['a host that is an option', { host: '-oProxyCommand=touch x' }],
    ['a host that begins with a sign', { host: '-web.example.com' }],
    ['a host with a space', { host: 'web.example.com -oProxyCommand=x' }],
    ['a host with a space before it', { host: ' web.example.com' }],
    ['a host with a user', { host: 'root@web.example.com' }],
    ['a URL', { host: 'ssh://web.example.com' }],
    ['an alias', { host: 'web' }],
    ['two ports', { host: 'web.example.com:2222', port: 22 }],
  ])('refuses %s before anyone is asked', async (_what, bad) => {
    const t = await setup(['web.example.com'], { hostKeys: async (host) => [{ ...KEY, host }] });
    await expect(t.call('uptime', bad)).rejects.toMatchObject({ code: 'invalid_input' });
    await t.access.give({ how: 'session', entry: t.entry.id, agent: 'p' }, desktop);
    await expect(t.call('uptime', bad)).rejects.toMatchObject({ code: 'invalid_input' });
    expect(t.requests()).toEqual([]);
    expect(started()).toEqual([]);
  });

  it('only an SSH key, only for a planning agent, and never a Claude sign-in', async () => {
    const t = await setup(['web.example.com'], { hostKeys: async (host) => [{ ...KEY, host }] });
    t.entries.add({ name: 'npm', note: '', hosts: ['web.example.com'], commands: [], value: { kind: 'token', token: 'x' } });
    await expect(t.call('uptime', { entry: 'npm' })).rejects.toThrow('not an SSH key');
    await expect(t.call('uptime', {}, undefined, 'a')).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.call(`echo sk-ant-oat01-${'a'.repeat(90)}`)).rejects.toMatchObject({ code: 'claude_sign_in' });
    expect([t.runs.available({ agentId: 'p' }), t.runs.available({ agentId: 'a' })]).toEqual([true, false]);
    expect(t.requests()).toEqual([]);
    expect(started()).toEqual([]);
  });
});

describe('asking', () => {
  it('waits for the person, and starts no ssh after a no', async () => {
    const t = await setup(['web.example.com'], { hostKeys: async (host) => [{ ...KEY, host }] });
    let over = false;
    const asked = t.call('uptime').finally(() => (over = true));
    await expect.poll(() => t.requests().length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(over).toBe(false);
    expect(started()).toEqual([]);
    expect(await t.answer('denied')).toMatchObject({ agent: { id: 'p' }, use: { host: 'web.example.com' }, reason: 'To plan the update', hostKeys: [{ fingerprint: KEY.fingerprint }] });
    expect(await asked).toEqual({ outcome: 'denied', name: 'Server key' });
    expect(started()).toEqual([]);
  });

  it('a revoke or the end of the call stops an ssh that is not logged in yet', async () => {
    // It takes the connection and never says anything.
    const silent = createServer(() => {}).listen(0, '127.0.0.1');
    await new Promise((resolve) => silent.once('listening', resolve));
    cleanups.push(() => silent.close());
    const host = `127.0.0.1:${(silent.address() as AddressInfo).port}`;
    const t = await setup([host], { hostKeys: async (h) => [{ ...KEY, host: h }] });
    const revoked = t.call('uptime');
    await t.answer('session');
    await expect.poll(() => started().length).toBe(1);
    t.access.revoke(t.access.list(desktop).access[0]!.id, desktop);
    expect(await revoked).toMatchObject({ outcome: 'ran', stopped: 'revoked', signed: false });

    const abort = new AbortController();
    const cancelled = t.call('uptime', {}, abort.signal);
    await t.answer('session');
    await expect.poll(() => started().length).toBe(2);
    abort.abort();
    expect(await cancelled).toMatchObject({ stopped: 'cancelled' });
    expect(readdirSync(t.dir)).toEqual([]);
  });

  it('stops at the time limit', async () => {
    const silent = createServer(() => {}).listen(0, '127.0.0.1');
    await new Promise((resolve) => silent.once('listening', resolve));
    cleanups.push(() => silent.close());
    const t = await setup([`127.0.0.1:${(silent.address() as AddressInfo).port}`], { hostKeys: async (host) => [{ ...KEY, host }], timeMs: 200 });
    const asked = t.call('uptime');
    await t.answer('session');
    expect(await asked).toMatchObject({ stopped: 'timed-out' });
  });
});

describe('with a real sshd', () => {
  const servers: Sshd[] = [];
  beforeAll(async () => {
    if (NO_SSHD) return;
    // The last one runs nothing: it says what it was sent.
    servers.push(...(await Promise.all([startSshd(home, 'first', authorized), startSshd(home, 'second', authorized), startSshd(home, 'echo', authorized, [`ForceCommand printf '%s' "$SSH_ORIGINAL_COMMAND"`])])));
  }, 60_000);
  afterAll(() => servers.forEach((s) => s.child.kill()));
  beforeEach((ctx) => ctx.skip(!!NO_SSHD, NO_SSHD));

  it('runs the command and answers with its output and exit code; each login is in the log', async () => {
    const { host, port } = servers[0]!;
    const t = await setup([host]);
    // The port on its own, as the tool has it.
    const asked = t.call('echo out; echo err >&2; exit 3', { host: '127.0.0.1', port });
    await t.answer('session');
    const r = ranWith(await asked);
    expect(r).toEqual({ outcome: 'ran', command: `${user}@${host}: echo out; echo err >&2; exit 3`, code: 3, signed: true, stdout: { text: 'out\n', cut: false }, stderr: { text: 'err\n', cut: false } });
    expect(formatVaultSsh(r)).toEqual({ text: `${user}@${host}: echo out; echo err >&2; exit 3\nIt ended with exit code 3.\n\nOutput:\nout\n\nErrors:\nerr`, isError: true });
    expect(ranWith(await t.call('echo again'))).toMatchObject({ code: 0, stdout: { text: 'again\n' } });
    expect(t.requests()).toEqual([]);

    const logins = t.rows().filter((e) => e.result);
    expect(logins).toHaveLength(2);
    for (const e of logins) {
      expect(e).toMatchObject({ agent: { id: 'p', name: 'Plan: add SSO' }, project: { id: 'p1', name: 'Project one' }, entry: { id: t.entry.id }, target: { host }, reason: 'To plan the update', decision: 'session', result: { ok: true, signed: true } });
    }
    expect(t.outcomes).toEqual(['signed', 'signed']);
    expect(readdirSync(t.dir)).toEqual([]);
  });

  it('two calls at the same time are each in the log with their own reason', async () => {
    const t = await setup([servers[0]!.host]);
    const first = t.call('echo first');
    await t.answer('session');
    await first;
    const reasons = ['To check nginx', 'To check the disk'];
    await Promise.all(reasons.map((reason) => t.call('echo in', { reason })));
    const logged = t.rows().slice(-6);
    const logins = logged.filter((e) => e.result);
    expect(logins.map((e) => e.reason).sort()).toEqual(reasons);
    // And beside what was asked for with that reason.
    for (const e of logins) expect(logged.find((r) => r.ask === e.ask && !r.result)?.reason).toBe(e.reason);
    expect(new Set(logins.map((e) => e.ask)).size).toBe(2);
  });

  it('once is one login: a second call asks again', async () => {
    const t = await setup([servers[0]!.host]);
    const first = t.call('echo one');
    await t.answer('once');
    expect(ranWith(await first).stdout.text).toBe('one\n');
    expect(t.access.list(desktop).access).toEqual([]);
    const second = t.call('echo two');
    await t.answer('denied');
    expect((await second).outcome).toBe('denied');
    expect(started()).toHaveLength(1);
  });

  it('once also at a server that is not in the entry, whose key is then not kept', async () => {
    const t = await setup([servers[0]!.host]);
    const asked = t.call('echo in', { host: servers[1]!.host });
    expect(await t.answer('once')).toMatchObject({ outside: true });
    expect(ranWith(await asked)).toMatchObject({ code: 0, stdout: { text: 'in\n' } });
    expect(t.entries.read(t.entry.id).hostKeys).toBeUndefined();
  });

  it('refuses a server with another host key than the one that was allowed', async () => {
    const [first, second] = [servers[0]!, servers[1]!];
    // The person allowed the key of the second server for the name of the first.
    const t = await setup([first.host], { hostKeys: async (host) => (await findHostKeys(second.host, { files: [] })).map((k) => ({ ...k, host })) });
    const mark = join(home, 'other-key');
    const asked = t.call(`touch ${mark}`);
    await t.answer('session');
    const r = ranWith(await asked);
    expect(r).toMatchObject({ code: 255, signed: false, stderr: { text: expect.stringContaining('Host key verification failed') as string } });
    expect(formatVaultSsh(r).text.split('\n')[1]).toBe('ssh did not log in, so the command did not run.');
    expect(existsSync(mark)).toBe(false);
    expect(t.outcomes).toEqual([]);
    expect(t.rows().filter((e) => e.result)).toEqual([]);
  });

  it('a command starts nothing on this computer, whatever it holds', async () => {
    const t = await setup([servers[2]!.host]);
    const mark = join(home, 'local');
    const commands = [`echo a; touch ${mark}`, `echo $(touch ${mark})`, `echo \`touch ${mark}\` && touch ${mark}`, `echo "a b" 'c' | tee ${mark} > ${mark}`, `-oProxyCommand=touch ${mark}`, `a\ntouch ${mark}`];
    let asked = t.call(commands[0]!);
    await t.answer('session');
    for (const [i, command] of commands.entries()) {
      if (i) asked = t.call(command);
      expect(ranWith(await asked).stdout.text, command).toBe(command);
      expect(started().at(-1)!.at(-1)).toBe(command);
    }
    expect(vi.mocked(spawn).mock.calls).toHaveLength(commands.length);
    for (const [, , o] of vi.mocked(spawn).mock.calls) expect(o?.shell).toBeUndefined();
    expect(existsSync(mark)).toBe(false);
  });

  type Setup = Awaited<ReturnType<typeof setup>>;
  it.each<[string, string, (t: Setup) => unknown]>([
    ['a revoke', 'revoked', (t) => expect(t.access.revoke(t.access.list(desktop).access[0]!.id, desktop)).toEqual({ closed: 1 })],
    ['a lock', 'locked', (t) => t.vault.lock()],
    ['the archive', 'archived', (t) => t.archive('p')],
    ['removing the entry', 'removed', (t) => t.entries.remove(t.entry.id)],
  ])('%s ends a running command', async (_what, stopped, end) => {
    const t = await setup([servers[0]!.host]);
    const asked = t.call('echo in; exec sleep 60');
    await t.answer('session');
    await expect.poll(() => t.sockets.openUses(), { timeout: 10_000 }).toHaveLength(1);
    await expect.poll(() => t.outcomes).toEqual(['signed']);
    await end(t);
    const r = ranWith(await asked);
    expect(r).toMatchObject({ stopped, signed: true });
    expect(formatVaultSsh(r).text).toContain('may still run there');
    expect(await t.sockets.openUses()).toEqual([]);
  });
});
