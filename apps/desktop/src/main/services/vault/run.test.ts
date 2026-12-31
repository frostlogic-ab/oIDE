import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { formatVaultRun, OideMcpServer, type VaultRunOutcome } from '@oide/mcp-server';
import type { VaultAddEntryInput, VaultNotice, VaultSecretIn } from '@oide/protocol';
import { openDatabase, VaultStore } from '@oide/store';
import type { InvokeMeta } from '../../ipc/router.js';
import { VaultAccess, type VaultAgent } from './access.js';
import { VaultAsks, type VaultAsksOptions } from './ask.js';
import { VaultEntries } from './entries.js';
import { VaultPerson } from './person.js';
import { CMD_READS, commandText, isForbiddenVariable, runEnv, startOf, VaultRuns, type VaultRunsOptions } from './run.js';
import { VaultService } from './vault.js';

// The real one, but for the one test that says otherwise.
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, spawn: vi.fn(real.spawn) };
});

const PASS = 'correct horse battery staple';
const VALUE = 'MARKER/value+7f3a"q';
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const windows = process.platform === 'win32';
const ENV: VaultSecretIn = { way: 'env', variable: 'MY_TOKEN' };

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function until<T>(fn: () => T | undefined | false, what: string): Promise<T> {
  for (const end = Date.now() + 10_000; ; await new Promise((r) => setTimeout(r, 10))) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

const folder = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oide-vault-run-')));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    // A zombie waits for its parent and runs nothing.
    return process.platform !== 'linux' || !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return false;
  }
};

const token: VaultAddEntryInput = { name: 'npm', note: '', hosts: [], commands: ['node'], value: { kind: 'token', token: VALUE } };
const login: VaultAddEntryInput = { name: 'registry', note: '', hosts: [], commands: ['node'], value: { kind: 'login', username: 'robot-user', password: VALUE } };

/** The Vault as core.ts puts it together, one agent in its worktree, and real processes. */
async function setup(over: Partial<VaultRunsOptions> = {}, waiting: Partial<VaultAsksOptions> = {}, spec: Partial<VaultAgent['spec']> = {}) {
  const [work, data, scripts] = [folder(), folder(), folder()];
  const db = openDatabase(':memory:');
  cleanups.push(() => db.close());
  const store = new VaultStore(db, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const warned: unknown[] = [];
  const log = { warn: (...a: unknown[]) => void warned.push(a) };
  const agent = (id: string): VaultAgent | undefined => (id === 'a' ? { title: 'Agent a', live: true, spec: { projectId: 'p1', ...spec } } : undefined);
  const vault: VaultService = new VaultService({ store, changed: () => asks.vaultChanged(), log });
  const person = new VaultPerson({ vault, web: false });
  const access = new VaultAccess({ store, person, agent, projectName: () => 'Project one', scheduleName: () => undefined, changed: () => {}, log });
  const entries = new VaultEntries({ store, person, changed: () => {} });
  entries.onRemoved((id) => access.entryRemoved(id));
  const asks: VaultAsks = new VaultAsks({ store, vault, access, agent, setWait: () => {}, wake: () => undefined, log, ...waiting });
  const dir = join(data, 'vault-run');
  const ran: unknown[] = [];
  const env = { ...process.env, PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), NOT_FOR_AGENTS: 'x' };
  const runs = new VaultRuns({ store, vault, access, asks, cwd: () => work, dir, ran: (id, { ms: _ms, ...r }) => void ran.push([id, r]), log, env: () => env, ...over });
  cleanups.push(() => runs.dispose());
  await vault.create(PASS);

  const add = async (e: VaultAddEntryInput) => {
    const { id } = entries.add(e);
    await access.give({ how: 'session', entry: id, agent: 'a' }, desktop);
    return id;
  };
  /** Runs `code` as a script of its own with Node, found on the PATH. */
  const node = (code: string, args: string[] = [], o: { entry?: string; secretIn?: VaultSecretIn; signal?: AbortSignal } = {}) => {
    const file = join(scripts, `${readdirSync(scripts).length}.cjs`);
    writeFileSync(file, code);
    return runs.run({ agentId: 'a' }, { entry: o.entry ?? 'npm', program: 'node', args: [file, ...args], secretIn: o.secretIn ?? ENV, reason: 'To test' }, o.signal);
  };
  const files = () => (existsSync(dir) ? readdirSync(dir) : []);
  const rows = () => store.log.list({}).rows.flatMap((r) => (r.event.kind === 'access' ? [r.event] : []));
  return { work, dir, scripts, store, vault, access, entries, runs, ran, warned, add, node, files, rows };
}

