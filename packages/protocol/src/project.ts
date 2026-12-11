import { z } from 'zod';
import { DiffStat, FindingSeverity, Id } from './agent.js';

export const Project = z.object({
  id: Id,
  name: z.string(),
  /** Absolute path of the main checkout. */
  path: z.string(),
  trusted: z.boolean().default(false),
  createdAt: z.number(),
});
export type Project = z.infer<typeof Project>;

export const SyncState = z.object({
  branch: z.string(),
  upstream: z.string().optional(),
  ahead: z.number().int().default(0),
  behind: z.number().int().default(0),
  dirtyFiles: z.array(z.string()).default([]),
  lastFetchAt: z.number().optional(),
});
export type SyncState = z.infer<typeof SyncState>;

/** Where `git.switchBranch` finds the branch: a local one, a remote one (`origin/x` → new local `x`), or a new one from HEAD. */
export const BranchSource = z.enum(['local', 'remote', 'new']);
export type BranchSource = z.infer<typeof BranchSource>;

/** The branches the main checkout can switch to (`git.branches`). */
export const BranchList = z.object({
  /** Undefined when HEAD is detached. */
  current: z.string().optional(),
  /** Local branches, newest commit first. */
  local: z.array(
    z.object({
      name: z.string(),
      current: z.boolean().default(false),
      upstream: z.string().optional(),
      /** Folder of another worktree that has this branch checked out: git won't check it out here too. */
      worktree: z.string().optional(),
      committedAt: z.number().optional(),
    }),
  ),
  /** Remote branches with no local branch of the same name yet (`name` is `origin/x`, `branch` is `x`). */
  remote: z.array(z.object({ name: z.string(), remote: z.string(), branch: z.string(), committedAt: z.number().optional() })),
});
export type BranchList = z.infer<typeof BranchList>;

export const WorktreeInfo = z.object({
  agentId: Id.optional(),
  projectId: Id,
  path: z.string(),
  branch: z.string(),
  baseRef: z.string(),
  ahead: z.number().int().default(0),
  behind: z.number().int().default(0),
  diff: DiffStat.optional(),
  changedFiles: z.array(z.string()).default([]),
  pr: z.object({ state: z.string(), number: z.number().optional(), url: z.string().optional() }).optional(),
  /** Commits on the branch that its upstream (the pushed branch, e.g. the PR head) does not have yet; absent when the branch was never pushed. */
  unpushed: z.number().int().nonnegative().optional(),
  /** Files with uncommitted changes in the worktree (tracked and untracked, not ignored). */
  uncommitted: z.number().int().nonnegative().optional(),
  orphaned: z.boolean().default(false),
});
export type WorktreeInfo = z.infer<typeof WorktreeInfo>;

export const CommitInfo = z.object({
  sha: z.string(),
  /** Subject line. */
  message: z.string(),
  /** Rest of the message (including trailers), when present. Added by @oide/git. */
  body: z.string().optional(),
  author: z.string(),
  /** Agent name from the `Oide-Agent:` trailer, if any. */
  agent: z.string().optional(),
  ts: z.number(),
});
export type CommitInfo = z.infer<typeof CommitInfo>;

export const OverlapWarning = z.object({
  projectId: Id,
  agentIds: z.tuple([Id, Id]),
  files: z.array(z.string()),
  /** From `git merge-tree --write-tree`: true = a real conflict. */
  conflicts: z.boolean().optional(),
});
export type OverlapWarning = z.infer<typeof OverlapWarning>;

/**
 * "Merge into main?" before merging: what `git merge-tree --write-tree` predicts for merging the agent
 * branch into the main checkout's HEAD (`git.predictMerge`). Cached in main per (HEAD, branch) commit pair.
 */
