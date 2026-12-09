import { countBucket, OVERLAP_NOTICE_LIMITS, type AgentEvent, type AgentSummary, type CountBucket, type OverlapNoticeMessage, type UserMessage } from '@oide/protocol';
import type { PeersService } from './peers.js';

/**
 * Overlap heads-up (wiki agent-supervisor.md › Overlap notices): when two live branch agents of one project
 * start changing the same file, the one that is running gets one short `oide-notice` mid-turn, written by
 * oIDE with no model call. Recomputed with the peer service (one `git diff --name-only` per worktree, no
 * `git merge-tree`) when an agent's turn ends, after one of its commits, and at most every 2 minutes while
 * one of them runs. Only new overlaps count: per agent pair, the files already noticed are remembered for
 * as long as oIDE runs (not across a restart).
 *
 * Never wakes an idle agent (one waiting for review is covered by keep-current), never takes a Max running
 * slot, at most OVERLAP_NOTICE_MAX notices per agent, and never to reviewers, board planners, artifact
 * agents (the peer service's branch agents leave them out) or agents of untrusted projects.
 */
export interface OverlapNoticeDeps {
  peers: Pick<PeersService, 'branchAgents' | 'changesIn' | 'cardTitleOf' | 'pathKey'>;
  /** The agents on the Wall (`supervisor.list()`), for the periodic round. */
  agents(): AgentSummary[];
  /** The agent as it is now (`supervisor.get`): its status is checked again right before a notice goes out. */
  agent(id: string): AgentSummary | undefined;
  trusted(projectId: string): boolean;
  /** Settings › Agents › Tell agents when they change the same files (`agents.collaboration.overlapNotices`). */
  enabled(): boolean | Promise<boolean>;
  /** `supervisor.send`: delivered at once to a running agent. */
  send(agentId: string, msg: UserMessage): void;
  /** `overlap_notice_sent`: the bucketed file count only, never a path, a title or an id. */
  track?(props: { files: CountBucket }): void;
  log?(message: string, detail?: unknown): void;
  now?(): number;
}

/** Notices one agent gets in all while oIDE runs. */
export const OVERLAP_NOTICE_MAX = 3;
/** The periodic recompute while an agent of the project runs. */
export const OVERLAP_NOTICE_INTERVAL_MS = 2 * 60_000;

/** Longest command looked at for a commit; a longer one is not scanned. */
const COMMIT_SCAN_MAX = 4096;
/** git's global options that take the next word as their value (`git -C dir commit`). */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

/**
 * Whether a shell command runs `git … commit` (`git commit`, `git -C x commit -m …`, after `&&` or `;`).
 * Tokenized, so nothing backtracks: per command segment, its words, `git` (or a path ending in it), git's
 * global options skipped, then the subcommand.
 */