const ranWith = (r: VaultRunOutcome) => {
  if (r.outcome !== 'ran') throw new Error(`It did not run: ${r.outcome}`);
  return r;
};

describe('without an answer in time', () => {
  it('the agent goes on, hears the late yes once, and the same call then runs the command', async () => {
    let timeUp = () => {};
    const sent: VaultNotice[] = [];
    const t = await setup({}, { after: (_ms, fn) => ((timeUp = fn), () => {}), wake: (_id, msg) => void sent.push(msg) });
    t.entries.add(token);
    const input = { entry: 'npm', program: 'node', args: ['-e', 'console.log(process.env.MY_TOKEN.length)'], secretIn: ENV, reason: 'To test' };
    const call = t.runs.run({ agentId: 'a' }, input);
    timeUp();
    expect(await call).toEqual({ outcome: 'no-answer', name: 'npm' });
    expect(sent).toEqual([]);

    const [request, ...more] = t.access.listRequests(desktop);
    expect(more).toEqual([]);
    await t.access.answer({ id: request!.id, decision: 'once' }, desktop);
    expect(sent).toEqual([{ kind: 'oide-notice', notice: 'vault-allowed', name: 'npm', how: 'once', use: request!.use }]);
    expect(ranWith(await t.runs.run({ agentId: 'a' }, input)).stdout.text.trim()).toBe(String(VALUE.length));
    expect(sent).toHaveLength(1);
  });
});

describe('how the secret goes in', () => {
  it('on standard input, in a variable, or in two for a login; nothing else of oIDE\'s environment', async () => {
    const t = await setup();
    await t.add(token);
    await t.add(login);
    const hash = `const h = (s) => require('node:crypto').createHash('sha256').update(s ?? '').digest('hex').slice(0, 8);`;
    const h = (s: string) => /h:(\w+)/.exec(s)?.[1];
    const expected = h(ranWith(await t.node(`${hash} console.log('h:' + h(process.argv[2]))`, [VALUE])).stdout.text);
    const stdin = ranWith(await t.node(`${hash} let s = ''; process.stdin.on('data', (d) => (s += d)).on('end', () => console.log('h:' + h(s)))`, [], { secretIn: { way: 'stdin' } }));
    const env = ranWith(await t.node(`${hash} console.log('h:' + h(process.env.MY_TOKEN), process.env.NOT_FOR_AGENTS, process.cwd())`));
    const both = ranWith(await t.node(`${hash} console.log('h:' + h(process.env.P), process.env.U.length, process.env.U)`, [], { entry: 'registry', secretIn: { way: 'login', usernameVariable: 'U', passwordVariable: 'P' } }));
    expect([stdin, env, both].map((r) => h(r.stdout.text))).toEqual([expected, expected, expected]);
    expect(env.stdout.text).toContain(`undefined ${t.work}`);
    expect(both.stdout.text).toContain('10 [secret removed]');
    expect(t.ran).toContainEqual(['a', { kind: 'login', way: 'login', outcome: 'ok' }]);
  });

  it('two variables only for a login, and a file only with a place for its path', async () => {
    const t = await setup();
    await t.add(token);
    await expect(t.node('', [], { secretIn: { way: 'login', usernameVariable: 'U', passwordVariable: 'P' } })).rejects.toThrow('Only a login');
    await expect(t.node('', [], { secretIn: { way: 'login', usernameVariable: 'U', passwordVariable: 'u' } })).rejects.toThrow('two different');
    await expect(t.node('', [], { secretIn: { way: 'file' } })).rejects.toThrow('{file}');
  });

  it('never an SSH key', async () => {
    const t = await setup();
    await t.entries.makeSshKey({ name: 'deploy', note: '', hosts: ['github.com'] });
    await expect(t.node('', [], { entry: 'deploy' })).rejects.toThrow('An SSH key is used at a host');
    expect(t.access.listRequests(desktop)).toEqual([]);
  });

  it.each([
    ...['PATH', 'Path', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'NODE_OPTIONS', 'node_options', 'BASH_ENV', 'ENV', 'GIT_SSH_COMMAND', 'GIT_SSH'],
    ...['GIT_CONFIG_COUNT', 'GIT_ASKPASS', 'PYTHONPATH', 'PYTHONSTARTUP', 'PERL5OPT', 'RUBYOPT', 'JAVA_TOOL_OPTIONS', 'npm_config_script_shell', 'HOME', 'PATHEXT', 'ComSpec', 'HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS', 'LC_ALL'],
  ])('refuses the variable %s, before the person is asked', async (variable) => {
    const t = await setup();
    const id = t.entries.add(token).id;
    for (const secretIn of [{ way: 'env', variable }, { way: 'file', variable }, { way: 'login', usernameVariable: 'U', passwordVariable: variable }] as const) {
      await expect(t.node('', [], { entry: id, secretIn })).rejects.toThrow(`cannot go in ${variable}`);
    }
    expect(t.access.listRequests(desktop)).toEqual([]);
  });

  it.each(['NPM_TOKEN', 'NODE_AUTH_TOKEN', 'GH_TOKEN', 'GIT_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'NPM_CONFIG_USERCONFIG', 'PGPASSWORD'])('takes %s', (name) => {
    expect(isForbiddenVariable(name)).toBe(false);
  });
});

