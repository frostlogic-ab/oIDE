import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { BaseChecksService } from '../../apps/desktop/src/main/services/base-checks.js';
import { CheckedTrees } from '../../apps/desktop/src/main/services/checked-trees.js';
import { checksHash, ChecksService, type GateBatcher, type GateBatchMemberEnd } from '../../apps/desktop/src/main/services/checks.js';
import { GateBatchService } from '../../apps/desktop/src/main/services/gate-batch.js';
import { GitService } from '../../apps/desktop/src/main/services/git.js';
import { LandingChecksService, type LandingCheckResult } from '../../apps/desktop/src/main/services/landing-checks.js';
import { configure, run as git } from '../../apps/desktop/src/main/services/local-landing-testkit.js';
import { checksPlan, VerificationService } from '../../apps/desktop/src/main/services/verification.js';
import { worktreeFingerprint } from '../../packages/git/src/index.js';
import type { AgentStatus, AgentSummary, AgentVerification, ChecksRun, ProjectCheck, Settings, UserMessage } from '../../packages/protocol/src/index.js';
import { openStore } from '../../packages/store/src/index.js';

/**
 * The world of the gate batches soak (gate-batch-soak.test.ts; wiki testing.md › Gate batches soak): one project in real
 * temporary git repositories, the real GitService, ChecksService, GateBatchService, batch worktree, base runs and
 * verification gate, wired as core.ts does. Fakes: the supervisor (a map of summaries whose builders answer with timers)
 * and the check command.
 *
 * - **Plan** (`makePlan`): everything random comes from the seed, before anything runs: who submits when, whose work
 *   breaks a check, which pairs break one only together, what each culprit does when told, and what happens in the
 *   middle of which batch. Git and timers still decide the exact interleaving, so a replay runs the same story, not the
 *   same microseconds.
 * - **Ledger**: every run of the fake check notes its tree (which agents' work was on it) and why it ended as it did.
 *   Each output starts with the run's number, so a `check-failure` message is judged by the runs it quotes, not by
 *   what the services say about themselves.
 * - **Invariants**: the first one broken ends the scenario with the seed, its name, the last events and how to replay.
 */

const exec = promisify(execFile);

export type Invariant =
  /** A `check-failure` message quotes only runs with one member on the tree. */
  | 'one-member-per-send-back'
  /** It goes only to an agent whose own work fails that check, and only such an agent is `fixing`. */
  | 'only-culprits-fix'
  /** Verified work breaks no check on its own. */
  | 'verified-is-clean'
  | 'one-batch-at-a-time'
  /** A round counts only a failure of the code that was sent: never load, a timeout, no answer or main's failure. */
  | 'no-round-without-failure'
  /** Nobody stays `checking`; everyone ends verified, fixing, base-failing or handed over with a reason. */
  | 'everyone-settles'
  /** Every member of the batch a restart cut short is checked again. */
  | 'restart-requeues'
  | 'no-leftover-worktree'
  | 'batches-save-runs';

export class InvariantBroken extends Error {
  constructor(
    readonly seed: number,
    readonly invariant: Invariant,
    detail: string,
    log: readonly string[],
  ) {
    super(
      `gate batch soak, seed ${seed}: invariant "${invariant}" broken: ${detail}\n` +
        `Replay: GATE_BATCH_SEED=${seed} pnpm vitest run test/gates/gate-batch-soak.test.ts\nLast events:\n${log.slice(-60).join('\n')}`,
    );
    this.name = 'InvariantBroken';
  }
}

// ------------------------------------------------------------------ the plan

