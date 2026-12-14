import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { runShellCommand } from '@oide/git';
import type { AgentSummary, ChecksRun, Project } from '@oide/protocol';
import { defaultSettings, readOideFile } from '@oide/store';
import { ChecksService } from './checks.js';
import { setupKeyAt } from './default-setup.js';
import { noteSetupRecord, setupRecordOf } from './setup-record.js';

/**
 * Dependencies before checks (wiki verification.md): an agent's worktree installs its dependencies once, when it is
 * made. A merge of main that changes the lockfile makes the next check run install them again first; a run on the same
 * lockfile does not. Real git (a project, an agent worktree, a merge); the commands are fake.
 */

const INSTALL = 'pnpm install --frozen-lockfile --prefer-offline';
const CHECK = 'run-the-typecheck';

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-checks-setup-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, env: GIT_ENV, stdio: 'pipe' }).toString();

/** A project on `main` with a `.oide/checks.json` and (unless `lockfile: false`) a pnpm lockfile, and an agent's worktree of it. */
function repo(opts: { lockfile?: boolean } = {}): { project: string; worktree: string } {
  const project = temp();
  git(project, 'init', '-q', '-b', 'main');
  mkdirSync(join(project, '.oide'));
  writeFileSync(join(project, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [{ id: 'typecheck', name: 'Typecheck', command: CHECK }] }));
  writeFileSync(join(project, 'package.json'), '{"name":"demo"}\n');
  if (opts.lockfile ?? true) writeFileSync(join(project, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  writeFileSync(join(project, '.gitignore'), 'node_modules/\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'init');
  const worktree = join(temp(), 'wt');
  git(project, 'worktree', 'add', '-q', '-b', 'oide/agent', worktree, 'main');
  return { project, worktree };
}

/** main adds a dependency (the lockfile changes), and the agent's branch merges main in. */
function mergeLockfileChange(project: string, worktree: string): void {
  writeFileSync(join(project, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters:\n  packages/mcp-server:\n    dependencies:\n      '@oide/store': workspace:*\n");
  git(project, 'commit', '-q', '-am', 'add @oide/store to mcp-server');
  git(worktree, 'merge', '-q', '--no-edit', 'main');
}

function harness(o: { project: string; worktree: string; trusted?: boolean; installDependencies?: boolean; setupExit?: number }) {
  const project: Project = { id: 'p1', name: 'demo', path: o.project, trusted: o.trusted ?? true, createdAt: 0 };
  const agent = { id: 'a1', projectId: 'p1', title: 'Agent 1', status: 'ready-for-review', mode: 'default', model: 'opus', worktreePath: o.worktree, workIn: 'worktree-from-main', branch: 'oide/agent' } as AgentSummary;
  const kv = new Map<string, unknown>();
  const commands: string[] = [];
  const runs: ChecksRun[] = [];
  const track = vi.fn();
  const runCommand: typeof runShellCommand = async (cwd, command, opts = {}) => {
    commands.push(command);
    opts.onOutput?.(`ran ${command}\n`, 'stdout');
    if (command === INSTALL) {
      if (o.setupExit) return { exitCode: o.setupExit, signal: null };
      mkdirSync(join(cwd, 'node_modules'), { recursive: true });
    }
    return { exitCode: 0, signal: null };
  };
  const settings = defaultSettings();
  const svc: ChecksService = new ChecksService({
    userDataDir: temp(),
    kv: { get: <T,>(k: string) => kv.get(k) as T | undefined, set: (k, v) => void kv.set(k, v), delete: (k) => kv.delete(k) },
    settings: {
      get: () => settings,
      forProject: async (path, { trusted }) => {
        const r = await readOideFile(path, 'checks');
        return { checks: trusted ? r.value.checks : [], errors: r.errors, installDependencies: o.installDependencies ?? true };
      },
    },
    projects: { get: (id) => (id === 'p1' ? project : undefined) },
    agents: {
      get: (id) => (id === 'a1' ? agent : undefined),
      setChecksRun: (_id, run) => {
        if (run) agent.checksRun = run;
        if (run) runs.push(structuredClone(run));
        svc.noteSummary(agent);
      },
    },
    track,
    runCommand,
    fingerprint: async () => 'fp',
    mainFile: async () => undefined,
  });
  return {
    svc,
    kv,
    commands,
    runs,
    track,
    agent,
    async accept() {
      const info = await svc.forProject('p1');
      await svc.accept('p1', info.hash);
    },
    /** The agent's setup finished (agents.ts records what it installed for). */
    async agentSetupDone() {
      mkdirSync(join(o.worktree, 'node_modules'), { recursive: true });
      const key = await setupKeyAt(o.worktree, 'HEAD', { installDependencies: o.installDependencies ?? true });
      if (key) noteSetupRecord(kv, 'a1', { path: o.worktree, key, modules: true });
      return key;
    },
    /** One gate run, to its end. */
    async gate() {
      commands.length = 0;
      await svc.run('a1', 'submit', { rerunFailed: true });
      await svc.idle('a1');
      return agent.checksRun!;
    },
  };
}

describe('ChecksService: dependencies before checks', () => {
  it('a merge that changes the lockfile runs the setup once before the checks; the next run (same lockfile) does not', async () => {
    const r = repo();
    const h = harness(r);
    await h.accept();
    expect(await h.agentSetupDone()).toBeDefined();

    // Set up, nothing merged yet: the worktree's key is the one its setup ran for.
    let run = await h.gate();
    expect(h.commands).toEqual([CHECK]);
    expect(run.setup).toBeUndefined();

    mergeLockfileChange(r.project, r.worktree);
    run = await h.gate();
    expect(h.commands).toEqual([INSTALL, CHECK]);
    expect(run).toMatchObject({ state: 'done', setup: { why: 'lockfile', status: 'passed' }, checks: [{ id: 'typecheck', status: 'passed' }] });
    expect(run.environment).toBeUndefined();
    // Shown while it ran: the step, before any check started.
    expect(h.runs.some((x) => x.setup?.status === 'running' && x.checks.every((c) => c.status === 'pending'))).toBe(true);
    expect((await h.svc.setupOutput('a1')).text).toContain(`ran ${INSTALL}`);
    expect(h.track).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'passed', setup: 'passed' }));
    // The new key is kept: it is the merged branch's.
    expect(setupRecordOf(h.kv, 'a1')?.key).toBe(await setupKeyAt(r.worktree, 'HEAD', { installDependencies: true }));

    run = await h.gate();
    expect(h.commands).toEqual([CHECK]);
    expect(run.setup).toBeUndefined();
  });

  it('a worktree whose node_modules is gone installs again first', async () => {
    const r = repo();
    const h = harness(r);
    await h.accept();
    await h.agentSetupDone();
    rmSync(join(r.worktree, 'node_modules'), { recursive: true, force: true });
    const run = await h.gate();
    expect(h.commands).toEqual([INSTALL, CHECK]);
    expect(run.setup).toMatchObject({ why: 'modules', status: 'passed' });
  });

  it('a setup that fails before the checks ends the run `environment` (no check ran), and the record is not moved on', async () => {
    const r = repo();
    const h = harness({ ...r, setupExit: 1 });
    await h.accept();
    const before = await h.agentSetupDone();
    mergeLockfileChange(r.project, r.worktree);
    const run = await h.gate();
    expect(h.commands).toEqual([INSTALL]);
    expect(run).toMatchObject({ state: 'done', environment: 'setup', setup: { why: 'lockfile', status: 'failed', exitCode: 1 }, checks: [{ id: 'typecheck', status: 'cancelled' }] });
    expect(run.checks.some((c) => c.status === 'failed' || c.status === 'timed-out')).toBe(false);
    expect(h.track).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'environment', setup: 'failed' }));
    expect(setupRecordOf(h.kv, 'a1')?.key).toBe(before);
    // The gate's retry tries the setup again.
    await h.gate();
    expect(h.commands).toEqual([INSTALL]);
  });

  it('runs no setup in a worktree with no lockfile, or when the project turned the install off', async () => {
    for (const o of [{ lockfile: false }, { installDependencies: false }]) {
      const r = repo('lockfile' in o ? { lockfile: o.lockfile } : {});
      const h = harness({ ...r, ...('installDependencies' in o ? { installDependencies: o.installDependencies } : {}) });
      await h.accept();
      expect(await h.agentSetupDone()).toBeUndefined();
      // No record at all, and no node_modules: still nothing to run.
      rmSync(join(r.worktree, 'node_modules'), { recursive: true, force: true });
      const run = await h.gate();
      expect(h.commands).toEqual([CHECK]);
      expect(run.setup).toBeUndefined();
    }
  });

  it('runs no setup (and no checks) in an untrusted project', async () => {
    const r = repo();
    const h = harness({ ...r, trusted: false });
    mergeLockfileChange(r.project, r.worktree);
    await expect(h.svc.run('a1', 'submit', { rerunFailed: true })).rejects.toThrow(/untrusted/);
    expect(h.commands).toEqual([]);
  });
});
