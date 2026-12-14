import { samePath } from '@oide/git';
import type { AgentSetupHow, AgentSpec } from '@oide/protocol';
import { SETUP_ENV, defaultInstall, type DefaultInstall } from './default-setup.js';

/**
 * What prepares a new agent worktree (wiki git-worktrees.md › Setup): the project's `.oide/setup`, else
 * (unless `.oide/config.json` says `"installDependencies": false`) the install line for the lockfile at
 * the worktree's root, the same one a base-check worktree gets (default-setup.ts), else nothing.
 * Only for trusted projects, and never for an artifact agent, an agent in the project folder (the
 * user's own checkout) or a reviewer (ADR 0034: it only reads its throwaway copy of the builder's branch).
 */
export interface AgentSetupDeps {
  project(projectId: string): { path: string; trusted: boolean } | undefined;
  /** The project's effective settings under trust (`settings.forProject(path, { trusted: true })`). */
  effective(projectPath: string): Promise<{ setup?: string; installDependencies: boolean }>;
  /** `WorktreeManager.runSetup`. */
  run(path: string, command: string, opts: { timeoutMs: number; env: Record<string, string>; onOutput: (chunk: string) => void; signal?: AbortSignal }): Promise<{ exitCode: number | null }>;
  /** Override for tests; default reads the lockfile in the worktree. */
  defaultInstall?: (dir: string) => Promise<DefaultInstall | undefined>;
  log?: { debug(msg: string, ...args: unknown[]): void };
  /** Clock (tests). */
  now?: () => number;
}

export interface AgentSetupInput {
  path: string;
  spec: Pick<AgentSpec, 'projectId' | 'workIn' | 'reviewOf'>;
  /** Called once, just before a command runs, with what it is (for the tile's status line). */
  onStart?: (label?: string) => void;
  onOutput?: (line: string) => void;
  /**
   * How the worktree got here, for setup-times.ts: `fresh` unless the caller says otherwise; `reused`, a finished
   * agent's worktree with its dependencies still in place (worktree-pool.ts); `prewarmed`, one prepared ahead.
   */
  how?: AgentSetupHow;
  /** Aborted when the agent is removed or archived: the command's process tree is ended (`ok: false`). */
  signal?: AbortSignal;
}

/** What `runAgentSetup` answers: `ran` only when a command ran (how long it took, and how). */
export interface AgentSetupResult {
  ok: boolean;
  output?: string;
  ran?: { ms: number; how: AgentSetupHow };
}

export const AGENT_SETUP_TIMEOUT_MS = 30 * 60_000;

/** The command that prepares `input.path`, and its label, or undefined when nothing runs. */
export async function agentSetupCommand(deps: AgentSetupDeps, input: Pick<AgentSetupInput, 'path' | 'spec'>): Promise<{ command: string; label: string } | undefined> {
  const { path, spec } = input;
  const p = deps.project(spec.projectId);
  if (!p?.trusted || spec.workIn === 'project-folder' || spec.workIn === 'artifact-folder' || spec.reviewOf !== undefined || samePath(path, p.path)) return undefined;
  const eff = await deps.effective(p.path);
  if (eff.setup) return { command: eff.setup, label: 'running .oide/setup' };
  if (!eff.installDependencies) return undefined;
  const install = await (deps.defaultInstall ?? defaultInstall)(path).catch(() => undefined);
  if (!install) return undefined;
  deps.log?.debug('agent setup: installing dependencies from the lockfile', { project: spec.projectId, lockfile: install.lockfile });
  return { command: install.command, label: `installing dependencies (${install.lockfile})` };
}

/**
 * `WorktreeProvider.runSetup`: runs the command from `agentSetupCommand`, streams its output line by
 * line and answers `{ ok, output }` (the last 4000 characters) and, when a command ran, how long it took. The command
 * gets `OIDE_SETUP=1` (`SETUP_ENV`). A failure takes the supervisor's setup-failure path, whichever command it was.
 */
export async function runAgentSetup(deps: AgentSetupDeps, input: AgentSetupInput): Promise<AgentSetupResult> {
  const setup = await agentSetupCommand(deps, input);
  if (!setup) return { ok: true };
  input.onStart?.(input.how === 'reused' || input.how === 'prewarmed' ? 'updating dependencies (reused worktree)' : setup.label);
  let buf = '';
  let tail = '';
  const now = deps.now ?? Date.now;
  const started = now();
  const r = await deps.run(input.path, setup.command, {
    timeoutMs: AGENT_SETUP_TIMEOUT_MS,
    env: { ...SETUP_ENV },
    ...(input.signal ? { signal: input.signal } : {}),
    onOutput: (chunk) => {
      tail = (tail + chunk).slice(-4000);
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) if (l.trim()) input.onOutput?.(l);
    },
  });
  if (buf.trim()) input.onOutput?.(buf);
  return { ok: r.exitCode === 0, output: tail, ran: { ms: Math.max(0, now() - started), how: input.how ?? 'fresh' } };
}