describe('the output', () => {
  it('holds the value in no form: whole, in two writes, in Base64, URL-encoded, as JSON, on standard error', async () => {
    const t = await setup();
    await t.add(token);
    const r = await t.node(`
      const v = process.env.MY_TOKEN;
      const forms = [v, Buffer.from(v).toString('base64'), Buffer.from('user:' + v).toString('base64'), encodeURIComponent(v), JSON.stringify(v)];
      (async () => {
        for (const out of [process.stdout, process.stderr]) {
          for (const f of forms) out.write('[' + f + ']\\n');
          out.write('split ' + v.slice(0, 9));
          await new Promise((r) => setTimeout(r, 150));
          out.write(v.slice(9) + ' end\\n');
        }
        process.exitCode = 3;
      })();`);
    const { text, isError } = formatVaultRun(r);
    expect(isError).toBe(true);
    expect(text).toContain('It ended with exit code 3.');
    for (const s of [ranWith(r).stdout.text, ranWith(r).stderr.text]) {
      expect(s).toContain('split [secret removed] end');
      expect(s.match(/\[secret removed\]/g)).toHaveLength(6);
    }
    for (const form of [VALUE, 'MARKER', '7f3a', Buffer.from(VALUE).toString('base64').slice(2, -4), Buffer.from(`user:${VALUE}`).toString('base64').slice(8, -4)]) expect(text).not.toContain(form);
    // The log has the command and how it ended, never output.
    expect(t.rows()[0]).toMatchObject({ target: { command: ranWith(r).command, secretIn: ENV }, result: { ok: false, code: 3 } });
    expect(JSON.stringify([t.rows(), t.ran, t.warned])).not.toContain('MARKER');
  });

  it('a long one is cut to its end, with no piece of the value at the edge', async () => {
    const t = await setup();
    await t.add(token);
    const r = ranWith(await t.node(`const v = process.env.MY_TOKEN; process.stdout.write(v.repeat(150_000) + '\\nthe end\\n')`));
    expect(r.stdout.cut).toBe(true);
    expect(r.stdout.text.length).toBeLessThanOrEqual(30_000);
    expect(r.stdout.text.replaceAll('[secret removed]', '')).toBe('\nthe end\n');
  });

  it('a value that Node cannot take is not in the error', async () => {
    const t = await setup();
    await t.add({ ...token, value: { kind: 'token', token: 'MARKER\0rest' } });
    const e: unknown = await t.node('').catch((x: unknown) => x);
    expect(String(e)).toContain('could not be started');
    expect(String(e)).not.toContain('MARKER');
    expect(t.rows()[0]).toMatchObject({ result: { ok: false } });
  });
});

