import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runShellCommand } from '@oide/git';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_SETUP_TIMEOUT_MS, runAgentSetup, type AgentSetupDeps, type AgentSetupInput } from './agent-setup.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A project folder and a separate agent worktree holding `files` (the lockfile the agent's base commit has). */
function harness(opts: { trusted?: boolean; setup?: string; installDependencies?: boolean; files?: string[]; exitCode?: number; output?: string } = {}) {
  const project = mkdtempSync(join(tmpdir(), 'oide-agent-setup-project-'));
  const worktree = mkdtempSync(join(tmpdir(), 'oide-agent-setup-wt-'));
  dirs.push(project, worktree);
  for (const f of opts.files ?? []) writeFileSync(join(worktree, f), '');
  const runs: Array<{ path: string; command: string; timeoutMs: number }> = [];
  let clock = 0;
  const deps: AgentSetupDeps = {
    project: (id) => (id === 'p1' ? { path: project, trusted: opts.trusted ?? true } : undefined),
    effective: async () => ({ ...(opts.setup ? { setup: opts.setup } : {}), installDependencies: opts.installDependencies ?? true }),
    run: async (path, command, o) => {
      runs.push({ path, command, timeoutMs: o.timeoutMs });
      if (opts.output) o.onOutput(opts.output);
      return { exitCode: opts.exitCode ?? 0 };
    },
    // Each reading is a second later: a setup that ran took 1000 ms.
    now: () => (clock += 1000),
  };
  const started: Array<string | undefined> = [];
  const lines: string[] = [];
  const input = (spec: Partial<AgentSetupInput['spec']> = {}, path = worktree): AgentSetupInput => ({
    path,
    spec: { projectId: 'p1', workIn: 'worktree-from-main', ...spec },
    onStart: (label) => started.push(label),
    onOutput: (l) => lines.push(l),
  });
  return { project, worktree, deps, runs, started, lines, input };
}

