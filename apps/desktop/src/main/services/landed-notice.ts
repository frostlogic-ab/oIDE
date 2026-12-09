import { Git, predictConflicts } from '@oide/git';
import { countBucket, LANDED_NOTICE_LIMITS, type AgentSummary, type CountBucket, type LandedNoticeMessage, type UserMessage } from '@oide/protocol';
import type { PeersService } from './peers.js';

/**
 * Landed work reaches working agents (wiki git-worktrees.md › Landed work reaches working agents): when the
 * branch agents land on moves (oIDE merged a branch into the main checkout, or a fetch, pull or push found
 * `origin/<base>` moved, e.g. after a merged PR), the files the move changed (`git diff --name-only old new`)
 * are intersected with each **running** branch agent's changed files (uncommitted included, the peer
 * service). An agent whose files the move touches gets one `oide-notice` (`landed`) mid-turn: what landed,
 * the files, whether `git merge-tree` predicts a conflict with its committed work, and the steps to merge
 * the base in now, while its own diff is small. Never rebase, never force-push.
 *
 * One notice per agent per base move (the agent and the commit the base moved to); an agent with no
 * overlapping file gets nothing (no tokens spent); idle agents are left to keep-current; nothing is sent
 * for untrusted projects or with Settings › Agents › Tell agents when they change the same files off.
 * Hotspots (`noteConflictFiles`) are noted only when a real merge conflicts, as before.
 */
export interface BaseMove {
  projectId: string;
  /** The ref that moved: a local branch (`main`) or a remote-tracking one (`origin/main`). */
  ref: string;
  from: string;
  to: string;
  /** The agent whose branch oIDE merged (a local merge), when known. */
  landed?: AgentSummary;
}

export interface LandedNoticeDeps {
  peers: Pick<PeersService, 'branchAgents' | 'changesIn' | 'cardTitleOf' | 'pathKey'>;
  /** The agent as it is now (`supervisor.get`): its status is checked again right before a notice goes out. */
  agent(id: string): AgentSummary | undefined;
  projectPath(projectId: string): string | undefined;
  trusted(projectId: string): boolean;
  /** Settings › Agents › Tell agents when they change the same files (`agents.collaboration.overlapNotices`). */
  enabled(): boolean | Promise<boolean>;
  /** The ref the agent's branch lands on (`GitService.landingRef`): `main`, or `origin/main` through a PR. */
  landsOn(agent: AgentSummary): Promise<string | undefined>;
  /** `supervisor.send`: delivered at once to a running agent. */
  send(agentId: string, msg: UserMessage): void | Promise<void>;
  /** `landed_overlap_notice`: whether a conflict is predicted and the bucketed file count, never a path, a title or an id. */
  track?(props: { conflicts: boolean; files: CountBucket }): void;
  log?(message: string, detail?: unknown): void;
}

/** Remembered (agent, commit) pairs, oldest dropped first. */
const NOTIFIED_MAX = 2000;
/** Agents looked at to name who landed a remote move. */
const WHO_LANDED_MAX = 20;

export class LandedNoticeService {
  /** `agentId\0sha the base moved to`: one notice per agent per base move. */
  private readonly notified = new Set<string>();
  /** One move at a time per project, in order. */
  private readonly chains = new Map<string, Promise<unknown>>();
  private disposed = false;

  constructor(private readonly deps: LandedNoticeDeps) {}

  dispose(): void {
    this.disposed = true;
  }

  /** The base moved: tell the running agents it touches. Resolves with how many notices went out (never throws). */
  baseMoved(move: BaseMove): Promise<number> {
    const prev = this.chains.get(move.projectId) ?? Promise.resolve();
    const run = prev.then(() =>
      this.handle(move).catch((err: unknown) => {
        this.deps.log?.('landed notice failed', (err as Error).message);
        return 0;
      }),
    );
    this.chains.set(move.projectId, run);
    void run.finally(() => {
      if (this.chains.get(move.projectId) === run) this.chains.delete(move.projectId);
    });
    return run;
  }