export function isCommitCommand(command: string): boolean {
  if (command.length > COMMIT_SCAN_MAX) return false;
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    const words = segment.trim().split(/\s+/);
    // The segment's command word, after any `NAME=value` prefixes: `git` or a path ending in it.
    let at = 0;
    while (at < words.length && /^[A-Za-z_]\w*=/.test(words[at]!)) at++;
    if (!/(?:^|[\\/])git(?:\.exe)?$/i.test((words[at] ?? '').replace(/^["']|["']$/g, ''))) continue;
    for (let i = at + 1; i < words.length; i++) {
      const w = words[i]!;
      if (GIT_VALUE_OPTIONS.has(w)) {
        i++;
        continue;
      }
      if (w.startsWith('-')) continue;
      if (w === 'commit') return true;
      break;
    }
  }
  return false;
}

function commandOf(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const c = (input as { command?: unknown }).command;
  if (typeof c === 'string') return c;
  if (Array.isArray(c) && c.every((x) => typeof x === 'string')) return c.join(' ');
  return undefined;
}

export class OverlapNoticeService {
  /** recipient id → peer id → path keys already noticed. */
  private readonly noticed = new Map<string, Map<string, Set<string>>>();
  /** Notices sent per agent. */
  private readonly sent = new Map<string, number>();
  /** Tool use ids of commits still running, per agent. */
  private readonly commits = new Map<string, Set<string>>();
  /** One recompute per project at a time; a trigger meanwhile runs it once more after. */
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  private readonly lastRun = new Map<string, number>();

  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(private readonly deps: OverlapNoticeDeps) {}

  /** The periodic round (OVERLAP_NOTICE_INTERVAL_MS); turn ends and commits recompute at once. */
  start(): void {
    if (this.timer || this.disposed) return;
    this.timer = setInterval(() => this.tick(), OVERLAP_NOTICE_INTERVAL_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Supervisor events: a top-level turn end, or the end of a commit, recomputes the agent's project. */
  observe(e: AgentEvent): void {
    if (e.type === 'result' && !e.parentToolUseId) {
      this.poke(e.agentId);
      return;
    }
    if (e.type === 'tool-use') {
      const cmd = commandOf(e.input);
      if (cmd && isCommitCommand(cmd)) {
        const set = this.commits.get(e.agentId) ?? new Set<string>();
        set.add(e.toolUseId);
        this.commits.set(e.agentId, set);
      }
      return;
    }
    if (e.type === 'tool-result') {
      const set = this.commits.get(e.agentId);
      if (set?.delete(e.toolUseId)) {
        if (!set.size) this.commits.delete(e.agentId);
        if (!e.isError) this.poke(e.agentId);
      }
    }
  }

  /** The periodic round: every project with a running branch agent, at most once per interval. */
  tick(): void {
    const now = (this.deps.now ?? Date.now)();
    const projects = new Set(this.deps.agents().flatMap((a) => (a.status === 'running' && !a.archived ? [a.projectId] : [])));
    for (const p of projects) {
      const last = this.lastRun.get(p);
      if (last !== undefined && now - last < OVERLAP_NOTICE_INTERVAL_MS) continue;
      void this.recompute(p);
    }
  }

  /** An agent left the Wall: drop what was remembered about it. */
  forget(agentId: string): void {
    this.noticed.delete(agentId);
    for (const peers of this.noticed.values()) peers.delete(agentId);
    this.sent.delete(agentId);
    this.commits.delete(agentId);
  }

  /** Recompute the project of `agentId` (turn end, commit). */
  poke(agentId: string): void {
    const a = this.deps.agent(agentId);
    if (a) void this.recompute(a.projectId);
  }

  /** Recompute one project's overlaps and send the new ones. Resolves when this round (and any queued one) is done. */
  recompute(projectId: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const running = this.inFlight.get(projectId);
    if (running) {
      this.again.add(projectId);
      return running;
    }
    const run = (async () => {
      try {
        do {
          this.again.delete(projectId);
          await this.round(projectId);
        } while (this.again.has(projectId));
      } catch (err) {
        this.deps.log?.('overlap notice round failed', (err as Error).message);
      } finally {
        this.inFlight.delete(projectId);
      }
    })();
    this.inFlight.set(projectId, run);
    return run;
  }

  private async round(projectId: string): Promise<void> {
    this.lastRun.set(projectId, (this.deps.now ?? Date.now)());
    if (!(await this.deps.enabled())) return;
    if (!this.deps.trusted(projectId)) return;
    const live = this.deps.peers.branchAgents(projectId);
    if (live.length < 2 || !live.some((a) => a.status === 'running' && (this.sent.get(a.id) ?? 0) < OVERLAP_NOTICE_MAX)) return;
    const changes = await this.deps.peers.changesIn(projectId);
    if (changes.length < 2) return;
    const key = (p: string) => this.deps.peers.pathKey(p);
    const sets = changes.map((c) => new Set(c.files.map(key)));
    for (const [i, me] of changes.entries()) {
      for (const [j, peer] of changes.entries()) {
        if (i === j) continue;
        if ((this.sent.get(me.agent.id) ?? 0) >= OVERLAP_NOTICE_MAX) break;
        const theirs = sets[j]!;
        const shared = me.files.filter((f) => theirs.has(key(f)));
        if (!shared.length) continue;
        const seen = this.noticed.get(me.agent.id)?.get(peer.agent.id);
        const fresh = shared.filter((f) => !seen?.has(key(f)));
        if (!fresh.length) continue;
        const cardTitle = await this.deps.peers.cardTitleOf(peer.agent);
        // Only an agent that is running right now: mid-turn delivery, no wake-up, no Max running slot.
        const now = this.deps.agent(me.agent.id);
        if (this.disposed || now?.status !== 'running' || now.archived) continue;
        const peerTitle = peer.agent.title.trim() || 'Untitled agent';
        const msg: OverlapNoticeMessage = {
          kind: 'oide-notice',
          notice: 'overlap',
          peer: { title: peerTitle.slice(0, 500), ...(cardTitle?.trim() ? { cardTitle: cardTitle.trim().slice(0, 500) } : {}) },
          files: fresh.slice(0, OVERLAP_NOTICE_LIMITS.files),
          total: fresh.length,
          ...(me.agent.baseRef ? { base: me.agent.baseRef.slice(0, 255) } : {}),
        };
        try {
          this.deps.send(me.agent.id, msg);
        } catch (err) {
          this.deps.log?.('overlap notice not sent', (err as Error).message);
          continue;
        }
        const byPeer = this.noticed.get(me.agent.id) ?? new Map<string, Set<string>>();
        byPeer.set(peer.agent.id, new Set([...(seen ?? []), ...shared.map(key)]));
        this.noticed.set(me.agent.id, byPeer);
        this.sent.set(me.agent.id, (this.sent.get(me.agent.id) ?? 0) + 1);
        this.deps.track?.({ files: countBucket(fresh.length) });
      }
    }
  }
}
