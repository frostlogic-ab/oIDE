import { existsSync } from 'node:fs';
import { CASE_INSENSITIVE, changedFiles as gitChangedFiles, samePath } from '@oide/git';
import { PEERS_LIMITS, type PeerInfo } from '@oide/mcp-server';
import { countBucket, type AgentSummary, type CountBucket } from '@oide/protocol';

/**
 * Agents see their peers (ADR 0049): for one agent, the other live branch agents of the same project
 * and the files each one changes, so it can keep clear of a sibling's files or keep its edits there
 * small. Only titles, card titles, statuses and changed file paths: never diff contents, never another
 * project. Cheap on purpose: one `git diff --name-only` (plus the untracked listing) per worktree, no
 * `git merge-tree`. The notes are kept by the MCP server (`peers` tool), not here.
 */
export interface PeersDeps {
  /** The agents on the Wall (`supervisor.list()`); archived ones have left it, and are skipped anyway. */
  agents(): AgentSummary[];
  /** The project's own folder (a branch agent's worktree is never it). */
  projectPath(projectId: string): string | undefined;
  /** The title of the agent's linked board card, when it has one. */
  cardTitle?(agent: AgentSummary): string | undefined | Promise<string | undefined>;
  /** Changed files against the base, uncommitted edits included. Default: `changedFiles` of @oide/git. */
  changedFiles?(worktreePath: string, baseRef: string): Promise<string[]>;
  exists?(path: string): boolean;
  /** Fold case when comparing paths (default: like `intersectChangedFiles`, by platform). */
  caseInsensitive?: boolean;
  /** `peers_read`: counts only, never a path, a note, a title or an id. */
  track?(props: { peers: CountBucket; overlapping: CountBucket; note: boolean }): void;
  log?(message: string, detail?: unknown): void;
}

type BranchAgent = AgentSummary & { worktreePath: string; branch: string; baseRef: string };

export class PeersService {
  constructor(private readonly deps: PeersDeps) {}

  /** An ordinary agent in its own worktree of a project: not a reviewer, a board planner or triager, or an artifact agent. */
  private branchAgent(a: AgentSummary | undefined): a is BranchAgent {
    if (!a || a.archived || a.reviewOf || a.boardPlan || a.boardTriage || a.artifactId) return false;
    if (!a.worktreePath || !a.branch || !a.baseRef) return false;
    const project = this.deps.projectPath(a.projectId);
    if (!project || samePath(a.worktreePath, project)) return false;
    return (this.deps.exists ?? existsSync)(a.worktreePath);
  }

  /** Whether `peers` is offered to this agent. */
  available(agentId: string): boolean {
    return this.branchAgent(this.deps.agents().find((a) => a.id === agentId));
  }

  /** The live branch agents of a project (no git call): the overlap watcher's first, cheap check. */
  branchAgents(projectId: string): AgentSummary[] {
    return this.deps.agents().filter((a): a is BranchAgent => a.projectId === projectId && this.branchAgent(a));
  }

  /**
   * Every live branch agent of a project with its changed files: one `git diff --name-only` per worktree,
   * no `git merge-tree` (the overlap watcher, overlap-notice.ts; the landed notice, landed-notice.ts, with
   * `only` its running agents). A worktree whose listing fails counts as changing nothing.
   */
  async changesIn(projectId: string, only?: (a: AgentSummary) => boolean): Promise<{ agent: AgentSummary; files: string[] }[]> {
    const agents = this.deps.agents().filter((a): a is BranchAgent => a.projectId === projectId && this.branchAgent(a) && (!only || only(a)));
    const files = await Promise.all(agents.map((a) => this.filesOf(a)));
    return agents.map((agent, i) => ({ agent, files: files[i]! }));
  }

  /** The title of the agent's card, when it has one (never throws). */
  async cardTitleOf(agent: AgentSummary): Promise<string | undefined> {
    return Promise.resolve(this.deps.cardTitle?.(agent)).catch(() => undefined);
  }

  /** Paths compare folded on a case-insensitive file system. */
  pathKey(path: string): string {
    return (this.deps.caseInsensitive ?? CASE_INSENSITIVE) ? path.toLowerCase() : path;
  }

  private filesOf(a: BranchAgent): Promise<string[]> {
    return (this.deps.changedFiles ?? gitChangedFiles)(a.worktreePath, a.baseRef).catch((err: unknown) => {
      this.deps.log?.('peers: changed files failed', (err as Error).message);
      return [] as string[];
    });
  }

  /**
   * The other live branch agents of `agentId`'s project, each with its changed files (at most
   * PEERS_LIMITS.files, the ones the caller changes too first) and how many overlap with the caller's.
   */
  async list(agentId: string, opts: { noted: boolean } = { noted: false }): Promise<PeerInfo[]> {
    const all = this.deps.agents();
    const self = all.find((a) => a.id === agentId);
    if (!this.branchAgent(self)) throw new Error('peers is only for an oIDE agent working in its own worktree of a project.');
    const peers = all.filter((a): a is BranchAgent => a.id !== self.id && a.projectId === self.projectId && this.branchAgent(a));
    const [mine, ...theirs] = await Promise.all([this.filesOf(self), ...peers.map((p) => this.filesOf(p))]);
    const key = (p: string) => this.pathKey(p);
    const own = new Set(mine!.map(key));
    const out = await Promise.all(
      peers.map(async (p, i): Promise<PeerInfo> => {
        const files = theirs[i]!;
        const shared = files.filter((f) => own.has(key(f)));
        const rest = files.filter((f) => !own.has(key(f)));
        const listed = [...shared.map((path) => ({ path, overlap: true })), ...rest.map((path) => ({ path, overlap: false }))].slice(0, PEERS_LIMITS.files);
        const cardTitle = await this.cardTitleOf(p);
        return { agentId: p.id, title: p.title, status: p.status, files: listed, total: files.length, overlapping: shared.length, ...(cardTitle ? { cardTitle } : {}) };
      }),
    );
    out.sort((a, b) => b.overlapping - a.overlapping);
    this.deps.track?.({ peers: countBucket(out.length), overlapping: countBucket(out.filter((p) => p.overlapping > 0).length), note: opts.noted });
    return out;
  }
}
