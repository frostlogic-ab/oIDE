import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readFileOnDefaultBranch, runShellCommand, samePath, worktreeFingerprint } from '@oide/git';
import { countBucket, gateBatchResult, worktreePoolOf, type AgentStatus, type AgentSummary, type ChecksRun, type ChecksRunCheck, type Project, type ProjectCheck, type ProjectSetupInfo, type Settings, type SetupTypical } from '@oide/protocol';
import { oideFilePath, parseOideFile, writeOideFile } from '@oide/store';
import { IpcError } from '../ipc/router.js';
import { addSample, classifyFailure, failingTestFiles, fastCheckIds, isFastCheck, typicalMs, type FailedCheck } from './check-failures.js';
import { filesToRerun, relatedFilesOf } from './check-report.js';
import { relatedScope, type RelatedSides } from './checks-related.js';
import type { CheckedTree } from './checked-trees.js';
import { typicalSetup } from './setup-times.js';
import { isDocFile, readsDocs, type DeltaSince, type RunPoint, type WholeListWhy } from './checks-carry.js';
import { CHECK_OUTPUT_MAX_BYTES, CPU_THRESHOLD, MACHINE_POLL_MS, MAX_MACHINE_WAIT_MS, removeReport, runCheckCommand, runCheckFiles, runRelatedFiles, tailBytes } from './check-run.js';
import { AGENT_SETUP_TIMEOUT_MS } from './agent-setup.js';
import { SETUP_ENV, defaultInstall, setupCommandOfKey, setupKeyOfWorktree, type DefaultInstall } from './default-setup.js';
import { forgetSetupRecord, noteSetupRecord, setupRecordOf } from './setup-record.js';
import type { GateBatchPlan } from './gate-batch-plan.js';

/**
 * Measured checks (ADR 0033, wiki verification.md): oIDE runs the project's own check commands
 * (`.oide/checks.json`) in an agent's worktree and shows the result in Review beside the agent's
 * report.
 *
 * - Commands come from the project's main checkout (never the agent's copy, which it can edit), and
 *   only for trusted projects. When the main checkout has no `.oide/checks.json` (main was merged on the
 *   host and not pulled, or the checkout is on another branch), the copy committed on the default branch
 *   is the list (`readFileOnDefaultBranch`): a branch made before the file landed on main still has
 *   main's checks run on it. The agent's own copy is never read; changing it needs a person (ADR 0035).
 * - They run unattended with the user's rights, so they run only while the list's hash equals the
 *   one a person accepted on this machine (kept in oIDE's local state, never in the repo).
 * - One run per agent, at most `maxConcurrent` in the app; the rest wait (`queued`). A landing batch's check takes
 *   one of the same slots (`takeSlot`, landing-checks.ts).
 * - Flaky checks: a run the verification gate starts (`rerunFailed`) runs the checks that failed or
 *   timed out once more, right away and in the same slot, when the worktree did not change during the
 *   run. One that passes then ends `flaky` (counts as passed); both outputs are kept. Manual runs never rerun.
 *   A check with `rerunFiles` whose first try wrote a usable report reruns only its failing test files,
 *   one at a time (`check-report.ts`); without one, the whole check runs again.
 * - Overloaded machine: a run on submit (the gate's) starts only while the machine has room: the CPU
 *   under `cpuThreshold`, and one run at a time (not `maxConcurrent`) while `busyAgents` or more agents
 *   work on a turn. Otherwise it waits (`waiting: 'machine'`), looked at again every few seconds, at most
 *   `maxMachineWaitMs` for the CPU (then only the slot limit holds it). A failed run that looks like the
 *   machine, not the code (`check-failures.ts`), is marked `environment`; the gate retries it later.
 * - A changed list reaches the runs still waiting: every read of a project's list (a save, an accept, Review,
 *   the look every few seconds while runs wait) is applied to its queued runs (`applyList`), so they show and
 *   run the new one. While that list is not accepted they wait (`waiting: 'accept'`) and start once it is. A
 *   run that started keeps its list. Working builders whose prompt lists other checks are told (`tellBuilders`).
 * - Who gets a free slot (`pump`): landing batches first, then a run that goes first (`goesFirst`: landing's re-check
 *   with the target merged in, a Fix main agent's run; in queue order, whole list, never batched; while one waits for the
 *   CPU no other gate run starts, a person's run still may), then a gate batch that is ready, then single runs. Projects
 *   take turns: one that had a slot while others waited lets them go first, so a busy project cannot starve another.
 *   A slot the planner holds for more submissions is only left unused: any other run that is ready takes it.
 * - Gate batches (ADR 0050, `batches`, gate-batch.ts): when a gate run is next and a slot is free, the batcher may take
 *   it with the project's other waiting gate runs and check them together on one stacked tree, in one slot. A batch
 *   that passes ends each member's run `done` with the batch's rows; one that gives no answer or leaves a member
 *   out sends those members back to the queue to run alone (`alone`), and one that was stopped (a member changed)
 *   sends the others back to be batched again. One that fails sends them back too: the batcher then plans smaller groups
 *   of them until one member's own run fails (`waits` holds the others, `noteRun` tells it how a run alone ended). The
 *   gate waits on the same `done` throughout; a run that ends `done` with `batch` and failed rows is main's failure
 *   (`batch.mainFails`) or no answer (`environment`), never the member's. A gate run is a
 *   `submit` run that says whether to rerun failed checks (the gate always does).
 *   What people see of it (Wall, Review, the board card) travels on the run: `waiting: 'batch'` while the slot is
 *   held, `together` while a group is checked, `failedBatch` from a batch's failure until the member's own answer
 *   (retries of that answer included). Whose failure it was is the gate's to say (`settleFailure`).
 * - Fast checks first (`fastFirst`, wiki verification.md): a gate run that may join a batch first runs only its fast
 *   checks (typical duration at most 60 s; one with none yet is slow), alone in its own worktree, in a slot and with the
 *   usual machine wait (`fastOnly` on its run). One that fails ends the run there, with flaky reruns and `environment`
 *   as ever: the gate's answer, and it never joins a batch. All passing: back to the front of the queue, its rows kept as
 *   `pre`, to join a batch (which runs the whole list again) or run the whole list alone.
 * - Never check the same tree twice (checked-trees.ts): a gate run whose worktree is a tree a gate batch or a landing
 *   batch already passed with this list and setup (`passedBefore`; main fixers never) does not run: it ends `done` with
 *   those rows, each output saying so. That is the landing queue's recheck of work with main merged in, when main is
 *   what the batch stacked it onto.
 * - Dependencies before checks (wiki verification.md): an agent's worktree installs its dependencies once, when it is
 *   made. A run first compares the key its setup last ran for (setup-record.ts) with the worktree's key now (the setup
 *   command and its lockfiles, `setupKeyOfWorktree`): a merge of main that changed the lockfile, or `node_modules` gone,
 *   runs the setup again first, in the same slot (`ChecksRun.setup`). A setup that fails ends the run `environment`
 *   (`setup`): no check ran, and the gate retries it later instead of sending it to the builder.
 * - Fix rounds (wiki verification.md › Fix rounds): a gate run after a check-failure send-back (`onlyFailed`) runs only
 *   the checks that did not pass in the agent's last gate run alone, when that run used this same list and nothing that
 *   prepares a check changed since (`carryOf`, checks-carry.ts: setup, checks.json and lockfiles; no merge commit; the
 *   same history). The others keep their pass as `carried` rows (their output files stay). It runs alone (`alone:
 *   'fix-round'`), never in a gate batch, and never as a kept whole-list answer. Without `carry` (tests) it never carries.
 *   A delta round (`delta`: a resubmit after a review send-back or a conflict round, `deltaOf`) whose last gate run passed
 *   with this list runs only what the files changed since affect (`deltaSince`): prose only, the checks that read prose
 *   (the others `carried` with `unaffected`); code, every check, a slow one with `relatedFiles` on those files only
 *   (`related`). A lockfile, `.oide/setup`, the list or a config file: the whole list. It runs alone too (`'delta-round'`).
 * - Local landing's recheck (wiki verification.md › Local landing, checks-related.ts): a gate run on Verified work whose
 *   only change since is main merged in cleanly (`related`, the files either side changed) runs each check with
 *   `relatedFiles` on those files only, the others whole (`carry.kind: 'merged-in'`, nothing carried). Alone too
 *   (`'related'`), never a whole-list answer. Too many files, a lockfile, the setup, the list or a config file: the whole list.
 * - A check's typical duration (the median of its last passing runs) is kept per project in local state.
 * - A run is cancelled when the agent starts working again, is stopped, archived or removed, and on
 *   quit. Output (the last 64 KB, ANSI codes stripped) is kept in files, read on demand; it is
 *   untrusted text and never goes to telemetry or logs.
 */

/** Statuses in which the agent is working on a turn: no run starts, a running one is cancelled. */
const WORKING: ReadonlySet<AgentStatus> = new Set(['starting', 'running', 'needs-permission']);
/** Statuses a submitted agent may be in when the run on submit starts. */
const NOT_AFTER: ReadonlySet<AgentStatus> = new Set(['stopped', 'error']);
const ACCEPTED_KEY = (projectId: string) => `checks:accepted:${projectId}`;
/** Per project: the last passing durations of each check (`check-failures.ts` › typicalMs). */
const TYPICAL_KEY = (projectId: string) => `checks:typical:${projectId}`;
/** This many agents working on a turn make the machine busy: one run at a time. */
export const BUSY_AGENTS = 2;

export interface ChecksKv {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): boolean;
}

export interface ChecksServiceOptions {
  /** `<userData>`: output goes to `<userData>/check-output/<agentId>/`. */
  userDataDir: string;
  /** oIDE's local state (the accepted hash per project). */
  kv: ChecksKv;
  settings: {
    get(): Settings;
    forProject(projectPath: string, opts: { trusted: boolean }): Promise<{ checks: ProjectCheck[]; errors: string[]; setup?: string; installDependencies?: boolean }>;
  };
  projects: { get(id: string): Project | undefined };
  agents: {
    get(id: string): AgentSummary | undefined;
    setChecksRun(id: string, run: ChecksRun | undefined): void;
  };
  track?: (props: {
    trigger: ChecksRun['trigger'];
    outcome: 'passed' | 'failed' | 'timed_out' | 'cancelled' | 'environment';
    waited_ms?: number;
    checks: ReturnType<typeof countBucket>;
    flaky: ReturnType<typeof countBucket>;
    file_reruns: ReturnType<typeof countBucket>;
    carried?: ReturnType<typeof countBucket>;
    fast_first?: 'ended' | 'passed';
    delta?: 'prose' | 'code';
    related_files?: ReturnType<typeof countBucket>;
    setup?: 'passed' | 'failed' | 'cancelled';
  }) => void;
  /** Queued runs wait because the project's list changed and is not accepted: once per project and list. */
  onAcceptNeeded?: (projectId: string, agentId: string) => void;
  /** Tell a launched builder what the gate runs now (empty: nothing), because its prompt says something else. */
  tellBuilder?: (agentId: string, checks: GateCheck[]) => void;
  /** A save or an accept: the waiting runs it reached and the builders told. */
  trackList?: (props: { how: 'saved' | 'accepted'; queued: ReturnType<typeof countBucket>; builders: ReturnType<typeof countBucket> }) => void;
  /** A finished run had `count` flaky checks (Usage › Flow counts them per week). */
  onFlaky?: (agentId: string, count: number) => void;
  /** A gate run ended with an answer (passed, failed or timed out; alone or in a batch): Usage › Flow's submit → checks done. */
  onGateChecksDone?: (agentId: string) => void;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** Tests: the command runner, the fingerprint and the default branch's committed file. */
  runCommand?: typeof runShellCommand;
  /** Tests: the lockfile install for a folder (default-setup.ts). */
  defaultInstall?: (dir: string) => Promise<DefaultInstall | undefined>;
  mainFile?: typeof readFileOnDefaultBranch;
  fingerprint?: (cwd: string) => Promise<string>;
  /**
   * Fix rounds (checks-carry.ts): the commit HEAD is on, and why the whole list must run rather than only the checks
   * that failed at `from`. Unset: a fix round always runs the whole list (as before).
   */
  carry?: {
    head(cwd: string): Promise<string | undefined>;
    wholeListWhy(cwd: string, from: RunPoint, nowTree: string): Promise<WholeListWhy | undefined>;
    /** Delta rounds: the files changed since the checks passed at `from`, or why the whole list runs. Unset: never a delta round. */
    deltaSince?(cwd: string, from: RunPoint, nowTree: string): Promise<DeltaSince>;
  };
  /** Gate batches (ADR 0050, gate-batch.ts). Unset: every gate run runs alone, as before. */
  batches?: GateBatcher;
  /**
   * Just before a queued gate run takes its first slot (VerificationService.beforeChecksStart): the gate looks once more
   * whether the branch conflicts with what it lands on, when that moved since its pass looked. A promise: the run holds the
   * slot until it settles, then starts in it, unless the gate cancelled it meanwhile. Undefined: it starts now.
   */
  beforeStart?: (agentId: string) => Promise<unknown> | undefined;
  /** A kept passed answer for this list on worktree tree `tree` (checked-trees.ts): the gate run need not run. */
  passedBefore?: (e: { agentId: string; projectId: string; tree: string; checks: readonly ProjectCheck[] }) => Promise<CheckedTree | undefined>;
  /** Runs at once in the app (default 2). */
  maxConcurrent?: number;
  /**
   * The machine's load, for the capacity check: CPU use (0..1; undefined while not known, e.g. on a fresh
   * window after a long quiet spell: the run waits a look) and the agents working on a turn now.
   * Unset (tests): the machine always has room.
   */
  machine?: { cpuLoad(): number | undefined; workingAgents(): number };
  cpuThreshold?: number;
  busyAgents?: number;
  machinePollMs?: number;
  maxMachineWaitMs?: number;
  /**
   * The agent's queued run goes first (asked on every look at the queue): the landing queue's re-check of its work with
   * the target merged in (LocalLandingService.rechecking), or a Fix main agent's run (MainFixService.isFixer). It still
   * waits for a slot and the CPU, but never behind other gate runs: while it waits for the CPU none of them starts (a
   * person's Run checks, which never waits for the CPU, still may).
   */
  goesFirst?: (agentId: string) => boolean;
  now?: () => number;
}

