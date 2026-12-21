import { z } from 'zod';
import type { GhWorkflowRun, RunJob, RunListResult } from '@oide/git';
import {
  BOARD_LIMITS,
  BOARD_OIDE_AUTHOR,
  BOARD_OIDE_AUTHOR_NAME,
  mainCiAlsoFailingComment,
  mainCiCardTitle,
  mainCiGreenComment,
  resolveRoles,
  type ArtifactMeta,
  type BoardOp,
  type BoardOpContext,
  type KanbanBoard,
  type MainCiReason,
  type MainCiStatus,
} from '@oide/protocol';

/**
 * Main stays green (autopilot.md › Main stays green). Each change is verified alone; two verified changes
 * can still break the default branch together. After each background fetch, oIDE looks at the latest
 * workflow runs on each trusted project's default branch through the user's own `gh` (`gh run list`),
 * with the PR watcher's rules: trusted projects, gh installed and signed in, never offline, a back-off
 * after errors.
 *
 * Per workflow, the latest finished run decides (a cancelled or skipped run says nothing; pull request
 * runs are not main's); a workflow the latest look did not return is forgotten. A run that failed only on
 * jobs no runner took (no steps: "not acquired by Runner") says nothing about the code either: oIDE reads its
 * jobs (`gh run view --json jobs`) and passes over it like a cancelled run, so it adds no card and holds no
 * auto-merge (ci-rerun.yml runs those jobs again; the re-run's result decides). When a workflow turns red,
 * oIDE adds one card, author `oide`, to the project's board with Autopilot on (else its first board), in
 * the first column that is not the queue (a person approves the fix like any other card): the run, the
 * failing jobs and the commits since the last green run. While that card is open, no other card is added:
 * another workflow that fails meanwhile joins it with a comment. Once none of its workflows is red, the
 * card gets an oIDE comment. While main is red, `holding` tells the auto-merge (git.ts) to ask GitHub for
 * nothing new in that project, when the project's hold is on (Settings › Projects, on by default). The
 * watch runs from the background fetch round (before its PR poll); with the fetch off it says so and
 * never holds.
 *
 * Red CI on main through the fixer (autopilot.md › Fix main on its own): with `fixer` set (core: MainFixService),
 * a workflow that turns red is offered to it first. With Settings › Agents › Autopilot › Fix main on its own on
 * and a board with Autopilot on, it adds (or joins) the fixer card at the top of the queue instead of the card
 * above; otherwise the card above, as before. After each look the fixer hears which workflows are red (none: CI
 * is green again).
 *
 * What oIDE remembers per project (this machine only, never in a repository): each workflow's last state,
 * the last green commit and the card it made.
 */

export const MAIN_CI_KV_PREFIX = 'main-ci:';
export const MAIN_CI_MAX_BACKOFF_MS = 2 * 60 * 60_000;
const MIN_INTERVAL_MS = 60_000;
/** Commits listed on a card at most (the rest are counted). */
export const MAIN_CI_MAX_COMMITS = 30;
/** Workflows remembered per project at most. */
const MAX_WORKFLOWS = 50;
/** A look older than this never holds the auto-merge (well past the longest back-off, MAIN_CI_MAX_BACKOFF_MS). */
export const MAIN_CI_STALE_MS = 24 * 60 * 60_000;
/** Red runs whose jobs one look reads at most (to tell a failure of the code from jobs no runner took). */
export const MAIN_CI_MAX_JOB_LOOKS = 10;

const RED = new Set(['failure', 'timed_out', 'startup_failure']);
const GREEN = new Set(['success']);

const WorkflowMemory = z.object({
  state: z.enum(['green', 'red']),
  runId: z.number().int(),
  headSha: z.string().max(64),
  url: z.string().max(2000).optional(),
  /** The last commit this workflow passed on. */
  greenSha: z.string().max(64).optional(),
  /** The card oIDE made (or found) for this red spell, and the run it was made for. */
  card: z.object({ boardId: z.string().max(128), cardId: z.string().max(64), runId: z.number().int() }).optional(),
});
type WorkflowMemory = z.infer<typeof WorkflowMemory>;

