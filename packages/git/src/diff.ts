import { plainFsPromises } from './plain-fs.js';
import { join } from 'node:path';
import type { DiffStat, FileDiff } from '@oide/protocol';
import { toGit, type Git, type Repo } from './git.js';
import { parseUnifiedDiff, synthesizeAddedPatch } from './patch.js';

// Not node:fs: in Electron it treats `*.asar` files as folders and keeps them open (plain-fs.ts).
const { open, lstat, readlink } = plainFsPromises;

/**
 * Diffs for an agent worktree, the way Review and the tiles count them:
 * everything between the merge-base with the base branch and the working tree, i.e.
 * `git diff <merge-base>...HEAD` plus uncommitted changes, plus untracked (not ignored) files.
 *
 * Diffing `<merge-base>` against the working tree gives exactly that union in one pass (a file
 * changed in a commit and again on disk is counted once, with its net change).
 */

export interface DiffOptions {
  /** Include uncommitted and untracked changes (default true). False = `<merge-base>...HEAD` only. */
  includeUncommitted?: boolean;
  /** Limit to these paths. */
  paths?: string[];
}

/** Common diff flags that override user config (external diff tools, prefixes, textconv, colour). */
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '-M'];

/** Untracked files larger than this are reported as binary without reading them. */
const MAX_UNTRACKED_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_UNTRACKED_FILES = 2000;

export async function mergeBase(repo: Repo, base: string, head = 'HEAD'): Promise<string> {
  const git = toGit(repo);
  const r = await git.run(['merge-base', '--end-of-options', base, head], { okExitCodes: [0, 1] });
  const sha = r.stdout.trim();
  if (r.exitCode === 0 && sha) return sha;
  // No common ancestor: diff against the base itself.
  const baseSha = await git.revParse(base);
  if (!baseSha) throw new Error(`Unknown base ref: ${base}`);
  return baseSha;
}

interface NumstatEntry {
  path: string;
  oldPath?: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

/** Parse `git diff --numstat -z`. Renames come as `a\td\t\0old\0new\0`. */
export function parseNumstatZ(text: string): NumstatEntry[] {
  const parts = text.split('\0');
  const out: NumstatEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(rec);
    if (!m) continue;
    const binary = m[1] === '-' || m[2] === '-';
    const additions = binary ? 0 : Number(m[1]);
    const deletions = binary ? 0 : Number(m[2]);
    if (m[3] === '') {
      const oldPath = parts[++i] ?? '';
      const path = parts[++i] ?? '';
      out.push({ path, oldPath, additions, deletions, binary });
    } else out.push({ path: m[3]!, additions, deletions, binary });
  }
  return out;
}

async function untrackedFiles(git: Git, paths?: string[]): Promise<string[]> {
  const args = ['ls-files', '--others', '--exclude-standard', '-z'];
  if (paths?.length) args.push('--', ...paths);
  const out = await git.out(args, { env: { GIT_OPTIONAL_LOCKS: '0' } });
  return out.split('\0').filter(Boolean);
}

interface UntrackedInfo {
  path: string;
  binary: boolean;
  content?: string;
}

/** The bytes of an untracked text file (a symlink: its target path), or undefined when it is binary, too large, unreadable or not a regular file. */
async function readUntrackedBuffer(root: string, rel: string): Promise<Buffer | undefined> {
  const abs = join(root, rel);
  try {
    // lstat, not stat: an untracked symlink is shown the way git stores it (its target path), never
    // read through to a file it points at (outside the worktree, a credentials file).
    const st = await lstat(abs);
    if (st.isSymbolicLink()) return Buffer.from(await readlink(abs), 'utf8');
    if (!st.isFile()) return undefined;
    if (st.size > MAX_UNTRACKED_TEXT_BYTES) return undefined;
    const fh = await open(abs, 'r');
    try {
      const buf = await fh.readFile();
      if (buf.subarray(0, 8000).includes(0)) return undefined;
      return buf;
    } finally {
      await fh.close();
    }
  } catch {
    return undefined;
  }
}

async function readUntracked(root: string, rel: string): Promise<UntrackedInfo> {
  const buf = await readUntrackedBuffer(root, rel);
  return buf ? { path: rel, binary: false, content: buf.toString('utf8') } : { path: rel, binary: true };
}

/**
 * Lines `synthesizeAddedPatch(buf.toString('utf8')).additions` would report, counted from the bytes
 * (0x0A never occurs inside a multi-byte utf8 sequence, so decoding does not change the count).
 */
export function countAddedLines(buf: Uint8Array): number {
  if (buf.length === 0) return 0;
  let n = 0;
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) n++;
  return buf[buf.length - 1] === 10 ? n : n + 1;
}

/** Untracked-file read concurrency for numstat: bounded so a big untracked tree cannot exhaust file handles. */
const UNTRACKED_READ_CONCURRENCY = 8;

/** Map with bounded concurrency, results in input order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * The committed change from `commit` to HEAD as one unified diff (a follow-up review, ADR 0034): undefined when
 * `commit` is not a full commit id, is unknown to the repository, or is no longer an ancestor of HEAD (the branch was
 * rewritten), so the caller falls back to a full review. Uncommitted changes are not included.
 */