export interface ProjectChecksInfo {
  checks: ProjectCheck[];
  trusted: boolean;
  accepted: boolean;
  /** Some list of the project was accepted on this machine before (`acceptedHash`): only then has this one "changed". */
  acceptedBefore: boolean;
  hash: string;
  exists: boolean;
  errors: string[];
  /**
   * The list was read from this ref (the default branch's commit) because the main checkout has no
   * `.oide/checks.json`. Undefined: read from the main checkout (or nothing declared anywhere).
   */
  fromRef?: string;
  /**
   * The project declares checks: a non-empty list, or a file that could not be read (in the main checkout,
   * or on the default branch, git failing included). ADR 0036 › checks-missing: work in such a project is
   * never Verified without a check run.
   */
  declared: boolean;
  /** How a fresh worktree gets its dependencies (trusted projects only): the readiness panel warns on none. */
  setup?: ProjectSetupInfo;
  /** How long an agent's setup typically takes in this project (setup-times.ts; trusted projects with one recorded). */
  setupTypical?: SetupTypical;
  /** Each listed check's typical passing duration in ms, by id (`checks:typical:<projectId>`; only those known). */
  typicalMs?: Record<string, number>;
}

/**
 * Why the agent's last run ended without finishing, when the gate must not retry it: a person cancelled
 * it, or it was refused at start (the worktree is gone, the project declares no checks any more...).
 */
export type EndReason = { why: 'person' } | { why: 'refused'; message: string };

/** A queued gate run the batcher may check together with others (ADR 0050). */
export interface QueuedGateRun {
  agentId: string;
  /** The hash of the list it will run. */
  hash: string;
  /** When it joined the queue (ms). */
  queuedAt: number;
}

/** One member handed to a batch: its run is cancelled (a person, the agent working again, a quit) when `signal` aborts. */
export interface GateBatchMemberIn {
  agentId: string;
  hash: string;
  signal: AbortSignal;
  /** How long it waited in the queue before the batch started (`held_ms`). */
  waitedMs?: number;
}

/** What a member's run shows when the batch it was in answered for it. */
interface GateBatchRows {
  checks: ChecksRunCheck[];
  fingerprint?: string;
  batch: NonNullable<ChecksRun['batch']>;
  outputs: Array<{ checkId: string; output: { text: string; truncated: boolean }; first?: { text: string; truncated: boolean } }>;
  list: ProjectChecksInfo;
}

/** How a batch ended for one member. */
export type GateBatchMemberEnd =
  /** The batch passed: the member's run ends `done` with these rows, its output files and the list that ran. */
  | ({ end: 'passed' } & GateBatchRows)
  /** Every check that failed fails on what the work lands on too (`batch.mainFails`): the run ends `done` with those rows. */
  | ({ end: 'main-fails' } & GateBatchRows)
  /** A part of a failed batch gave no answer (load, a timeout, a failed setup): the gate tries again later. */
  | ({ end: 'unanswered'; environment: NonNullable<ChecksRun['environment']> } & GateBatchRows)
  /** It runs alone next (left out, the batch gave no answer, or its work changed during the run). */
  | { end: 'alone'; why: 'fixes-main' | 'needs-person' | 'conflicts' | 'unknown' | 'changed' | 'error' }
  /** The batch was stopped by another member, or it failed and the batcher plans what is checked next: back to the queue. */
  | { end: 'again' }
  /** Its own run was cancelled. */
  | { end: 'cancelled' };

/** The members checked together now (empty: none), and once a batch failed, that batch while its culprit is looked for. */
export interface GateBatchGroup {
  members: readonly string[];
  finding?: { id: string; members: readonly string[]; sha: string };
}

/** What a running batch tells ChecksService for the people watching. */
export interface GateBatchHooks {
  signal: AbortSignal;
  /** A check's row, for every member of the group being checked. */
  onRow(index: number, row: ChecksRunCheck): void;
  /** The group being checked changed: stacked (some left out), or its batch failed and a part of it is checked. */
  onGroup?(group: GateBatchGroup): void;
}

/** The gate batch service as ChecksService uses it (gate-batch.ts). */
export interface GateBatcher {
  /**
   * The plan for the project's next free slot, from its waiting gate runs (none of them run alone already). `coming`:
   * the project's gate runs whose fast checks run alone first, now or next: they may join soon.
   */
  plan(projectId: string, waiting: readonly QueuedGateRun[], freeSlots: number, opts?: { coming?: number }): GateBatchPlan;
  /**
   * Fast checks first (wiki verification.md): the ids of the checks (of `checkIds`, the run's list) this gate run takes
   * alone, in its own worktree, before it may join a batch. Undefined: none, it may join one at once (as before).
   */
  fastFirst?(projectId: string, agentId: string, checkIds: readonly string[]): string[] | undefined;
  /** Check these runs together, in the slot ChecksService holds for it. `onRow`: a check's row, for every member. */
  run(projectId: string, members: readonly GateBatchMemberIn[], hooks: GateBatchHooks): Promise<Map<string, GateBatchMemberEnd>>;
  /**
   * A gate run alone ended with an answer: the planner's recent outcomes (size 1). `agentId`: whose run it was (a member
   * of a failed batch's hunt is not counted: its batch was).
   */
  noteOutcome(projectId: string, outcome: { size: number; failed: boolean; agentId?: string }): void;
  /**
   * A waiting run that must not start yet: its batch failed, and other members are checked first. `busy`: a batch of
   * the project runs now.
   */
  waits?(agentId: string, busy: boolean): boolean;
  /**
   * A gate run ended, however it ended (before its `done` resolves). `failed`: ids of the failed checks; `fingerprint`:
   * the worktree it ran on, when known.
   */
  noteRun?(agentId: string, end: { state: 'passed' | 'failed' | 'environment' | 'cancelled'; failed: string[]; fingerprint?: string }): void;
}

/** The planner's last decision for a project (`gatePlan`), for the UI. */
export type GatePlanStatus =
  /** A free slot is held until `until` at most, for `more` submissions to join the `waiting` ones. */
  | { state: 'hold'; until: number; more: number; waiting: number; at: number }
  /** Several submissions are checked together. */
  | { state: 'batch'; size: number; at: number }
  /** A submission runs alone. */
  | { state: 'alone'; at: number };

/** Whether the CPU holds a run: `holds`, `ok` (checked: there is room), or undefined when the check does not apply to it. */
type CpuCheck = (e: Entry) => 'holds' | 'ok' | undefined;

/** What a project would start in the next free slot. */
interface Ready {
  projectId: string;
  /** Two or more: a gate batch. One: a run on its own. */
  entries: Entry[];
  /** The run takes only its fast checks now, before it may join a batch. */
  fast?: boolean;
  /** It passed the CPU check: the next gate run waits a look, to see the load this one adds. */
  gated: boolean;
}

/** What a run runs: the worktree, the project's checks, and the project (typical durations). */
type Plan = { cwd: string; checks: ProjectCheck[]; projectId: string; list: ProjectChecksInfo };

interface Entry {
  agentId: string;
  projectId: string;
  /** The hash of the list `run.checks` was built from. */
  hash: string;
  /** Since when it waits for a person to accept the list (not counted as waiting for the machine). */
  heldSince?: number;
  ctrl: AbortController;
  run: ChecksRun;
  /** Run the failed and timed-out checks once more before the run ends (gate runs only). */
  rerunFailed: boolean;
  /** Why it ended without finishing, when that was not the machine or the agent: see `endReason`. */
  ended?: EndReason;
  /** When it joined the queue (`waited_ms`, and the longest wait for the CPU). */
  queuedAt: number;
  waitedMs?: number;
  /** A gate run (ADR 0050: it may join a batch): a `submit` run that says whether to rerun failed checks. */
  gate: boolean;
  /** The worktree's fingerprint before its checks ran (known when failed checks may run again). */
  startedOn?: string;
  /** Why it runs alone now (ADR 0050): left out of a batch, or its batch did not pass. */
  alone?: string;
  /** Fast checks first: the checks it takes alone before it may join a batch; null none (decided once, `fastOf`). */
  fast?: { ids: string[] } | null;
  /** Its fast checks run alone now (`execute` runs only them). */
  fastRunning?: boolean;
  /** Its fast checks passed alone: it may join a batch. */
  fastPassed?: boolean;
  /** How long it waited before its fast checks started (`waited_ms` adds the wait after them). */
  waitedBefore?: number;
  /** It ended on a kept answer for its tree (`passedBefore`): nothing ran. */
  reused?: boolean;
  /** It runs in a gate batch now, not in its own worktree. */
  inBatch?: boolean;
  /** `beforeStart`: the gate looks at it while it holds the slot it is about to take (`vetting`); `vetted` once that start was looked at. */
  vetting?: boolean;
  vetted?: boolean;
  /**
   * A fix round (`onlyFailed`): the checks of list `hash` that keep their earlier pass, by id, as their rows show. Dropped
   * when the list changes before the run starts (the whole list runs then).
   */
  carry?: {
    hash: string;
    rows: Map<string, ChecksRunCheck>;
    /** A delta round (after a review send-back or a conflict round), or local landing's recheck: the checks that run on these changed files only. */
    related?: Map<string, string[]>;
    /** `merged-in`: local landing's recheck after main merged in cleanly (no row is carried). */
    kind?: 'delta' | 'merged-in';
  };
  done: Promise<void>;
  resolveDone: () => void;
}

/** One check the verification gate will run after a submit (what the agent's prompt lists); `fast`: typically at most 60 s here (`fastCheckIds`), so the builder runs it itself before it submits. */
export type GateCheck = Pick<ProjectCheck, 'id' | 'name' | 'command'> & { fast?: boolean };

/** The identity of a list a person accepts: every field that changes what runs, in order. */
export function checksHash(checks: readonly ProjectCheck[]): string {
  // `rerunFiles` only when set, so a list without it keeps the hash a person accepted before it existed.
  const canonical = JSON.stringify(checks.map((c) => [c.id, c.name, c.command, c.timeoutSec, ...(c.rerunFiles ? [c.rerunFiles.command, c.rerunFiles.report] : []), ...(c.relatedFiles ? ['related', c.relatedFiles.command] : [])]));
  return createHash('sha256').update(canonical).digest('hex');
}

const NO_CHECKS = 'This project declares no checks (.oide/checks.json).';

/** The rows of a run that has not started: what will run. */
function pendingChecks(checks: readonly ProjectCheck[]): ChecksRunCheck[] {
  return checks.map((c) => ({ id: c.id, name: c.name, status: 'pending' }));
}

/** The rows of a run that has not started: what will run, and a fix round's carried passes in their place. */
function rowsOf(checks: readonly ProjectCheck[], carry: Entry['carry']): ChecksRunCheck[] {
  return checks.map((c) => carry?.rows.get(c.id) ?? { id: c.id, name: c.name, status: 'pending' });
}

/** A builder whose launch still reads the list (`gateChecksAtLaunch`). */
const LAUNCHING = 'launching';

/** What a builder's prompt says about the gate's checks: a new timeout alone changes nothing in it, nor a check drifting across 60 s (`fast`). */
function promptKey(checks: readonly GateCheck[]): string {
  return JSON.stringify(checks.map((c) => [c.name, c.command]));
}

function safeSegment(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) || 'x';
}

export class ChecksService {
  private readonly entries = new Map<string, Entry>();
  private readonly queue: string[] = [];
  /** Landing batches waiting for a slot (`takeSlot`): served before the queue, a pass lands several agents at once. */
  private readonly slotWaiters: Array<(release: (() => void) | undefined) => void> = [];
  private running = 0;
  /** Projects with a gate batch running (one at a time per project: they share its batch worktree). */
  private readonly batching = new Set<string>();
  /** Gate batches running: aborted on quit. */
  private readonly batchCtrls = new Set<AbortController>();
  /** Per project: the planner's last decision (`gatePlan`). */
  private readonly gatePlans = new Map<string, GatePlanStatus>();
  /** Slots given to runs so far, and that count when the current round of turns began (`nextUp`). */
  private turn = 0;
  private round = 0;
  /** Per project: the turn it last had, and whether a gate batch took it. */
  private readonly turns = new Map<string, { at: number; batch: boolean }>();
  /** A free slot held for more gate runs to join a batch (ADR 0050): looked at again then. */
  private holdTimer: { at: number; timer: ReturnType<typeof setTimeout> } | undefined;
  /**
   * Agents that submitted for review: `submitted` until the turn's `result`, then `turn-ended` until
   * the summary shows it no longer working, when the run on submit starts.
   */
  private readonly pendingSubmit = new Map<string, 'submitted' | 'turn-ended'>();
  /** Agents whose `run` is being prepared (so two clicks cannot start two runs). */
  private readonly preparing = new Set<string>();
  /**
   * Agents whose `run` waits for their cancelled run to end (see `run`): the one call that will start the next run.
   * `gate`: the verification gate's; it takes the place of a person's (or a plain run on submit's) that waits.
   */
  private readonly waitingEnd = new Map<string, { gate: boolean }>();
  private readonly lastStatus = new Map<string, AgentStatus>();
  private disposed = false;
  /** Per agent: the failing test files of its last finished run (the gate's line alarm). */
  private readonly lastFailingFiles = new Map<string, string[]>();
  /** Per agent: why its last run ended without finishing (a person's cancel, a refusal at start). */
  private readonly lastEnd = new Map<string, EndReason>();
  private machineTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the last run held by the CPU check started: the next one waits a look, to see the load it added. */
  private lastGatedStart = -Infinity;
  /** Per project: reads of its list started, and the newest one applied to the queued runs (an older one that ends later is dropped). */
  private readonly listReads = new Map<string, { started: number; applied: number }>();
  /** Per project: saves of its list begun (`begun`), and the end of the one under way (written and accepted, or failed). Never rejects. */
  private readonly saves = new Map<string, { begun: number; end?: Promise<void> }>();
  /** Per project: the list (hash) a person was already asked to accept for its waiting runs. */
  private readonly askedFor = new Map<string, string>();
  /** Per launched builder: the checks its prompt (or the last note) says the gate runs (`promptKey`). */
  private readonly told = new Map<string, string>();
  /** Per agent: the list its last started run used. */
  private readonly lastList = new Map<string, ProjectChecksInfo>();
  /** Per agent: the commit HEAD was on when its last gate run alone started (fix rounds, `carry`). */
  private readonly lastHead = new Map<string, string>();
  private readonly maxConcurrent: number;
  private readonly runCommand: typeof runShellCommand;
  private readonly fingerprintOf: (cwd: string) => Promise<string>;

