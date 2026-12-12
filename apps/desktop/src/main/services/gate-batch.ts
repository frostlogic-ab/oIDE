import { randomUUID } from 'node:crypto';
import { samePath } from '@oide/git';
import { gateBatchCap, gateBatchOf, type AgentSummary, type AutopilotStatus, type ChecksRunCheck, type GateBatchEnd, type Settings } from '@oide/protocol';
import { failingTestFiles, fastCheckIds, typicalMs } from './check-failures.js';
import type { ChecksKv, GateBatcher, GateBatchHooks, GateBatchMemberEnd, GateBatchMemberIn, ProjectChecksInfo, QueuedGateRun } from './checks.js';
import { BatchHunt, rankSuspects } from './gate-batch-hunt.js';
import { planGateBatch, RECENT_OUTCOMES, type GateBatchPlan, type GateCheckOutcome, type WaitingGateRun } from './gate-batch-plan.js';
import { gateSignals, WORKING } from './gate-batch-signals.js';
import type { LandingCheckOptions, LandingCheckResult, LandingCheckRow } from './landing-checks.js';
import { baseBranchOf } from './local-landing.js';

/**
 * Gate batches (ADR 0050, wiki verification.md › Gate batches): several submissions waiting for their gate checks are
 * checked together, once, on one stacked tree.
 *
 * - ChecksService asks `plan` when a gate run is next and a slot is free; the pure planner (`planGateBatch`) decides
 *   from the project's waiting gate runs, what the whole computer says is coming (`gateSignals`: its builders at work,
 *   its Autopilot cards on any board, the agent slots left for them), the setting's cap and the recent outcomes kept
 *   here (`gate-batch:history:<projectId>`, the last 20, runs alone included).
 * - `run` (in the slot ChecksService holds): members that fix a failing main or whose submission touches paths that
 *   always need a person (or that the package.json rule flags: `needsPerson`) are left out. The others are stacked
 *   onto what they land on, oldest submit first (`stack`: GitService.stackForBatch commits leftovers, pins the commit
 *   and merges it with no checkout); one that conflicts is left out. Fewer than two left: everyone runs alone.
 * - The checks run once on the last commit, in the project's batch worktree `<userData>/gate-batches/<projectId>`
 *   (a LandingChecksService with its own folder), every check, with the rules of every gate run.
 * - While they run, every member is looked at (`followMs`, and at once on a worktree change or a board change): one
 *   whose worktree changed, that works or stopped, or whose card closed stops the batch. It runs alone next; the
 *   others are batched again without it. A member's own run cancelled (a person, the agent working, a quit) cancels it.
 * - Passed: each member's run ends `done` with the batch's rows, its own fingerprint at pin time and `batch`. No
 *   answer: each member runs alone.
 * - Failed: the batch's failed checks run on the target first (`compareMain`, cached per commit). All of them fail there
 *   too: every member ends with main's failure (`main-fails`). A member cancelled or changed meanwhile stops the batch as
 *   it does during the checks (nobody waits for the run on main, whose answer is kept for the next batch).
 *   Else a `Hunt` finds the member that broke it (gate-batch-hunt.ts): its members go back to ChecksService's queue, `plan` gives out the next group to check (one
 *   slot each) and `waits` holds the others. A group is checked here on its own stacked tree (the same target, the checks
 *   that failed first, not those main fails); one that passes is done, one that gives no answer is tried again later by
 *   the gate (`unanswered`). One member alone is its own ordinary run (`noteRun` says how it ended). The planner's
 *   history counts the failed batch once and nothing its hunt checks: those groups were chosen because they hold the failure.
 *   Nothing reaches a builder from a run with more than one member on its tree.
 * - Members that pass on their own and fail only together: a comment on each one's card, and a mark for their work
 *   (`landsAlone`), so local landing does not check them in a batch. Hunts are in memory: after a restart the gates run
 *   their checks again and are batched again.
 * - Fast checks first (`fastFirst`): a gate run that may join a batch first runs only its fast checks (typical duration
 *   at most `FAST_CHECK_MS`, check-failures.ts), alone in its own worktree. One that fails there gets its answer from that
 *   run and never joins a batch; while they run, it counts as coming (the planner may hold a slot for it).
 * - Measured (`ended`: telemetry `gate_batch` and the `gate_batch` flow event): once per batch, when it is over: at once
 *   when it passes, fails where main fails too, falls back or is cancelled, else when its hunt is over. `runs` counts the
 *   check runs spent on it: its own, each group's and each member's own run during the hunt, and, when it falls back,
 *   one run alone per member.
 * Output is untrusted text: it goes to the members' output files only, never to logs or telemetry.
 */