const ProjectMemory = z.object({
  branch: z.string().max(255).optional(),
  workflows: z.record(z.string().max(200), WorkflowMemory).default({}),
  checkedAt: z.number().optional(),
  error: z.string().max(300).optional(),
});
type ProjectMemory = z.infer<typeof ProjectMemory>;

export interface MainCiKv {
  get<T>(key: string, schema: z.ZodType<T>): T | undefined;
  set(key: string, value: unknown): void;
}

export interface MainCiCommit {
  sha: string;
  subject: string;
}

/** A workflow that turned red on main, as the card shows it (MainCiDeps.fixer). */
export interface MainCiFailure {
  branch: string;
  workflow: string;
  run: GhWorkflowRun;
  jobs: Array<{ name: string; url?: string }> | undefined;
  commits: MainCiCommit[] | undefined;
  greenSha: string | undefined;
  more: boolean;
}

export interface MainCiDeps {
  /** Open projects: their folder (gh and git run there) and whether the user trusts them. */
  projects(): Array<{ id: string; path: string; trusted: boolean }>;
  /** False for a project without a git remote (cached by the git service). */
  hasRemote?(projectId: string): Promise<boolean>;
  /** The remote's default branch (`origin/HEAD`), else the main checkout's branch. */
  defaultBranch(projectId: string): Promise<string | undefined>;
  gh: {
    available(): Promise<boolean>;
    runList(cwd: string, branch: string): Promise<RunListResult>;
    /** Every job of a run, with how many steps it has (none: no runner took it). */
    runJobs(cwd: string, runId: number): Promise<{ jobs?: RunJob[]; error?: string; unavailable?: boolean }>;
    runFailedJobs(cwd: string, runId: number): Promise<{ jobs?: Array<{ name: string; url?: string }>; error?: string; unavailable?: boolean }>;
  };
  /** First-parent commits after `from` up to `to` (newest first; `from` undefined: none), undefined when git cannot tell. */
  commits(cwd: string, from: string, to: string, max: number): Promise<MainCiCommit[] | undefined>;
  boards(): Promise<ArtifactMeta[]>;
  readBoard(id: string): Promise<{ board: KanbanBoard }>;
  /** `ArtifactStore.updateBoardFrom`: the batch decided under the artifact's lock; null when there is none. */
  updateBoardFrom(id: string, make: (board: KanbanBoard) => BoardOp[], ctx: BoardOpContext): Promise<{ board: KanbanBoard; results: ReadonlyArray<{ cardId?: string }> } | null>;
  /** The board has Autopilot on (on this machine). */
  autopilotOn(boardId: string): boolean;
  /**
   * Fix main on its own (MainFixService): `failing` is asked first when a workflow turns red; it returns the fixer
   * card it added or joined, or undefined (the setting is off, no board with Autopilot on, a startup failure):
   * then the card above, as before. `looked` hears every look's red workflows (none: green again).
   */
  fixer?: {
    failing(projectId: string, cwd: string, f: MainCiFailure): Promise<{ boardId: string; cardId: string } | undefined>;
    looked(projectId: string, cwd: string, red: ReadonlyArray<{ workflow: string; run: GhWorkflowRun }>): Promise<void>;
  };
  /** Settings › Projects › Hold while main is red, for a project whose auto-merge is on. */
  holdOn(projectId: string): boolean;
  isOnline?: () => boolean;
  /** Settings › Agents › Fetch interval in minutes (the base of the back-off). */
  intervalMinutes(): number;
  kv: MainCiKv;
  /** A workflow turned red or green (not sent for the first look at a green one). */
  track?(outcome: 'red' | 'green'): void;
  /** A workflow on a project's default branch turned red (the orchestrator hears it, ADR 0059). */
  turnedRed?(projectId: string, workflow: string): void;
  /** The project's state changed (Readiness reads it again). */
  changed?(projectId: string): void;
  log?(message: string, detail?: unknown): void;
  now?(): number;
}