describe('the command', () => {
  it('has no shell: && ; $(…) and the rest are plain text', async () => {
    const t = await setup();
    const id = await t.add(token);
    const args = ['&&', ';', '$(touch pwned)', '`id`', '|', '> out', '$HOME', '*', '', 'a b', '"q"', 'new\nline'];
    const run = t.node('console.log(JSON.stringify(process.argv.slice(2)))', args);
    // Shell signs are outside what the entry is for, so the person reads them, each word as it is.
    const [request] = await until(() => t.access.listRequests(desktop).length > 0 && t.access.listRequests(desktop), 'the request');
    expect(request).toMatchObject({ entry: { id }, outside: true, use: { command: expect.stringContaining('.cjs "&&" ";" "$(touch pwned)" "`id`" "|" "> out" "$HOME" "*" "" "a b" "\\"q\\"" "new\\nline"') as string, secretIn: ENV } });
    await t.access.answer({ id: request!.id, decision: 'once' }, desktop);
    expect(JSON.parse(ranWith(await run).stdout.text)).toEqual(args);
    expect(readdirSync(t.work)).toEqual([]);
  });

  it('no two commands read the same', () => {
    const all = [['npm', 'a b'], ['npm', 'a', 'b'], ['npm', '"a', 'b"'], ['npm a', 'b'], ['npm', 'a b', ''], ['npm', 'a\\ b'], ['npm', '"a b"']];
    expect(new Set(all.map(([p, ...a]) => commandText(p!, a))).size).toBe(all.length);
  });

  it('is found on the PATH, never in the working folder, also when the PATH names that', async () => {
    const t = await setup();
    await t.add(token);
    const bin = join(t.work, 'bin');
    mkdirSync(bin);
    for (const dir of [t.work, bin]) for (const name of ['node', 'node.cmd', 'only-here']) writeFileSync(join(dir, name), windows ? '@echo WRONG' : '#!/bin/sh\necho WRONG\n', { mode: 0o755 });
    const PATH = ['', '.', 'bin', t.work, bin, dirname(process.execPath)].join(delimiter);
    const runs = new VaultRuns({ store: t.store, vault: t.vault, access: t.access, asks: { ask: () => Promise.reject(new Error('asked')), entryId: () => t.store.listEntries().entries[0]!.id }, cwd: () => t.work, dir: t.dir, log: { warn: () => {} }, env: () => ({ ...process.env, PATH }) });
    const run = (program: string) => runs.run({ agentId: 'a' }, { entry: 'npm', program, args: ['-p', 'process.env.PATH'], secretIn: ENV, reason: 'x' });
    // What it starts itself cannot find them either.
    expect(ranWith(await run('node'))).toMatchObject({ command: 'node -p process.env.PATH', code: 0, stdout: { text: `${dirname(process.execPath)}\n` } });
    await expect(run('only-here')).rejects.toThrow('no program with that name on the PATH');
  });

  it('given by a path, it is shown in full, and does not count as the program of that name', async () => {
    const t = await setup();
    await t.add(token);
    writeFileSync(join(t.work, 'node'), '#!/bin/sh\necho here\n', { mode: 0o755 });
    void t.runs.run({ agentId: 'a' }, { entry: 'npm', program: './node', args: ['x'], secretIn: ENV, reason: 'x' });
    const [request] = await until(() => t.access.listRequests(desktop).length > 0 && t.access.listRequests(desktop), 'the request');
    expect(request).toMatchObject({ outside: true, use: { command: commandText(join(t.work, 'node'), ['x']) } });
    await expect(t.runs.run({ agentId: 'a' }, { entry: 'npm', program: './gone', args: [], secretIn: ENV, reason: 'x' })).rejects.toThrow('no program at that path');
  });

  it('allowed once for one variable is not allowed for another', async () => {
    const t = await setup();
    const id = t.entries.add(token).id;
    const ask = (variable: string) => t.access.request({ agent: 'a', entry: id, use: { command: 'node x', secretIn: { way: 'env', variable } }, reason: 'x' }).state;
    expect(ask('ONE')).toBe('waiting');
    await t.access.answer({ id: t.access.listRequests(desktop)[0]!.id, decision: 'once' }, desktop);
    expect([ask('TWO'), ask('ONE'), ask('ONE')]).toEqual(['waiting', 'allowed', 'waiting']);
  });

  it('one that cannot run is refused after the unlock, before the person is asked', async () => {
    const t = await setup();
    t.entries.add(token);
    t.vault.lock();
    const run = t.node('', [], { secretIn: { way: 'login', usernameVariable: 'U', passwordVariable: 'P' } });
    const refused = expect(run).rejects.toThrow('Only a login');
    await t.vault.unlock(PASS);
    await refused;
    expect(t.access.listRequests(desktop)).toEqual([]);
  });

  it('does not run after a no; waits for the unlock', async () => {
    const t = await setup();
    t.entries.add(token);
    t.vault.lock();
    const run = t.node(`require('node:fs').writeFileSync('ran', '')`);
    await t.vault.unlock(PASS);
    const [request] = await until(() => t.access.listRequests(desktop).length > 0 && t.access.listRequests(desktop), 'the request');
    await t.access.answer({ id: request!.id, decision: 'denied' }, desktop);
    expect(await run).toEqual({ outcome: 'denied', name: 'npm' });
    expect(readdirSync(t.work)).toEqual([]);
  });

  it('runs in the scratch folder of a research agent, once the person allows it', async () => {
    const t = await setup({}, {}, { purpose: 'research' });
    t.entries.add(token);
    const run = t.node('console.log(process.cwd(), process.env.MY_TOKEN.length)');
    const [request] = await until(() => t.access.listRequests(desktop).length > 0 && t.access.listRequests(desktop), 'the request');
    await t.access.answer({ id: request!.id, decision: 'once' }, desktop);
    expect(ranWith(await run)).toMatchObject({ code: 0, stdout: { text: expect.stringContaining(`${t.work} ${VALUE.length}`) as string } });
  });

  it('waits for the person when a planning agent asks, and does not run after a no', async () => {
    const t = await setup({}, {}, { boardPlan: true });
    t.entries.add(token);
    const request = () => until(() => t.access.listRequests(desktop)[0], 'the request');
    const code = `require('node:fs').writeFileSync('ran', ''); console.log('ran')`;
    const denied = t.node(code);
    await t.access.answer({ id: (await request()).id, decision: 'denied' }, desktop);
    expect(await denied).toEqual({ outcome: 'denied', name: 'npm' });
    expect(readdirSync(t.work)).toEqual([]);
    expect(t.ran).toEqual([]);
    const allowed = t.node(code);
    await t.access.answer({ id: (await request()).id, decision: 'once' }, desktop);
    expect(ranWith(await allowed)).toMatchObject({ code: 0 });
    expect(readdirSync(t.work)).toEqual(['ran']);
  });

  it('on Windows, a .cmd program gets each argument in quotes from Windows\' own cmd.exe', () => {
    const env = { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\evil\\cmd.exe' };
    const r = startOf('C:\\Program Files\\nodejs\\npm.cmd', ['publish', 'a b'], env, 'win32');
    expect(r).toMatchObject({ file: 'C:\\Windows\\System32\\cmd.exe', windowsVerbatimArguments: true });
    expect(r.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(startOf('C:\\x\\gcloud.exe', ['a&b'], env, 'win32')).toEqual({ file: 'C:\\x\\gcloud.exe', args: ['a&b'] });
    for (const a of ['a&b', 'a|b', '%PATH%', '!x!', 'a"b', '^', '<', '>', '(', 'a\nb']) expect(CMD_READS.test(a), a).toBe(true);
    for (const a of ['publish', '--access=public', '@scope/pkg', 'a b', 'C:\\x']) expect(CMD_READS.test(a), a).toBe(false);
    expect(runEnv({ Path: 'C:\\repo\\bin;C:\\ok;rel;;\\x', SECRET: 'x' }, 'C:\\repo', 'win32')).toEqual({ Path: 'C:\\ok', NoDefaultCurrentDirectoryInExePath: '1' });
  });
});

describe('the temporary file', () => {
  const FILE: VaultSecretIn = { way: 'file', variable: 'KEY_FILE' };
  const show = `const fs = require('node:fs'); const f = process.env.KEY_FILE; console.log(JSON.stringify({ f, arg: process.argv[2], mode: fs.statSync(f).mode & 0o777, folder: fs.statSync(require('node:path').dirname(f)).mode & 0o777, length: fs.readFileSync(f, 'utf8').length }));`;

  it('is only for this user, outside the worktree, and gone after success and failure', async () => {
    const t = await setup();
    const content = `{"key": "${VALUE.replace('"', '')}-long-line"}\n`;
    await t.add({ name: 'account', note: '', hosts: [], commands: ['node'], value: { kind: 'file', content } });
    for (const code of [0, 5]) {
      const r = ranWith(await t.node(`${show} console.log(fs.readFileSync(f, 'utf8')); process.exitCode = ${code}`, ['--key={file}'], { entry: 'account', secretIn: FILE }));
      const seen = JSON.parse(r.stdout.text.split('\n')[0]!) as { f: string; arg: string; mode: number; folder: number; length: number };
      expect(r.code).toBe(code);
      expect(seen).toMatchObject({ arg: `--key=${seen.f}`, length: content.length, ...(windows ? {} : { mode: 0o600, folder: 0o700 }) });
      expect(dirname(seen.f)).toBe(t.dir);
      expect(r.stdout.text).not.toContain('MARKER');
      // The person reads the place of the path, not a name that means nothing.
      expect(r.command).toContain('--key={file}');
      expect(t.files()).toEqual([]);
    }
  });

  it('is gone after the time limit, a start that failed, and quit', async () => {
    const t = await setup({ timeMs: 700 });
    await t.add(token);
    const slow = `${show} setInterval(() => {}, 1000)`;
    const r = ranWith(await t.node(slow, [], { secretIn: FILE }));
    expect(r).toMatchObject({ stopped: 'timed-out', stdout: { text: expect.stringContaining('vault-run') as string } });
    expect(formatVaultRun(r)).toMatchObject({ isError: true, text: expect.stringContaining('longer than 10 minutes') as string });
    expect(t.files()).toEqual([]);

    if (!windows) {
      writeFileSync(join(t.work, 'broken'), '#!/no/such/interpreter\n', { mode: 0o755 });
      const failed = t.runs.run({ agentId: 'a' }, { entry: 'npm', program: './broken', args: [], secretIn: FILE, reason: 'x' });
      const [request] = await until(() => t.access.listRequests(desktop).length > 0 && t.access.listRequests(desktop), 'the request');
      await t.access.answer({ id: request!.id, decision: 'once' }, desktop);
      expect(ranWith(await failed).stderr.text).toBe('The command could not be started (ENOENT).');
      expect(t.files()).toEqual([]);
    }

    const run = t.node(slow, [], { secretIn: FILE });
    await until(() => t.files().length, 'the file');
    t.runs.dispose();
    expect(t.files()).toEqual([]);
    expect(await run).toMatchObject({ stopped: 'quit' });
    expect(t.rows()[0]).toMatchObject({ result: { ok: false, stopped: 'quit' } });
  });

  it('is gone when oIDE has no file descriptors left, and that is logged', async () => {
    const t = await setup();
    await t.add(token);
    // What Node 24 gives then: no pid, no streams, and the error in the next tick.
    vi.mocked(spawn).mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: null, stdin: undefined, stdout: undefined, stderr: undefined });
      process.nextTick(() => {
        child.exitCode = -24 as never;
        child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' }));
      });
      return child as never;
    });
    const r = ranWith(await t.node('', [], { secretIn: FILE }));
    expect(r.stderr.text).toBe('The command could not be started (EMFILE).');
    expect(t.files()).toEqual([]);
    expect(t.rows()[0]).toMatchObject({ result: { ok: false } });
  });

  it('left by a crash, it is gone after the next start', async () => {
    const t = await setup();
    mkdirSync(t.dir, { recursive: true });
    writeFileSync(join(t.dir, 'left'), VALUE);
    new VaultRuns({ store: t.store, vault: t.vault, access: t.access, asks: { ask: () => Promise.reject(new Error()), entryId: (e) => e }, cwd: () => t.work, dir: t.dir, log: { warn: () => {} } });
    expect(existsSync(t.dir)).toBe(false);
    expect(statSync(dirname(t.dir)).isDirectory()).toBe(true);
  });
});

