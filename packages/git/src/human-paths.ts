import { join } from 'node:path';
import { isPackageJson, normalizeRepoPath, type ChangedPath, type PackageJsonChange, type PackageJsonContext } from '@oide/protocol';
import { mergeBase } from './diff.js';
import { toGit, type Repo } from './git.js';
import { plainFsPromises } from './plain-fs.js';

// Not node:fs: in Electron it treats `*.asar` files as folders (plain-fs.ts).
const { lstat, open } = plainFsPromises;

/** A `package.json` larger than this is not parsed: it needs a person. */
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;
/** How much of the rest of the repo the package.json rule reads; past it, the reach is unknown. */
export const PACKAGE_JSON_CONTEXT_LIMITS = { files: 2000, bytes: 32 * 1024 * 1024 } as const;

const FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '-M'];

export interface HumanPathChanges {
  files: ChangedPath[];
  /** Every changed `package.json`, with its text before (merge-base) and after (worktree). */
  packageJsons: PackageJsonChange[];
  /**
   * The rest of the repo the package.json rule follows scripts through (unchanged `package.json`
   * and every `turbo.json`), read only when a `package.json` changed. Undefined when it could not
   * all be read: then every changed script counts.
   */
  context: PackageJsonContext | undefined;
}

/**
 * What "Paths that always need a person" looks at in an agent worktree (ADR 0035): every changed
 * path between the merge-base with `base` and the working tree (committed, uncommitted and untracked,
 * with no cap), renames with their old path, and what the package.json rule needs.
 *
 * Paths come from `-z` output, never from quoted diff headers, so an unusual name cannot hide the
 * folder it sits in. Anything that cannot be read counts as changed (it fails towards a person).
 */
export async function humanPathChanges(repo: Repo, base: string): Promise<HumanPathChanges> {
  const git = toGit(repo);
  const mb = await mergeBase(git, base);
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  const files = parseNameStatusPaths(await git.out(['diff', '--name-status', '-z', ...FLAGS, mb], { env }));
  const untracked = (await git.out(['ls-files', '--others', '--exclude-standard', '-z'], { env })).split('\0').filter(Boolean);
  for (const p of untracked) files.push({ path: p });

  const packageJsons: PackageJsonChange[] = [];
  for (const f of files) {
    if (!isPackageJson(f.path) && !(f.oldPath && isPackageJson(f.oldPath))) continue;
    const before = await blobAt(git, mb, f.oldPath ?? f.path);
    const after = isPackageJson(f.path) ? await worktreeText(git.cwd, f.path) : { text: undefined };
    packageJsons.push({ path: f.path, base: before.text, head: after.text, ...(before.unreadable || after.unreadable ? { unreadable: true } : {}) });
  }
  const context = packageJsons.length ? await repoManifests(git, mb, files, env) : undefined;
  return { files, packageJsons, context };
}

/** True for `package.json`, `turbo.json` or `turbo.jsonc` outside `node_modules`. */
function manifestKind(path: string): 'package' | 'turbo' | undefined {
  const segs = normalizeRepoPath(path);
  if (!segs || segs.includes('node_modules')) return undefined;
  const name = segs.at(-1);
  if (name === 'package.json') return 'package';
  if (name === 'turbo.json' || name === 'turbo.jsonc') return 'turbo';
  return undefined;
}

/**
 * Every `package.json` the branch did not change and every `turbo.json` (changed ones from the
 * worktree; a changed `turbo.json` needs a person on its own). An unchanged file is read from the
 * worktree: the diff proves it equals the merge-base. Undefined past the limits or on any read error.
 */
async function repoManifests(git: ReturnType<typeof toGit>, mb: string, files: readonly ChangedPath[], env: Record<string, string>): Promise<PackageJsonContext | undefined> {
  try {
    const changed = new Set(files.map((f) => f.path));
    const tracked = (await git.out(['ls-tree', '-r', '-z', '--name-only', '--full-tree', mb], { env })).split('\0').filter(Boolean);
    const paths = new Set<string>();
    for (const p of [...tracked, ...files.map((f) => f.path)]) if (manifestKind(p)) paths.add(p);
    if (paths.size > PACKAGE_JSON_CONTEXT_LIMITS.files) return undefined;
    const manifests: string[] = [];
    const turbo: string[] = [];
    let bytes = 0;
    for (const p of paths) {
      const kind = manifestKind(p);
      if (kind === 'package' && changed.has(p)) continue;
      const t = await worktreeText(git.cwd, p);
      // Deleted: nothing left to run.
      if (t.text === undefined && !t.unreadable) continue;
      if (t.unreadable || t.text === undefined) return undefined;
      bytes += t.text.length;
      if (bytes > PACKAGE_JSON_CONTEXT_LIMITS.bytes) return undefined;
      (kind === 'turbo' ? turbo : manifests).push(t.text);
    }
    return { manifests, turbo };
  } catch {
    return undefined;
  }
}

/** `git diff --name-status -z`: `X\0path\0`, renames and copies `R100\0old\0new\0`. */
export function parseNameStatusPaths(text: string): ChangedPath[] {
  const parts = text.split('\0');
  const out: ChangedPath[] = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!code) continue;
    if (/^[RC]/.test(code)) {
      const oldPath = parts[++i] ?? '';
      const path = parts[++i] ?? '';
      out.push({ path, oldPath });
    } else out.push({ path: parts[++i] ?? '' });
  }
  return out;
}

interface Text {
  text: string | undefined;
  unreadable?: boolean;
}

async function blobAt(git: ReturnType<typeof toGit>, rev: string, path: string): Promise<Text> {
  const r = await git.run(['cat-file', '-s', `${rev}:${path}`], { okExitCodes: [0, 128], env: { GIT_OPTIONAL_LOCKS: '0' } });
  // Not in the base: the file is new.
  if (r.exitCode !== 0) return { text: undefined };
  if (Number(r.stdout.trim()) > MAX_PACKAGE_JSON_BYTES) return { text: undefined, unreadable: true };
  const blob = await git.run(['cat-file', 'blob', `${rev}:${path}`], { okExitCodes: [0, 128], env: { GIT_OPTIONAL_LOCKS: '0' } });
  return blob.exitCode === 0 ? { text: blob.stdout } : { text: undefined, unreadable: true };
}

async function worktreeText(root: string, rel: string): Promise<Text> {
  const abs = join(root, rel);
  try {
    const st = await lstat(abs);
    // A link or anything but a plain small file: the checks could see something else, so it counts.
    if (!st.isFile() || st.size > MAX_PACKAGE_JSON_BYTES) return { text: undefined, unreadable: true };
    const fh = await open(abs, 'r');
    try {
      return { text: (await fh.readFile()).toString('utf8') };
    } finally {
      await fh.close();
    }
  } catch (err) {
    // Deleted in the worktree.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { text: undefined };
    return { text: undefined, unreadable: true };
  }
}