describe('runAgentSetup (what prepares a new agent worktree)', () => {
  it('a trusted project with a pnpm-lock.yaml and no .oide/setup: the lockfile install runs through worktrees.runSetup', async () => {
    const h = harness({ files: ['pnpm-lock.yaml'] });
    expect(await runAgentSetup(h.deps, h.input())).toEqual({ ok: true, output: '', ran: { ms: 1000, how: 'fresh' } });
    expect(h.runs).toEqual([{ path: h.worktree, command: 'pnpm install --frozen-lockfile --prefer-offline', timeoutMs: AGENT_SETUP_TIMEOUT_MS }]);
    expect(h.started).toEqual(['installing dependencies (pnpm-lock.yaml)']);
  });

  it('a declared .oide/setup runs instead of the lockfile install', async () => {
    const h = harness({ files: ['pnpm-lock.yaml'], setup: 'make deps' });
    await runAgentSetup(h.deps, h.input());
    expect(h.runs.map((r) => r.command)).toEqual(['make deps']);
    expect(h.started).toEqual(['running .oide/setup']);
  });

  it("a finished agent's worktree: the same setup runs, and its label says the dependencies are updated", async () => {
    for (const setup of [undefined, 'make deps']) {
      const h = harness({ files: ['pnpm-lock.yaml'], ...(setup ? { setup } : {}) });
      await runAgentSetup(h.deps, { ...h.input(), how: 'reused' });
      expect(h.runs.map((r) => r.command)).toEqual([setup ?? 'pnpm install --frozen-lockfile --prefer-offline']);
      expect(h.started).toEqual(['updating dependencies (reused worktree)']);
    }
  });

  it('other lockfiles get their own frozen install', async () => {
    const h = harness({ files: ['package-lock.json'] });
    await runAgentSetup(h.deps, h.input());
    expect(h.runs.map((r) => r.command)).toEqual(['npm ci']);
  });

  it('no install runs: installDependencies false, no lockfile, an untrusted project, a reviewer, the project folder, an artifact agent, the user checkout', async () => {
    const cases: Array<[string, ReturnType<typeof harness>, (h: ReturnType<typeof harness>) => AgentSetupInput]> = [
      ['installDependencies: false', harness({ files: ['pnpm-lock.yaml'], installDependencies: false }), (h) => h.input()],
      ['no lockfile', harness(), (h) => h.input()],
      ['untrusted', harness({ files: ['pnpm-lock.yaml'], trusted: false }), (h) => h.input()],
      ['reviewer', harness({ files: ['pnpm-lock.yaml'] }), (h) => h.input({ reviewOf: 'builder-1' })],
      ['project-folder', harness({ files: ['pnpm-lock.yaml'] }), (h) => h.input({ workIn: 'project-folder' })],
      ['artifact-folder', harness({ files: ['pnpm-lock.yaml'] }), (h) => h.input({ workIn: 'artifact-folder' })],
      ['the user checkout', harness({ files: ['pnpm-lock.yaml'] }), (h) => h.input({}, h.project)],
    ];
    for (const [name, h, input] of cases) {
      expect(await runAgentSetup(h.deps, input(h)), name).toEqual({ ok: true });
      expect(h.runs, name).toEqual([]);
      expect(h.started, name).toEqual([]);
    }
    // An untrusted project's .oide/setup does not run either.
    const u = harness({ setup: 'make deps', trusted: false });
    await runAgentSetup(u.deps, u.input());
    expect(u.runs).toEqual([]);
  });

  it('a failing install answers like a failing .oide/setup: not ok, with the output tail, its lines streamed to the tile', async () => {
    const install = harness({ files: ['pnpm-lock.yaml'], exitCode: 1, output: 'Progress: resolved 1\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install\n' });
    const declared = harness({ setup: 'make deps', exitCode: 1, output: 'Progress: resolved 1\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install\n' });
    const a = await runAgentSetup(install.deps, install.input());
    const b = await runAgentSetup(declared.deps, declared.input());
    expect(a).toEqual({ ok: false, output: 'Progress: resolved 1\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install\n', ran: { ms: 1000, how: 'fresh' } });
    expect(a).toEqual(b);
    expect(install.lines).toEqual(['Progress: resolved 1', 'ERR_PNPM_OUTDATED_LOCKFILE  Cannot install']);
  });

  it('says how the worktree got here when the caller knows (a reused worktree)', async () => {
    const h = harness({ setup: 'make deps' });
    expect((await runAgentSetup(h.deps, { ...h.input(), how: 'reused' })).ran).toEqual({ ms: 1000, how: 'reused' });
  });

  it('the setup command sees OIDE_SETUP=1, so a project can skip optional heavy steps (a real shell)', async () => {
    const echo = process.platform === 'win32' ? 'echo setup=%OIDE_SETUP%' : 'echo setup=$OIDE_SETUP';
    const h = harness({ setup: echo });
    const deps: AgentSetupDeps = { ...h.deps, run: (dir, command, o) => runShellCommand(dir, command, { timeoutMs: o.timeoutMs, env: o.env, onOutput: o.onOutput }) };
    const r = await runAgentSetup(deps, h.input());
    expect(r.ok).toBe(true);
    expect(h.lines.map((l) => l.trim())).toEqual(['setup=1']);
  });

  it('an agent removed or archived while its setup runs: the signal ends the command (a real shell), not ok', async () => {
    const long = process.platform === 'win32' ? 'ping -n 60 127.0.0.1 > nul' : 'sleep 60';
    const h = harness({ setup: long });
    const deps: AgentSetupDeps = { ...h.deps, run: (dir, command, o) => runShellCommand(dir, command, { timeoutMs: o.timeoutMs, env: o.env, onOutput: o.onOutput, ...(o.signal ? { signal: o.signal } : {}) }) };
    const ac = new AbortController();
    const t0 = Date.now();
    const r = runAgentSetup(deps, { ...h.input(), signal: ac.signal });
    setTimeout(() => ac.abort(), 300);
    expect((await r).ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(20_000);
  }, 30_000);
});