describe('stopping', () => {
  /** A command with a child that does not listen to SIGTERM, as deep as npm starts one. */
  const PARENT = `
    const { spawn } = require('node:child_process');
    const c = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'inherit'] });
    c.stdout.once('data', () => require('node:fs').writeFileSync('pids', process.pid + ' ' + c.pid));
    setInterval(() => {}, 1000);`;

  async function running(o: { signal?: AbortSignal } = {}) {
    const t = await setup();
    const id = await t.add(token);
    const run = t.node(PARENT, [], o);
    const pids = (await until(() => existsSync(join(t.work, 'pids')) && readFileSync(join(t.work, 'pids'), 'utf8'), 'the child')).split(' ').map(Number);
    expect(pids.map(alive)).toEqual([true, true]);
    const gone = () => until(() => !pids.some(alive), 'the end of both processes');
    return { ...t, id, run, gone };
  }

  it('revoke ends the command and its child processes, and says how many', async () => {
    const t = await running();
    const access = (await t.access.listWithOpen(desktop)).access[0]!;
    expect(access.open).toBe(1);
    expect(t.access.revoke(access.id, desktop)).toEqual({ closed: 1 });
    expect(await t.run).toMatchObject({ outcome: 'ran', stopped: 'revoked' });
    await t.gone();
    expect(t.rows()[0]).toMatchObject({ decision: 'session', result: { ok: false, stopped: 'revoked' } });
    expect(t.ran).toEqual([['a', { kind: 'token', way: 'env', outcome: 'revoked' }]]);
  });

  it.each<[string, (t: Awaited<ReturnType<typeof running>>) => void]>([
    ['locked', (t) => void t.vault.lock()],
    ['archived', (t) => t.runs.agentGone('a')],
    ['removed', (t) => void t.entries.remove(t.id)],
    ['quit', (t) => t.runs.dispose()],
  ])('so does: %s', async (why, end) => {
    const t = await running();
    end(t);
    expect(await t.run).toMatchObject({ stopped: why });
    await t.gone();
  });

  it('so does a call that its CLI drops', async () => {
    const drop = new AbortController();
    const t = await running({ signal: drop.signal });
    drop.abort();
    expect(await t.run).toMatchObject({ stopped: 'cancelled' });
    await t.gone();
  });

  it.skipIf(windows)('what a command leaves running ends with it', async () => {
    const t = await setup();
    await t.add(token);
    const r = ranWith(await t.node(`const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' }); c.unref(); console.log(c.pid); setTimeout(() => process.exit(0), 200)`));
    expect(r.code).toBe(0);
    await until(() => !alive(Number(r.stdout.text)), 'the end of what was left');
  });
});

