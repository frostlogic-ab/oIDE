import { join } from 'node:path';
import { isPackageJson, scriptsChanged, type ChangedPath } from '@oide/protocol';
import { mergeBase } from './diff.js';
import { toGit, type Repo } from './git.js';
import { plainFsPromises } from './plain-fs.js';

// Not node:fs: in Electron it treats `*.asar` files as folders (plain-fs.ts).
const { lstat, open } = plainFsPromises;

/** A `package.json` larger than this is not parsed: its scripts count as changed. */
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;

const FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '-M'];

/**
 * What "Paths that always need a person" looks at in an agent worktree (ADR 0035): every changed
 * path between the merge-base with `base` and the working tree (committed, uncommitted and untracked,
 * with no cap), renames with their old path, and the `package.json` files whose `scripts` changed.
 *
 * Paths come from `-z` output, never from quoted diff headers, so an unusual name cannot hide the
 * folder it sits in. Anything that cannot be read counts as changed (it fails towards a person).
 */
export async function humanPathChanges(repo: Repo, base: string): Promise<{ files: ChangedPath[]; scripts: string[] }> {
  const git = toGit(repo);
  const mb = await mergeBase(git, base);
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  const files = parseNameStatusPaths(await git.out(['diff', '--name-status', '-z', ...FLAGS, mb], { env }));
  const untracked = (await git.out(['ls-files', '--others', '--exclude-standard', '-z'], { env })).split('\0').filter(Boolean);
  for (const p of untracked) files.push({ path: p });

  const scripts: string[] = [];
  for (const f of files) {
    if (!isPackageJson(f.path) && !(f.oldPath && isPackageJson(f.oldPath))) continue;
    const before = await blobAt(git, mb, f.oldPath ?? f.path);
    const after = isPackageJson(f.path) ? await worktreeText(git.cwd, f.path) : { text: undefined };
    if (before.unreadable || after.unreadable || scriptsChanged(before.text, after.text)) scripts.push(f.path);
  }
  return { files, scripts };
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