  constructor(private readonly o: ChecksServiceOptions) {
    this.maxConcurrent = Math.max(1, o.maxConcurrent ?? 2);
    this.runCommand = o.runCommand ?? runShellCommand;
    this.fingerprintOf = o.fingerprint ?? ((cwd) => worktreeFingerprint(cwd));
  }

  // ------------------------------------------------------------ project lists

  private project(projectId: string): Project {
    const p = this.o.projects.get(projectId);
    if (!p) throw new IpcError('Unknown project', 'not_found');
    return p;
  }

  /**
   * The list in the project's main checkout, or else the one committed on its default branch (empty when
   * untrusted), and whether it is accepted here. The project's waiting runs take it over (`applyList`).
   * Never what a save half done looks like (the new list written, not accepted yet): it waits for a save under
   * way, and reads again when one began during the read. So nobody is asked to accept the list they are saving.
   */
  async forProject(projectId: string): Promise<ProjectChecksInfo> {
    const reads = this.listReads.get(projectId) ?? { started: 0, applied: 0 };
    this.listReads.set(projectId, reads);
    for (;;) {
      for (let end = this.saves.get(projectId)?.end; end; end = this.saves.get(projectId)?.end) await end;
      const begun = this.saves.get(projectId)?.begun;
      const n = ++reads.started;
      const list = await this.readList(projectId);
      if (this.saves.get(projectId)?.begun !== begun) continue;
      if (n > reads.applied) {
        reads.applied = n;
        this.applyList(projectId, list);
      }
      return list;
    }
  }

  private async readList(projectId: string): Promise<ProjectChecksInfo> {
    const p = this.project(projectId);
    const eff = await this.o.settings.forProject(p.path, { trusted: p.trusted });
    const exists = existsSync(oideFilePath(p.path, 'checks'));
    let checks = p.trusted ? eff.checks : [];
    let errors = p.trusted ? eff.errors.filter((e) => e.startsWith('checks.json')) : [];
    let fromRef: string | undefined;
    if (p.trusted && !exists) {
      // Git that fails is not "no file": in a repository the list may well be declared there, so it counts
      // as declared and unreadable (the gate holds the work in checks-missing, never skips its checks).
      const main = await (this.o.mainFile ?? readFileOnDefaultBranch)(p.path, '.oide/checks.json').catch((err: unknown) =>
        existsSync(join(p.path, '.git')) ? ({ failed: err instanceof Error ? err.message : 'git failed' } as const) : undefined,
      );
      if (main && 'failed' in main) {
        checks = [];
        errors = [`checks.json could not be read from the default branch: ${main.failed}`.slice(0, 300)];
      } else if (main) {
        const parsed = parseOideFile('checks', main.text);
        checks = parsed.value.checks;
        errors = parsed.errors.map((e) => `${e} (on ${main.ref})`);
        fromRef = main.ref;
      }
    }
    const hash = checksHash(checks);
    const stored = this.acceptedHash(p.id);
    const setup = p.trusted ? await this.setupInfo(p.path, eff) : undefined;
    // How long an agent's setup typically takes here (setup-times.ts), and whether warm worktrees are on for the project.
    const typical = p.trusted ? typicalSetup(this.o.kv, p.id) : undefined;
    const setupTypical = typical ? { ...typical, warm: worktreePoolOf(this.o.settings.get(), p.id) > 0 } : undefined;
    // How long each check typically takes: Settings and the readiness panel flag a slow one without `rerunFiles`.
    const checkTimes = p.trusted ? this.typicalByCheck(p.id, checks) : undefined;
    return {
      checks,
      trusted: p.trusted,
      accepted: checks.length === 0 || stored === hash,
      acceptedBefore: stored !== undefined,
      hash,
      exists,
      errors,
      ...(fromRef ? { fromRef } : {}),
      declared: checks.length > 0 || errors.length > 0,
      ...(setup ? { setup } : {}),
      ...(setupTypical ? { setupTypical } : {}),
      ...(checkTimes ? { typicalMs: checkTimes } : {}),
    };
  }

