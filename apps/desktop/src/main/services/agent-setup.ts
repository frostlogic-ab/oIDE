import { samePath } from '@oide/git';
import type { AgentSpec } from '@oide/protocol';
import { defaultInstall, type DefaultInstall } from './default-setup.js';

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
  run(path: string, command: string, opts: { timeoutMs: number; onOutput: (chunk: string) => void }): Promise<{ exitCode: number | null }>;
  /** Override for tests; default reads the lockfile in the worktree. */
  defaultInstall?: (dir: string) => Promise<DefaultInstall | undefined>;
  log?: { debug(msg: string, ...args: unknown[]): void };
}

export interface AgentSetupInput {
  path: string;
  spec: Pick<AgentSpec, 'projectId' | 'workIn' | 'reviewOf'>;
  /** `reused`: a finished agent's worktree, its dependencies still in place (worktree-pool.ts). */
  how?: 'fresh' | 'reused';
  /** Called once, just before a command runs, with what it is (for the tile's status line). */
  onStart?: (label?: string) => void;
  onOutput?: (line: string) => void;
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
 * line and answers `{ ok, output }` (the last 4000 characters). A failure takes the supervisor's
 * setup-failure path, whichever command it was.
 */
export async function runAgentSetup(deps: AgentSetupDeps, input: AgentSetupInput): Promise<{ ok: boolean; output?: string }> {
  const setup = await agentSetupCommand(deps, input);
  if (!setup) return { ok: true };
  input.onStart?.(input.how === 'reused' ? 'updating dependencies (reused worktree)' : setup.label);
  let buf = '';
  let tail = '';
  const r = await deps.run(input.path, setup.command, {
    timeoutMs: AGENT_SETUP_TIMEOUT_MS,
    onOutput: (chunk) => {
      tail = (tail + chunk).slice(-4000);
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) if (l.trim()) input.onOutput?.(l);
    },
  });
  if (buf.trim()) input.onOutput?.(buf);
  return { ok: r.exitCode === 0, output: tail };
}