export const MergePrediction = z.object({
  agentId: Id,
  /**
   * `clean`: merges without conflicts. `conflicts`: `files` would conflict. `unknown`: could not
   * predict (git older than 2.38); the merge still stops on conflicts. `unavailable`: nothing to merge
   * (the agent works in the project folder, or its branch is gone); see `reason`.
   */
  status: z.enum(['clean', 'conflicts', 'unknown', 'unavailable']),
  reason: z.string().optional(),
  /** The main checkout's branch (absent on a detached HEAD) and commit. */
  target: z.object({ branch: z.string().optional(), sha: z.string() }).optional(),
  branchSha: z.string().optional(),
  files: z.array(z.string()).default([]),
  /** Conflicted files git cannot merge line by line. */
  binary: z.array(z.string()).default([]),
  /** Conflicted submodule pointers. */
  submodules: z.array(z.string()).default([]),
  /** Commits on the target the branch does not have ("Behind main by N"). */
  behind: z.number().int().nonnegative().default(0),
  ahead: z.number().int().nonnegative().default(0),
  /** Uncommitted changes in the main checkout (`withMainStatus`): git refuses to merge over the ones the merge touches. */
  mainDirty: z.array(z.string()).optional(),
  /** Whether "Ask <agent> to resolve" can work; `askBlocked` says why not. */
  canAsk: z.boolean().default(false),
  askBlocked: z.string().optional(),
  computedAt: z.number(),
});
export type MergePrediction = z.infer<typeof MergePrediction>;

export const FileDiff = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed']),
  additions: z.number().int(),
  deletions: z.number().int(),
  binary: z.boolean().default(false),
  /** Unified diff hunks text. */
  patch: z.string(),
  /**
   * Set when the file configures agents, git or MCP (`.oide/`, `.claude/`, `.mcp.json`,
   * `.gitattributes`, `.gitmodules`): why merging it deserves a closer look (SEC-12).
   */
  sensitive: z.string().optional(),
});
export type FileDiff = z.infer<typeof FileDiff>;

/**
 * A file the shown checkout changed, for the Files tree's git colours (VS Code explorer style):
 * against HEAD in the main checkout (uncommitted work), against the merge-base with the base branch
 * in an agent worktree (everything the branch changed, committed or not).
 */
export const FileChangeStatus = z.enum(['modified', 'added', 'untracked', 'deleted', 'renamed', 'conflicted']);
export type FileChangeStatus = z.infer<typeof FileChangeStatus>;
export const FileChange = z.object({
  path: z.string(),
  status: FileChangeStatus,
  /** Rename source. */
  oldPath: z.string().optional(),
});
export type FileChange = z.infer<typeof FileChange>;
export const FileChanges = z.object({
  /** `head`: uncommitted changes (main checkout); `branch`: changes since the branch left its base (agent worktree). */
  against: z.enum(['head', 'branch']),
  changes: z.array(FileChange),
  /** More changes than the tree shows; the rest are left out. */
  truncated: z.boolean().default(false),
});
export type FileChanges = z.infer<typeof FileChanges>;

/** Why a changed path is security-sensitive, or undefined (SEC-12). */
export function sensitivePathReason(path: string): string | undefined {
  const p = path.replace(/\\/g, '/').toLowerCase();
  const segs = p.split('/');
  if (segs.includes('.oide')) return 'oIDE project config (.oide/): permissions, setup command, extensions';
  if (segs.includes('.claude')) return 'Claude Code project config (.claude/): settings, hooks, agents, commands';
  const name = segs.at(-1);
  if (name === '.mcp.json') return 'MCP servers (.mcp.json)';
  if (name === '.gitattributes') return 'git attributes (.gitattributes): filters and diff/merge drivers';
  if (name === '.gitmodules') return 'git submodules (.gitmodules)';
  return undefined;
}

export const ReviewComment = z.object({
  id: Id,
  agentId: Id,
  path: z.string(),
  line: z.number().int().optional(),
  /** Which side of the diff `line` numbers: `old` for a removed line, `new` (default) otherwise. */
  side: z.enum(['old', 'new']).default('new'),
  body: z.string().min(1),
  sent: z.boolean().default(false),
  createdAt: z.number(),
  /** Who wrote it: the user in Review, or a reviewer agent's finding (ADR 0034). */
  author: z.enum(['user', 'reviewer']).default('user'),
  /** A reviewer finding's severity. */
  severity: FindingSeverity.optional(),
});
export type ReviewComment = z.infer<typeof ReviewComment>;

