import { posix } from 'node:path';
import { Git } from '@oide/git';
import { SETUP_FILES } from './default-setup.js';

/**
 * Fix rounds (wiki verification.md › Fix rounds): after a check-failure send-back the gate reruns only the checks that
 * failed, and the others keep their pass (`ChecksRunCheck.carried`). This says when that is not safe and the whole
 * list must run instead, from what changed in the agent's worktree since the failed run:
 *
 * - `setup`: `.oide/setup`, `.oide/checks.json` or a lockfile (any folder) differs between the failed run's tree and
 *   the worktree now: what a check runs with changed, so a pass from before says nothing.
 * - `merged`: a merge commit landed on the branch since (the agent merged its base, or anything else).
 * - `history`: the commit the failed run was on is no longer in the branch (a reset, a rebase).
 * - `unknown`: git could not tell (a missing object, a timeout): the whole list, never a guess.
 *
 * Read-only git: `diff-tree` on two tree ids (the worktree fingerprints, `worktreeFingerprint`, are tree ids already in
 * the object store), `merge-base --is-ancestor` and `rev-list --merges`.
 */

export type WholeListWhy = 'setup' | 'merged' | 'history' | 'unknown';

/** Where the failed run stood: the worktree fingerprint (a tree id) and the commit HEAD was on. */
export interface RunPoint {
  tree: string;
  head: string;
}

export type GitRun = (cwd: string, args: string[]) => Promise<{ stdout: string; exitCode: number }>;

const SHA = /^[0-9a-f]{40,64}$/;
const LOCKFILES = new Set(SETUP_FILES);

/** A path (repository-relative, `/`-separated) whose change means the whole list runs. */
export function touchesSetup(path: string): boolean {
  const p = path.replace(/\\/g, '/').replace(/^\/+/, '');
  return p === '.oide/checks.json' || p === '.oide/setup' || p.startsWith('.oide/setup.') || p.startsWith('.oide/setup/') || LOCKFILES.has(posix.basename(p));
}

const defaultGit: GitRun = async (cwd, args) => {
  const r = await new Git({ cwd }).run(args, { env: { GIT_OPTIONAL_LOCKS: '0' }, timeoutMs: 60_000, okExitCodes: [0, 1] });
  return { stdout: r.stdout, exitCode: r.exitCode };
};