  private async handle(move: BaseMove): Promise<number> {
    const { projectId, ref, from, to } = move;
    if (this.disposed || from === to || !SHA.test(from) || !SHA.test(to)) return 0;
    if (!(await this.deps.enabled()) || !this.deps.trusted(projectId)) return 0;
    const repo = this.deps.projectPath(projectId);
    if (!repo) return 0;
    // Cheap first: running branch agents (no git call), other than the one whose work landed, that land on this ref.
    const running = this.deps.peers.branchAgents(projectId).filter((a) => a.status === 'running' && a.id !== move.landed?.id && !this.notified.has(key(a.id, to)));
    if (!running.length) return 0;
    const landsHere = new Set<string>();
    for (const a of running) if ((await this.deps.landsOn(a).catch(() => undefined)) === ref) landsHere.add(a.id);
    if (!landsHere.size) return 0;
    const moved = await movedFiles(repo, from, to);
    if (!moved.length) return 0;
    const pathKey = (p: string) => this.deps.peers.pathKey(p);
    const movedKeys = new Set(moved.map(pathKey));
    const changes = await this.deps.peers.changesIn(projectId, (a) => landsHere.has(a.id));
    let landed: LandedNoticeMessage['landed'] | undefined;
    let sent = 0;
    for (const { agent, files } of changes) {
      const shared = files.filter((f) => movedKeys.has(pathKey(f)));
      if (!shared.length || !agent.worktreePath) continue;
      // Already merged in (it fetched and merged on its own): nothing to tell.
      if (await contains(agent.worktreePath, to)) continue;
      const conflicts = await predict(agent.worktreePath, to);
      landed ??= await this.whoLanded(move, repo);
      // Only an agent that is running right now: mid-turn delivery, no wake-up, no Max running slot.
      const now = this.deps.agent(agent.id);
      const k = key(agent.id, to);
      if (this.disposed || now?.status !== 'running' || now.archived || this.notified.has(k)) continue;
      const msg: LandedNoticeMessage = {
        kind: 'oide-notice',
        notice: 'landed',
        landed,
        files: shared.slice(0, LANDED_NOTICE_LIMITS.files),
        total: shared.length,
        base: ref.slice(0, 255),
        remote: ref.startsWith('origin/'),
        ...(conflicts !== undefined ? { conflicts } : {}),
      };
      this.remember(k);
      try {
        await this.deps.send(agent.id, msg);
      } catch (err) {
        this.deps.log?.('landed notice not sent', (err as Error).message);
        continue;
      }
      sent++;
      this.deps.track?.({ conflicts: conflicts === true, files: countBucket(shared.length) });
    }
    return sent;
  }

  /** What landed: the agent oIDE merged, else a live agent whose branch tip the move brought in, else the commit. */
  private async whoLanded(move: BaseMove, repo: string): Promise<LandedNoticeMessage['landed']> {
    const sha = move.to.slice(0, 12);
    let agent = move.landed;
    if (!agent) {
      const git = new Git({ cwd: repo });
      for (const a of this.deps.peers.branchAgents(move.projectId).slice(0, WHO_LANDED_MAX)) {
        if (!a.branch || a.status === 'running') continue;
        const tip = await git.revParse(`refs/heads/${a.branch}`).catch(() => undefined);
        if (!tip || !(await isAncestor(git, tip, move.to)) || (await isAncestor(git, tip, move.from))) continue;
        agent = a;
        break;
      }
    }
    if (!agent) return { sha };
    const title = agent.title.trim();
    const cardTitle = (await this.deps.peers.cardTitleOf(agent))?.trim();
    return { sha, ...(title ? { title: title.slice(0, 500) } : {}), ...(cardTitle ? { cardTitle: cardTitle.slice(0, 500) } : {}) };
  }

  private remember(k: string): void {
    this.notified.add(k);
    if (this.notified.size > NOTIFIED_MAX) this.notified.delete(this.notified.values().next().value!);
  }
}

const SHA = /^[0-9a-f]{7,64}$/;
const ENV = { GIT_OPTIONAL_LOCKS: '0' };

function key(agentId: string, sha: string): string {
  return `${agentId}\0${sha}`;
}

/** Files the move changed: old and new names of renames both count (`--no-renames`). */
async function movedFiles(repo: string, from: string, to: string): Promise<string[]> {
  const out = await new Git({ cwd: repo }).out(['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', from, to, '--'], { env: ENV });
  return out.split('\0').filter(Boolean);
}

async function isAncestor(git: Git, a: string, b: string): Promise<boolean> {
  const r = await git.run(['merge-base', '--is-ancestor', a, b], { okExitCodes: [0, 1, 128], env: ENV }).catch(() => undefined);
  return r?.exitCode === 0;
}

/** The worktree's HEAD already has `sha`. */
function contains(worktree: string, sha: string): Promise<boolean> {
  return isAncestor(new Git({ cwd: worktree }), sha, 'HEAD');
}

/** `git merge-tree` of the agent's committed work and the new base: undefined when git cannot tell (older than 2.38). */
async function predict(worktree: string, to: string): Promise<boolean | undefined> {
  try {
    return (await predictConflicts(new Git({ cwd: worktree, env: ENV }), 'HEAD', to)).conflicts;
  } catch {
    return undefined;
  }
}