/**
 * The latest decisive run per workflow (newest first in `runs`), and the latest green commit per workflow.
 * `pass`: runs that say nothing about the code (they failed only on jobs no runner took), passed over like cancelled ones.
 */
export function latestPerWorkflow(runs: readonly GhWorkflowRun[], pass?: ReadonlySet<number>): Map<string, { run: GhWorkflowRun; state: 'green' | 'red'; greenSha?: string }> {
  const out = new Map<string, { run: GhWorkflowRun; state: 'green' | 'red'; greenSha?: string }>();
  const ordered = [...runs].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || b.id - a.id);
  for (const run of ordered) {
    // A pull request's runs are its branch's, not main's.
    if (run.event.startsWith('pull_request') || run.status !== 'completed' || pass?.has(run.id)) continue;
    const state = RED.has(run.conclusion) ? 'red' : GREEN.has(run.conclusion) ? 'green' : undefined;
    if (!state) continue; // cancelled, skipped, neutral: says nothing about main
    const seen = out.get(run.workflow);
    if (!seen) out.set(run.workflow, { run, state, ...(state === 'green' ? { greenSha: run.headSha } : {}) });
    else if (!seen.greenSha && state === 'green') seen.greenSha = run.headSha;
  }
  return out;
}

const NOT_FAILED = new Set(['success', 'skipped', 'neutral', '']);

/**
 * A finished run's jobs say its failure was not the code's: every job that did not pass has no steps (no runner
 * ever took it: "not acquired by Runner"; the `no-runner` of `sortCiFailures`). Unreadable jobs (undefined) or a
 * run with no such job: false (it counts as red, as before).
 */
export function failedOnlyWithoutRunner(jobs: readonly RunJob[] | undefined): boolean {
  const failed = (jobs ?? []).filter((j) => !NOT_FAILED.has(j.conclusion));
  return failed.length > 0 && failed.every((j) => j.steps === 0);
}