export const FileNode = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(['file', 'dir']),
  /** Excluded by the checkout's ignore rules (`.gitignore` and friends): the tree greys it out. */
  ignored: z.boolean().optional(),
});
export type FileNode = z.infer<typeof FileNode>;

/**
 * A file the user asked oIDE to open from outside the app (double-click or Open with in the file
 * manager, `oide <file>` on the command line, a macOS Dock drop) or through Files › Open file….
 * Inside a known project or agent worktree it is `{ root, path }` of that checkout; anywhere else
 * `external` is set, `root` is the file's folder and `path` its name, and only that one file is
 * readable and writable (a `file` root in main, never its folder).
 */
export const OpenFileRequest = z.object({
  root: z.string(),
  path: z.string(),
  external: z.boolean().default(false),
});
export type OpenFileRequest = z.infer<typeof OpenFileRequest>;

/**
 * Settings › Projects › Agent branches and worktrees: why a row cannot be deleted from there.
 * `live-agent`: an agent on the Wall owns it. `open-pr`: the branch has an open or draft pull request.
 * `pr-unknown`: the branch is pushed and oIDE could not ask GitHub whether it has a pull request.
 * `checked-out`: the main checkout, or a worktree outside oIDE's folders, has the branch checked out.
 * `locked`: `git worktree lock` was used on the folder.
 */
export const LeftoverBlock = z.enum(['live-agent', 'open-pr', 'pr-unknown', 'checked-out', 'locked']);
export type LeftoverBlock = z.infer<typeof LeftoverBlock>;

/** One `oide/*` branch and/or one worktree folder of a project (they are paired when a worktree has the branch checked out). */
export const AgentLeftover = z.object({
  /** Stable row id: `branch:<name>` or `path:<folder>`. */
  key: z.string(),
  /** `oide/<slug>`; absent for a folder with no branch (detached, or a stray folder git no longer knows). */
  branch: z.string().optional(),
  /** Branch tip; an unmerged delete must name it (`confirmSha`). */
  sha: z.string().optional(),
  /** Committer date of the branch tip (ms). */
  lastCommitAt: z.number().optional(),
  /** Worktree folder; absent for a branch with no worktree. */
  path: z.string().optional(),
  /** The folder is on disk (a registered worktree whose folder was deleted is not). */
  folderExists: z.boolean().default(false),
  /** `git worktree list` knows the folder. */
  registered: z.boolean().default(false),
  /** The agent that owns the branch or folder: on the Wall (`live`) or archived. */
  agent: z.object({ id: Id, title: z.string(), state: z.enum(['live', 'archived']) }).optional(),
  /** Reachable from the default branch (or its `origin/` copy), or its merged PR's head is the branch tip. Absent without a branch. */
  merged: z.boolean().optional(),
  mergedBy: z.enum(['git', 'pr']).optional(),
  /** Commits a delete would lose (none of the bases has them). */
  unmergedCount: z.number().int().nonnegative().default(0),
  /** The newest of them (at most 10), for the confirmation. */
  unmergedCommits: z.array(z.object({ sha: z.string(), subject: z.string() })).default([]),
  /** Files with uncommitted changes in the folder; absent when it could not be read. */
  uncommitted: z.number().int().nonnegative().optional(),
  pr: z.object({ number: z.number().int(), state: z.string(), url: z.string().optional() }).optional(),
  blocked: LeftoverBlock.optional(),
});
export type AgentLeftover = z.infer<typeof AgentLeftover>;

export const AgentLeftovers = z.object({
  /** The default branch "merged" is measured against. */
  base: z.string(),
  /** Whether pull requests could be checked: `checked`, no remote (`no-remote`), gh missing or signed out (`unavailable`), or gh failed (`failed`). */
  prs: z.enum(['checked', 'no-remote', 'unavailable', 'failed']),
  /** The folders oIDE keeps this project's worktrees in. */
  roots: z.array(z.string()),
  rows: z.array(AgentLeftover),
  /** Ready worktrees oIDE keeps for the next agents (git-worktrees.md › Warm worktrees): not leftovers, never in `rows`. */
  ready: z.number().int().nonnegative().optional(),
});
export type AgentLeftovers = z.infer<typeof AgentLeftovers>;