/** The commit HEAD is on in `cwd`, or undefined when git cannot say. */
export async function headOf(cwd: string, git: GitRun = defaultGit): Promise<string | undefined> {
  try {
    const r = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    const sha = r.stdout.trim();
    return r.exitCode === 0 && SHA.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why the whole list must run on the worktree `cwd` (now on tree `nowTree`) rather than only the checks that failed at
 * `from`; undefined when nothing of the above changed, and carrying the passes is safe.
 */
export async function wholeListWhy(cwd: string, from: RunPoint, nowTree: string, git: GitRun = defaultGit): Promise<WholeListWhy | undefined> {
  if (!SHA.test(from.tree) || !SHA.test(from.head) || !SHA.test(nowTree)) return 'unknown';
  try {
    if (from.tree !== nowTree) {
      const diff = await git(cwd, ['diff-tree', '-r', '--name-only', '--no-renames', '-z', from.tree, nowTree]);
      if (diff.exitCode !== 0) return 'unknown';
      if (diff.stdout.split('\0').some((f) => f && touchesSetup(f))) return 'setup';
    }
    const ancestor = await git(cwd, ['merge-base', '--is-ancestor', from.head, 'HEAD']);
    if (ancestor.exitCode === 1) return 'history';
    if (ancestor.exitCode !== 0) return 'unknown';
    const merges = await git(cwd, ['rev-list', '--merges', '--count', `${from.head}..HEAD`]);
    if (merges.exitCode !== 0) return 'unknown';
    const n = Number.parseInt(merges.stdout.trim(), 10);
    if (!Number.isFinite(n)) return 'unknown';
    return n > 0 ? 'merged' : undefined;
  } catch {
    return 'unknown';
  }
}

/**
 * Delta rounds (wiki verification.md › Fix rounds): a resubmit after a review send-back or a conflict round runs only what
 * the change since the checks last passed can affect. Why it runs the whole list instead: `wholeListWhy`'s reasons
 * (`merged` only for an octopus merge), `config` (a build, test or lint configuration changed: `touchesConfig`), or
 * `too-many` (more commits or files than oIDE walks).
 */
export type DeltaWhy = WholeListWhy | 'config' | 'too-many';

/** The whole list (and why), or the files the change since the pass touched (repository-relative, `/`, sorted). */
export type DeltaSince = { whole: DeltaWhy } | { files: string[] };

/** At most this many commits since the pass are walked, and this many changed files kept; more runs the whole list. */
export const MAX_DELTA_COMMITS = 200;
export const MAX_DELTA_FILES = 1000;

const CONFIG_NAMES = new Set([
  'package.json',
  'turbo.json',
  'nx.json',
  'lerna.json',
  'pnpm-workspace.yaml',
  '.npmrc',
  '.nvmrc',
  '.node-version',
  '.babelrc',
  '.swcrc',
  '.browserslistrc',
  'biome.json',
  'biome.jsonc',
  'deno.json',
  'deno.jsonc',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'setup.cfg',
  'tox.ini',
  'Makefile',
]);

/**
 * A path (repository-relative) whose change can change what any check does, whichever files it reads: `package.json` (any
 * folder), `tsconfig*.json`, a `*.config.*` file (vitest, vite, eslint, playwright...), a workspace or tool rc file.
 */
export function touchesConfig(path: string): boolean {
  const base = posix.basename(path.replace(/\\/g, '/'));
  return (
    CONFIG_NAMES.has(base) ||
    /^[tj]sconfig(\..+)?\.json$/i.test(base) ||
    /\.config\.[a-z]+$/i.test(base) ||
    /^(vitest|vite)\.workspace\.[a-z]+$/i.test(base) ||
    /^\.(eslintrc|prettierrc|stylelintrc|markdownlint)(\..+)?$/i.test(base)
  );
}

/** Prose, not code: Markdown anywhere, anything under `docs/`, and oIDE's artifacts (boards, designs) under `.oide/artifacts/`. */
export function isDocFile(path: string): boolean {
  const p = path.replace(/\\/g, '/').replace(/^\/+/, '');
  return /\.(md|mdx|markdown)$/i.test(p) || p.startsWith('docs/') || p.startsWith('.oide/artifacts/');
}

/** A check that reads prose (a wiki, docs or Markdown lint, a spell check), from its id, name and command. */
export function readsDocs(check: { id: string; name: string; command: string }): boolean {
  return /(^|[^a-z])(wiki|docs?|markdown|markdownlint|mdx?|prose|vale|spell|cspell|remark|textlint)([^a-z]|$)/i.test(`${check.id} ${check.name} ${check.command}`);
}

/**
 * What changed in the worktree `cwd` (now on tree `nowTree`) since the checks passed at `from`, as far as this branch's own
 * work goes: files its own commits since then touched (first parent only), what was not committed then or is not now, and
 * for each merge commit (main merged in, a conflict round) the files both sides changed and the files its result
 * changed from every parent (the conflicts and their resolution). Main's own changes that merged in cleanly are not part
 * of it: main's checks ran on them, and landing runs the whole list on the merged tree. Kept only where the file differs
 * from the pass, except a merge's both-sides files (taking one side whole still changes what the work stands on).
 * The whole list when `.oide/setup`, the checks list, a lockfile or a config file differs anywhere between the two trees
 * (main's changes included), when history was rewritten, or when git cannot tell.
 */
export async function deltaSince(cwd: string, from: RunPoint, nowTree: string, git: GitRun = defaultGit): Promise<DeltaSince> {
  if (!SHA.test(from.tree) || !SHA.test(from.head) || !SHA.test(nowTree)) return { whole: 'unknown' };
  const names = async (args: string[]): Promise<string[]> => {
    const r = await git(cwd, args);
    if (r.exitCode !== 0) throw new Error('git could not tell');
    return r.stdout.split('\0').map((f) => f.replace(/^[\r\n]+/, '')).filter(Boolean);
  };
  const diff = (a: string, b: string) => names(['diff-tree', '-r', '--name-only', '--no-renames', '-z', a, b]);
  try {
    const full = from.tree === nowTree ? [] : await diff(from.tree, nowTree);
    if (full.some(touchesSetup)) return { whole: 'setup' };
    if (full.some(touchesConfig)) return { whole: 'config' };
    const ancestor = await git(cwd, ['merge-base', '--is-ancestor', from.head, 'HEAD']);
    if (ancestor.exitCode === 1) return { whole: 'history' };
    if (ancestor.exitCode !== 0) return { whole: 'unknown' };
    const log = await git(cwd, ['rev-list', '--first-parent', '--parents', `${from.head}..HEAD`]);
    if (log.exitCode !== 0) return { whole: 'unknown' };
    const commits = log.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => l.split(/\s+/));
    if (commits.length > MAX_DELTA_COMMITS) return { whole: 'too-many' };
    if (commits.some((c) => c.length < 2 || !c.every((s) => SHA.test(s)))) return { whole: 'unknown' };
    const changed = new Set(full);
    const touched = new Set<string>();
    const met = new Set<string>();
    // Not committed when the checks passed, and not committed now.
    for (const f of await diff(from.head, from.tree)) touched.add(f);
    for (const f of await diff('HEAD', nowTree)) touched.add(f);
    for (const [sha, ...parents] of commits) {
      if (parents.length === 1) {
        for (const f of await diff(parents[0]!, sha!)) touched.add(f);
        continue;
      }
      if (parents.length !== 2) return { whole: 'merged' };
      const [ours, theirs] = parents as [string, string];
      const mb = await git(cwd, ['merge-base', ours, theirs]);
      const base = mb.stdout.trim();
      if (mb.exitCode !== 0 || !SHA.test(base)) return { whole: 'unknown' };
      const mine = new Set(await diff(base, ours));
      for (const f of await diff(base, theirs)) if (mine.has(f)) met.add(f);
      for (const f of await names(['diff-tree', '-r', '-c', '--name-only', '--no-commit-id', '-z', sha!])) touched.add(f);
    }
    const files = new Set([...touched].filter((f) => changed.has(f)));
    for (const f of met) files.add(f);
    if (files.size > MAX_DELTA_FILES) return { whole: 'too-many' };
    return { files: [...files].sort() };
  } catch {
    return { whole: 'unknown' };
  }
}