const HISTORY_KEY = (projectId: string) => `gate-batch:history:${projectId}`;
/** Per project: agent id → the fingerprint of work that fails only together with other work (`landsAlone`). */
const APART_KEY = (projectId: string) => `gate-batch:apart:${projectId}`;
const TYPICAL_KEY = (projectId: string) => `checks:typical:${projectId}`;
/** How often members of a running batch are looked at. */
export const FOLLOW_MS = 10_000;

/** A gate batch that is over (`GateBatchDeps.ended`): ids and numbers only. */
export interface GateBatchEnded {
  projectId: string;
  /** Its first member (oldest submit): the flow event's agent. */
  agentId: string;
  outcome: GateBatchEnd;
  /** Members checked together (those it was planned with, when it never stacked two). */
  size: number;
  runs: number;
  /** From taking its slot to its last answer. */
  checkMs: number;
  /** The longest wait of its members in the queue before it started. */
  heldMs: number;
}

export interface GateBatchDeps {
  settings(): Settings;
  kv: ChecksKv;
  agent(id: string): AgentSummary | undefined;
  agents(): AgentSummary[];
  /** The project's checks list (ChecksService.forProject). */
  list(projectId: string): Promise<ProjectChecksInfo>;
  /** The batch's one check run (a LandingChecksService built on `gate-batches`). */
  check(projectId: string, sha: string, signal: AbortSignal, opts: LandingCheckOptions): Promise<LandingCheckResult>;
  /** Git can stack with no checkout (GitService.canBatch). */
  supported(projectId: string): Promise<boolean>;
  /** What the members land on: the landing target's commit, or the base branch's tip. Undefined: no batch. */
  target(projectId: string, base: string): Promise<string | undefined>;
  /** GitService.stackForBatch; `still` false throws. */
  stack(agentId: string, o: { onto: string; still: () => Promise<boolean> }): Promise<{ ok: true; pinned: string; sha: string } | { ok: false; conflicts: string[] }>;
  /**
   * The member's worktree fingerprint, as ChecksService computes it for its own runs (`worktreeFingerprint`, the tree
   * id): a passed member's `checksRun.fingerprint` is compared with it ("Changed since these checks ran").
   */
  fingerprint(agentId: string): Promise<string | undefined>;
  /** The submission touches paths that always need a person, or the package.json rule flags it (HumanPathsService.verdictFor). */
  needsPerson(agentId: string): Promise<boolean>;
  /** A fixer of a failing main (Fix main on its own). */
  fixesMain?(agentId: string): boolean;
  /** The card the agent works on sits in a closed column. */
  cardClosed?(agentId: string): Promise<boolean>;
  /** Every board with Autopilot on, as last evaluated (AutopilotService.current). Unset: no cards are coming. */
  autopilot?(): AutopilotStatus | undefined;
  /** Agents holding a running slot on this computer (Supervisor.runningCount), for the slots cards could start in. */
  agentsRunning(): number;
  /** Run `checkIds` on `sha`, the commit the batch was stacked onto (BaseChecksService.compare): the ids that fail there. */
  compareMain?(projectId: string, baseRef: string, sha: string, checkIds: string[]): Promise<string[] | undefined>;
  /** The files the member's work changes (GitService.changedFilesOf): whom a failing test file points at. */
  changedFiles?(agentId: string): Promise<string[]>;
  /** An oIDE comment on the member's board card. */
  comment?(agentId: string, text: string): void;
  /** A gate batch is over, its hunt for a culprit included: once per batch. */
  ended?(e: GateBatchEnded): void;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  now?: () => number;
  followMs?: number;
}

/** A member stacked into the running batch. */
interface Stacked {
  m: GateBatchMemberIn;
  fp: string | undefined;
  worktree: string | undefined;
}