it('over HTTP, as an agent calls it: the request, a yes, and an answer without the value', async () => {
  const t = await setup();
  t.entries.add(token);
  const vault = { available: () => true, list: () => ({ locked: true as const }), ask: () => Promise.reject(new Error('not this one')), fetch: () => Promise.reject(new Error('not this one')) };
  const mcp = new OideMcpServer({ appDataDir: folder(), vault, vaultRun: t.runs });
  await mcp.start();
  cleanups.push(() => mcp.close());
  const { url, secret } = await mcp.registerAgent('a', { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} }, {}, { projectId: 'p1' });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { 'X-Oide-Secret': secret } } }));
  expect((await client.listTools()).tools.map((x) => x.name)).toContain('vault_run');
  const call = client.callTool({ name: 'vault_run', arguments: { entry: 'npm', program: 'node', args: ['-p', 'process.env.MY_TOKEN'], secretIn: ENV, reason: 'To publish' } });
  const [request] = await until(() => t.access.listRequests(desktop).length > 0 && t.access.listRequests(desktop), 'the request');
  expect(request).toMatchObject({ reason: 'To publish', outside: false, use: { command: 'node -p process.env.MY_TOKEN', secretIn: ENV } });
  await t.access.answer({ id: request!.id, decision: 'once' }, desktop);
  const r = (await call) as { content: Array<{ text: string }>; isError?: boolean };
  expect(r.content[0]!.text).toBe('node -p process.env.MY_TOKEN\nIt ended with exit code 0.\n\nOutput:\n[secret removed]');
  expect(r.isError).toBeFalsy();
});