/** Numbers in [0, 1) from a string: the same string, the same numbers. */
export function randomOf(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type CheckId = 'lint' | 'test';
/** What a culprit does when its failures come back. */
type Answer = 'fixes' | 'fixes-second-time' | 'changes-nothing' | 'gives-up' | 'keeps-working';

interface PlannedAgent {
  id: string;
  /** First submit, ms after the start. */
  submitAt: number;
  /** Its own work fails this check. */
  breaks?: CheckId;
  answer: Answer;
  /** The failing output names its test file. */
  namesFile: boolean;
  /** It leaves its work uncommitted when it submits again (the batch commits it). */
  uncommitted: boolean;
}

/** Something that happens while the `atBatch`-th group is being checked. `pick`: which of its members (0..1). */
type Disturbance = { atBatch: number; pick: number } & (
  | { kind: 'message'; edits: boolean }
  | { kind: 'stop'; resumes: boolean }
  /** A person edits a file in the member's worktree: nothing is said to the agent. */
  | { kind: 'edit' }
  | { kind: 'main-moves'; breaks: boolean }
  | { kind: 'restart' }
);

export interface Plan {
  seed: number;
  agents: PlannedAgent[];
  /** Two agents whose work fails `test` only when both are on the tree. */
  pairs: Array<[string, string]>;
  /** Two agents that write the same file: they conflict once stacked. */
  conflict?: [string, string];
  disturbances: Disturbance[];
  /** The chance that a run ends because of the machine (load symptoms, sometimes the timeout). */
  load: number;
  /** oIDE knows the project: `lint` is fast (it runs alone first), and its last batches passed. Else it learns as it goes. */
  known: boolean;
}

export interface Shape {
  agents?: number;
  /** Share of agents whose own work fails. */
  culprits?: number;
  pairs?: number;
  conflict?: boolean;
  load?: number;
  known?: boolean;
  mainBreaks?: boolean;
  disturbances?: Disturbance['kind'][];
  answers?: Answer[];
}

export function makePlan(seed: number, shape: Shape = {}): Plan {
  const r = randomOf(`plan:${seed}`);
  const int = (from: number, to: number) => from + Math.floor(r() * (to - from + 1));
  const pickOut = <T>(list: T[]): T => list.splice(Math.floor(r() * list.length), 1)[0]!;
  const n = shape.agents ?? int(10, 20);
  const ids = Array.from({ length: n }, (_, i) => `a${String(i + 1).padStart(2, '0')}`);
  // Half the seeds have few culprits (a healthy line), half have many.
  const share = shape.culprits ?? (r() < 0.5 ? 0.08 : 0.15 + r() * 0.2);
  const free = [...ids];
  const culprits = new Set(Array.from({ length: Math.max(share > 0 ? 1 : 0, Math.round(n * share)) }, () => pickOut(free)));
  const pairs = Array.from({ length: shape.pairs ?? (share < 0.1 ? 0 : int(1, 2)) }, (): [string, string] => [pickOut(free), pickOut(free)]);
  const conflict: [string, string] | undefined = (shape.conflict ?? r() < 0.4) ? [pickOut(free), pickOut(free)] : undefined;
  const answers: Answer[] = shape.answers ?? ['fixes', 'fixes', 'fixes-second-time', 'changes-nothing', 'gives-up', 'keeps-working'];
  const spread = int(800, 2500);
  const agents = ids.map((id): PlannedAgent => {
    const breaks = culprits.has(id) ? { breaks: r() < 0.7 ? ('test' as const) : ('lint' as const) } : {};
    return { id, submitAt: Math.floor(r() * spread), ...breaks, answer: answers[Math.floor(r() * answers.length)]!, namesFile: r() < 0.5, uncommitted: r() < 0.5 };
  });
  const kinds = shape.disturbances ?? ['restart', 'main-moves', 'message', 'stop', ...(r() < 0.5 ? ['message' as const] : []), ...(r() < 0.5 ? ['stop' as const] : []), ...(r() < 0.6 ? ['edit' as const] : [])];
  // The restart comes early, so a batch is sure to be running; the others fall on any of the first groups.
  const disturbances = kinds.map((kind): Disturbance => {
    const at = { atBatch: kind === 'restart' ? int(1, 2) : int(1, 4), pick: r() };
    if (kind === 'message') return { ...at, kind, edits: r() < 0.7 };
    if (kind === 'stop') return { ...at, kind, resumes: r() < 0.5 };
    if (kind === 'main-moves') return { ...at, kind, breaks: shape.mainBreaks ?? r() < 0.3 };
    return { ...at, kind };
  });
  return { seed, agents, pairs, ...(conflict ? { conflict } : {}), disturbances, load: shape.load ?? (r() < 0.6 ? 0.08 : 0), known: shape.known ?? r() < 0.6 };
}

/** Agents whose work breaks something, alone or with another, as a share of all. */
export const culpritRate = (p: Plan): number => (p.agents.filter((a) => a.breaks).length + p.pairs.length * 2) / p.agents.length;

// ------------------------------------------------------------------ the world

/** Why one run of the fake check ended as it did. */
type RunEnd = 'passed' | 'stopped' | 'load' | 'timeout' | 'own' | 'pair' | 'main';

interface LedgerRun {
  n: number;
  where: 'batch' | 'main' | 'own';
  /** The agent whose worktree it ran in (`own`). */
  agent?: string;
  /** The agents whose work was on the tree. */
  members: string[];
  check: CheckId;
  end?: RunEnd;
  /** With `own`: the agents on the tree whose own work fails this check. */
  by: string[];
}

/** A guarantee broken on purpose: the soak must notice (gate-batch-soak.test.ts › the soak notices). */
export type Sabotage =
  /** A failed batch's output goes to every member. */
  | 'batch-output-to-all'
  /** A failure from load is sent to the builder as its own. */
  | 'load-counts'
  /** After a restart nobody picks up the gates that were checking. */
  | 'no-recovery'
  /** Worktrees a quit left are not swept. */
  | 'no-sweep';

export interface WorldOptions {
  sabotage?: Sabotage;
  /** Nothing happens for this long while someone is still being checked: stuck. */
  stuckMs?: number;
  /** Everything takes longer than this: it never settles. */
  maxMs?: number;
}

const CHECKS: ProjectCheck[] = [
  // Its timeout is one that a run can hit (`timeout`).
  { id: 'lint', name: 'pnpm lint', command: 'pnpm lint', timeoutSec: 1 },
  { id: 'test', name: 'pnpm test', command: 'pnpm test', timeoutSec: 120 },
];
/** The services' clock runs this much faster than the timers: a slot held "up to a minute" is held for half a second. */
const CLOCK = 120;
/** `lint` usually takes 5 s (fast, runs alone first), `test` 4 minutes. */
const TYPICAL = { lint: [5000, 5000, 5000], test: [240_000, 240_000, 240_000] };
const TYPICAL_KEY = 'checks:typical:p1';
const WORKING: ReadonlySet<AgentStatus> = new Set(['queued', 'starting', 'running', 'needs-permission']);
const quiet = { debug: () => {}, warn: () => {}, error: () => {} };

type Services = ReturnType<World['start']>;

export class World {
  readonly log: string[] = [];
  readonly runs: LedgerRun[] = [];
  readonly live = new Map<string, AgentSummary>();
  /** Submissions the gate took, and the runs of the whole list they cost (see `runsPerSubmission`). */
  submissions = 0;
  restartedMidBatch = 0;
  /** Submits made while the agent's cancelled run had not ended yet (the window ChecksService.run waits out). */
  submittedWhileEnding = 0;
  /** What happened in the middle of a batch, by kind. */
  readonly disturbed: string[] = [];
  readonly sent: Array<{ id: string; msg: UserMessage }> = [];

  private readonly root = mkdtempSync(join(tmpdir(), 'oide-gate-soak-'));
  private readonly main = join(this.root, 'main');
  private readonly userData = join(this.root, 'user-data');
  private readonly kv = new Map<string, unknown>();
  private readonly store = openStore(':memory:');
  private readonly began = Date.now();
  private readonly planned: ReadonlyMap<string, PlannedAgent>;
  private s!: Services;
  /** Bumped when oIDE quits: what the old services still say is not heard (their process is gone). */
  private generation = 0;
  private up: Promise<void> = Promise.resolve();
  private pending = 0;
  private lastEvent = Date.now();
  private broken: InvariantBroken | undefined;
  private fail!: (err: Error) => void;
  private readonly failed = new Promise<never>((_, reject) => (this.fail = reject));
  /** Per agent: its current turn; a timer of an earlier turn does nothing. */
  private readonly turns = new Map<string, number>();
  /** Per agent: the check-failure messages of its current gate (its round). */
  private readonly sends = new Map<string, number>();
  /** Per agent: the check-failure messages it ever got (its answer). */
  private readonly told = new Map<string, number>();
  /** The batch each agent is in, as ChecksService hands it to the batcher, and as seen on the trees being checked. */
  private readonly inBatch = new Set<string>();
  private readonly onTree = new Map<string, number>();
  /** Resolves once no batch is being stacked (its first check started, or it ended). */
  private stacking: Promise<void> = Promise.resolve();
  private stacked: () => void = () => {};
  private groups = 0;
  private lastGroup = '';
  private mainBroken = false;
  private readonly requeue = new Set<string>();
  /** Per agent: the messages a person sent it. */
  private readonly messaged = new Map<string, number>();
  /**
   * Submitted, and the gate has not published anything yet. A restart then loses the gate (filed as its own card: the
   * work stays "ready for review" unchecked), so the soak's restart waits for a moment when no submit is there.
   */
  private readonly starting = new Set<string>();
  /** Disturbances still to come (a copy: the plan stays as it was drawn). */
  private readonly waiting: Disturbance[];

  constructor(
    readonly plan: Plan,
    private readonly o: WorldOptions = {},
  ) {
    this.failed.catch(() => undefined);
    this.planned = new Map(plan.agents.map((a) => [a.id, a]));
    this.waiting = plan.disturbances.map((d) => ({ ...d }));
  }

  /** The services' clock (`CLOCK`). */
  private readonly now = (): number => this.began + (Date.now() - this.began) * CLOCK;

  private note(text: string): void {
    this.lastEvent = Date.now();
    this.log.push(`${String(Date.now() - this.began).padStart(6)} ms  ${text}`);
  }

  private violate(invariant: Invariant, detail: string): void {
    if (this.broken) return;
    this.broken = new InvariantBroken(this.plan.seed, invariant, detail, this.log);
    this.fail(this.broken);
  }

  // ---------------------------------------------------------------- repository

  private worktree(id: string): string {
    return join(this.root, `wt-${id}`);
  }

  /** A main with a commit, and one branch and worktree per agent with its work (one `fast-import`: git is slow to start). */
  private makeRepos(): void {
    mkdirSync(this.main);
    git(this.root, 'init', '-q', '-b', 'main', this.main);
    configure(this.main);
    writeFileSync(join(this.main, 'base.txt'), 'base\n');
    git(this.main, 'add', '-A');
    git(this.main, 'commit', '-q', '-m', 'base');
    const data = (s: string) => `data ${Buffer.byteLength(s)}\n${s}\n`;
    const file = (path: string, text: string) => `M 100644 inline ${path}\n${data(text)}`;
    const sides = new Map(this.plan.pairs.flatMap(([a, b], i) => [[a, `pairs/${i}.left`] as const, [b, `pairs/${i}.right`] as const]));
    let stream = '';
    for (const a of this.plan.agents) {
      stream += `commit refs/heads/oide/${a.id}\ncommitter t <t@t.invalid> 1700000000 +0000\n${data(`${a.id} work`)}from refs/heads/main^0\n`;
      stream += file(`src/${a.id}.ts`, `// ${a.id}\n`);
      if (a.breaks) stream += file(`culprits/${a.id}.${a.breaks}`, 'broken\n');
      if (sides.has(a.id)) stream += file(sides.get(a.id)!, 'half of it\n');
      if (this.plan.conflict?.includes(a.id)) stream += file('shared.txt', `${a.id} says so\n`);
      stream += '\n';
    }
    execFileSync('git', ['fast-import', '--quiet'], { cwd: this.main, input: stream, stdio: ['pipe', 'ignore', 'pipe'] });
    for (const { id } of this.plan.agents) git(this.main, 'worktree', 'add', '-q', this.worktree(id), `oide/${id}`);
  }

  /** The agent commits its worktree; oIDE may hold the index for a moment, as for a real agent. */
  private async commit(id: string): Promise<void> {
    const cwd = this.worktree(id);
    for (let i = 0; ; i++) {
      try {
        await exec('git', ['add', '-A'], { cwd });
        await exec('git', ['commit', '-q', '--allow-empty', '-m', `${id} goes on`], { cwd });
        return;
      } catch (err) {
        if (i >= 20) throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }

  // ---------------------------------------------------------------- the fake check

  private readonly fakeCheck = async (cwd: string, command: string, o?: { signal?: AbortSignal; onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void }) => {
    const dir = resolve(cwd);
    const under = (folder: string) => dir.startsWith(join(this.userData, folder) + sep);
    const where = under('gate-batches') ? 'batch' : under('base-checks') ? 'main' : 'own';
    const list = (folder: string) => (existsSync(join(cwd, folder)) ? readdirSync(join(cwd, folder)) : []);
    const members = list('src').map((f) => basename(f, '.ts')).sort();
    const check: CheckId = command === 'pnpm lint' ? 'lint' : 'test';
    const agent = where === 'own' ? basename(dir).slice('wt-'.length) : undefined;
    const run: LedgerRun = { n: this.runs.length + 1, where, ...(agent ? { agent } : {}), members, check, by: [] };
    const key = `${where}:${agent ?? ''}:${members.join('+')}:${check}`;
    const nth = this.runs.filter((x) => x.where === where && x.agent === agent && x.check === check && x.members.join('+') === members.join('+')).length;
    this.runs.push(run);
    this.note(`run #${run.n} ${check} ${where === 'own' ? agent : where} [${members.join(' ')}]`);
    const r = randomOf(`check:${this.plan.seed}:${key}:${nth}`);
    // A run alone is tried twice in a row (the flaky rerun): the machine stays slow for both.
    const slow = randomOf(`load:${this.plan.seed}:${key}:${where === 'own' ? Math.floor(nth / 2) : nth}`);
    const load = slow() < this.plan.load ? (check === 'lint' && slow() < 0.4 ? 'timeout' : 'load') : undefined;
    if (where === 'batch') this.batchTree(members, 1, run);
    try {
      const signal = o?.signal;
      if (where === 'batch') {
        this.stacked();
        this.groupChecked(members);
      }
      // A killed command takes a moment to end (a process tree on Windows): what was cancelled is still ending meanwhile.
      const exit = 50 + r() * 200;
      const stopped = new Promise<'stopped'>((done) => {
        const end = () => setTimeout(() => done('stopped'), exit);
        if (signal?.aborted) end();
        else signal?.addEventListener('abort', end, { once: true });
      });
      const took = new Promise<void>((done) => setTimeout(done, (where === 'batch' ? 60 : 10) + r() * 90))
        // A real suite takes far longer than git takes to stack a batch: what started beside one is not done before it.
        .then(() => (check === 'test' && where === 'own' ? this.stacking : undefined))
        .then(() => 'took' as const);
      const waited = await Promise.race([load === 'timeout' ? new Promise<never>(() => {}) : took, stopped]);
      if (waited === 'stopped') {
        run.end = load === 'timeout' ? 'timeout' : 'stopped';
        return { exitCode: 1, signal: null };
      }
      const say = (text: string) => o?.onOutput?.(`run #${run.n}\n${text}\n`, 'stdout');
      if (load) {
        run.end = 'load';
        say('Error: EPERM: operation not permitted, unlink');
        return { exitCode: 1, signal: null };
      }
      const broken = list('main-broken').includes(check);
      const halves = check === 'test' ? list('pairs') : [];
      run.by = list('culprits')
        .filter((f) => f.endsWith(`.${check}`))
        .map((f) => f.slice(0, -check.length - 1));
      const pair = this.plan.pairs.some((_, i) => halves.includes(`${i}.left`) && halves.includes(`${i}.right`));
      run.end = broken ? 'main' : run.by.length ? 'own' : pair ? 'pair' : 'passed';
      const files = run.by.filter((id) => this.planned.get(id)?.namesFile).map((id) => ` FAIL  src/${id}.test.ts > works\n`);
      say(run.end === 'passed' ? 'ok' : `${files.join('')}AssertionError: expected true to be false`);
      return { exitCode: run.end === 'passed' ? 0 : 1, signal: null };
    } finally {
      if (where === 'batch') this.batchTree(members, -1, run);
      this.note(`run #${run.n} ${run.end}`);
    }
  };

  /** Two batches checked at the same moment never hold the same agent. */
  private batchTree(members: readonly string[], by: 1 | -1, run: LedgerRun): void {
    for (const id of members) {
      const n = (this.onTree.get(id) ?? 0) + by;
      this.onTree.set(id, n);
      if (n > 1) this.violate('one-batch-at-a-time', `${id} is on two batch trees at once (run #${run.n})`);
    }
  }

  /** A group's first check starts: what the plan has for the middle of this one happens now. */
  private groupChecked(members: readonly string[]): void {
    const tree = `${this.generation}:${members.join('+')}`;
    if (tree === this.lastGroup) return;
    this.lastGroup = tree;
    this.groups++;
    const due = this.waiting.filter((x) => x.atBatch <= this.groups);
    const restart = due.find((d) => d.kind === 'restart');
    // A restart is about the whole batch: nothing else happens in that one.
    for (const d of restart ? [restart] : due) {
      // Not those already gone: two things never happen to one agent at the same moment.
      const here = members.filter((id) => !WORKING.has(this.live.get(id)!.status) && this.live.get(id)!.status !== 'stopped');
      const id = here[Math.floor(d.pick * here.length)];
      // A restart cuts short a batch of several; the others need a member. Otherwise it waits for the next group.
      if (d.kind === 'restart' ? here.length < 2 : d.kind !== 'main-moves' && !id) {
        d.atBatch = this.groups + 1;
        continue;
      }
      this.waiting.splice(this.waiting.indexOf(d), 1);
      if (d.kind !== 'restart') this.disturbed.push(d.kind);
      if (d.kind !== 'restart') this.note(`── ${d.kind}${d.kind === 'main-moves' ? '' : ` ${id}`} in the middle of a batch of ${members.length}`);
      if (d.kind === 'restart') this.restartWhenQuiet(tree, members, d);
      else if (d.kind === 'main-moves') this.after(0, () => this.moveMain(d.breaks));
      else if (d.kind === 'edit') this.edit(id!, 'a person was here');
      else if (d.kind === 'stop') this.stop(id!, d.resumes);
      else this.message(id!, d.edits);
    }
  }

  /**
   * The restart, once no submit waits for its gate to start (`starting`), while this group is still being checked with
   * two members or more in it. Past the group: the next one.
   */
  private restartWhenQuiet(tree: string, members: readonly string[], d: Disturbance): void {
    const still = () => tree === this.lastGroup && members.filter((id) => this.inBatch.has(id)).length >= 2;
    const look = (): Promise<void> | void => {
      if (!still()) {
        d.atBatch = this.groups + 1;
        this.waiting.push(d);
        return this.note('── restart: the batch ended before it could, so the next one');
      }
      if (this.starting.size) return this.after(20, look);
      this.disturbed.push('restart');
      this.note(`── restart in the middle of a batch of ${members.length}`);
      return this.restart(members);
    };
    this.after(0, look);
  }

  // ---------------------------------------------------------------- the fake supervisor

  /** Run `fn` in `ms`, once oIDE is up; the scenario does not settle before. */
  private after(ms: number, fn: () => unknown): void {
    this.pending++;
    setTimeout(() => {
      void this.up
        .then(() => (this.broken ? undefined : fn()))
        .catch((err: unknown) => this.fail(err instanceof Error ? err : new Error(String(err))))
        .finally(() => this.pending--);
    }, ms);
  }

  /** In the agent's turn that starts now: what it does after `ms`, unless another turn started or it was stopped. */
  private turn(id: string, ms: number, fn: () => unknown): void {
    const t = (this.turns.get(id) ?? 0) + 1;
    this.turns.set(id, t);
    this.after(ms, () => (this.turns.get(id) === t ? fn() : undefined));
  }

  private publish(id: string, patch: Partial<AgentSummary>): void {
    const next = { ...this.live.get(id)!, ...patch } as AgentSummary;
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as unknown as Record<string, unknown>)[k];
    this.live.set(id, next);
    // In the order the app does (agents.ts, onSummary).
    this.s.checks.noteSummary(next);
    this.s.verification.noteSummary(this.live.get(id)!);
  }

  private setStatus(id: string, status: AgentStatus): void {
    this.note(`${id} ${status}`);
    this.publish(id, { status });
  }

  /** The agent submits and its turn ends. */
  private submit(id: string): void {
    this.submissions++;
    if (this.s.checks.isRunning(id)) {
      // Its cancelled run has not ended yet (its batch still stops): the new gate run must wait for it.
      this.submittedWhileEnding++;
      this.note(`${id} submits while its cancelled run still ends`);
    }
    this.starting.add(id);
    this.note(`${id} submits`);
    this.s.verification.noteSubmitted(id);
    this.publish(id, { status: 'ready-for-review', review: { agentId: id, summary: 'done', checks: [], submittedAt: this.now() } } as Partial<AgentSummary>);
    this.s.verification.noteTurnEnded(id);
  }

  private edit(id: string, text: string): void {
    writeFileSync(join(this.worktree(id), 'src', `${id}.ts`), `// ${id}: ${text} ${this.log.length}\n`);
    this.s.gateBatches.noteWorktreeChanged(this.worktree(id));
    this.s.verification.noteWorkChanged(id);
  }

  /** The turn's work: an edit, committed or not, then a submit. */
  private async workAndSubmit(id: string, work?: () => void): Promise<void> {
    const t = this.turns.get(id);
    work?.();
    if (work && !this.planned.get(id)!.uncommitted) await this.commit(id);
    await this.up;
    if (this.turns.get(id) === t) this.submit(id);
  }

  /** A person writes to the agent: its run and its gate stop, it works again and submits later. */
  private message(id: string, edits: boolean): void {
    this.starting.delete(id);
    this.s.verification.noteUserAction(id);
    this.setStatus(id, 'running');
    // Most turns take a while. Some answers come at once, often before the batch the agent was in has stopped: its new run
    // then waits for the cancelled one (ChecksService.run), never ending `checks-missing`. Drawn apart from the plan, so a
    // seed's story stays as it was.
    const n = (this.messaged.get(id) ?? 0) + 1;
    this.messaged.set(id, n);
    const quick = randomOf(`quick:${this.plan.seed}:${id}:${n}`)() < 0.5;
    if (quick) {
      // Its edit stays uncommitted: the batch or its own run commits it.
      this.note(`${id} answers at once`);
      return this.turn(id, 0, () => {
        if (edits) this.edit(id, 'as asked');
        this.submit(id);
      });
    }
    this.turn(id, 1000 + this.planned.get(id)!.submitAt / 5, () => this.workAndSubmit(id, edits ? () => this.edit(id, 'as asked') : undefined));
  }

  private stop(id: string, resumes: boolean): void {
    this.turns.set(id, (this.turns.get(id) ?? 0) + 1);
    this.starting.delete(id);
    this.s.verification.noteUserAction(id);
    this.setStatus(id, 'stopped');
    if (resumes) this.after(400, () => this.message(id, true));
  }

  private async moveMain(breaks: boolean): Promise<void> {
    if (breaks) {
      mkdirSync(join(this.main, 'main-broken'));
      writeFileSync(join(this.main, 'main-broken', 'lint'), 'broken\n');
      this.mainBroken = true;
    }
    writeFileSync(join(this.main, 'moved.txt'), 'somebody landed\n');
    await exec('git', ['add', '-A'], { cwd: this.main });
    await exec('git', ['commit', '-q', '-m', 'main moves'], { cwd: this.main });
    this.note(`main moved${breaks ? ' and fails lint' : ''}`);
  }

  /** A message from the gate reaches the builder. */
  private receive(id: string, msg: UserMessage): void {
    this.sent.push({ id, msg });
    this.note(`${id} gets ${msg.kind}`);
    if (msg.kind !== 'check-failure') return;
    this.sends.set(id, (this.sends.get(id) ?? 0) + 1);
    this.judge(id, msg.failed);
    const p = this.planned.get(id)!;
    const times = (this.told.get(id) ?? 0) + 1;
    this.told.set(id, times);
    // As the app does: the message starts a turn a moment later.
    this.turn(id, 5, () => {
      this.setStatus(id, 'running');
      if (p.answer === 'keeps-working') return;
      this.turn(id, 100 + p.submitAt / 10, () => {
        if (p.answer === 'gives-up') return this.setStatus(id, 'done');
        if (p.answer === 'changes-nothing') return this.workAndSubmit(id);
        const fixed = p.answer === 'fixes' || times > 1;
        return this.workAndSubmit(id, () => (fixed ? this.fix(id) : this.edit(id, 'a wrong fix')));
      });
    });
  }

  private fix(id: string): void {
    rmSync(join(this.worktree(id), 'culprits', `${id}.${this.planned.get(id)!.breaks}`), { force: true });
  }

  private breaksAlone(id: string): boolean {
    const b = this.planned.get(id)!.breaks;
    return b !== undefined && existsSync(join(this.worktree(id), 'culprits', `${id}.${b}`));
  }

  // ---------------------------------------------------------------- invariants

  /**
   * A `check-failure`: every run it quotes is this agent's own, and at least one failed because of its work. Another check
   * of that same run may have failed from load: it is listed too, but the round is for the real failure.
   */
  private judge(id: string, failed: ReadonlyArray<{ name: string; output: string }>): void {
    let real = false;
    for (const f of failed) {
      const quoted = [...f.output.matchAll(/^run #(\d+)$/gm)].map((m) => this.runs[Number(m[1]) - 1]!);
      for (const r of quoted) {
        const what = `${id} was sent run #${r.n} (${r.check}, ${r.where}, on a tree with ${r.members.join(', ')}, ended ${r.end})`;
        if (r.members.length !== 1 || r.where !== 'own') this.violate('one-member-per-send-back', what);
        else if (r.agent !== id || (r.end === 'own' && !r.by.includes(id))) this.violate('only-culprits-fix', what);
        else if (r.end !== 'own' && r.end !== 'load') this.violate('no-round-without-failure', what);
        else if (r.end === 'own') real = true;
      }
    }
    if (!real) this.violate('no-round-without-failure', `${id} was sent ${failed.map((f) => f.name).join(', ')}, but none of them failed because of its work`);
  }

  private setVerification(id: string, v: AgentVerification | undefined): void {
    this.starting.delete(id);
    const before = this.live.get(id)!.verification;
    if (v?.state !== before?.state || v?.round !== before?.round) this.note(`${id} gate: ${v ? `${v.state}, round ${v.round}${v.reason ? `, ${v.reason.slice(0, 100)}` : ''}` : 'cleared'}`);
    if (!v?.round) this.sends.set(id, 0);
    this.publish(id, { verification: v });
    // The round is published just before its message goes out, in the same tick.
    queueMicrotask(() => {
      const round = this.live.get(id)!.verification?.round ?? 0;
      const sends = this.sends.get(id) ?? 0;
      if (round > sends) this.violate('no-round-without-failure', `${id} is at round ${round} after ${sends} send-backs`);
    });
    if (v?.state === 'verified' && this.breaksAlone(id)) this.violate('verified-is-clean', `${id} is Verified but its own work fails ${this.planned.get(id)!.breaks}`);
    // After its message (same tick), which says more about what went wrong.
    if (v?.state === 'fixing' && !this.breaksAlone(id)) queueMicrotask(() => this.violate('only-culprits-fix', `${id} has to fix its work, but nothing of it fails alone`));
    if (v?.state === 'base-failing' && !this.mainBroken) this.violate('everyone-settles', `${id} waits for main, but main fails nothing`);
  }

  private setChecksRun(id: string, run: ChecksRun | undefined): void {
    const before = this.live.get(id)!.checksRun;
    if (run?.state !== before?.state) this.note(`${id} checks: ${run?.state}${run?.environment ? ` (${run.environment})` : ''}`);
    if (run?.state === 'queued') this.requeue.delete(id);
    this.publish(id, { checksRun: run });
  }

  // ---------------------------------------------------------------- services

  /** What the gate is told: the agent as it is, but for a sabotaged soak. */
  private seenByGate(id: string): AgentSummary | undefined {
    const a = this.live.get(id);
    if (!a?.checksRun || !this.o.sabotage) return a;
    const { batch: _batch, environment: _environment, ...run } = a.checksRun;
    if (this.o.sabotage === 'batch-output-to-all') return { ...a, checksRun: run };
    return this.o.sabotage === 'load-counts' ? { ...a, checksRun: { ...run, ...(a.checksRun.batch ? { batch: a.checksRun.batch } : {}) } } : a;
  }

  private start() {
    const generation = ++this.generation;
    const on = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A): void => void (generation === this.generation && fn(...a));
    const project = { id: 'p1', name: 'P', path: this.main, trusted: true, createdAt: 1 };
    const kv = {
      get: <T>(k: string) => this.kv.get(k) as T | undefined,
      // The fake checks take milliseconds: what is known of their usual time is the plan's.
      set: on((k: string, v: unknown) => void (k !== TYPICAL_KEY && this.kv.set(k, v))),
      delete: (k: string) => this.kv.delete(k),
      keys: () => [...this.kv.keys()],
    };
    const settings = {
      agents: {
        maxRunning: 20,
        fetchIntervalMinutes: 10,
        cleanup: 'after-7-days',
        autoFixPrs: { conflicts: true, ci: true },
        verification: { checks: true, reviewer: false, maxRounds: 3, reviewerCli: 'other', rerunFailedChecks: true, gateBatch: {}, reviewWhileChecking: false },
        landing: { mode: {}, autoMerge: {}, localMerge: {}, keepCurrent: false, batch: {} },
      },
      permissions: { humanPaths: [] },
    } as unknown as Settings;
    const agents = () => [...this.live.values()];
    const agent = (id: string) => this.live.get(id);
    const fingerprint = async (id: string) => worktreeFingerprint(this.worktree(id));
    const gitService = new GitService({
      ctx: { log: quiet, emit: () => true } as never,
      store: { ui: { kv }, agents: { archivedWorktrees: () => [] }, oideWrites: this.store.oideWrites } as never,
      settings: { get: () => settings, onChange: () => () => {} } as never,
      worktrees: {} as never,
      projects: { get: () => project, require: () => project, list: () => [project] } as never,
      agents: { list: agents, get: agent, setDiff: () => {}, send: async () => {} } as never,
      archiveMerged: async () => {},
      removeWorktreeOf: async () => false,
      gh: { available: async () => false } as never,
    });
    const trees = new CheckedTrees({ kv, project: () => project, setup: async () => undefined });
    const common = {
      userDataDir: this.userData,
      project: () => project,
      checks: (projectId: string) => checks.forProject(projectId),
      setup: async () => undefined,
      installDependencies: async () => false,
      run: this.fakeCheck as never,
    };
    const batchChecks = new LandingChecksService({ ...common, folder: 'gate-batches', trees: { store: trees, source: 'gate-batch' } });
    const base = new BaseChecksService(common);
    /** Each batch's last answer, for `batch-output-to-all`. */
    let lastResult: LandingCheckResult | undefined;
    const gateBatches = new GateBatchService({
      settings: () => settings,
      kv,
      agent,
      agents,
      agentsRunning: () => agents().filter((a) => a.status === 'running').length,
      list: (projectId) => checks.forProject(projectId),
      check: async (projectId, sha, signal, opts) => (lastResult = await batchChecks.check(projectId, sha, signal, opts)),
      supported: (projectId) => gitService.canBatch(projectId),
      target: (projectId, ref) => gitService.landingHead(projectId, ref, false),
      stack: async (id, opts) => {
        const r = await gitService.stackForBatch(id, opts);
        on(() => this.note(`${id} stacked${r.ok ? '' : ': conflicts'}`))();
        return r;
      },
      fingerprint,
      needsPerson: async () => false,
      compareMain: async (projectId, baseRef, sha, checkIds) => {
        const r = await base.compare({ projectId, baseRef, sha, checkIds });
        return r && Object.keys(r.results).filter((k) => r.results[k] === 'failing');
      },
      changedFiles: (id) => gitService.changedFilesOf(id),
      comment: on((id: string) => this.note(`${id} card: fails only together`)),
      now: this.now,
      // The app's look every 10 s (FOLLOW_MS): members that work again or change are seen at once here too, as the
      // supervisor's summaries and the worktree watcher tell the batch.
    });
    const batcher: GateBatcher = {
      plan: (...a) => gateBatches.plan(...a),
      fastFirst: (...a) => gateBatches.fastFirst(...a),
      noteOutcome: (...a) => gateBatches.noteOutcome(...a),
      waits: (...a) => gateBatches.waits(...a),
      noteRun: (...a) => gateBatches.noteRun(...a),
      run: async (projectId, members, hooks) => {
        const ids = members.map((m) => m.agentId);
        this.note(`batch [${ids.join(' ')}]`);
        for (const id of ids) {
          if (this.inBatch.has(id)) this.violate('one-batch-at-a-time', `${id} joined a second batch [${ids.join(', ')}]`);
          this.inBatch.add(id);
        }
        this.stacking = new Promise((r) => (this.stacked = r));
        const stacked = this.stacked;
        try {
          lastResult = undefined;
          const ends = await gateBatches.run(projectId, members, hooks);
          if (generation === this.generation) this.note(`batch [${ids.join(' ')}] ends: ${ids.map((id) => ends.get(id)?.end ?? 'nothing').join(' ')}`);
          return this.o.sabotage === 'batch-output-to-all' ? this.toEveryMember(ids, ends, lastResult, await checks.forProject(projectId)) : ends;
        } finally {
          stacked();
          if (generation === this.generation) for (const id of ids) this.inBatch.delete(id);
        }
      },
    };
    const checks: ChecksService = new ChecksService({
      userDataDir: this.userData,
      kv,
      settings: { get: () => settings, forProject: async () => ({ checks: CHECKS, errors: [] }) },
      projects: { get: () => project },
      agents: { get: agent, setChecksRun: on((id, run) => this.setChecksRun(id, run)) },
      runCommand: this.fakeCheck as never,
      mainFile: async () => undefined,
      defaultInstall: async () => undefined,
      machine: { cpuLoad: () => 0.1, workingAgents: () => agents().filter((a) => WORKING.has(a.status)).length },
      machinePollMs: 50,
      batches: batcher,
      passedBefore: (e) => trees.find(e.projectId, e.tree, e.checks),
      now: this.now,
    });
    const verification: VerificationService = new VerificationService({
      settings: { get: () => settings },
      agents: {
        get: (id) => this.seenByGate(id),
        spec: () => undefined,
        list: agents,
        send: on((id, msg) => this.receive(id, msg)),
        setVerification: on((id, v) => this.setVerification(id, v)),
      },
      projects: { get: () => project },
      checks: {
        planned: async () => checksPlan(await checks.forProject('p1')),
        run: (id, trigger, opts) => checks.run(id, trigger, opts),
        idle: (id) => checks.idle(id),
        cancel: (id) => checks.cancel(id),
        output: (id, checkId) => checks.output(id, checkId),
        failingFiles: (id) => checks.failingFiles(id),
        endReason: (id) => checks.endReason(id),
        gateChecks: (id) => checks.gateChecks(id),
        ranList: (id) => {
          const list = checks.ranList(id);
          return list && checksPlan(list).list;
        },
        waits: (id) => checks.waits(id),
        settleFailure: (id, whose) => checks.settleFailure(id, whose),
      },
      reviewer: { whyNot: () => undefined, start: async () => ({}), cancel: async () => {}, onEnded: () => () => {} },
      sendFeedback: () => true,
      base: {
        compare: async (id, checkIds) => {
          const r = await base.compare({ projectId: 'p1', worktree: this.worktree(id), baseRef: 'main', checkIds });
          const ids = Object.keys(r?.results ?? {});
          return r && { sha: r.sha, failing: ids.filter((k) => r.results[k] === 'failing'), unknown: ids.filter((k) => r.results[k] === 'unknown') };
        },
      },
      fingerprint,
      notifyReady: () => {},
      reverifyDelayMs: 200,
      envRetryDelaysMs: [100, 200, 400],
      now: this.now,
    });
    const projects = [{ id: 'p1', path: this.main }];
    // As core.ts does at startup: not awaited (a check asked for meanwhile waits for it).
    const swept = this.o.sabotage === 'no-sweep' ? Promise.resolve(0) : batchChecks.sweep(projects).catch(() => 0);
    void base.sweep(projects).catch(() => undefined);
    return { git: gitService, checks, base, batchChecks, gateBatches, verification, swept };
  }

  /** The sabotage: each member of a failed batch gets the batch's rows as its own run's. */
  private toEveryMember(ids: string[], ends: Map<string, GateBatchMemberEnd>, result: LandingCheckResult | undefined, list: Awaited<ReturnType<ChecksService['forProject']>>): Map<string, GateBatchMemberEnd> {
    if (result?.state !== 'failed') return ends;
    const rows = result.rows ?? [];
    const end: GateBatchMemberEnd = {
      end: 'passed',
      checks: rows.map((r) => r.row),
      outputs: rows.map((r) => ({ checkId: r.row.id, output: r.output })),
      batch: { id: 'sabotage', size: ids.length, members: ids, sha: '0'.repeat(40) },
      list,
    };
    return new Map(ids.map((id) => [id, ends.get(id)?.end === 'again' ? end : ends.get(id)!]));
  }

  /** In the order core.ts quits. */
  private async quit(): Promise<void> {
    const { verification, checks, base, batchChecks, git: gitService } = this.s;
    verification.dispose();
    await checks.dispose();
    await base.dispose();
    await batchChecks.dispose();
    await gitService.dispose();
  }

  /** oIDE quits in the middle of a batch and starts again: its services are new, its database and folders are not. */
  private async restart(members: readonly string[]): Promise<void> {
    let ready!: () => void;
    this.up = new Promise((r) => (ready = r));
    try {
      // Those still in the batch: a member that was sent a message in the same moment is already working again.
      const cut = members.filter((id) => this.inBatch.has(id) && this.live.get(id)!.verification?.state === 'checking');
      this.note(`oIDE quits, cutting short [${cut.join(' ')}]`);
      await this.quit();
      if (cut.length > 1) this.restartedMidBatch++;
      for (const id of cut) this.requeue.add(id);
      this.inBatch.clear();
      this.lastGroup = '';
      this.s = this.start();
      this.note('oIDE starts again');
      for (const id of [...this.live.keys()]) this.publish(id, {});
      if (this.o.sabotage !== 'no-recovery') this.s.verification.recover();
    } finally {
      ready();
    }
  }

  // ---------------------------------------------------------------- the scenario

  /** Play the plan to its end. Rejects with `InvariantBroken` on the first invariant that does not hold. */
  async play(): Promise<void> {
    this.makeRepos();
    this.kv.set('checks:accepted:p1', checksHash(CHECKS));
    if (this.plan.known) {
      this.kv.set(TYPICAL_KEY, TYPICAL);
      this.kv.set('gate-batch:history:p1', Array.from({ length: 12 }, () => ({ size: 5, failed: false, at: this.began })));
    }
    for (const { id } of this.plan.agents) {
      this.live.set(id, { id, projectId: 'p1', title: `Agent ${id}`, status: 'running', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: `oide/${id}`, baseRef: 'main', worktreePath: this.worktree(id) } as AgentSummary);
    }
    this.s = this.start();
    this.note(`plan: ${JSON.stringify({ ...this.plan, agents: this.plan.agents.map((a) => `${a.id}@${a.submitAt}${a.breaks ? ` breaks ${a.breaks}, ${a.answer}` : ''}`) })}`);
    for (const a of this.plan.agents) this.turn(a.id, a.submitAt, () => this.submit(a.id));
    const over = new AbortController();
    try {
      await Promise.race([this.failed, this.settled(over.signal)]);
      await this.ended();
      if (this.broken) throw this.broken;
    } finally {
      over.abort();
      await this.close();
    }
  }

  /** Who is still being checked (no git: asked often). */
  private busy(): string[] {
    const out: string[] = [];
    for (const a of this.live.values()) {
      const v = a.verification;
      const fixing = v?.state === 'fixing' && this.planned.get(a.id)!.answer === 'keeps-working' && a.status === 'running';
      const ended = v?.finishedAt !== undefined || fixing || (a.status === 'stopped' && !v);
      if (!ended || this.s.checks.isRunning(a.id) || (this.s.verification.active(a.id) && !fixing)) out.push(`${a.id} (${a.status}, gate ${v?.state ?? 'none'}, checks ${a.checksRun?.state ?? 'none'})`);
    }
    return out;
  }

  /** Verified agents whose worktree is not what was verified: the gate looks at them again soon. */
  private async stale(): Promise<string[]> {
    const out: string[] = [];
    for (const a of this.live.values()) if (a.verification?.state === 'verified' && !(await this.s.verification.isVerified(a.id))) out.push(`${a.id} (Verified on other work than it has now)`);
    return out;
  }

  private async settled(over: AbortSignal): Promise<void> {
    const stuckMs = this.o.stuckMs ?? 30_000;
    const maxMs = this.o.maxMs ?? 240_000;
    while (!over.aborted) {
      await new Promise((r) => setTimeout(r, 100));
      await this.up;
      const busy = this.pending ? [] : this.busy();
      // Quiet for a moment: nothing left to do but re-verify changed work (`reverifyDelayMs`).
      if (!this.pending && !busy.length && Date.now() - this.lastEvent > 300) {
        const n = this.log.length;
        const stale = await this.stale();
        if (!stale.length && !this.pending && n === this.log.length && !this.busy().length) return;
        if (stale.length && Date.now() - this.lastEvent > stuckMs) return this.violate('everyone-settles', `nothing happens any more, but ${stale.join(', ')}`);
      }
      if (busy.length && Date.now() - this.lastEvent > stuckMs) return this.violate(this.requeue.size ? 'restart-requeues' : 'everyone-settles', `nothing happens any more, but these are not done: ${busy.join(', ')}`);
      if (Date.now() - this.began > maxMs) return this.violate('everyone-settles', `not settled after ${maxMs} ms: ${this.busy().join(', ')}`);
    }
  }

  /** Everything is quiet: how it ended. */
  private async ended(): Promise<void> {
    for (const a of this.live.values()) {
      const v = a.verification;
      const why = `${a.id} ended ${v ? `${v.state}${v.reason ? ` (${v.reason})` : ''}` : `with no gate (${a.status})`}`;
      const ok = !v ? a.status === 'stopped' : v.state === 'verified' || v.state === 'base-failing' || (v.state === 'fixing' && this.breaksAlone(a.id)) || (v.state === 'failed' && !!v.reason);
      if (!ok) this.violate('everyone-settles', why);
      // Handed over: a culprit that gave up, or the machine never gave an answer. Never anyone else.
      if (v?.state === 'failed' && !this.breaksAlone(a.id) && v.mainRetry?.cause !== 'environment') this.violate('only-culprits-fix', why);
    }
    if (this.requeue.size) this.violate('restart-requeues', `never queued again after the restart: ${[...this.requeue].join(', ')}`);
    const { cost } = this;
    // A batch the machine gave no answer for runs each member alone (ADR 0050): only a machine that answers saves for sure.
    // A line of a few agents (the sabotage tests) has too few submissions to batch: the card's scenarios have 10 or more.
    if (this.plan.agents.length >= 10 && culpritRate(this.plan) < 0.2 && this.plan.load === 0 && cost.perSubmission >= 1) this.violate('batches-save-runs', `${cost.runs} runs for ${this.submissions} submissions, with ${Math.round(culpritRate(this.plan) * 100)} % culprits`);
    await this.quit();
    // The next start: its sweep leaves nothing behind.
    this.s = this.start();
    await this.s.swept;
    const dir = join(this.userData, 'gate-batches');
    const left = existsSync(dir) ? readdirSync(dir) : [];
    const known = git(this.main, 'worktree', 'list').split('\n').filter((l) => l.includes('gate-batches'));
    if (left.length || known.length) this.violate('no-leftover-worktree', `left in gate-batches/: ${left.join(', ') || 'nothing'}; git still knows: ${known.join(', ') || 'none'}`);
  }

  /**
   * Runs of the project's slow check (`test`) that gates asked for, per submission: in a batch, in an agent's own
   * worktree and on main. A failed check's immediate rerun is part of the same run; one that was stopped answered nobody.
   */
  get cost(): { runs: number; perSubmission: number } {
    const runs = this.runs.filter((r, i) => r.check === 'test' && r.end !== 'stopped' && !this.isRerun(i)).length;
    return { runs, perSubmission: runs / Math.max(1, this.submissions) };
  }

  private isRerun(i: number): boolean {
    const r = this.runs[i]!;
    if (r.where !== 'own') return false;
    const before = this.runs.slice(0, i).filter((x) => x.agent === r.agent && x.check === r.check);
    const prev = before.at(-1);
    return prev !== undefined && prev.end !== 'passed' && prev.end !== 'stopped' && before.length % 2 === 1;
  }

  private async close(): Promise<void> {
    await this.up;
    await this.quit().catch(() => undefined);
    // Nothing of a stopped scenario goes on in the next one.
    this.broken ??= new InvariantBroken(this.plan.seed, 'everyone-settles', 'over', []);
    this.generation++;
    this.store.close();
    try {
      rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A folder Windows still holds is left to the OS temp cleanup.
    }
  }
}