export async function diffSince(repo: Repo, commit: string): Promise<string | undefined> {
  if (!/^[0-9a-f]{40,64}$/.test(commit)) return undefined;
  const git = toGit(repo);
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  const ancestor = await git.run(['merge-base', '--is-ancestor', '--end-of-options', commit, 'HEAD'], { okExitCodes: [0, 1, 128], env });
  if (ancestor.exitCode !== 0) return undefined;
  return git.out(['diff', ...DIFF_FLAGS, '--end-of-options', commit, 'HEAD'], { env });
}

async function diffRange(git: Git, base: string, opts: DiffOptions): Promise<string[]> {
  const mb = await mergeBase(git, base);
  return opts.includeUncommitted === false ? [mb, 'HEAD'] : [mb];
}

/** Totals for the tile and Source control card. */
export async function diffStat(repo: Repo, base: string, opts: DiffOptions = {}): Promise<DiffStat> {
  const entries = await numstat(repo, base, opts);
  return statOf(entries);
}

function statOf(entries: NumstatEntry[]): DiffStat {
  return {
    files: entries.length,
    additions: entries.reduce((n, e) => n + e.additions, 0),
    deletions: entries.reduce((n, e) => n + e.deletions, 0),
  };
}

/** Per-file counts, including untracked files. */
export async function numstat(repo: Repo, base: string, opts: DiffOptions = {}): Promise<NumstatEntry[]> {
  return (await numstatWithUntracked(repo, base, opts)).entries;
}

async function numstatWithUntracked(repo: Repo, base: string, opts: DiffOptions): Promise<{ entries: NumstatEntry[]; untracked: string[] }> {
  const git = toGit(repo);
  const range = await diffRange(git, base, opts);
  const args = ['diff', '--numstat', '-z', ...DIFF_FLAGS, ...range];
  if (opts.paths?.length) args.push('--', ...opts.paths);
  const entries = parseNumstatZ(await git.out(args, { env: { GIT_OPTIONAL_LOCKS: '0' } }));
  if (opts.includeUncommitted === false) return { entries, untracked: [] };
  const untracked = await untrackedFiles(git, opts.paths);
  // Counting only needs the newline count, so skip building the patch text.
  const counted = await mapLimit(untracked.slice(0, MAX_UNTRACKED_FILES), UNTRACKED_READ_CONCURRENCY, async (p) => {
    const buf = await readUntrackedBuffer(git.cwd, p);
    return { path: p, additions: buf ? countAddedLines(buf) : 0, deletions: 0, binary: !buf };
  });
  entries.push(...counted);
  return { entries, untracked };
}

/**
 * Diff totals and the changed paths from one pass (one merge-base, one `git diff`, one untracked
 * listing). Same results as `diffStat` and `changedFiles` called separately.
 */
export async function diffSummary(repo: Repo, base: string, opts: DiffOptions = {}): Promise<{ stat: DiffStat; files: string[] }> {
  const { entries, untracked } = await numstatWithUntracked(repo, base, opts);
  // `--numstat -z` and `--name-only -z` list the same paths (new name for renames); `changedFiles`
  // is not capped at MAX_UNTRACKED_FILES like the counted entries, so add the full untracked list.
  const files = new Set(entries.map((e) => e.path));
  for (const p of untracked) files.add(p);
  return { stat: statOf(entries), files: [...files].sort() };
}

/** Changed file paths (new names for renames), sorted. */
export async function changedFiles(repo: Repo, base: string, opts: DiffOptions = {}): Promise<string[]> {
  const git = toGit(repo);
  const range = await diffRange(git, base, opts);
  const args = ['diff', '--name-only', '-z', ...DIFF_FLAGS, ...range];
  if (opts.paths?.length) args.push('--', ...opts.paths);
  const files = new Set((await git.out(args, { env: { GIT_OPTIONAL_LOCKS: '0' } })).split('\0').filter(Boolean));
  if (opts.includeUncommitted !== false) for (const p of await untrackedFiles(git, opts.paths)) files.add(p);
  return [...files].sort();
}

/** Full per-file diffs with parsed unified patches, for Review. */
export async function fileDiffs(repo: Repo, base: string, opts: DiffOptions & { context?: number } = {}): Promise<FileDiff[]> {
  const git = toGit(repo);
  const range = await diffRange(git, base, opts);
  const args = ['diff', `-U${opts.context ?? 3}`, ...DIFF_FLAGS, ...range];
  if (opts.paths?.length) args.push('--', ...opts.paths);
  const diffs = parseUnifiedDiff(await git.out(args, { env: { GIT_OPTIONAL_LOCKS: '0' } }));
  if (opts.includeUncommitted !== false) {
    const untracked = (await untrackedFiles(git, opts.paths)).slice(0, MAX_UNTRACKED_FILES);
    for (const p of untracked) {
      const info = await readUntracked(git.cwd, p);
      if (info.binary || info.content === undefined) {
        diffs.push({ path: p, status: 'added', additions: 0, deletions: 0, binary: true, patch: '' });
      } else {
        const { patch, additions } = synthesizeAddedPatch(info.content);
        diffs.push({ path: p, status: 'added', additions, deletions: 0, binary: false, patch });
      }
    }
  }
  return diffs.sort((a, b) => a.path.localeCompare(b.path));
}