  /** The typical passing duration of each of `checks` with enough samples (`check-failures.ts` › typicalMs); undefined when none. */
  private typicalByCheck(projectId: string, checks: readonly ProjectCheck[]): Record<string, number> | undefined {
    let stored: unknown;
    try {
      stored = this.o.kv.get<unknown>(TYPICAL_KEY(projectId));
    } catch {
      return undefined;
    }
    if (!stored || typeof stored !== 'object') return undefined;
    const out: Record<string, number> = {};
    for (const c of checks) {
      const samples = Object.hasOwn(stored, c.id) ? (stored as Record<string, unknown>)[c.id] : undefined;
      if (!Array.isArray(samples) || !samples.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)) continue;
      const t = typicalMs(samples as number[]);
      if (t !== undefined) out[c.id] = Math.round(t);
    }
    return Object.keys(out).length ? out : undefined;
  }

  /**
   * What prepares a fresh worktree, the way agent-setup.ts and base-checks.ts choose it: `.oide/setup`, else
   * (unless turned off) the lockfile install, read here from the main checkout, else none.
   */
  private async setupInfo(projectPath: string, eff: { setup?: string; installDependencies?: boolean }): Promise<ProjectSetupInfo> {
    if (eff.setup) return { kind: 'declared', command: eff.setup.slice(0, 4000) };
    if (eff.installDependencies === false) return { kind: 'none', reason: 'opted-out' };
    const install = await (this.o.defaultInstall ?? defaultInstall)(projectPath).catch(() => undefined);
    return install ? { kind: 'lockfile', lockfile: install.lockfile, command: install.command } : { kind: 'none', reason: 'no-lockfile' };
  }

  /** A person accepted the list they were shown (`hash`): refused when the file changed since. */
  async accept(projectId: string, hash: string): Promise<void> {
    const p = this.project(projectId);
    if (!p.trusted) throw new IpcError("Checks run only in trusted projects. Trust the project first.", 'forbidden');
    const cur = await this.forProject(projectId);
    if (cur.hash !== hash) throw new IpcError("The project's checks changed again. Look at them once more before you accept.", 'conflict');
    this.o.kv.set(ACCEPTED_KEY(p.id), hash);
    await this.listChanged(p.id, 'accepted');
  }

  /** Settings › Projects › Checks: write `.oide/checks.json` in the main checkout and accept it. */
  async save(projectId: string, checks: ProjectCheck[]): Promise<{ hash: string }> {
    const p = this.project(projectId);
    if (!p.trusted) throw new IpcError("Checks run only in trusted projects. Trust the project first.", 'forbidden');
    const hash = await this.writeAccepted(p, checks);
    await this.listChanged(p.id, 'saved');
    return { hash };
  }

  /** Write the list and accept it, as one step for `forProject`; one save of a project at a time. A failed write accepts nothing. */
  private async writeAccepted(p: Project, checks: ProjectCheck[]): Promise<string> {
    const saves = this.saves.get(p.id) ?? { begun: 0 };
    this.saves.set(p.id, saves);
    saves.begun++;
    const before = saves.end;
    const work = (async () => {
      await before;
      const saved = await writeOideFile(p.path, 'checks', { version: 1, checks });
      const hash = checksHash(saved.checks);
      this.o.kv.set(ACCEPTED_KEY(p.id), hash);
      return hash;
    })();
    const end = work.then(
      () => undefined,
      () => undefined,
    );
    saves.end = end;
    try {
      return await work;
    } finally {
      if (saves.end === end) delete saves.end;
    }
  }

  /** A person saved or accepted the list: the waiting runs and the builders get it now. Never throws. */
  private async listChanged(projectId: string, how: 'saved' | 'accepted'): Promise<void> {
    try {
      const queued = this.queuedOf(projectId).length;
      const list = await this.forProject(projectId);
      const builders = this.tellBuilders(projectId, list);
      this.o.trackList?.({ how, queued: countBucket(queued), builders: countBucket(builders) });
    } catch (err) {
      this.o.log?.warn('a changed checks list did not reach the waiting work', err instanceof Error ? err.name : 'error');
    }
  }

  private queuedOf(projectId: string): Entry[] {
    return this.queue.flatMap((id) => {
      const e = this.entries.get(id);
      return e?.projectId === projectId ? [e] : [];
    });
  }

  /**
   * The project's list as just read: its runs still in the queue show it and will run it. Not accepted: they
   * wait for that (no slot taken), and start once it is. A list that cannot be read (a file half edited) or an
   * untrusted project changes nothing here: `prepare` says so at start. Nothing declared any more: the run ends.
   */
  private applyList(projectId: string, list: ProjectChecksInfo): void {
    if (this.disposed || !list.trusted || (!list.checks.length && list.errors.length)) return;
    let released = false;
    for (const e of this.queuedOf(projectId)) {
      if (!list.checks.length) {
        this.queue.splice(this.queue.indexOf(e.agentId), 1);
        e.ended ??= { why: 'refused', message: NO_CHECKS };
        this.finish(e, true);
        continue;
      }
      const held = e.run.waiting === 'accept';
      if (e.hash === list.hash && held === !list.accepted) continue;
      e.hash = list.hash;
      // A fix round's carried passes are of the list it was planned with: another list runs whole (and may be batched).
      if (e.carry && e.carry.hash !== list.hash) {
        delete e.carry;
        if (e.alone === 'fix-round' || e.alone === 'delta-round' || e.alone === 'related') delete e.alone;
      }
      const { waiting, waitingUntil, firstAccept: _first, ...rest } = e.run;
      if (!list.accepted) e.heldSince ??= this.now();
      else if (e.heldSince !== undefined) {
        // The wait for a person is not a wait for the machine: `waitedMs` and the longest CPU wait skip it.
        e.queuedAt += Math.max(0, this.now() - e.heldSince);
        delete e.heldSince;
        released = true;
      }
      const still = list.accepted ? (held ? undefined : waiting) : ('accept' as const);
      e.run = { ...rest, ...(still ? { waiting: still } : {}), ...(still === 'accept' && !list.acceptedBefore ? { firstAccept: true as const } : {}), ...(still === 'batch' && waitingUntil !== undefined ? { waitingUntil } : {}), checks: rowsOf(list.checks, e.carry) };
      this.publish(e);
    }
    const first = list.accepted ? undefined : this.queuedOf(projectId)[0];
    if (list.accepted) this.askedFor.delete(projectId);
    else if (first && this.askedFor.get(projectId) !== list.hash) {
      this.askedFor.set(projectId, list.hash);
      try {
        this.o.onAcceptNeeded?.(projectId, first.agentId);
      } catch {}
    }
    if (released) this.pump();
  }

  /**
   * Launched builders of the project whose prompt lists other checks than the gate runs now get a short note:
   * a working one in its turn, an idle one with its next message. Returns how many.
   */
  private tellBuilders(projectId: string, list: ProjectChecksInfo): number {
    let n = 0;
    for (const [id, before] of [...this.told]) {
      const a = this.o.agents.get(id);
      if (!a || a.archived) {
        this.told.delete(id);
        continue;
      }
      if (a.projectId !== projectId) continue;
      const checks = this.gateChecksOf({ projectId, cwd: a.worktreePath, workIn: a.workIn }, list);
      const key = promptKey(checks);
      if (key === before || (before === LAUNCHING && !checks.length)) continue;
      try {
        this.o.tellBuilder?.(id, checks);
        this.told.set(id, key);
        n++;
      } catch (err) {
        this.o.log?.debug('builder not told of the changed checks', id, err instanceof Error ? err.name : 'error');
      }
    }
    return n;
  }

  /** The accepted hash for a project, if any (handlers use it to decide whether to confirm). */
  acceptedHash(projectId: string): string | undefined {
    return this.o.kv.get<string>(ACCEPTED_KEY(projectId));
  }

  // ------------------------------------------------------------------- runs

  /**
   * Why `agentId` cannot run checks now (throws an IpcError), or the worktree and the checks to run.
   * Same idea as GitService.refuseWhileWorking: never while the agent works on a turn. A list that is not
   * accepted is the caller's to judge (`plan.list.accepted`).
   */
  private async prepare(agentId: string): Promise<Plan> {
    const a = this.o.agents.get(agentId);
    if (!a) throw new IpcError('Unknown agent', 'not_found');
    if (a.workIn === 'artifact-folder' || a.workIn === 'project-folder' || !a.worktreePath) {
      throw new IpcError("oIDE runs checks only in an agent's own worktree, not in the project folder.", 'forbidden');
    }
    const p = this.project(a.projectId);
    if (samePath(p.path, a.worktreePath)) throw new IpcError("oIDE runs checks only in an agent's own worktree, not in the project folder.", 'forbidden');
    if (!p.trusted) throw new IpcError("Checks never run in an untrusted project. Trust the project to run them.", 'forbidden');
    if (!existsSync(a.worktreePath)) throw new IpcError("The agent's worktree no longer exists.", 'conflict');
    if (WORKING.has(a.status)) throw new IpcError(`${a.title} is working. Run the checks once it stops.`, 'conflict');
    const list = await this.forProject(p.id);
    if (!list.checks.length) throw new IpcError(NO_CHECKS, 'conflict');
    return { cwd: a.worktreePath, checks: list.checks, projectId: p.id, list };
  }

  /**
   * Queue a run of the project's checks on the agent's worktree. Refuses with an IpcError (see `prepare`).
   * `rerunFailed`: the verification gate's runs (when Settings › Agents allows it) run a failed check once more.
   * `onlyFailed`: a fix round after the gate sent check failures back in round `round` (wiki verification.md › Fix
   * rounds): run only the checks that did not pass in the agent's last gate run, when that is safe (`carryOf`).
   * `delta`: a resubmit after a review send-back or a conflict round in round `round`: run only what the change since the
   * checks last passed can affect, when that is safe (`deltaOf`).
   */
  async run(agentId: string, trigger: ChecksRun['trigger'], opts: { rerunFailed?: boolean; onlyFailed?: { round: number }; delta?: { round: number }; related?: RelatedSides } = {}): Promise<void> {
    const gate = trigger === 'submit' && opts.rerunFailed !== undefined;
    // A cancelled run that has not ended yet (the gate batch it was in stops first, which takes git work): the new run
    // waits for it instead of being refused, so a quick submit after a person's message is checked, not `checks-missing`.
    // One call waits; another is refused as before, except the gate's, which takes the place of a person's Run checks
    // (or a plain run on submit) that waits: the gate's verdict needs its own run, a manual one is only shown.
    const waiter = this.waitingEnd.get(agentId);
    if (waiter && (waiter.gate || !gate)) throw new IpcError('Checks are already running for this agent.', 'conflict');
    if (waiter || this.entries.get(agentId)?.ctrl.signal.aborted) {
      const me = { gate };
      this.waitingEnd.set(agentId, me);
      let mine: boolean;
      try {
        // Until no cancelled run is left (another one may be cancelled while this call waits).
        let ending: Entry | undefined;
        while ((ending = this.entries.get(agentId))?.ctrl.signal.aborted) await ending.done;
      } finally {
        mine = this.waitingEnd.get(agentId) === me;
        if (mine) this.waitingEnd.delete(agentId);
      }
      // The gate's call took this one's place meanwhile.
      if (!mine) throw new IpcError('Checks are already running for this agent.', 'conflict');
    }
    if (this.disposed) throw new IpcError('oIDE is quitting', 'unavailable');
    if (this.entries.has(agentId) || this.preparing.has(agentId)) throw new IpcError('Checks are already running for this agent.', 'conflict');
    // The run a fix round would carry passes from: the agent's last one, before this one replaces it.
    const prev = gate && (opts.onlyFailed || opts.delta) ? this.o.agents.get(agentId)?.checksRun : undefined;
    this.preparing.add(agentId);
    let plan: Plan;
    let carry: Entry['carry'];
    try {
      plan = await this.prepare(agentId);
      if (!plan.list.accepted) throw new IpcError(plan.list.acceptedBefore ? "This project's checks changed. Accept them before they run." : "Accept this project's checks before they run.", 'forbidden');
      if (opts.onlyFailed) carry = await this.carryOf(agentId, plan, prev, opts.onlyFailed.round);
      else if (opts.delta && gate) carry = await this.deltaOf(agentId, plan, prev, opts.delta.round);
      else if (opts.related && gate) carry = await this.mergedInOf(agentId, plan, opts.related);
    } finally {
      this.preparing.delete(agentId);
    }
    if (this.entries.has(agentId)) throw new IpcError('Checks are already running for this agent.', 'conflict');
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => (resolveDone = r));
    const failedBatch = gate ? this.unansweredBatch(agentId) : undefined;
    const entry: Entry = {
      agentId,
      projectId: plan.projectId,
      hash: plan.list.hash,
      ctrl: new AbortController(),
      run: { state: 'queued', trigger, startedAt: this.now(), checks: rowsOf(plan.checks, carry), ...(failedBatch ? { failedBatch } : {}) },
      rerunFailed: opts.rerunFailed === true,
      queuedAt: this.now(),
      gate,
      // A fix round or a delta round checks only some of the list: never stacked into a whole-list gate batch.
      ...(failedBatch ? { alone: 'failed' } : carry ? { alone: carry.kind === 'delta' ? 'delta-round' : carry.kind === 'merged-in' ? 'related' : 'fix-round' } : {}),
      ...(carry ? { carry } : {}),
      done,
      resolveDone,
    };
    this.entries.set(agentId, entry);
    this.lastEnd.delete(agentId);
    this.publish(entry);
    this.queue.push(agentId);
    this.pump();
  }

  /**
   * Fix rounds: the checks of `plan` that keep their pass from `prev`, the agent's last run, because only the failed ones
   * need to run again. Undefined (the whole list runs) when `prev` is not a finished gate run of this agent's own work
   * alone (a batch, a run that looked like the machine, a manual run), it ran another list, nothing or everything would
   * be carried, or what prepares a check changed since (checks-carry.ts). A row carried before keeps its round.
   */
  private async carryOf(agentId: string, plan: Plan, prev: ChecksRun | undefined, round: number): Promise<Entry['carry']> {
    const carry = this.o.carry;
    const why = (reason: string): undefined => {
      this.o.log?.debug('fix round: the whole list runs', agentId, reason);
      return undefined;
    };
    if (!carry) return undefined;
    if (!prev || prev.state !== 'done' || prev.trigger !== 'submit' || prev.batch || prev.environment || !prev.fingerprint) return why('no-run');
    if (this.lastList.get(agentId)?.hash !== plan.list.hash) return why('list');
    const head = this.lastHead.get(agentId);
    if (!head) return why('no-head');
    const before = new Map(prev.checks.map((c) => [c.id, c]));
    const at = prev.finishedAt ?? prev.startedAt;
    const rows = new Map<string, ChecksRunCheck>();
    for (const c of plan.checks) {
      const r = before.get(c.id);
      // Only a pass on the first try: a flaky check (failed, then passed) runs again.
      if (r?.status !== 'passed' || r.firstTry || r.rerunFiles || r.related) continue;
      rows.set(c.id, { id: c.id, name: c.name, status: 'passed', ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}), carried: r.carried ?? { round: Math.min(99, Math.max(1, round)), at } });
    }
    if (!rows.size || rows.size >= plan.checks.length) return why('nothing-to-carry');
    const now = await this.fingerprintSafe(agentId, plan.cwd);
    if (!now) return why('no-fingerprint');
    const changed = await carry.wholeListWhy(plan.cwd, { tree: prev.fingerprint, head }, now).catch((): WholeListWhy => 'unknown');
    if (changed) return why(changed);
    return { hash: plan.list.hash, rows };
  }

  /**
   * Local landing's recheck (checks-related.ts): Verified work whose only change since is main merged in cleanly. Each
   * check with `relatedFiles` runs on the files either side changed (`sides`) only; nothing is carried, the others run
   * whole. Undefined (the whole list runs) when no check declares it, or that is not safe.
   */
  private async mergedInOf(agentId: string, plan: Plan, sides: RelatedSides): Promise<Entry['carry']> {
    if (!plan.checks.some((c) => c.relatedFiles)) return undefined;
    const scope = relatedScope(sides);
    if ('whole' in scope) {
      this.o.log?.debug('main merged in: every check runs whole', agentId, scope.whole);
      return undefined;
    }
    const related = new Map<string, string[]>();
    for (const c of plan.checks) {
      if (!c.relatedFiles) continue;
      const files = await relatedFilesOf(plan.cwd, scope.files, c.relatedFiles.command).catch(() => undefined);
      if (files) related.set(c.id, files);
      else this.o.log?.debug('main merged in: a check runs in full (its changed files do not fit a line)', agentId);
    }
    if (!related.size) return undefined;
    return { hash: plan.list.hash, rows: new Map(), kind: 'merged-in', related };
  }

  /**
   * Delta rounds (wiki verification.md › Fix rounds): a resubmit after a review send-back or a conflict round, when every
   * check passed in `prev` (the agent's last gate run, alone or in a gate batch) with this same list. From the files
   * changed since (`carry.deltaSince`, checks-carry.ts):
   * - only prose (Markdown, `docs/`, `.oide/artifacts/`) or nothing: the checks that read prose (`readsDocs`) run in full,
   *   the others keep their pass (`carried.unaffected`, `on` the commit they passed on);
   * - else every check runs: one with `relatedFiles` whose typical duration is not fast runs on the changed files only
   *   (`related`), the others in full.
   * Undefined (the whole list runs) when `prev` is not such a run, no commit is known for it, or what prepares a check,
   * a config file or the history changed since; also when nothing would be carried or narrowed.
   */
  private async deltaOf(agentId: string, plan: Plan, prev: ChecksRun | undefined, round: number): Promise<Entry['carry']> {
    const carry = this.o.carry;
    const why = (reason: string): undefined => {
      this.o.log?.debug('delta round: the whole list runs', agentId, reason);
      return undefined;
    };
    if (!carry?.deltaSince) return undefined;
    if (!prev || prev.state !== 'done' || prev.trigger !== 'submit' || prev.environment || prev.fastOnly || !prev.fingerprint) return why('no-run');
    if (this.lastList.get(agentId)?.hash !== plan.list.hash) return why('list');
    const before = new Map(prev.checks.map((c) => [c.id, c]));
    if (prev.checks.length !== plan.checks.length || plan.checks.some((c) => !['passed', 'flaky'].includes(before.get(c.id)?.status ?? ''))) return why('not-passed');
    const head = this.lastHead.get(agentId);
    if (!head) return why('no-head');
    const now = await this.fingerprintSafe(agentId, plan.cwd);
    if (!now) return why('no-fingerprint');
    const delta = await carry.deltaSince(plan.cwd, { tree: prev.fingerprint, head }, now).catch((): DeltaSince => ({ whole: 'unknown' }));
    if ('whole' in delta) return why(delta.whole);
    const at = prev.finishedAt ?? prev.startedAt;
    const rows = new Map<string, ChecksRunCheck>();
    const related = new Map<string, string[]>();
    if (delta.files.every(isDocFile)) {
      for (const c of plan.checks) {
        const r = before.get(c.id)!;
        // A check that reads prose runs; so does one that passed only on a rerun (flaky), as in a fix round.
        if (readsDocs(c) || r.status !== 'passed' || r.firstTry) continue;
        const was = r.carried ? { ...r.carried, unaffected: true as const } : { round: Math.min(99, Math.max(1, round)), at, unaffected: true as const, on: head.slice(0, 7) };
        rows.set(c.id, { id: c.id, name: c.name, status: 'passed', ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}), carried: was });
      }
    } else {
      const code = delta.files.filter((f) => !isDocFile(f));
      let typical: Record<string, number[]> = {};
      try {
        typical = this.o.kv.get<Record<string, number[]>>(TYPICAL_KEY(plan.projectId)) ?? {};
      } catch {}
      for (const c of plan.checks) {
        if (!c.relatedFiles) continue;
        const samples = Array.isArray(typical[c.id]) ? typical[c.id] : undefined;
        // A cheap check runs in full: running it on some files saves nothing.
        if (isFastCheck(samples)) continue;
        const files = await relatedFilesOf(plan.cwd, code, c.relatedFiles.command).catch(() => undefined);
        if (files) related.set(c.id, files);
        else this.o.log?.debug('delta round: a check runs in full (its changed files do not fit a line)', agentId);
      }
    }
    if (!rows.size && !related.size) return why('nothing-to-narrow');
    return { hash: plan.list.hash, rows, kind: 'delta', ...(related.size ? { related } : {}) };
  }

  /**
   * Cancel the agent's run (queued or running). True when there was one. `person`: a person asked for
   * it (Review › Cancel); the gate then hands the work over instead of retrying it (`endReason`).
   */
  cancel(agentId: string, by?: 'person'): boolean {
    const e = this.entries.get(agentId);
    this.pendingSubmit.delete(agentId);
    if (!e) return false;
    if (by === 'person') e.ended ??= { why: 'person' };
    const qi = this.queue.indexOf(agentId);
    if (qi >= 0) {
      // Never started: finish it here.
      this.queue.splice(qi, 1);
      this.finish(e, true);
      return true;
    }
    e.ctrl.abort();
    return true;
  }

  /** Cancel and wait until its commands ended (before an archive or a removal deletes the worktree). */
  async cancelAndWait(agentId: string): Promise<void> {
    const e = this.entries.get(agentId);
    this.cancel(agentId);
    if (e) await e.done;
  }

  isRunning(agentId: string): boolean {
    return this.entries.has(agentId);
  }

  /**
   * The agent's run waits in the queue or runs in a gate batch (ADR 0050), so nothing of it runs in the agent's own
   * worktree now: the gate may start its reviewer meanwhile (`reviewWhileChecking`). Not while its fast checks run alone
   * there; once they passed, it waits again.
   */
  waits(agentId: string): boolean {
    const e = this.entries.get(agentId);
    return !!e && !e.fastRunning && (e.inBatch === true || this.queue.includes(agentId) || (e.fastPassed === true && e.run.state === 'queued'));
  }

  /** Resolves when the agent's current run (if any) has finished. Tests and dispose. */
  async idle(agentId?: string): Promise<void> {
    const list = agentId ? [this.entries.get(agentId)].filter((e): e is Entry => !!e) : [...this.entries.values()];
    await Promise.all(list.map((e) => e.done));
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** Runs that may go at once now: one while agents are busy, else `maxConcurrent`. */
  private limit(): number {
    const m = this.o.machine;
    if (!m) return this.maxConcurrent;
    let working = 0;
    try {
      working = m.workingAgents();
    } catch {}
    return working >= (this.o.busyAgents ?? BUSY_AGENTS) ? 1 : this.maxConcurrent;
  }

  /**
   * One of the slots checks run in, for a landing batch's check (landing-checks.ts): it counts toward the same limit,
   * one at a time while agents are busy. Resolves with what gives the slot back once there is room; undefined when
   * `signal` aborted first or oIDE quits.
   */
  takeSlot(signal: AbortSignal): Promise<(() => void) | undefined> {
    if (this.disposed || signal.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const take = (release: (() => void) | undefined) => {
        signal.removeEventListener('abort', onAbort);
        resolve(release);
      };
      const onAbort = () => {
        const i = this.slotWaiters.indexOf(take);
        if (i >= 0) this.slotWaiters.splice(i, 1);
        take(undefined);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.slotWaiters.push(take);
      this.pump();
    });
  }

  private giveSlot(take: (release: () => void) => void): void {
    this.running++;
    // A gate run right after it waits a look, to see the load it adds.
    this.lastGatedStart = this.now();
    let given = false;
    take(() => {
      if (given) return;
      given = true;
      this.running--;
      this.pump();
    });
  }

  /**
   * Start what the machine has room for: landing batches first, then what `nextUp` picks. Every run needs a free slot;
   * a run on submit (the gate's) also needs the CPU under the threshold, and two of those start at least one look
   * (`machinePollMs`) apart, so the second sees the load the first added. Runs held by the machine say
   * so and are looked at again soon. A run that waits for its list to be accepted takes no slot.
   */
  private pump(): void {
    if (this.disposed) return;
    const limit = this.limit();
    while (this.slotWaiters.length && this.running < limit) this.giveSlot(this.slotWaiters.shift()!);
    const cpu = this.cpuCheck();
    /** Projects whose gate runs leave the free slot unused for more members (ADR 0050), and until when. */
    let holds = new Map<string, number>();
    while (this.running < limit) {
      holds = new Map();
      // Landing's re-check and a main fixer's run: first in line. While one waits for the CPU no other gate run passes it;
      // a run that never waits for the CPU (a person's Run checks) may still take a free slot.
      const first = this.firstInLine(cpu);
      const held = first === 'held';
      const next =
        (held ? undefined : first) ??
        this.nextUp(this.waitingByProject().flatMap(([id, entries]) => this.readyOf(id, held ? entries.filter((e) => e.run.trigger !== 'submit') : entries, limit, cpu, holds) ?? []));
      if (!next) break;
      // The gate looks first: the slot is held for these runs while it does, and they start in it.
      if (this.lookThenStart(next)) continue;
      this.startReady(next);
    }
    // With every slot taken nothing is held: those runs wait for a slot like the others.
    if (this.running >= limit) holds.clear();
    for (const [id, p] of this.gatePlans) if (p.state === 'hold' && !holds.has(id)) this.gatePlans.delete(id);
    if (holds.size) this.holdUntil(Math.min(...holds.values()));
    for (const [id, entries] of this.waitingByProject()) {
      const until = holds.get(id);
      for (const e of entries) {
        if (until !== undefined && this.joins(e)) this.markWaiting(e, 'batch', until);
        // With every slot taken: held by the busy limit (the usual one would let it go), it waits for the machine.
        else this.markWaiting(e, (this.running >= limit ? this.running < this.maxConcurrent : cpu(e) === 'holds') ? 'machine' : undefined);
      }
    }
    if (this.queue.length || this.slotWaiters.length) this.lookAgainSoon();
  }

  /**
   * `beforeStart` for the gate runs of `r`, the runs about to take the free slot, that the gate has not looked at for this
   * start. True when it looks: the slot is held for them meanwhile (no other run takes it, and no other waiting run is looked
   * at for it), they are looked at one after another, and they start in it once that settles, unless the gate cancelled one
   * (main moved and it conflicts now): the slot is then given back. Only runs that take a slot are ever looked at.
   */
  private lookThenStart(r: Ready): boolean {
    const hook = this.o.beforeStart;
    if (!hook) return false;
    const todo = r.entries.filter((e) => e.gate && !e.vetted);
    if (!todo.length) return false;
    for (const e of todo) {
      e.vetted = true;
      e.vetting = true;
    }
    this.running++;
    const live = (e: Entry) => this.entries.get(e.agentId) === e && !e.ctrl.signal.aborted && this.queue.includes(e.agentId);
    const looks = async () => {
      for (const e of todo) {
        if (!live(e)) continue;
        try {
          await hook(e.agentId);
        } catch (err) {
          this.o.log?.debug('looking at a gate run before it starts failed', err instanceof Error ? err.name : 'error');
        }
      }
    };
    void looks().finally(() => {
      for (const e of todo) e.vetting = false;
      this.running--;
      if (this.disposed) return;
      if (r.entries.every(live) && (r.entries.length < 2 || !this.batching.has(r.projectId))) this.startReady(r);
      // Not started (one was cancelled, or its batch cannot go now): the rest are looked at again when their turn comes.
      else for (const e of todo) e.vetted = false;
      this.pump();
    });
    return true;
  }

  /**
   * The oldest queued run that goes first (`goesFirst`), as a run on its own with its whole list; `held` when it waits
   * for the CPU (no other gate run may start before it then); undefined when none waits. Not one the gate looks at before
   * it starts (`vetting`: it holds its slot already), nor one its failed batch holds while others are checked.
   */
  private firstInLine(cpu: CpuCheck): Ready | 'held' | undefined {
    const ask = this.o.goesFirst;
    if (!ask) return undefined;
    for (const id of this.queue) {
      const e = this.entries.get(id);
      if (!e || e.run.waiting === 'accept' || e.vetting || this.waitsForBatch(e)) continue;
      let first = false;
      try {
        first = ask(id);
      } catch {}
      if (!first) continue;
      const c = cpu(e);
      return c === 'holds' ? 'held' : { projectId: e.projectId, entries: [e], gated: c === 'ok' };
    }
    return undefined;
  }

  /** The waiting gate run may be checked with others of its project now. */
  private joins(e: Entry): boolean {
    return !!this.o.batches && e.gate && e.alone === undefined && !this.batching.has(e.projectId) && !this.fastDue(e);
  }

  /** The queued runs that may start (not those waiting for an accept), by project, both in queue order. */
  private waitingByProject(): Array<[string, Entry[]]> {
    const out = new Map<string, Entry[]>();
    for (const id of this.queue) {
      const e = this.entries.get(id);
      if (e && e.run.waiting !== 'accept') out.set(e.projectId, [...(out.get(e.projectId) ?? []), e]);
    }
    return [...out];
  }

  /** The CPU check for one look at the queue: the load is read once, and only when a run needs it. */
  private cpuCheck(): CpuCheck {
    let cpu: number | undefined;
    let read = false;
    return (e) => {
      const m = this.o.machine;
      if (!m || e.run.trigger !== 'submit' || this.now() - e.queuedAt >= (this.o.maxMachineWaitMs ?? MAX_MACHINE_WAIT_MS)) return undefined;
      if (!read) {
        read = true;
        try {
          cpu = m.cpuLoad();
        } catch {
          cpu = 0;
        }
      }
      // Not known yet (a fresh window): wait one look rather than start on a stale reading.
      const holds = this.now() - this.lastGatedStart < (this.o.machinePollMs ?? MACHINE_POLL_MS) || cpu === undefined || cpu >= (this.o.cpuThreshold ?? CPU_THRESHOLD);
      return holds ? 'holds' : 'ok';
    };
  }

  /**
   * What the project would start in a free slot: the gate batch its planner takes, else its first run in queue order.
   * Undefined when the CPU holds everything, or the planner holds the slot for more members (noted in `holds`). A batch
   * goes before the project's runs that go alone (a manual run, a member of a batch that failed), but not twice in a row.
   * Fast checks first: the project's waiting gate runs take theirs before a batch is planned (seconds each), also while a
   * slot is held, so the batch is planned from every run that may join it.
   */
  private readyOf(projectId: string, waiting: readonly Entry[], limit: number, cpu: CpuCheck, holds: Map<string, number>): Ready | undefined {
    // Not the members of a failed batch that wait while others of it are checked, nor runs the gate looks at first.
    const may = waiting.filter((e) => !e.vetting && !this.waitsForBatch(e) && cpu(e) !== 'holds');
    const fast = may.find((e) => this.fastDue(e));
    if (fast) return { projectId, entries: [fast], fast: true, gated: cpu(fast) === 'ok' };
    const single = may.find((e) => !this.joins(e));
    const asks = may.find((e) => this.joins(e));
    if (asks) {
      const plan = this.planBatch(asks, waiting.filter((e) => !e.vetting && this.joins(e)), limit);
      if ('until' in plan) holds.set(projectId, plan.until);
      else if (plan.start.length) {
        const first = !single || (plan.start.length > 1 ? !this.turns.get(projectId)?.batch : may.indexOf(asks) < may.indexOf(single));
        if (first) return { projectId, entries: plan.start, gated: cpu(asks) === 'ok' };
      }
    }
    return single && { projectId, entries: [single], gated: cpu(single) === 'ok' };
  }

  /**
   * Who gets the free slot. A run's fast checks go first, in queue order: they take seconds, batches wait for them, and
   * they cost a project no turn. Then projects take turns: one that had a slot while others waited comes after those that did
   * not, until each had one. Among the rest a gate batch goes first (it clears more agents per run), then the project
   * served longest ago, then queue order.
   */
  private nextUp(ready: readonly Ready[]): Ready | undefined {
    const fast = ready.find((r) => r.fast);
    if (fast) return fast;
    const servedAt = (r: Ready) => this.turns.get(r.projectId)?.at ?? 0;
    let due = ready.filter((r) => servedAt(r) <= this.round);
    if (!due.length) {
      this.round = this.turn;
      due = [...ready];
    }
    return due.sort((a, b) => Number(b.entries.length > 1) - Number(a.entries.length > 1) || servedAt(a) - servedAt(b))[0];
  }

  private startReady(r: Ready): void {
    if (r.gated) this.lastGatedStart = this.now();
    for (const e of r.entries) this.queue.splice(this.queue.indexOf(e.agentId), 1);
    if (r.fast) {
      r.entries[0]!.fastRunning = true;
      return this.start(r.entries[0]!);
    }
    this.turns.set(r.projectId, { at: ++this.turn, batch: r.entries.length > 1 });
    // Nobody else waits: this turn costs no other project theirs.
    if (!this.waitingByProject().some(([id]) => id !== r.projectId)) this.round = this.turn;
    if (r.entries.length > 1) this.startBatch(r.projectId, r.entries);
    else this.start(r.entries[0]!);
  }

  /**
   * Gate batches (ADR 0050): the gate run `e` may go and a slot is free. `start`: the runs the planner starts (two or
   * more: a batch; one: alone, `e` or the one it puts first; none: members of a failed batch are still going back to the
   * queue); `until`: the slot waits for more members. The decision is
   * kept for `gatePlan`.
   */
  private planBatch(e: Entry, waiting: readonly Entry[], limit: number): { start: Entry[] } | { until: number } {
    const at = this.now();
    // Submissions on their fast checks now, or about to take them, join soon.
    const coming = [...this.entries.values()].filter((x) => x.projectId === e.projectId && (x.fastRunning || (this.queue.includes(x.agentId) && this.fastDue(x)))).length;
    let plan: GateBatchPlan = { alone: e.agentId };
    try {
      plan = this.o.batches!.plan(
        e.projectId,
        waiting.map((w) => ({ agentId: w.agentId, hash: w.hash, queuedAt: w.queuedAt })),
        Math.max(0, limit - this.running),
        { coming },
      );
    } catch (err) {
      this.o.log?.warn('gate batch plan failed', err instanceof Error ? err.name : 'error');
    }
    if ('waitUntil' in plan) {
      this.gatePlans.set(e.projectId, { state: 'hold', until: plan.waitUntil, more: plan.more, waiting: waiting.length, at });
      return { until: plan.waitUntil };
    }
    if ('idle' in plan) return { start: [] };
    const ids = 'take' in plan ? plan.take : 'alone' in plan ? [plan.alone] : [];
    // In the planner's order: the batch is stacked oldest submit first.
    const picked = ids.flatMap((id) => waiting.find((w) => w.agentId === id) ?? []);
    const start = picked.length ? picked : [e];
    this.gatePlans.set(e.projectId, start.length > 1 ? { state: 'batch', size: start.length, at } : { state: 'alone', at });
    return { start };
  }

  /**
   * The planner's last decision for the project, for the UI ("waiting up to 2 min for 2 more submissions"). A hold is
   * there only while a submission waits and the slot is free. Undefined: nothing decided yet.
   */
  gatePlan(projectId: string): GatePlanStatus | undefined {
    const p = this.gatePlans.get(projectId);
    return p?.state === 'hold' && !this.queuedOf(projectId).some((e) => e.gate) ? undefined : p;
  }

  /** Its batch failed and others of it are checked first, to find which one broke it (ADR 0050). */
  private waitsForBatch(e: Entry): boolean {
    if (!e.gate || e.alone !== undefined) return false;
    try {
      return this.o.batches?.waits?.(e.agentId, this.batching.has(e.projectId)) === true;
    } catch {
      return false;
    }
  }

  /**
   * Fast checks first (wiki verification.md): the checks this gate run takes alone before it may join a batch, asked of
   * the batcher once (from the list it waits with); null when none.
   */
  private fastOf(e: Entry): { ids: string[] } | null {
    if (e.fast !== undefined) return e.fast;
    const b = this.o.batches;
    if (!b?.fastFirst || !e.gate) return (e.fast = null);
    let ids: string[] | undefined;
    try {
      ids = b.fastFirst(e.projectId, e.agentId, e.run.checks.map((c) => c.id));
    } catch (err) {
      this.o.log?.debug('fast checks not chosen', err instanceof Error ? err.name : 'error');
    }
    return (e.fast = ids?.length ? { ids } : null);
  }

  /** The gate run still has to take its fast checks alone before it may join a batch. */
  private fastDue(e: Entry): boolean {
    return !!this.o.batches && e.gate && e.alone === undefined && !e.fastPassed && !e.fastRunning && this.fastOf(e) !== null;
  }

  /** Its fast checks passed alone: back to the front of the queue (it waited its turn), to join a batch or run alone. */
  private fastPassed(e: Entry, list: ProjectChecksInfo): void {
    e.fastRunning = false;
    e.fastPassed = true;
    e.waitedBefore = e.waitedMs ?? 0;
    // A fresh wait: the machine wait and `waited_ms` count from here.
    e.queuedAt = this.now();
    const { fastOnly: _f, finishedAt: _fin, fingerprint: _fp, environment: _env, waitedMs: _w, setup: _s, ...rest } = e.run;
    e.run = { ...rest, state: 'queued', pre: e.run.checks.slice(0, 20), checks: pendingChecks(list.checks) };
    this.publish(e);
    if (!this.queue.includes(e.agentId)) this.queue.unshift(e.agentId);
  }

  /** Look at the queue again at `at`, when a held slot's wait ends. */
  private holdUntil(at: number): void {
    if (this.disposed || (this.holdTimer && this.holdTimer.at <= at)) return;
    if (this.holdTimer) clearTimeout(this.holdTimer.timer);
    const timer = setTimeout(
      () => {
        this.holdTimer = undefined;
        this.pump();
      },
      Math.max(0, at - this.now()),
    );
    (timer as { unref?: () => void }).unref?.();
    this.holdTimer = { at, timer };
  }

  /** Check `members` together in one slot (ADR 0050); each ends, runs alone next, or is batched again. */
  private startBatch(projectId: string, members: Entry[]): void {
    this.running++;
    this.batching.add(projectId);
    const now = this.now();
    for (const m of members) {
      m.waitedMs = (m.waitedBefore ?? 0) + Math.max(0, now - m.queuedAt);
      m.inBatch = true;
      const { waiting: _waiting, waitingUntil: _until, ...queued } = m.run;
      m.run = { ...queued, state: 'running', startedAt: now, waitedMs: m.waitedMs, checks: m.run.checks.map((c) => ({ id: c.id, name: c.name, status: 'pending' as const })) };
      this.lastFailingFiles.delete(m.agentId);
      this.publish(m);
    }
    const ctrl = new AbortController();
    this.batchCtrls.add(ctrl);
    const live = (m: Entry) => this.entries.get(m.agentId) === m && !m.ctrl.signal.aborted;
    /** Members the rows are about: all of them until the batch says who is in it. */
    let group: ReadonlySet<string> = new Set(members.map((m) => m.agentId));
    void this.o
      .batches!.run(
        projectId,
        members.map((m) => ({ agentId: m.agentId, hash: m.hash, signal: m.ctrl.signal, ...(m.waitedMs !== undefined ? { waitedMs: m.waitedMs } : {}) })),
        {
          signal: ctrl.signal,
          onRow: (i, row) => {
            for (const m of members) if (live(m) && group.has(m.agentId) && i < m.run.checks.length) this.replaceCheck(m, i, row);
          },
          onGroup: (g) => {
            group = new Set(g.members);
            for (const m of members) if (live(m)) this.setGroup(m, g);
          },
        },
      )
      .catch((err: unknown) => {
        this.o.log?.warn('gate batch failed', err instanceof Error ? err.name : 'error');
        return new Map<string, GateBatchMemberEnd>();
      })
      .then((ends) => this.endBatch(projectId, members, ends))
      .catch((err: unknown) => this.o.log?.warn('gate batch did not end cleanly', err instanceof Error ? err.name : 'error'))
      .finally(() => {
        this.batchCtrls.delete(ctrl);
        this.running--;
        this.batching.delete(projectId);
        this.pump();
      });
  }

  /** Each member of a finished batch: `done` with its rows, or back to the queue (alone, or to be batched again). */
  private async endBatch(projectId: string, members: Entry[], ends: ReadonlyMap<string, GateBatchMemberEnd>): Promise<void> {
    const back: Entry[] = [];
    let judged = false;
    for (const m of members) {
      if (this.entries.get(m.agentId) !== m) continue;
      const end = ends.get(m.agentId);
      if (this.disposed || m.ctrl.signal.aborted || end?.end === 'cancelled') {
        this.finish(m, true);
        continue;
      }
      if (end?.end === 'passed' || end?.end === 'main-fails' || end?.end === 'unanswered') {
        this.lastList.set(m.agentId, end.list);
        await this.writeBatchOutput(m.agentId, end.outputs);
        m.run = { ...m.run, checks: end.checks, batch: end.batch, ...(end.fingerprint ? { fingerprint: end.fingerprint } : {}), ...(end.end === 'unanswered' ? { environment: end.environment } : {}) };
        // A delta round after it compares from the commit this member's work was on (still that tree).
        await this.noteHead(m.agentId, this.o.agents.get(m.agentId)?.worktreePath, end.end === 'passed' ? end.fingerprint : undefined);
        if (!judged && end.end === 'passed') {
          // Once per batch: its passing durations are the project's typical ones too.
          judged = true;
          await this.judge(m, { cwd: '', checks: end.list.checks, projectId, list: end.list }, new Map());
        }
        // Cancelled while its output was written: the run ends cancelled.
        this.finish(m, m.ctrl.signal.aborted);
        continue;
      }
      if (!end || end.end === 'alone') m.alone = end?.why ?? 'error';
      delete m.inBatch;
      const { waiting: _waiting, waitingUntil: _until, together: _t, finishedAt: _f, batch: _b, fingerprint: _fp, ...rest } = m.run;
      m.run = { ...rest, state: 'queued', checks: rest.checks.map((c) => ({ id: c.id, name: c.name, status: 'pending' as const })) };
      this.publish(m);
      back.push(m);
    }
    // Back to the front, oldest first: they waited their turn already.
    this.queue.unshift(...back.map((m) => m.agentId).filter((id) => !this.queue.includes(id)));
  }

  /** Who a member is checked with now, and the failed batch whose culprit is looked for (shown on the Wall and in Review). */
  private setGroup(m: Entry, g: GateBatchGroup): void {
    const { together: _t, ...rest } = m.run;
    // A part of a failed batch that fails too keeps the batch it came from: one search, one answer per member.
    const f = !rest.failedBatch && g.finding?.members.includes(m.agentId) ? g.finding : undefined;
    m.run = {
      ...rest,
      ...(g.members.length > 1 && g.members.includes(m.agentId) ? { together: g.members.slice(0, 20) } : {}),
      ...(f ? { failedBatch: { id: f.id, members: f.members.slice(0, 20), sha: f.sha, culprits: [] } } : {}),
    };
    this.publish(m);
  }

  /**
   * The failed batch an earlier run of this submission was in, when that run gave no answer about this work (the
   * machine, a quit, or the gate had not said whose failure it was): the gate's retry is still looking for the culprit,
   * on its own.
   */
  private unansweredBatch(agentId: string): ChecksRun['failedBatch'] {
    const a = this.o.agents.get(agentId);
    const prev = a?.checksRun;
    // `mainFails`: that was an answer (it waits for main), so its next run may join a batch as ever.
    if (!prev?.failedBatch || prev.batch?.mainFails || prev.trigger !== 'submit' || prev.startedAt < (a?.review?.submittedAt ?? 0)) return undefined;
    const result = gateBatchResult(prev, agentId);
    return !result || (result.kind === 'failed' && result.whose === 'pending') ? prev.failedBatch : undefined;
  }

  /**
   * The gate says whose failure the agent's last run alone showed, once it compared with main. Only its `own` is pinned
   * on it: that member then joins `culprits` on every member's run, so one that passed names whose failure it was
   * ("the failure was <title>'s"); any other answer takes it out again. Nothing for a run that was in no failed batch.
   */
  settleFailure(agentId: string, whose: 'own' | 'main' | 'unknown'): void {
    const run = this.o.agents.get(agentId)?.checksRun;
    const f = run?.failedBatch;
    if (!f || this.entries.has(agentId) || gateBatchResult(run, agentId)?.kind !== 'failed') return;
    const settle = (r: ChecksRun): ChecksRun => {
      const others = r.failedBatch!.culprits.filter((id) => id !== agentId);
      return { ...r, failedBatch: { ...r.failedBatch!, culprits: whose === 'own' ? [...others, agentId].slice(0, 20) : others } };
    };
    const mine = settle(run);
    this.o.agents.setChecksRun(agentId, { ...mine, failedBatch: { ...mine.failedBatch!, failure: whose } });
    for (const id of f.members) {
      if (id === agentId) continue;
      const other = this.entries.get(id);
      const r = other?.run ?? this.o.agents.get(id)?.checksRun;
      if (r?.failedBatch?.id !== f.id || r.failedBatch.culprits.includes(agentId) === (whose === 'own')) continue;
      const next = settle(r);
      if (other) other.run = next;
      this.o.agents.setChecksRun(id, next);
    }
  }

  /** A batch's output, in the member's own output folder (`checks.output` and Review read it there). */
  private async writeBatchOutput(agentId: string, outputs: GateBatchRows['outputs']): Promise<void> {
    const dir = this.outputDir(agentId);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await mkdir(dir, { recursive: true }).catch(() => undefined);
    for (const o of outputs) {
      await this.writeOutput(agentId, o.checkId, o.output);
      if (!o.first) continue;
      await writeFile(this.outputFile(agentId, o.checkId, 'first'), o.first.text, 'utf8').catch(() => undefined);
      if (o.first.truncated) await writeFile(this.truncatedMarker(agentId, o.checkId, 'first'), '', 'utf8').catch(() => undefined);
    }
  }

  private start(e: Entry): void {
    this.running++;
    e.waitedMs = (e.fastRunning ? 0 : (e.waitedBefore ?? 0)) + Math.max(0, this.now() - e.queuedAt);
    void this.execute(e)
      .catch((err) => this.o.log?.warn('checks run failed', err instanceof Error ? err.name : 'error'))
      .finally(() => {
        this.running--;
        this.pump();
      });
  }

  /** A queued run waits for the machine (`machine`), for more submissions until `until` (`batch`), or just for a slot. Published on change. */
  private markWaiting(e: Entry, why: 'machine' | 'batch' | undefined, until?: number): void {
    if (e.run.waiting === why && e.run.waitingUntil === until) return;
    const { waiting: _waiting, waitingUntil: _until, ...rest } = e.run;
    e.run = { ...rest, ...(why ? { waiting: why } : {}), ...(until !== undefined ? { waitingUntil: until } : {}) };
    this.publish(e);
  }

  /** While runs wait: look at the machine again, and at their projects' lists (changed on main, accepted). */
  private lookAgainSoon(): void {
    if (this.machineTimer || this.disposed) return;
    this.machineTimer = setTimeout(() => {
      this.machineTimer = undefined;
      const projects = new Set(this.queue.map((id) => this.entries.get(id)?.projectId));
      this.pump();
      for (const id of projects) if (id) void this.forProject(id).catch(() => undefined);
    }, this.o.machinePollMs ?? MACHINE_POLL_MS);
    (this.machineTimer as { unref?: () => void }).unref?.();
  }

  /**
   * The checks the verification gate will run on a submit by this agent, or [] when it will not run any:
   * gate checks on (Settings › Agents › verification), a trusted project, a non-empty `.oide/checks.json`
   * list accepted on this machine (from the main checkout or the default branch, never the agent's copy),
   * and the agent in its own worktree (`cwd` is not the project folder). Asked when the agent starts (its
   * prompt then lists them and leaves the full run to the gate) and at each send-back. Never throws.
   */
  async gateChecksFor(agent: { projectId: string; cwd: string | undefined; workIn?: AgentSummary['workIn'] }): Promise<GateCheck[]> {
    try {
      const p = this.o.projects.get(agent.projectId);
      if (!p?.trusted) return [];
      return this.gateChecksOf(agent, await this.forProject(p.id));
    } catch {
      return [];
    }
  }

  /** `gateChecksFor` with the project's list already read. */
  private gateChecksOf(agent: { projectId: string; cwd: string | undefined; workIn?: AgentSummary['workIn'] }, list: ProjectChecksInfo): GateCheck[] {
    if (this.disposed || !this.o.settings.get().agents.verification.checks) return [];
    if (agent.workIn === 'artifact-folder' || agent.workIn === 'project-folder' || !agent.cwd) return [];
    const p = this.o.projects.get(agent.projectId);
    if (!p?.trusted || samePath(p.path, agent.cwd) || !existsSync(agent.cwd)) return [];
    if (!list.checks.length || !list.accepted) return [];
    // Quick checks (typically at most 60 s here; none without a typical duration yet): the builder runs them before it submits.
    const fast = new Set(fastCheckIds(list.checks.map((c) => c.id), this.o.kv.get<unknown>(TYPICAL_KEY(agent.projectId))));
    return list.checks.map((c) => ({ id: c.id, name: c.name, command: c.command, ...(fast.has(c.id) ? { fast: true } : {}) }));
  }

  /** `gateChecksFor` at a launch: what the builder's prompt will say, remembered so a later change is told (`tellBuilders`). */
  async gateChecksAtLaunch(agentId: string, agent: { projectId: string; cwd: string | undefined; workIn?: AgentSummary['workIn'] }): Promise<GateCheck[]> {
    // Known before the read: a list saved while it is read still reaches this builder.
    if (!this.told.has(agentId)) this.told.set(agentId, LAUNCHING);
    const checks = await this.gateChecksFor(agent);
    this.told.set(agentId, promptKey(checks));
    return checks;
  }

  /** `gateChecksFor` an agent oIDE knows (the gate's send-back). */
  async gateChecks(agentId: string): Promise<GateCheck[]> {
    const a = this.o.agents.get(agentId);
    if (!a) return [];
    return this.gateChecksFor({ projectId: a.projectId, cwd: a.worktreePath, workIn: a.workIn });
  }

  /** Why the agent's last run was cancelled, when a person did it or it was refused at start; else undefined. */
  endReason(agentId: string): EndReason | undefined {
    return this.lastEnd.get(agentId);
  }

  /** The list the agent's last started run used: it may have changed while the run waited. */
  ranList(agentId: string): ProjectChecksInfo | undefined {
    return this.lastList.get(agentId);
  }

  /** The failing test files of the agent's last finished run (empty when it named none). */
  failingFiles(agentId: string): string[] {
    return this.lastFailingFiles.get(agentId) ?? [];
  }

  private async execute(e: Entry): Promise<void> {
    const { agentId, ctrl } = e;
    let plan: Plan;
    try {
      // Again at start: the list, trust or the agent may have changed while it waited its turn.
      plan = await this.prepare(agentId);
    } catch (err) {
      this.o.log?.debug('checks run not started', agentId, (err as { code?: string }).code ?? 'error');
      // Written by oIDE (IpcError messages), never repository text.
      e.ended ??= { why: 'refused', message: err instanceof IpcError ? err.message.slice(0, 300) : 'The checks could not start.' };
      return this.finish(e, true);
    }
    if (ctrl.signal.aborted) return this.finish(e, true);
    if (!plan.list.accepted) {
      // Changed since it was last looked at: back to the front of the queue, to wait for the accept.
      e.fastRunning = false;
      this.queue.unshift(agentId);
      return this.applyList(plan.projectId, plan.list);
    }
    // A fix round planned with another list: the whole list runs.
    if (e.carry && e.carry.hash !== plan.list.hash) delete e.carry;
    // A tree that already passed the whole list: its kept answer, no fast checks alone either.
    if (e.gate && (await this.reuse(e, plan))) return;
    if (e.fastRunning) {
      // Fast checks first: only them. The list changed meanwhile so none (or all) of them are left: the whole run, as before.
      const ids = new Set(e.fast?.ids ?? []);
      const fast = plan.checks.filter((c) => ids.has(c.id));
      if (fast.length && fast.length < plan.checks.length) plan = { ...plan, checks: fast };
      else {
        e.fastRunning = false;
        e.fast = null;
      }
    }
    this.lastList.set(agentId, plan.list);
    const { waiting: _waiting, waitingUntil: _until, pre: _pre, fastOnly: _fastOnly, setup: _setup, ...queued } = e.run;
    e.run = {
      ...queued,
      state: 'running',
      startedAt: this.now(),
      ...(e.waitedMs !== undefined ? { waitedMs: e.waitedMs } : {}),
      ...(e.fastRunning ? { fastOnly: true as const } : {}),
      checks: rowsOf(plan.checks, e.carry),
    };
    this.lastFailingFiles.delete(agentId);
    this.publish(e);
    const carried = e.carry?.rows;
    const dir = this.outputDir(agentId);
    // A fix round keeps the carried checks' output (Review still shows it): only the others' files go.
    if (carried) await Promise.all(plan.checks.filter((c) => !carried.has(c.id)).map((c) => this.removeOutput(agentId, c.id)));
    else await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await mkdir(dir, { recursive: true });
    // Dependencies before checks: a lockfile changed since the worktree's setup ran (a merge of main) installs again first.
    if ((await this.dependencies(e, plan)) === 'failed') {
      e.fastRunning = false;
      if (!ctrl.signal.aborted) e.run = { ...e.run, environment: 'setup' };
      return this.finish(e, ctrl.signal.aborted);
    }
    // A report left by an earlier run must never name this run's failures: remove it first. One that
    // cannot be removed is not read.
    const reports = new Set<number>();
    if (e.rerunFailed) {
      for (const [i, c] of plan.checks.entries()) {
        if (carried?.has(c.id)) continue;
        if (c.rerunFiles && (await removeReport(plan.cwd, c.rerunFiles.report))) reports.add(i);
      }
    }
    // A rerun needs proof that the worktree stayed the same: its fingerprint before and after the first pass.
    const before = e.rerunFailed ? await this.fingerprintSafe(agentId, plan.cwd) : undefined;
    if (before !== undefined) e.startedOn = before;
    // Where a later fix round compares from (checks-carry.ts): the gate's own runs alone only.
    if (e.gate && this.o.carry) {
      const head = await this.o.carry.head(plan.cwd).catch(() => undefined);
      if (head) this.lastHead.set(agentId, head);
      else this.lastHead.delete(agentId);
    }
    /** The failing test files each failed check's report named, read right after the check ran. */
    const files = new Map<number, string[]>();
    for (let i = 0; i < plan.checks.length; i++) {
      const c = plan.checks[i]!;
      if (ctrl.signal.aborted) break;
      if (carried?.has(c.id)) continue;
      // A delta round, or local landing's recheck after main merged in: this check runs on those changed files only.
      const rel = c.relatedFiles ? e.carry?.related?.get(c.id) : undefined;
      const why = e.carry?.kind === 'merged-in' ? ('merged-in' as const) : ('delta' as const);
      const relRow = rel ? { related: { files: rel.length, why } } : {};
      this.setCheck(e, i, { status: 'running', ...relRow });
      const r = rel && c.relatedFiles ? await runRelatedFiles(this.runCommand, plan.cwd, c, c.relatedFiles.command, rel, ctrl.signal, why) : await runCheckCommand(this.runCommand, plan.cwd, c.command, c.timeoutSec, ctrl.signal);
      await this.writeOutput(agentId, c.id, r);
      this.setCheck(e, i, { status: r.status, durationMs: r.durationMs, ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), ...relRow });
      if (c.rerunFiles && reports.has(i) && r.status === 'failed') {
        const list = await filesToRerun(plan.cwd, c.rerunFiles.report);
        if (list) files.set(i, list);
        else this.o.log?.debug('no usable test report: the whole check runs again', agentId);
      }
    }
    // After the run, so files the checks wrote themselves do not count as a change.
    let fp = ctrl.signal.aborted ? undefined : await this.fingerprintSafe(agentId, plan.cwd);
    const failed = e.run.checks.flatMap((c, i) => (c.status === 'failed' || c.status === 'timed-out' ? [i] : []));
    if (e.rerunFailed && failed.length && !ctrl.signal.aborted) {
      if (before !== undefined && fp === before) fp = await this.rerun(e, plan, failed, fp, files);
      else this.o.log?.debug('failed checks not run again: the worktree changed during the run', agentId);
    }
    if (fp !== undefined) e.run = { ...e.run, fingerprint: fp };
    if (!ctrl.signal.aborted) await this.judge(e, plan, files);
    // Fast checks first, and every one passed: it may join a batch now. One failed: that is the gate's answer.
    if (e.fastRunning && !ctrl.signal.aborted && !e.run.environment && e.run.checks.every((c) => c.status === 'passed' || c.status === 'flaky')) {
      return this.fastPassed(e, plan.list);
    }
    e.fastRunning = false;
    this.finish(e, ctrl.signal.aborted);
  }

  /**
   * Dependencies before checks (wiki verification.md): the worktree's setup (`.oide/setup`, else the lockfile install)
   * runs again when the key it last ran for (setup-record.ts) differs from the worktree's key now, or the `node_modules`
   * it made is gone. Nothing when the project needs no setup here (no `.oide/setup` and no lockfile, or the install
   * turned off) or the key cannot be read. `failed`: it failed, timed out or was stopped; the checks do not run.
   */
  private async dependencies(e: Entry, plan: Plan): Promise<'ok' | 'failed'> {
    const p = this.o.projects.get(plan.projectId);
    if (!p?.trusted) return 'ok';
    let key: string | undefined;
    try {
      const eff = await this.o.settings.forProject(p.path, { trusted: true });
      key = await setupKeyOfWorktree(plan.cwd, { ...(eff.setup ? { setup: eff.setup } : {}), installDependencies: eff.installDependencies !== false });
    } catch (err) {
      this.o.log?.debug('checks: the setup key could not be read, no setup before the checks', e.agentId, err instanceof Error ? err.name : 'error');
      return 'ok';
    }
    if (!key || e.ctrl.signal.aborted) return 'ok';
    const modules = () => existsSync(join(plan.cwd, 'node_modules'));
    const rec = setupRecordOf(this.o.kv, e.agentId);
    const same = !!rec && rec.key === key && samePath(rec.path, plan.cwd);
    if (same && (!rec.modules || modules())) return 'ok';
    const why = same ? ('modules' as const) : ('lockfile' as const);
    this.o.log?.debug('checks: installing the dependencies again before the checks', { agent: e.agentId, why });
    e.run = { ...e.run, setup: { why, status: 'running' } };
    this.publish(e);
    const r = await runCheckCommand(this.runCommand, plan.cwd, setupCommandOfKey(key), AGENT_SETUP_TIMEOUT_MS / 1000, e.ctrl.signal, { env: SETUP_ENV });
    await writeFile(this.setupOutputFile(e.agentId), r.output, 'utf8').catch(() => undefined);
    // A fix round keeps the output folder: an earlier setup's marker must not stay.
    await rm(this.setupTruncatedMarker(e.agentId), { force: true }).catch(() => undefined);
    if (r.truncated) await writeFile(this.setupTruncatedMarker(e.agentId), '', 'utf8').catch(() => undefined);
    const status = r.status === 'passed' || r.status === 'failed' || r.status === 'timed-out' ? r.status : 'cancelled';
    e.run = { ...e.run, setup: { why, status, durationMs: r.durationMs, ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}) } };
    this.publish(e);
    if (status !== 'passed') return 'failed';
    noteSetupRecord(this.o.kv, e.agentId, { path: plan.cwd, key, modules: modules() });
    return 'ok';
  }

  /**
   * Never check the same tree twice: the gate run `e` ends on the answer kept for its worktree's tree, when there is one
   * (`passedBefore`). True when it ended so.
   */
  private async reuse(e: Entry, plan: Plan): Promise<boolean> {
    if (!this.o.passedBefore) return false;
    const fp = await this.fingerprintSafe(e.agentId, plan.cwd);
    if (!fp || e.ctrl.signal.aborted) return false;
    const hit = await this.o.passedBefore({ agentId: e.agentId, projectId: plan.projectId, tree: fp, checks: plan.checks }).catch(() => undefined);
    if (!hit || e.ctrl.signal.aborted || this.entries.get(e.agentId) !== e) return false;
    const durations = new Map(hit.checks.map((c) => [c.id, c.durationMs]));
    e.fastRunning = false;
    const { waiting: _waiting, pre: _pre, fastOnly: _fastOnly, ...queued } = e.run;
    e.run = {
      ...queued,
      state: 'running',
      startedAt: this.now(),
      ...(e.waitedMs !== undefined ? { waitedMs: e.waitedMs } : {}),
      fingerprint: fp.slice(0, 100),
      checks: plan.checks.map((c) => {
        const ms = durations.get(c.id);
        return { id: c.id, name: c.name, status: 'passed' as const, ...(ms !== undefined ? { durationMs: ms } : {}) };
      }),
    };
    e.reused = true;
    await this.noteHead(e.agentId, plan.cwd, fp);
    this.lastFailingFiles.delete(e.agentId);
    const dir = this.outputDir(e.agentId);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await mkdir(dir, { recursive: true }).catch(() => undefined);
    const by = hit.source === 'gate-batch' ? 'a gate batch' : 'a landing batch';
    const text = `oIDE did not run this check again: this exact tree already passed every check of this list in ${by} (${new Date(hit.at).toISOString()}), with the same setup and lockfiles.
`;
    for (const c of plan.checks) await this.writeOutput(e.agentId, c.id, { output: text, truncated: false });
    this.o.log?.debug('checks: this tree already passed its checks', { agent: e.agentId, source: hit.source });
    this.finish(e, e.ctrl.signal.aborted);
    return true;
  }

  /**
   * After a finished run: whether its failures look like the machine (`environment`), its failing test
   * files (the gate's line alarm), and the typical durations of the checks that passed (local state).
   */
  private async judge(e: Entry, plan: Plan, reportFiles: ReadonlyMap<number, string[]>): Promise<void> {
    const key = TYPICAL_KEY(plan.projectId);
    let typical: Record<string, number[]> = {};
    try {
      const stored = this.o.kv.get<Record<string, number[]>>(key);
      if (stored && typeof stored === 'object') typical = stored;
    } catch {}
    const samplesOf = (id: string) => (Array.isArray(typical[id]) ? typical[id] : undefined);
    const failed: FailedCheck[] = [];
    const files = new Set<string>();
    for (const [i, c] of e.run.checks.entries()) {
      if (c.status !== 'failed' && c.status !== 'timed-out') continue;
      const output = (await this.readOutput(e.agentId, c.id))?.text ?? '';
      const t = typicalMs(samplesOf(c.id));
      failed.push({ check: c, output, ...(t !== undefined ? { typicalMs: t } : {}), ...(c.firstTry?.durationMs !== undefined ? { firstTryMs: c.firstTry.durationMs } : {}) });
      for (const f of reportFiles.get(i) ?? []) files.add(f);
      for (const f of failingTestFiles(output)) files.add(f);
    }
    const environment = classifyFailure(failed);
    if (environment) e.run = { ...e.run, environment };
    if (files.size) this.lastFailingFiles.set(e.agentId, [...files].sort().slice(0, 20));
    // Whole-check passes only: a flaky pass or a rerun by files says nothing about the usual time, and a carried row
    // is an earlier run's sample, already counted.
    // The whole list: a run of the fast checks alone keeps the others' samples.
    const ids = new Set(plan.list.checks.map((c) => c.id));
    let changed = false;
    for (const c of e.run.checks) {
      if (c.status !== 'passed' || c.durationMs === undefined || c.carried || c.related || !ids.has(c.id)) continue;
      typical = { ...typical, [c.id]: addSample(samplesOf(c.id), c.durationMs) };
      changed = true;
    }
    if (!changed) return;
    try {
      // Checks no longer in the list are dropped.
      this.o.kv.set(key, Object.fromEntries(Object.entries(typical).filter(([id]) => ids.has(id))));
    } catch {}
  }

  /**
   * Run the checks at `indexes` (failed or timed out) once more, in the same slot. A pass is `flaky`; a
   * failure is the rerun's. The first try's output moves aside (`checks.output` returns both). When the
   * worktree changed during the rerun, its passes prove nothing: those checks keep their first failure.
   * A check in `files` reruns only those test files, one at a time (its `rerunFiles`). Returns the
   * fingerprint after the rerun.
   */
  private async rerun(e: Entry, plan: { cwd: string; checks: ProjectCheck[] }, indexes: number[], fp: string, files: ReadonlyMap<number, string[]>): Promise<string | undefined> {
    const { agentId, ctrl } = e;
    const firstTries = new Map<number, NonNullable<ChecksRunCheck['firstTry']>>();
    for (const i of indexes) {
      if (ctrl.signal.aborted) break;
      const c = plan.checks[i]!;
      const prev = e.run.checks[i]!;
      const firstTry: NonNullable<ChecksRunCheck['firstTry']> = {
        status: prev.status === 'timed-out' ? 'timed-out' : 'failed',
        ...(prev.exitCode !== undefined ? { exitCode: prev.exitCode } : {}),
        ...(prev.durationMs !== undefined ? { durationMs: prev.durationMs } : {}),
      };
      firstTries.set(i, firstTry);
      await rename(this.outputFile(agentId, c.id), this.outputFile(agentId, c.id, 'first')).catch(() => undefined);
      await rename(this.truncatedMarker(agentId, c.id), this.truncatedMarker(agentId, c.id, 'first')).catch(() => undefined);
      const list = c.rerunFiles ? files.get(i) : undefined;
      const byFiles = list ? { rerunFiles: list } : {};
      this.replaceCheck(e, i, { id: prev.id, name: prev.name, status: 'running', firstTry, ...byFiles });
      const r = c.rerunFiles && list ? await runCheckFiles(this.runCommand, plan.cwd, c, c.rerunFiles.command, list, ctrl.signal) : await runCheckCommand(this.runCommand, plan.cwd, c.command, c.timeoutSec, ctrl.signal);
      await this.writeOutput(agentId, c.id, r);
      const status = r.status === 'passed' ? 'flaky' : r.status;
      this.replaceCheck(e, i, { id: prev.id, name: prev.name, status, durationMs: r.durationMs, ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), firstTry, ...byFiles });
    }
    if (ctrl.signal.aborted) return undefined;
    const after = await this.fingerprintSafe(agentId, plan.cwd);
    if (after !== fp) {
      this.o.log?.debug('the worktree changed during the rerun: its passes do not count', agentId);
      for (const [i, t] of firstTries) {
        const c = e.run.checks[i]!;
        if (c.status !== 'flaky') continue;
        this.replaceCheck(e, i, { id: c.id, name: c.name, status: t.status, ...(t.exitCode !== undefined ? { exitCode: t.exitCode } : {}), ...(t.durationMs !== undefined ? { durationMs: t.durationMs } : {}), firstTry: t, ...(c.rerunFiles ? { rerunFiles: c.rerunFiles } : {}) });
      }
    }
    return after;
  }

  /**
   * Fix and delta rounds compare from the commit HEAD was on when the agent's last gate run passed (`lastHead`). A run that
   * did not run in the worktree itself (a gate batch, a kept answer) records it here: the commit HEAD is on now, when the
   * worktree is still on `tree`; otherwise none, and the next round runs the whole list.
   */
  private async noteHead(agentId: string, cwd: string | undefined, tree: string | undefined): Promise<void> {
    if (!this.o.carry) return;
    this.lastHead.delete(agentId);
    if (!cwd || !tree) return;
    const head = await this.o.carry.head(cwd).catch(() => undefined);
    const now = await this.fingerprintSafe(agentId, cwd);
    if (head && now !== undefined && now.slice(0, 100) === tree.slice(0, 100)) this.lastHead.set(agentId, head);
  }

  private async fingerprintSafe(agentId: string, cwd: string): Promise<string | undefined> {
    try {
      return await this.fingerprintOf(cwd);
    } catch (err) {
      this.o.log?.debug('worktree fingerprint failed', agentId, err instanceof Error ? err.name : 'error');
      return undefined;
    }
  }

  /** One check's output files (both tries) from an earlier run. */
  private async removeOutput(agentId: string, checkId: string): Promise<void> {
    for (const f of [this.outputFile(agentId, checkId), this.truncatedMarker(agentId, checkId), this.outputFile(agentId, checkId, 'first'), this.truncatedMarker(agentId, checkId, 'first')]) {
      await rm(f, { force: true }).catch(() => undefined);
    }
  }

  private async writeOutput(agentId: string, checkId: string, r: { output: string; truncated: boolean } | { text: string; truncated: boolean }): Promise<void> {
    await writeFile(this.outputFile(agentId, checkId), 'output' in r ? r.output : r.text, 'utf8').catch(() => undefined);
    if (r.truncated) await writeFile(this.truncatedMarker(agentId, checkId), '', 'utf8').catch(() => undefined);
  }

  private setCheck(e: Entry, i: number, patch: Partial<ChecksRunCheck>): void {
    this.replaceCheck(e, i, { ...e.run.checks[i]!, ...patch });
  }

  /** Set check `i` to exactly `check` (fields it lacks are dropped, unlike `setCheck`). */
  private replaceCheck(e: Entry, i: number, check: ChecksRunCheck): void {
    const checks = e.run.checks.map((c, j) => (j === i ? check : c));
    e.run = { ...e.run, checks };
    this.publish(e);
  }

  private finish(e: Entry, cancelled: boolean): void {
    const checks = e.run.checks.map((c) => (c.status === 'pending' || c.status === 'running' ? { ...c, status: 'cancelled' as const } : c));
    const { waiting: _waiting, waitingUntil: _until, together: _t, ...rest } = e.run;
    e.run = { ...rest, state: cancelled ? 'cancelled' : 'done', finishedAt: this.now(), checks };
    this.entries.delete(e.agentId);
    if (cancelled && e.ended) this.lastEnd.set(e.agentId, e.ended);
    this.publish(e);
    const outcome = cancelled
      ? 'cancelled'
      : e.run.environment
        ? 'environment'
        : checks.some((c) => c.status === 'failed')
          ? 'failed'
          : checks.some((c) => c.status === 'timed-out')
            ? 'timed_out'
            : checks.some((c) => c.status === 'cancelled')
              ? 'cancelled'
              : 'passed';
    const flaky = cancelled ? 0 : checks.filter((c) => c.status === 'flaky').length;
    const fileReruns = checks.filter((c) => c.rerunFiles).length;
    const carriedCount = checks.filter((c) => c.carried).length;
    const relatedCount = checks.filter((c) => c.related).length;
    const delta = e.carry?.kind === 'delta' ? (e.carry.related?.size ? ('code' as const) : ('prose' as const)) : undefined;
    try {
      this.o.track?.({
        trigger: e.run.trigger,
        outcome,
        ...(e.waitedMs !== undefined ? { waited_ms: Math.min(86_400_000, Math.round(e.waitedMs)) } : {}),
        checks: countBucket(checks.length),
        flaky: countBucket(flaky),
        file_reruns: countBucket(fileReruns),
        // Only on a fix round that carried checks (unset: every check ran).
        ...(carriedCount ? { carried: countBucket(carriedCount) } : {}),
        ...(e.run.fastOnly ? { fast_first: 'ended' as const } : e.fastPassed ? { fast_first: 'passed' as const } : {}),
        ...(delta ? { delta } : {}),
        ...(relatedCount ? { related_files: countBucket(relatedCount) } : {}),
        ...(e.run.setup ? { setup: e.run.setup.status === 'passed' ? ('passed' as const) : e.run.setup.status === 'running' || e.run.setup.status === 'cancelled' ? ('cancelled' as const) : ('failed' as const) } : {}),
      });
    } catch {}
    if (flaky) {
      try {
        this.o.onFlaky?.(e.agentId, flaky);
      } catch {}
    }
    // Its fast checks alone are not the gate's answer unless they failed (`fastOnly` ends the run only then).
    if (e.gate && (outcome === 'passed' || outcome === 'failed' || outcome === 'timed_out')) {
      try {
        this.o.onGateChecksDone?.(e.agentId);
      } catch {}
    }
    // A gate run alone that answered: the planner's failure rate (a batch counts itself, once). Work stopped by its fast
    // checks alone never reaches a batch, so it says nothing about how often batches fail.
    if (e.gate && !e.run.batch && !e.reused && !e.run.fastOnly && (outcome === 'passed' || outcome === 'failed' || outcome === 'timed_out')) {
      try {
        this.o.batches?.noteOutcome(e.projectId, { size: 1, failed: outcome !== 'passed', agentId: e.agentId });
      } catch {}
    }
    if (e.gate) {
      try {
        const failed = checks.filter((c) => c.status === 'failed' || c.status === 'timed-out').map((c) => c.id);
        const fingerprint = e.startedOn ?? e.run.fingerprint;
        this.o.batches?.noteRun?.(e.agentId, { state: outcome === 'timed_out' ? 'failed' : outcome, failed, ...(fingerprint !== undefined ? { fingerprint } : {}) });
      } catch {}
    }
    e.resolveDone();
  }

  private publish(e: Entry): void {
    // An agent removed meanwhile: the supervisor ignores it.
    this.o.agents.setChecksRun(e.agentId, e.run);
  }

  // ------------------------------------------------------------ agent hooks

  /**
   * `review-submitted`: run on submit (Settings › Agents), once the turn it submitted in has ended.
   * The reducer shows `ready-for-review` as soon as the tool is called, but the agent usually goes on
   * writing (status `running` again), so the run waits for the turn's `result` (`noteTurnEnded`).
   */
  noteSubmitted(agentId: string): void {
    if (this.disposed || !this.o.settings.get().agents.verification.checks) return;
    this.pendingSubmit.set(agentId, 'submitted');
  }

  /**
   * The agent's turn ended (`result` event). The sink sees the event before the reducer applies it,
   * so the run starts from the next summary (or right after this event, whichever sees it idle).
   */
  noteTurnEnded(agentId: string): void {
    if (!this.pendingSubmit.has(agentId)) return;
    this.pendingSubmit.set(agentId, 'turn-ended');
    queueMicrotask(() => this.startIfTurnEnded(agentId));
  }

  private startIfTurnEnded(agentId: string): void {
    if (this.pendingSubmit.get(agentId) !== 'turn-ended') return;
    const a = this.o.agents.get(agentId);
    if (!a) {
      this.pendingSubmit.delete(agentId);
      return;
    }
    if (!WORKING.has(a.status)) this.startPendingSubmit(a);
  }

  /** Every published summary: cancel when the agent works again or is stopped. */
  noteSummary(s: AgentSummary): void {
    const prev = this.lastStatus.get(s.id);
    this.lastStatus.set(s.id, s.status);
    const e = this.entries.get(s.id);
    if (e && (WORKING.has(s.status) || (s.status === 'stopped' && prev !== undefined && prev !== 'stopped'))) {
      this.cancel(s.id);
      return;
    }
    // A run left `running` by a quit or a crash: nothing runs it any more.
    if (!e && !this.preparing.has(s.id) && (s.checksRun?.state === 'running' || s.checksRun?.state === 'queued')) {
      const checks = s.checksRun.checks.map((c) => (c.status === 'pending' || c.status === 'running' ? { ...c, status: 'cancelled' as const } : c));
      const { waiting: _waiting, waitingUntil: _until, together: _t, ...rest } = s.checksRun;
      this.o.agents.setChecksRun(s.id, { ...rest, state: 'cancelled', finishedAt: s.checksRun.finishedAt ?? Date.now(), checks });
    }
    // Stopped or failed before its turn ended: no run on submit.
    if (NOT_AFTER.has(s.status)) this.pendingSubmit.delete(s.id);
    else if (this.pendingSubmit.get(s.id) === 'turn-ended' && !WORKING.has(s.status)) this.startPendingSubmit(s);
  }

  private startPendingSubmit(a: AgentSummary): void {
    this.pendingSubmit.delete(a.id);
    // A cancelled run still ending is no reason to skip: `run` waits for it.
    const e = this.entries.get(a.id);
    if (NOT_AFTER.has(a.status) || (e && !e.ctrl.signal.aborted) || this.preparing.has(a.id)) return;
    void this.run(a.id, 'submit').catch((err) => this.o.log?.debug('checks on submit not run', a.id, (err as { code?: string }).code ?? 'error'));
  }

  /** Archived: stop its run (the result and output stay with the archived agent). */
  noteArchived(agentId: string): void {
    this.cancel(agentId);
    this.lastStatus.delete(agentId);
    this.told.delete(agentId);
  }

  /** Removed: stop its run and delete its output. */
  async forget(agentId: string): Promise<void> {
    const e = this.entries.get(agentId);
    this.cancel(agentId);
    this.lastStatus.delete(agentId);
    this.lastFailingFiles.delete(agentId);
    this.lastEnd.delete(agentId);
    this.lastList.delete(agentId);
    this.lastHead.delete(agentId);
    this.told.delete(agentId);
    forgetSetupRecord(this.o.kv, agentId);
    if (e) await e.done;
    await rm(this.outputDir(agentId), { recursive: true, force: true }).catch(() => undefined);
  }

  /** Quit: cancel every run and wait (bounded) for the commands to end. */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const take of this.slotWaiters.splice(0)) take(undefined);
    this.pendingSubmit.clear();
    if (this.machineTimer) clearTimeout(this.machineTimer);
    this.machineTimer = undefined;
    if (this.holdTimer) clearTimeout(this.holdTimer.timer);
    this.holdTimer = undefined;
    for (const c of this.batchCtrls) c.abort();
    const all = [...this.entries.values()];
    for (const e of all) this.cancel(e.agentId);
    await Promise.race([Promise.all(all.map((e) => e.done)), new Promise((r) => setTimeout(r, 15_000).unref?.())]);
  }

  // ------------------------------------------------------------ output, fingerprint

  get outputRoot(): string {
    return join(this.o.userDataDir, 'check-output');
  }

  private outputDir(agentId: string): string {
    return join(this.outputRoot, safeSegment(agentId));
  }

  // `check-` prefix: an id like `con` or `nul` is a device name on Windows. `first`: the first try of a
  // check the gate ran again (no clash: ids have no dots).
  private outputFile(agentId: string, checkId: string, attempt?: 'first'): string {
    return join(this.outputDir(agentId), `check-${safeSegment(checkId)}${attempt ? '.first' : ''}.log`);
  }

  private truncatedMarker(agentId: string, checkId: string, attempt?: 'first'): string {
    return join(this.outputDir(agentId), `check-${safeSegment(checkId)}${attempt ? '.first' : ''}.truncated`);
  }

  private setupOutputFile(agentId: string): string {
    return join(this.outputDir(agentId), 'setup.log');
  }

  private setupTruncatedMarker(agentId: string): string {
    return join(this.outputDir(agentId), 'setup.truncated');
  }

  /** The output of the setup oIDE ran before the agent's last run's checks (`ChecksRun.setup`; empty when none). */
  async setupOutput(agentId: string): Promise<{ text: string; truncated: boolean }> {
    if (!this.o.agents.get(agentId)) throw new IpcError('Unknown agent', 'not_found');
    try {
      const text = await readFile(this.setupOutputFile(agentId), 'utf8');
      return { ...tailBytes(text), truncated: existsSync(this.setupTruncatedMarker(agentId)) || Buffer.byteLength(text) > CHECK_OUTPUT_MAX_BYTES };
    } catch {
      return { text: '', truncated: false };
    }
  }

  /**
   * One check's output from the agent's last run (plain text; empty when there is none). `first`: the
   * first try's output when the gate ran the check a second time.
   */
  async output(agentId: string, checkId: string): Promise<{ text: string; truncated: boolean; first?: { text: string; truncated: boolean } }> {
    if (!this.o.agents.get(agentId)) throw new IpcError('Unknown agent', 'not_found');
    const last = (await this.readOutput(agentId, checkId)) ?? { text: '', truncated: false };
    const first = await this.readOutput(agentId, checkId, 'first');
    return first ? { ...last, first } : last;
  }

  private async readOutput(agentId: string, checkId: string, attempt?: 'first'): Promise<{ text: string; truncated: boolean } | undefined> {
    try {
      const text = await readFile(this.outputFile(agentId, checkId, attempt), 'utf8');
      return { ...tailBytes(text), truncated: existsSync(this.truncatedMarker(agentId, checkId, attempt)) || Buffer.byteLength(text) > CHECK_OUTPUT_MAX_BYTES };
    } catch {
      return undefined;
    }
  }

  /** Whether the worktree changed since the last finished run ("Changed since these checks ran"). */
  async changed(agentId: string): Promise<boolean> {
    const a = this.o.agents.get(agentId);
    if (!a) throw new IpcError('Unknown agent', 'not_found');
    const fp = a.checksRun?.state === 'done' ? a.checksRun.fingerprint : undefined;
    if (!fp || !a.worktreePath || !existsSync(a.worktreePath)) return false;
    try {
      return (await this.fingerprintOf(a.worktreePath)) !== fp;
    } catch {
      return false;
    }
  }
}