/** One line of untrusted text for a card: no control characters, no line breaks, cut. */
function line(s: string, max = 200): string {
  return [...s]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** A code fence longer than any run of backticks in `text`, so the quoted text cannot end it. */
export function fence(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** A commit as the card lists it: `#123 title` for a pull request merged on GitHub, else its short sha and subject. */
export function commitLine(c: MainCiCommit): string {
  const subject = line(c.subject);
  const squash = /^(.*?)\s*\(#(\d{1,9})\)$/.exec(subject);
  if (squash && squash[1]) return `#${squash[2]} ${squash[1]}`;
  const merge = /^Merge pull request #(\d{1,9}) from \S+\s*(.*)$/.exec(subject);
  if (merge) return `#${merge[1]}${merge[2] ? ` ${merge[2]}` : ''}`;
  return `\`${c.sha.slice(0, 7)}\` ${subject}`;
}

/** The card's body: the run, its failing jobs, the commits since the last green run and what done means. */
export function mainCiCardBody(o: {
  branch: string;
  workflow: string;
  run: Pick<GhWorkflowRun, 'url' | 'headSha'>;
  jobs: Array<{ name: string; url?: string }> | undefined;
  commits: MainCiCommit[] | undefined;
  greenSha: string | undefined;
  more?: boolean;
  /** The first part of the failing jobs' log (`gh run view --log-failed`), already cleaned. */
  log?: string;
}): string {
  const wf = line(o.workflow);
  const out: string[] = [`The latest run of **${wf}** on \`${o.branch}\` failed.`, ''];
  out.push(`- Run: ${o.run.url ?? '(no link from gh)'}`);
  out.push(`- Commit: \`${o.run.headSha.slice(0, 12)}\``);
  out.push('', '## Failing jobs', '');
  if (o.jobs === undefined) out.push('oIDE could not read the jobs of this run: open the run.');
  else if (!o.jobs.length) out.push('gh named no failed job: open the run.');
  else for (const j of o.jobs) out.push(j.url ? `- [${line(j.name).replace(/[[\]]/g, '')}](${j.url})` : `- ${line(j.name)}`);
  out.push('', `## Merged since the last green run`, '');
  if (!o.greenSha) out.push(`oIDE has not seen a green run of ${wf} on \`${o.branch}\`.`);
  else if (o.commits === undefined) out.push(`oIDE could not read them from git (\`${o.greenSha.slice(0, 12)}..${o.run.headSha.slice(0, 12)}\`): fetch the project and look again.`);
  else if (!o.commits.length) out.push(`Nothing: the run failed on the commit that passed before (\`${o.greenSha.slice(0, 12)}\`). It may be flaky or depend on something outside the repository.`);
  else {
    for (const c of o.commits) out.push(`- ${commitLine(c)}`);
    if (o.more) out.push(`- … and more (\`git log --first-parent ${o.greenSha.slice(0, 12)}..${o.run.headSha.slice(0, 12)}\`)`);
  }
  if (o.log) {
    const f = fence(o.log);
    out.push('', '## Log of the failing jobs (the first 4 KB)', '', `${f}text`, o.log, f);
  }
  out.push('', '## Acceptance criteria', '', `- [ ] ${wf} passes on \`${o.branch}\` again.`);
  return out.join('\n').slice(0, BOARD_LIMITS.body);
}

/** The board a failing run's card goes on: the project's board with Autopilot on, else its first board. */
export function pickBoard(metas: readonly ArtifactMeta[], projectId: string, autopilotOn: (id: string) => boolean): ArtifactMeta | undefined {
  const boards = metas.filter((m) => m.kind === 'board' && m.projectId === projectId).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return boards.find((m) => autopilotOn(m.id)) ?? boards[0];
}

/** The first column that is not the queue (undefined when every column is the queue). */
export function cardColumn(board: KanbanBoard): string | undefined {
  const queue = resolveRoles(board).queue;
  return board.columns.find((c) => c.id !== queue)?.id;
}

/** A card that is on the board and not in a done column. */
function openCard(board: KanbanBoard, cardId: string): boolean {
  const c = board.cards.find((x) => x.id === cardId);
  return !!c && !resolveRoles(board).done.includes(c.column);
}

export class MainCiWatcher {
  private readonly running = new Set<string>();
  private readonly failures = new Map<string, number>();
  private readonly backoffUntil = new Map<string, number>();
  /** Runs already logged as passed over (each is logged once). */
  private readonly passedOver = new Set<number>();

  constructor(private readonly d: MainCiDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  private key(projectId: string): string {
    return `${MAIN_CI_KV_PREFIX}${projectId}`;
  }

  private memory(projectId: string): ProjectMemory {
    return this.d.kv.get(this.key(projectId), ProjectMemory) ?? { workflows: {} };
  }

  private save(projectId: string, m: ProjectMemory): void {
    const names = Object.keys(m.workflows);
    if (names.length > MAX_WORKFLOWS) for (const n of names.slice(0, names.length - MAX_WORKFLOWS)) delete m.workflows[n];
    this.d.kv.set(this.key(projectId), m);
  }

  /** `interval × 2^(n-1)`, at least a minute, at most MAIN_CI_MAX_BACKOFF_MS. */
  backoffMs(failures: number): number {
    const base = Math.max(MIN_INTERVAL_MS, this.d.intervalMinutes() * 60_000);
    return Math.min(MAIN_CI_MAX_BACKOFF_MS, base * 2 ** Math.max(0, failures - 1));
  }

  /** Main is red for this project (as last seen), on `base` when given. */
  isRed(projectId: string, base?: string): boolean {
    const m = this.memory(projectId);
    if (base !== undefined && m.branch !== undefined && m.branch !== base) return false;
    return Object.values(m.workflows).some((w) => w.state === 'red');
  }

  /**
   * The auto-merge asks GitHub for nothing new in this project (into `base`) now: main is red and the hold is on.
   * Only on a current look: with the background fetch off (nothing looks again) or a look older than
   * MAIN_CI_STALE_MS, an old red never holds.
   */
  holding(projectId: string, base?: string): boolean {
    if (this.d.intervalMinutes() <= 0 || !this.d.holdOn(projectId)) return false;
    const at = this.memory(projectId).checkedAt;
    if (at === undefined || this.now() - at > MAIN_CI_STALE_MS) return false;
    return this.isRed(projectId, base);
  }

  /** Why main's CI is not watched in this project now (none: it is). */
  private async reason(p: { id: string; trusted: boolean }): Promise<MainCiReason | undefined> {
    if (!p.trusted) return 'untrusted';
    // The watch runs after each background fetch round: with the fetch off, nothing looks.
    if (this.d.intervalMinutes() <= 0) return 'fetch-off';
    if (this.d.isOnline && !this.d.isOnline()) return 'offline';
    if (this.d.hasRemote && !(await this.d.hasRemote(p.id).catch(() => true))) return 'no-remote';
    if (!(await this.d.gh.available().catch(() => false))) return 'gh-missing';
    return undefined;
  }

  /** `git.mainCi`: the project's main CI as last seen, or why it is not watched. */
  async status(projectId: string): Promise<MainCiStatus> {
    const p = this.d.projects().find((x) => x.id === projectId);
    const reason = p ? await this.reason(p) : 'untrusted';
    return this.statusOf(projectId, reason);
  }

  private statusOf(projectId: string, reason: MainCiReason | undefined): MainCiStatus {
    const m = this.memory(projectId);
    const workflows = Object.entries(m.workflows)
      .map(([name, w]) => ({ name, state: w.state, ...(w.url ? { url: w.url } : {}), ...(w.state === 'red' && w.card ? { card: { boardId: w.card.boardId, cardId: w.card.cardId } } : {}) }))
      .sort((a, b) => (a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'red' ? -1 : 1));
    const state = workflows.some((w) => w.state === 'red') ? 'red' : workflows.length ? 'green' : 'unknown';
    return {
      projectId,
      ...(reason ? { reason } : {}),
      ...(m.branch ? { branch: m.branch } : {}),
      state,
      workflows,
      ...(m.checkedAt !== undefined ? { checkedAt: m.checkedAt } : {}),
      ...(m.error ? { error: m.error } : {}),
      holding: this.holding(projectId),
    };
  }

  /** After each background fetch round: every trusted project, one at a time. Never throws. */
  async pollAll(): Promise<void> {
    for (const p of this.d.projects()) {
      try {
        await this.poll(p.id);
      } catch (err) {
        this.d.log?.('main CI watch failed', err instanceof Error ? err.message : err);
      }
    }
  }

  /** One look at a project's main CI. Skipped quietly while it cannot run, is backing off, or runs already. */
  async poll(projectId: string): Promise<MainCiStatus> {
    const p = this.d.projects().find((x) => x.id === projectId);
    if (!p) return this.statusOf(projectId, 'untrusted');
    const reason = await this.reason(p);
    if (reason) return this.statusOf(projectId, reason);
    if (this.running.has(projectId) || this.now() < (this.backoffUntil.get(projectId) ?? 0)) return this.statusOf(projectId, undefined);
    this.running.add(projectId);
    try {
      return await this.pollNow(p);
    } finally {
      this.running.delete(projectId);
    }
  }

  private failed(projectId: string, error: string): MainCiStatus {
    const n = (this.failures.get(projectId) ?? 0) + 1;
    this.failures.set(projectId, n);
    this.backoffUntil.set(projectId, this.now() + this.backoffMs(n));
    this.d.log?.('main CI watch: gh failed; backing off', { failures: n, retryInMs: this.backoffMs(n), error });
    const m = this.memory(projectId);
    this.save(projectId, { ...m, error: error.slice(0, 300) });
    return this.statusOf(projectId, undefined);
  }

  private async pollNow(p: { id: string; path: string }): Promise<MainCiStatus> {
    const branch = await this.d.defaultBranch(p.id).catch(() => undefined);
    if (!branch) return this.statusOf(p.id, 'no-branch');
    const r = await this.d.gh.runList(p.path, branch);
    if (r.unavailable) return this.statusOf(p.id, 'gh-missing');
    if (/no git remotes? found/i.test(r.error ?? '')) return this.statusOf(p.id, 'no-remote');
    if (!r.runs) return this.failed(p.id, r.error ?? 'gh run list failed');
    this.failures.delete(p.id);
    this.backoffUntil.delete(p.id);

    let m = this.memory(p.id);
    // Another default branch than last time: what was seen there says nothing about this one.
    if (m.branch !== undefined && m.branch !== branch) m = { workflows: {} };
    const before = JSON.stringify({ b: m.branch, w: Object.entries(m.workflows).map(([k, v]) => [k, v.state]) });
    // Only the workflows this look returned are kept: one that left the run window (renamed, deleted, or not run
    // for a long time) says nothing about main now, so it can neither hold the auto-merge nor stay "failing".
    const latest = latestPerWorkflow(r.runs, await this.withoutRunner(p.path, r.runs, m.workflows));
    const workflows: Record<string, WorkflowMemory> = {};
    /** Cards whose workflow passed again in this look: each gets "green again" once none of its workflows is red. */
    const greened = new Map<string, { boardId: string; cardId: string }>();
    for (const [name, seen] of latest) {
      const prev = m.workflows[name];
      const run = seen.run;
      const greenSha = seen.greenSha ?? prev?.greenSha;
      const base = { runId: run.id, headSha: run.headSha, ...(run.url ? { url: run.url } : {}), ...(greenSha ? { greenSha } : {}) };
      if (seen.state === 'green') {
        if (prev?.state === 'red') {
          if (prev.card) greened.set(prev.card.cardId, prev.card);
          this.d.track?.('green');
        }
        workflows[name] = { state: 'green', ...base };
        continue;
      }
      // Red.
      if (prev?.state !== 'red') {
        this.d.track?.('red');
        this.d.turnedRed?.(p.id, name);
      }
      const card = prev?.state === 'red' ? prev.card : undefined;
      // The card is open: nothing more (it follows the latest red run). Closed or deleted while still red: only a
      // failing run newer than the last one seen while it was open gets a new card.
      if (card && (card.runId === run.id || (await this.cardOpen(card.boardId, card.cardId)))) {
        workflows[name] = { state: 'red', ...base, card: { ...card, runId: run.id } };
        continue;
      }
      // The red run before this one already had its attempt (no board, no room): only a newer run tries again.
      if (prev?.state === 'red' && !prev.card && prev.runId === run.id) {
        workflows[name] = { state: 'red', ...base };
        continue;
      }
      // One card per failure of main: another workflow's card is still open for it, so this one joins that card.
      const joined = await this.openRedCard(workflows, m.workflows, latest);
      if (joined) {
        await this.comment(joined.boardId, joined.cardId, mainCiAlsoFailingComment(line(name), run.url));
        workflows[name] = { state: 'red', ...base, card: { ...joined, runId: run.id } };
        continue;
      }
      const made = await this.cardFor(p, branch, name, run, greenSha);
      workflows[name] = { state: 'red', ...base, ...(made ? { card: { ...made, runId: run.id } } : {}) };
    }
    for (const card of greened.values()) {
      const stillRed = Object.values(workflows).some((w) => w.state === 'red' && w.card?.cardId === card.cardId);
      if (!stillRed) await this.comment(card.boardId, card.cardId, mainCiGreenComment(branch));
    }
    const next: ProjectMemory = { branch, workflows, checkedAt: this.now() };
    this.save(p.id, next);
    // The fixer hears what is red now (after the save: it reads `isRed`).
    if (this.d.fixer) {
      const red = [...latest].filter(([, v]) => v.state === 'red').map(([workflow, v]) => ({ workflow, run: v.run }));
      await this.d.fixer.looked(p.id, p.path, red).catch((err: unknown) => this.d.log?.('main CI watch: the fixer failed', err instanceof Error ? err.message : err));
    }
    const after = JSON.stringify({ b: next.branch, w: Object.entries(next.workflows).map(([k, v]) => [k, v.state]) });
    if (after !== before) this.d.changed?.(p.id);
    return this.statusOf(p.id, undefined);
  }

  /**
   * The red runs that failed only on jobs no runner took (`failedOnlyWithoutRunner`): passed over, so the run before
   * decides. Asked per workflow for its latest red run, then for the run before that one when it was passed over, at
   * most MAIN_CI_MAX_JOB_LOOKS runs a look. Not asked: a startup failure (the workflow file itself) and the red run the
   * last look already counted. A run passed over is asked again on the next look: a re-run of its jobs keeps its id.
   */
  private async withoutRunner(cwd: string, runs: readonly GhWorkflowRun[], before: Readonly<Record<string, WorkflowMemory>>): Promise<Set<number>> {
    const pass = new Set<number>();
    const asked = new Set<number>();
    for (;;) {
      const ask = [...latestPerWorkflow(runs, pass).values()]
        .filter((v) => v.state === 'red' && v.run.conclusion !== 'startup_failure' && !asked.has(v.run.id))
        .filter((v) => !(before[v.run.workflow]?.state === 'red' && before[v.run.workflow]?.runId === v.run.id))
        .map((v) => v.run);
      let passed = false;
      for (const run of ask) {
        if (asked.size >= MAIN_CI_MAX_JOB_LOOKS) return pass;
        asked.add(run.id);
        const jobs = (await this.d.gh.runJobs(cwd, run.id).catch(() => ({ jobs: undefined }))).jobs;
        if (!failedOnlyWithoutRunner(jobs)) continue;
        pass.add(run.id);
        passed = true;
        if (!this.passedOver.has(run.id)) {
          if (this.passedOver.size >= MAX_WORKFLOWS) this.passedOver.clear();
          this.passedOver.add(run.id);
          this.d.log?.('main CI watch: a run failed only on jobs no runner took; it says nothing about the code', { run: run.id });
        }
      }
      if (!passed) return pass;
    }
  }

  /**
   * The open card of another workflow that is red now (made in this look, or before and still red), so a second
   * workflow broken by the same change joins it instead of adding a card.
   */
  private async openRedCard(
    now: Readonly<Record<string, WorkflowMemory>>,
    before: Readonly<Record<string, WorkflowMemory>>,
    latest: ReadonlyMap<string, { state: 'green' | 'red' }>,
  ): Promise<{ boardId: string; cardId: string } | undefined> {
    const seen = new Set<string>();
    const candidates = [
      ...Object.values(now).filter((w) => w.state === 'red'),
      ...Object.entries(before).filter(([n, w]) => w.state === 'red' && latest.get(n)?.state === 'red').map(([, w]) => w),
    ];
    for (const w of candidates) {
      if (!w.card || seen.has(w.card.cardId)) continue;
      seen.add(w.card.cardId);
      if (await this.cardOpen(w.card.boardId, w.card.cardId)) return { boardId: w.card.boardId, cardId: w.card.cardId };
    }
    return undefined;
  }

  private async cardOpen(boardId: string, cardId: string): Promise<boolean> {
    try {
      return openCard((await this.d.readBoard(boardId)).board, cardId);
    } catch {
      return false;
    }
  }

  private async comment(boardId: string, cardId: string, text: string): Promise<void> {
    try {
      await this.d.updateBoardFrom(
        boardId,
        (b) => {
          const c = b.cards.find((x) => x.id === cardId);
          return c && c.comments.length < BOARD_LIMITS.comments ? [{ op: 'add_comment', cardId, text }] : [];
        },
        { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
      );
    } catch (err) {
      this.d.log?.('main CI watch: could not comment on the card', err instanceof Error ? err.message : err);
    }
  }

  /** The card for a workflow that turned red: the fixer's when it takes it, else one of its own. */
  private async cardFor(p: { id: string; path: string }, branch: string, workflow: string, run: GhWorkflowRun, greenSha: string | undefined): Promise<{ boardId: string; cardId: string } | undefined> {
    if (this.d.fixer) {
      const f = await this.failure(p, branch, workflow, run, greenSha);
      const taken = await this.d.fixer.failing(p.id, p.path, f).catch((err: unknown) => {
        this.d.log?.('main CI watch: the fixer failed', err instanceof Error ? err.message : err);
        return undefined;
      });
      return taken ?? this.addCard(p, { branch, workflow, run, greenSha }, f);
    }
    return this.addCard(p, { branch, workflow, run, greenSha });
  }

  /** The run's failing jobs and the commits since the last green run (from gh and git). */
  private async failure(p: { path: string }, branch: string, workflow: string, run: GhWorkflowRun, greenSha: string | undefined): Promise<MainCiFailure> {
    const jobs = (await this.d.gh.runFailedJobs(p.path, run.id).catch(() => ({ jobs: undefined }))).jobs;
    let commits: MainCiCommit[] | undefined;
    if (greenSha) commits = await this.d.commits(p.path, greenSha, run.headSha, MAIN_CI_MAX_COMMITS + 1).catch(() => undefined);
    const more = !!commits && commits.length > MAIN_CI_MAX_COMMITS;
    return { branch, workflow, run, jobs, commits: commits?.slice(0, MAIN_CI_MAX_COMMITS), greenSha, more };
  }

  /** One card for a workflow that turned red. Returns where it is, or undefined when no board took it. */
  private async addCard(
    p: { id: string; path: string },
    o: { branch: string; workflow: string; run: GhWorkflowRun; greenSha: string | undefined },
    read?: MainCiFailure,
  ): Promise<{ boardId: string; cardId: string } | undefined> {
    const { branch, workflow, run, greenSha } = o;
    let metas: ArtifactMeta[];
    try {
      metas = await this.d.boards();
    } catch (err) {
      this.d.log?.('main CI watch: could not list the boards', err);
      return undefined;
    }
    const meta = pickBoard(metas, p.id, (id) => this.d.autopilotOn(id));
    if (!meta) {
      this.d.log?.('main CI watch: main is red but the project has no board for the card');
      return undefined;
    }
    // Read from gh and git only once a board takes the card (unless the fixer already read them).
    const f = read ?? (await this.failure(p, branch, workflow, run, greenSha));
    const title = mainCiCardTitle(branch, line(workflow));
    const body = mainCiCardBody(f);
    let adopted: string | undefined;
    try {
      const out = await this.d.updateBoardFrom(
        meta.id,
        (b) => {
          // A card for this failure that is still open (made on another computer, or before oIDE forgot): kept, not doubled.
          const done = resolveRoles(b).done;
          const twin = b.cards.find((c) => c.title === title && !done.includes(c.column));
          if (twin) {
            adopted = twin.id;
            return [];
          }
          const column = cardColumn(b);
          if (!column || b.cards.length >= BOARD_LIMITS.cards) return [];
          return [{ op: 'add_card', title, column, body }];
        },
        { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
      );
      const cardId = adopted ?? out?.results[0]?.cardId;
      return cardId ? { boardId: meta.id, cardId } : undefined;
    } catch (err) {
      this.d.log?.('main CI watch: could not add the card', err instanceof Error ? err.message : err);
      return undefined;
    }
  }
}
