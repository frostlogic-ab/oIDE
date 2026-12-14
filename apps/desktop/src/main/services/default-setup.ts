import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Git } from '@oide/git';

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

/** Whether the worktree's root has a file of that name. */
type HasFile = (name: string) => Promise<boolean>;

const LOCKFILES: Array<{ lockfile: string; command: (has: HasFile) => Promise<string> }> = [
  { lockfile: 'pnpm-lock.yaml', command: async () => 'pnpm install --frozen-lockfile --prefer-offline' },
  { lockfile: 'package-lock.json', command: async () => 'npm ci' },
  // Yarn 2+ (berry) has a `.yarnrc.yml` and no `--frozen-lockfile`; Yarn 1 (classic) has no `--immutable`.
  { lockfile: 'yarn.lock', command: async (has) => ((await has('.yarnrc.yml')) ? 'yarn install --immutable' : 'yarn install --frozen-lockfile') },
  { lockfile: 'bun.lock', command: async () => 'bun install --frozen-lockfile' },
  { lockfile: 'bun.lockb', command: async () => 'bun install --frozen-lockfile' },
];
/** The lockfiles the install line is chosen by, and `.yarnrc.yml`, which changes Yarn's (checked-trees.ts keys on them). */
export const SETUP_FILES: readonly string[] = [...LOCKFILES.map((l) => l.lockfile), '.yarnrc.yml'];

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** The lockfile at `dir`'s root and its install line, or undefined when there is none. */
export async function defaultInstall(dir: string): Promise<DefaultInstall | undefined> {
  return installFor((name) => isFile(join(dir, name)));
}

async function installFor(has: HasFile): Promise<DefaultInstall | undefined> {
  for (const l of LOCKFILES) {
    if (await has(l.lockfile)) return { lockfile: l.lockfile, command: await l.command(has) };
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

/**
 * What a worktree on commit `ref` needs installed: its setup command and the lockfiles committed there
 * (`<command>|<hash>`), or undefined when nothing would run (no `.oide/setup`, and no lockfile or the install turned
 * off). Read from git, not from files: the key of a checked-out worktree and that of a commit nobody has checked out
 * compare equal, whatever line endings the checkout writes (worktree-pool.ts).
 */
export async function setupKeyAt(dir: string, ref: string, source: { setup?: string; installDependencies: boolean }): Promise<string | undefined> {
  const out = await new Git({ cwd: dir }).out(['ls-tree', '--full-tree', '-z', ref, '--', ...LOCKFILES.map((l) => l.lockfile), '.yarnrc.yml']);
  // `<mode> blob <id>\t<name>`
  const blobs = new Map(
    out.split('\0').flatMap((l): Array<[string, string]> => {
      const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(l);
      return m ? [[m[2]!, m[1]!]] : [];
    }),
  );
  return keyOf(blobs, source);
}

/**
 * `setupKeyAt` for the files in worktree `dir` now, committed or not: their blob ids as `git hash-object` gives them (the
 * clean filters and line endings applied as `git add` would), so it equals `setupKeyAt(dir, 'HEAD', …)` while the
 * lockfiles are those of HEAD. ChecksService compares it with the key the worktree's setup last ran for.
 */
export async function setupKeyOfWorktree(dir: string, source: { setup?: string; installDependencies: boolean }): Promise<string | undefined> {
  const present: string[] = [];
  for (const name of SETUP_FILES) if (await isFile(join(dir, name))) present.push(name);
  const ids = present.length ? (await new Git({ cwd: dir }).out(['hash-object', '--', ...present])).split(/\r?\n/).filter(Boolean) : [];
  if (ids.length !== present.length) throw new Error('git hash-object gave no id for every lockfile');
  return keyOf(new Map(present.map((name, i) => [name, ids[i]!])), source);
}

/** The setup command of a key from `setupKeyAt` or `setupKeyOfWorktree` (the hash after the last `|` has none). */
export function setupCommandOfKey(key: string): string {
  return key.slice(0, key.lastIndexOf('|'));
}

/** `<command>|<hash of the lockfiles' blob ids>`, or undefined when nothing would run. */
async function keyOf(blobs: ReadonlyMap<string, string>, source: { setup?: string; installDependencies: boolean }): Promise<string | undefined> {
  const command = source.setup || (source.installDependencies ? (await installFor(async (name) => blobs.has(name)))?.command : undefined);
  if (!command) return undefined;
  const h = createHash('sha256');
  for (const { lockfile } of LOCKFILES) if (blobs.has(lockfile)) h.update(`${lockfile}\0${blobs.get(lockfile)!}\0`);
  return `${command}|${h.digest('hex')}`;
}