/** A failed batch whose members are checked in smaller groups. */
interface Hunt {
  projectId: string;
  /** The checks list it runs, and the commit every group is stacked onto. */
  hash: string;
  target: string;
  search: BatchHunt;
  /** Checks (id → name) whose failure is looked for: they pass on the target, or nobody could tell. */
  checks: Map<string, string>;
  /** Checks the target fails too: not run again, and their rows from the failed batch. */
  mainFails: string[];
  mainRows: LandingCheckRow[];
  /** Each member's worktree as it was in the failed batch. */
  fps: Map<string, string | undefined>;
  /** Members whose own run failed something else than what is looked for (and main passes it): no "passes" on their card. */
  ownFailure: Set<string>;
  /** For `ended`: the failed batch's first member, size, start and wait; the check runs spent so far; what the hunt saw. */
  anchor: string;
  size: number;
  started: number;
  heldMs: number;
  runs: number;
  sawTogether: boolean;
  /** A member's work was judged (not only left). */
  judged: boolean;
}

/** A batch being checked: looked at again on a worktree or board change. */
interface Active {
  stacked: Stacked[];
  look(): void;
}

/** "a", "a and b", "a, b and c". */
function words(list: readonly string[]): string {
  return list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

export class GateBatchService implements GateBatcher {
  private readonly active = new Set<Active>();
  private readonly hunts = new Set<Hunt>();
  private readonly supportedBy = new Map<string, boolean>();

  constructor(private readonly d: GateBatchDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  // ------------------------------------------------------------------ plan

  /**
   * The fast checks this gate run takes alone first (wiki verification.md › Fast checks first), or undefined when it
   * runs as before: batching off or not supported, a fixer of a failing main, no fast check known, or every check fast
   * (the run alone would be the whole list).
   */
  fastFirst(projectId: string, agentId: string, checkIds: readonly string[]): string[] | undefined {
    try {
      if (gateBatchCap(gateBatchOf(this.d.settings(), projectId)) <= 1 || this.supportedBy.get(projectId) === false) return undefined;
      if (this.d.fixesMain?.(agentId)) return undefined;
      const fast = fastCheckIds(checkIds, this.d.kv.get<unknown>(TYPICAL_KEY(projectId)));
      return fast.length && fast.length < checkIds.length ? fast : undefined;
    } catch {
      return undefined;
    }
  }

  plan(projectId: string, waiting: readonly QueuedGateRun[], freeSlots: number, opts: { coming?: number } = {}): GateBatchPlan {
    const first = waiting[0];
    if (!first) return { idle: true };
    const cap = gateBatchCap(gateBatchOf(this.d.settings(), projectId));
    // Off: the run next in the queue goes, as before batches.
    if (cap <= 1 || this.supportedBy.get(projectId) === false) {
      for (const h of this.hunts) if (h.projectId === projectId) this.closeHunt(h, 'fell_back');
      return { alone: first.agentId };
    }
    // Members of failed batches go first (they waited longest), but for a fixer of a failing main.
    const step = waiting.some((w) => !this.huntOf(w.agentId) && this.d.fixesMain?.(w.agentId)) ? undefined : this.huntStep(projectId, waiting);
    if (step) return step;
    const free = waiting.filter((w) => !this.huntOf(w.agentId));
    if (!free.length) return { idle: true };
    const runs: WaitingGateRun[] = free.map((w) => {
      const a = this.d.agent(w.agentId);
      // No branch name to stack onto: never with others.
      const base = (a && baseBranchOf(a)) ?? `\0${w.agentId}`;
      return {
        agentId: w.agentId,
        listHash: w.hash,
        base,
        submittedAt: a?.review?.submittedAt ?? w.queuedAt,
        ...(this.d.fixesMain?.(w.agentId) ? { neverBatch: 'fixes-main' as const } : {}),
      };
    });
    const signals = gateSignals(projectId, {
      agents: this.d.agents(),
      autopilot: this.d.autopilot?.(),
      maxRunning: this.d.settings().agents.maxRunning,
      running: this.d.agentsRunning(),
    });
    return planGateBatch({
      waiting: runs,
      ...signals,
      // Submissions whose fast checks run alone now join soon too, like builders at work.
      buildersWorking: signals.buildersWorking + Math.max(0, opts.coming ?? 0),
      freeSlots,
      typicalRunMs: this.typicalRunMs(projectId),
      recent: this.history(projectId),
      cap,
      now: this.now(),
    });
  }

  private huntOf(agentId: string): Hunt | undefined {
    for (const h of this.hunts) if (h.search.has(agentId)) return h;
    return undefined;
  }

  /** The next group of a failed batch of this project whose members all wait in the queue. */
  private huntStep(projectId: string, waiting: readonly QueuedGateRun[]): GateBatchPlan | undefined {
    for (const h of [...this.hunts]) {
      if (h.projectId !== projectId) continue;
      const here = waiting.filter((w) => h.search.has(w.agentId));
      if (here.some((w) => w.hash !== h.hash)) {
        // The checks list changed meanwhile: what failed may not exist any more. Its members are batched anew.
        this.closeHunt(h, 'fell_back');
        continue;
      }
      if (!here.length) continue;
      if (h.search.everyoneAlone) return { alone: here[0]!.agentId };
      const step = h.search.next();
      if (!step.every((id) => here.some((w) => w.agentId === id))) continue;
      return step.length > 1 ? { take: step } : { alone: step[0]! };
    }
    return undefined;
  }

  waits(agentId: string, busy: boolean): boolean {
    const h = this.huntOf(agentId);
    if (!h || h.search.everyoneAlone) return false;
    const step = h.search.next();
    return !step.includes(agentId) || (busy && step.length > 1);
  }

  /** A member's own run ended: what it says about the failed batch it was in. */
  noteRun(agentId: string, end: { state: 'passed' | 'failed' | 'environment' | 'cancelled'; failed: string[]; fingerprint?: string }): void {
    const h = this.huntOf(agentId);
    if (!h) return;
    if (end.state !== 'cancelled') h.runs++;
    if (end.failed.some((id) => !h.checks.has(id) && !h.mainFails.includes(id))) h.ownFailure.add(agentId);
    // A check main fails too, or one the batch passed, is not what broke the batch (the gate handles it as ever).
    const broke = end.state === 'failed' && end.failed.some((id) => h.checks.has(id));
    // Edited while it waited: that it passes now says nothing about the work that was in the batch.
    const other = end.fingerprint !== undefined && end.fingerprint.slice(0, 100) !== h.fps.get(agentId);
    this.answered(h, [agentId], end.state === 'cancelled' ? 'left' : end.state === 'environment' ? 'unanswered' : broke ? 'failed' : other ? 'left' : 'passed');
  }

  private answered(h: Hunt, ids: readonly string[], answer: Parameters<BatchHunt['answer']>[1]): void {
    if (answer !== 'left' && ids.some((id) => h.search.has(id))) h.judged = true;
    h.search.answer(ids, answer);
    for (const group of h.search.together.splice(0)) {
      h.sawTogether = true;
      this.failOnlyTogether(h, group);
    }
    if (!h.search.done) return;
    this.d.log?.debug('gate batch: every member of a failed batch is judged', { project: h.projectId, culprits: h.search.culprits });
    this.closeHunt(h, h.search.culprits.length ? 'culprit_found' : h.sawTogether ? 'together_only' : h.judged ? 'fell_back' : 'cancelled');
  }

  /** The failed batch's hunt is over (or given up): the batch is measured, once. */
  private closeHunt(h: Hunt, outcome: GateBatchEnd): void {
    if (!this.hunts.delete(h)) return;
    this.emit({ projectId: h.projectId, agentId: h.anchor, outcome, size: h.size, runs: h.runs, checkMs: Math.max(0, this.now() - h.started), heldMs: h.heldMs });
  }

  private emit(e: GateBatchEnded): void {
    try {
      this.d.ended?.(e);
    } catch {}
  }

  /** What failed passes for each of these, but not together: said on their cards, and local landing checks them one at a time. */
  private failOnlyTogether(h: Hunt, group: readonly string[]): void {
    this.d.log?.debug('gate batch: these submissions fail only together', { project: h.projectId, agents: group });
    try {
      const kept = Object.entries(this.apart(h.projectId)).filter(([id]) => this.d.agent(id) && !this.d.agent(id)!.archived);
      const marks = group.flatMap((id) => (h.fps.get(id) ? [[id, h.fps.get(id)!] as const] : []));
      this.d.kv.set(APART_KEY(h.projectId), Object.fromEntries([...kept, ...marks]));
    } catch (err) {
      this.d.log?.debug('gate batch: mark not kept', err instanceof Error ? err.name : 'error');
    }
    const title = (id: string) => `“${(this.d.agent(id)?.title ?? id).replace(/\s+/g, ' ').slice(0, 120)}”`;
    const names = [...h.checks.values()];
    for (const id of group) {
      if (h.ownFailure.has(id)) continue;
      const others = group.filter((o) => o !== id).map(title);
      try {
        this.d.comment?.(id, `${words(names)} ${names.length === 1 ? 'passes' : 'pass'} for this work, but failed when it was checked together with ${words(others)}. oIDE lands it one at a time, not checked together with other work.`);
      } catch {}
    }
  }

  private apart(projectId: string): Record<string, string> {
    const v = this.d.kv.get<unknown>(APART_KEY(projectId));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
  }

  /** This verified work failed its checks only together with other work: local landing checks it one at a time. */
  landsAlone(a: Pick<AgentSummary, 'id' | 'projectId'>, fingerprint: string): boolean {
    try {
      return this.apart(a.projectId)[a.id] === fingerprint;
    } catch {
      return false;
    }
  }

  /** The project's typical full run: the sum of its checks' typical durations; undefined when one is unknown. */
  private typicalRunMs(projectId: string): number | undefined {
    try {
      const stored = this.d.kv.get<Record<string, number[]>>(TYPICAL_KEY(projectId));
      if (!stored || typeof stored !== 'object') return undefined;
      const all = Object.values(stored).map((s) => (Array.isArray(s) ? typicalMs(s) : undefined));
      if (!all.length || all.some((t) => t === undefined)) return undefined;
      return all.reduce<number>((n, t) => n + t!, 0);
    } catch {
      return undefined;
    }
  }

  // --------------------------------------------------------------- history

  /** The project's last gate check outcomes, newest last (batches and runs alone). */
  history(projectId: string): GateCheckOutcome[] {
    try {
      const h = this.d.kv.get<unknown>(HISTORY_KEY(projectId));
      if (!Array.isArray(h)) return [];
      return h.filter((o): o is GateCheckOutcome => !!o && typeof o === 'object' && typeof (o as GateCheckOutcome).size === 'number' && typeof (o as GateCheckOutcome).failed === 'boolean');
    } catch {
      return [];
    }
  }

  /**
   * An outcome for the planner's failure rate. Only random samples count: a failed batch counts once, and what its hunt
   * checks next (its parts that pass, each member's own run, the culprit's included) is not: those were chosen because
   * they hold the failure, so counting them would read one culprit as two or more failures.
   */
  noteOutcome(projectId: string, outcome: { size: number; failed: boolean; agentId?: string }): void {
    if (outcome.agentId !== undefined && this.huntOf(outcome.agentId)) return;
    try {
      const next = [...this.history(projectId), { size: Math.max(1, Math.floor(outcome.size)), failed: outcome.failed, at: this.now() }].slice(-RECENT_OUTCOMES);
      this.d.kv.set(HISTORY_KEY(projectId), next);
    } catch (err) {
      this.d.log?.debug('gate batch: outcome not kept', err instanceof Error ? err.name : 'error');
    }
  }

  // ------------------------------------------------------------------- run

  async run(projectId: string, members: readonly GateBatchMemberIn[], hooks: GateBatchHooks): Promise<Map<string, GateBatchMemberEnd>> {
    const started = this.now();
    const ends = new Map<string, GateBatchMemberEnd>();
    /** A group of a failed batch (`huntStep` gave it out), not a batch of its own. */
    const first = members[0] && this.huntOf(members[0].agentId);
    const hunt = first && members.every((m) => first.search.has(m.agentId)) ? first : undefined;
    const alone = (m: GateBatchMemberIn, why: Extract<GateBatchMemberEnd, { end: 'alone' }>['why']) => {
      ends.set(m.agentId, m.signal.aborted ? { end: 'cancelled' } : { end: 'alone', why });
      if (hunt) this.answered(hunt, [m.agentId], 'left');
    };
    const heldMs = Math.max(0, ...members.map((m) => m.waitedMs ?? 0));
    /** Measured once (a group of a failed batch never: its batch is, when the hunt is over); `deferred` to the hunt. */
    let measured = !!hunt;
    let checked = false;
    let together: readonly GateBatchMemberIn[] = members;
    const track = (outcome: GateBatchEnd) => {
      if (measured) return;
      measured = true;
      const size = together.length;
      // Falling back, each member runs alone next: a run each.
      const runs = (checked ? 1 : 0) + (outcome === 'fell_back' ? size : 0);
      this.emit({ projectId, agentId: together[0]?.agentId ?? '', outcome, size, runs, checkMs: Math.max(0, this.now() - started), heldMs });
    };
    /** Stops the batch: the quit, a member's own run cancelled, or a member that changed. */
    const stopper = new AbortController();
    const stop = AbortSignal.any([hooks.signal, stopper.signal, ...members.map((m) => m.signal)]);
    const ended = () => {
      for (const m of members) if (!ends.has(m.agentId)) ends.set(m.agentId, m.signal.aborted || hooks.signal.aborted ? { end: 'cancelled' } : { end: 'again' });
      return ends;
    };
    let unwatch: (() => void) | undefined;
    try {
      if (!(await this.supported(projectId))) {
        for (const m of members) alone(m, 'error');
        track('fell_back');
        return ends;
      }
      const list = await this.d.list(projectId);
      if (stop.aborted) return ended();
      const ok: GateBatchMemberIn[] = [];
      let base: string | undefined;
      const flags = await Promise.all(members.map((m) => this.d.needsPerson(m.agentId).catch(() => true)));
      for (const [i, m] of members.entries()) {
        const a = this.d.agent(m.agentId);
        const b = a && baseBranchOf(a);
        if (!a || !b || !list.accepted || !list.checks.length || list.hash !== m.hash) alone(m, 'error');
        else if (this.d.fixesMain?.(m.agentId)) alone(m, 'fixes-main');
        else if (flags[i]) alone(m, 'needs-person');
        else if (base !== undefined && b !== base) ends.set(m.agentId, { end: 'again' });
        else {
          base = b;
          ok.push(m);
        }
      }
      const target = ok.length >= 2 && base ? (hunt?.target ?? (await this.d.target(projectId, base).catch(() => undefined))) : undefined;
      if (stop.aborted) return ended();
      const stacked: Stacked[] = [];
      let sha = target;
      if (target) {
        for (const m of ok) {
          if (stop.aborted) return ended();
          try {
            const r = await this.d.stack(m.agentId, { onto: sha!, still: async () => !stop.aborted });
            if (!r.ok) {
              this.d.log?.debug('gate batch: left out, it conflicts', { project: projectId, agent: m.agentId, files: r.conflicts.length });
              alone(m, 'conflicts');
              continue;
            }
            // The member's own worktree as it was pinned: what its gate's answer is about.
            const fp = (await this.d.fingerprint(m.agentId).catch(() => undefined))?.slice(0, 100);
            if (hunt && hunt.fps.get(m.agentId) !== fp) {
              // No longer the work that was in the failed batch.
              alone(m, 'changed');
              continue;
            }
            stacked.push({ m, fp, worktree: this.d.agent(m.agentId)?.worktreePath });
            sha = r.sha;
          } catch (err) {
            if (stop.aborted) return ended();
            this.d.log?.debug('gate batch: could not stack', { project: projectId, agent: m.agentId, error: err instanceof Error ? err.message.slice(0, 200) : 'error' });
            alone(m, 'error');
          }
        }
      }
      if (stacked.length < 2 || !sha) {
        // Fewer than two together: everyone runs alone, as before batches.
        for (const m of members) if (!ends.has(m.agentId)) alone(m, 'error');
        track('fell_back');
        return ends;
      }
      together = stacked.map((s) => s.m);
      if (stop.aborted) return ended();

      const onto = target!;
      const changed = new Set<string>();
      let looking: Promise<void> | undefined;
      const look = () => {
        looking ??= this.follow(stacked)
          .then((ids) => {
            for (const id of ids) changed.add(id);
            if (changed.size) stopper.abort();
          })
          .finally(() => (looking = undefined));
      };
      // Who is in it and on which commit: shown while it runs, and kept when it fails.
      const group = { id: randomUUID(), members: stacked.map((s) => s.m.agentId.slice(0, 100)), sha };
      hooks.onGroup?.({ members: group.members });
      const act: Active = { stacked, look };
      this.active.add(act);
      const timer = setInterval(look, this.d.followMs ?? FOLLOW_MS);
      (timer as { unref?: () => void }).unref?.();
      this.d.log?.debug('gate batch: checking several submissions together', { project: projectId, size: stacked.length, agents: stacked.map((s) => s.m.agentId) });
      unwatch = () => {
        clearInterval(timer);
        this.active.delete(act);
      };
      /** The members once more: the answer is about the pinned work only. True when it no longer stands. */
      const moved = async () => {
        await looking;
        if (!stop.aborted) for (const id of await this.follow(stacked)) changed.add(id);
        return stop.aborted || changed.size > 0;
      };
      /** A member was cancelled or changed, or oIDE quits: the others are batched again without it. */
      const stopped = () => {
        for (const s of stacked) {
          if (s.m.signal.aborted || hooks.signal.aborted) ends.set(s.m.agentId, { end: 'cancelled' });
          else if (changed.has(s.m.agentId)) alone(s.m, 'changed');
          else ends.set(s.m.agentId, { end: 'again' });
        }
        this.d.log?.debug('gate batch: stopped', { project: projectId, size: stacked.length, changed: changed.size });
        track('cancelled');
        return ended();
      };
      checked = true;
      if (hunt) hunt.runs++;
      const result = await this.d.check(projectId, sha, stop, {
        all: true,
        ...(hunt ? { stopAtFailure: true, first: new Set(hunt.checks.keys()), skip: new Set(hunt.mainFails) } : {}),
        onRow: (i, row) => hooks.onRow(i, row),
      });
      if ((await moved()) || result.state === 'cancelled') return stopped();
      const ids = stacked.map((s) => s.m.agentId);
      const batch = { ...group, size: stacked.length };
      const shown = (ran: readonly LandingCheckRow[], mainFails: readonly string[]) => ({
        // A check that did not run stays `pending` here: ChecksService shows it as cancelled.
        checks: list.checks.slice(0, 20).map((c): ChecksRunCheck => ran.find((r) => r.row.id === c.id)?.row ?? { id: c.id, name: c.name, status: 'pending' }),
        outputs: ran.map((r) => ({ checkId: r.row.id, output: r.output, ...(r.first ? { first: r.first } : {}) })),
        batch: { ...batch, ...(mainFails.length ? { mainFails: { sha: onto, checks: mainFails.slice(0, 20) } } : {}) },
        list,
      });
      const endAll = (end: { end: 'passed' | 'main-fails' } | { end: 'unanswered'; environment: 'timeout' | 'load-errors' }, rows: ReturnType<typeof shown>) => {
        for (const s of stacked) ends.set(s.m.agentId, { ...end, ...rows, ...(s.fp ? { fingerprint: s.fp } : {}) });
      };
      const ran = result.rows ?? [];
      if (result.state === 'passed') {
        // What main fails was not run again: those members wait for main, like any work main's failure holds.
        if (hunt?.mainFails.length) endAll({ end: 'main-fails' }, shown([...ran, ...hunt.mainRows], hunt.mainFails));
        else endAll({ end: 'passed' }, shown(ran, []));
        // A part of a failed batch is not a sample of its own: the failed batch was counted (`noteOutcome`).
        if (!hunt) this.noteOutcome(projectId, { size: stacked.length, failed: false });
        track('passed');
        if (hunt) this.answered(hunt, ids, 'passed');
        return ended();
      }
      if (hunt) {
        if (result.state === 'failed') {
          // Split again: the members go back to the queue. Not an outcome either.
          for (const r of ran) if (r.answer === 'failing') hunt.checks.set(r.row.id, r.row.name);
          this.answered(hunt, ids, 'failed');
        } else {
          // The gate tries these again later, without a round.
          endAll({ end: 'unanswered', environment: result.why === 'timeout' ? 'timeout' : 'load-errors' }, shown(ran, []));
          this.answered(hunt, ids, 'unanswered');
        }
        return ended();
      }
      const failing = ran.filter((r) => r.answer === 'failing').map((r) => r.row.id);
      if (result.state !== 'failed' || !failing.length) {
        for (const s of stacked) alone(s.m, 'unknown');
        this.d.log?.debug('gate batch: no answer, each runs alone', { project: projectId, size: stacked.length, checks: result.checks });
        track('fell_back');
        return ended();
      }
      // Main first: what fails on the target too is nobody's here. It may take long, so a member that is cancelled or
      // changes meanwhile ends this at once: the others are batched again, and main's answer is kept by then.
      const onMain = new Set((await this.onMain(projectId, this.d.agent(ids[0]!)?.baseRef ?? base!, onto, failing, stop)) ?? []);
      if (await moved()) return stopped();
      const mainFails = failing.filter((id) => onMain.has(id));
      const hunted = ran.filter((r) => r.answer === 'failing' && !onMain.has(r.row.id));
      if (!hunted.length && !ran.some((r) => r.answer === 'unknown')) {
        endAll({ end: 'main-fails' }, shown(ran, mainFails));
        this.d.log?.debug('gate batch: main fails the same checks', { project: projectId, size: stacked.length, checks: mainFails.length });
        track('base_failing');
        return ended();
      }
      if (!hunted.length) {
        // Main's failure, and a check that gave no answer: each on its own finds out.
        for (const s of stacked) alone(s.m, 'unknown');
        track('fell_back');
        return ended();
      }
      const files = [...new Set(hunted.flatMap((r) => [...(r.row.rerunFiles ?? []), ...failingTestFiles(r.output.text)]))];
      const changes = await Promise.all(ids.map(async (agentId) => ({ agentId, changed: files.length ? ((await this.d.changedFiles?.(agentId).catch(() => [])) ?? []) : [] })));
      const { order, suspect } = rankSuspects(changes, files);
      this.hunts.add({
        projectId,
        hash: list.hash,
        target: onto,
        search: new BatchHunt(order, suspect),
        checks: new Map(hunted.map((r) => [r.row.id, r.row.name])),
        mainFails,
        mainRows: ran.filter((r) => onMain.has(r.row.id)),
        fps: new Map(stacked.map((s) => [s.m.agentId, s.fp])),
        ownFailure: new Set(),
        anchor: ids[0]!,
        size: stacked.length,
        started,
        heldMs,
        runs: 1,
        sawTogether: false,
        judged: false,
      });
      // Measured when its hunt is over.
      measured = true;
      // Said only now: a failure that is main's alone is nobody's to look for.
      hooks.onGroup?.({ members: [], finding: group });
      for (const s of stacked) ends.set(s.m.agentId, { end: 'again' });
      this.noteOutcome(projectId, { size: stacked.length, failed: true });
      this.d.log?.debug('gate batch: failed, looking for the member that broke it', { project: projectId, size: stacked.length, checks: hunted.map((r) => r.row.name), main: mainFails.length, suspect });
      return ended();
    } catch (err) {
      this.d.log?.warn('gate batch could not run', err instanceof Error ? err.message.slice(0, 200) : 'error');
      for (const m of members) if (!ends.has(m.agentId)) alone(m, 'error');
      return ends;
    } finally {
      unwatch?.();
      // Every other way out: stopped before its answer (a member, a person or a quit), or an error (everyone alone).
      track(stop.aborted || [...ends.values()].some((e) => e.end === 'again' || e.end === 'cancelled') ? 'cancelled' : 'fell_back');
    }
  }

  /** Which of `checkIds` fail on the target too; undefined when nobody can tell, or once `stop` aborts (the run there goes on). */
  private async onMain(projectId: string, baseRef: string, sha: string, checkIds: string[], stop: AbortSignal): Promise<string[] | undefined> {
    if (!this.d.compareMain || stop.aborted) return undefined;
    const stopped = new Promise<undefined>((r) => stop.addEventListener('abort', () => r(undefined), { once: true }));
    return Promise.race([this.d.compareMain(projectId, baseRef, sha, checkIds).catch(() => undefined), stopped]);
  }

  /** Members that can no longer be checked as they were pinned: changed, working, stopped, gone, or their card closed. */
  private async follow(stacked: readonly Stacked[]): Promise<string[]> {
    const out: string[] = [];
    await Promise.all(
      stacked.map(async (s) => {
        const id = s.m.agentId;
        const a = this.d.agent(id);
        if (!a || a.archived || WORKING.has(a.status) || a.status === 'stopped') return void out.push(id);
        const fp = (await this.d.fingerprint(id).catch(() => undefined))?.slice(0, 100);
        if (fp === undefined || fp !== s.fp) return void out.push(id);
        if (await (this.d.cardClosed?.(id) ?? Promise.resolve(false)).catch(() => false)) out.push(id);
      }),
    );
    return out;
  }

  private async supported(projectId: string): Promise<boolean> {
    const known = this.supportedBy.get(projectId);
    if (known !== undefined) return known;
    const ok = await this.d.supported(projectId).catch(() => false);
    this.supportedBy.set(projectId, ok);
    return ok;
  }

  // ------------------------------------------------------------ follow hooks

  /** Files changed in a worktree: a running batch with a member there looks at once. */
  noteWorktreeChanged(path: string): void {
    for (const a of this.active) if (a.stacked.some((s) => s.worktree && samePath(s.worktree, path))) a.look();
  }

  /** A board changed (a member's card may be closed now): running batches look at once. */
  noteCardsChanged(): void {
    for (const a of this.active) a.look();
  }
}
