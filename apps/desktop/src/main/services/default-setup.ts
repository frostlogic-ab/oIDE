import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The install line for a worktree without a `.oide/setup` (wiki verification.md › Base comparison): read
 * from the lockfile at the worktree's root, so a JavaScript project's checks find their `node_modules`.
 * Every line installs exactly what the lockfile says and never rewrites it. The first lockfile in this
 * order wins.
 */
export interface DefaultInstall {
  /** The lockfile it was chosen by (logged; never the output). */
  lockfile: string;
  command: string;
}

const LOCKFILES: Array<{ lockfile: string; command: (dir: string) => Promise<string> }> = [
  { lockfile: 'pnpm-lock.yaml', command: async () => 'pnpm install --frozen-lockfile --prefer-offline' },
  { lockfile: 'package-lock.json', command: async () => 'npm ci' },
  // Yarn 2+ (berry) has a `.yarnrc.yml` and no `--frozen-lockfile`; Yarn 1 (classic) has no `--immutable`.
  { lockfile: 'yarn.lock', command: async (dir) => ((await isFile(join(dir, '.yarnrc.yml'))) ? 'yarn install --immutable' : 'yarn install --frozen-lockfile') },
  { lockfile: 'bun.lock', command: async () => 'bun install --frozen-lockfile' },
  { lockfile: 'bun.lockb', command: async () => 'bun install --frozen-lockfile' },
];

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** The lockfile at `dir`'s root and its install line, or undefined when there is none. */
export async function defaultInstall(dir: string): Promise<DefaultInstall | undefined> {
  for (const l of LOCKFILES) {
    if (await isFile(join(dir, l.lockfile))) return { lockfile: l.lockfile, command: await l.command(dir) };
  }
  return undefined;
}

/**
 * Set on every setup command oIDE runs (an agent's worktree, a base-check, landing or gate-batch worktree, pre-warming),
 * so a project's install scripts can tell oIDE runs them and skip optional heavy steps, the way `OIDE_CHECK_RUN=1` marks
 * a check run (wiki agent-supervisor.md › Setup).
 */
export const SETUP_ENV = { OIDE_SETUP: '1' } as const;

/** The install line for `dir`, or undefined when it has no lockfile. */
export async function defaultSetup(dir: string): Promise<string | undefined> {
  return (await defaultInstall(dir))?.command;
}

/** What chooses how a worktree oIDE makes for checks gets its dependencies. */
export interface WorktreeSetupSource {
  /** The project's `.oide/setup` command (trusted projects), if any. */
  setup(projectPath: string): Promise<string | undefined>;
  /** Whether a project without a setup gets its dependencies installed from the lockfile. Absent: on. */
  installDependencies?(projectPath: string): Promise<boolean>;
  /** The install line for the worktree's lockfile (default `defaultInstall`; tests). */
  defaultSetup?: (dir: string) => Promise<DefaultInstall | undefined>;
}

/**
 * What prepares worktree `dir`: the project's `.oide/setup`, else (unless the project turned it off) the install line
 * for the lockfile at `dir`'s root, else nothing.
 */
export async function worktreeSetup(o: WorktreeSetupSource, projectPath: string, dir: string): Promise<{ command: string; lockfile?: string } | undefined> {
  const declared = await o.setup(projectPath).catch(() => undefined);
  if (declared) return { command: declared };
  const on = o.installDependencies ? await o.installDependencies(projectPath).catch(() => true) : true;
  if (!on) return undefined;
  return (o.defaultSetup ?? defaultInstall)(dir).catch(() => undefined);
}

/** A hash of the lockfiles at `dir`'s root (names and contents): it changes when the dependencies do. */
export async function lockfilesHash(dir: string): Promise<string> {
  const h = createHash('sha256');
  for (const { lockfile } of LOCKFILES) {
    const body = await readFile(join(dir, lockfile)).catch(() => undefined);
    if (body) h.update(`${lockfile}\0${body.length}\0`).update(body);
  }
  return h.digest('hex');
}
