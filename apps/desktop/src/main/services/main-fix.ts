import { z } from 'zod';
import type { GhWorkflowRun, RunJob } from '@oide/git';
import {
  BOARD_LIMITS,
  BOARD_OIDE_AUTHOR,
  BOARD_OIDE_AUTHOR_NAME,
  MAIN_FIX_STATES,
  cardContentHash,
  fixMainOn,
  forgeAutoMergeOn,
  isOverBudget,
  landingModeOf,
  mainFixCardTitle,
  resolveRoles,
  type AgentSummary,
  type ArtifactMeta,
  type BoardOp,
  type BoardOpContext,
  type KanbanBoard,
  type MainFixStatus,
  type ProjectCheck,
  type Settings,
} from '@oide/protocol';
import type { MainFailing } from './base-checks.js';
import { commitLine, fence, mainCiCardBody, type MainCiCommit, type MainCiFailure } from './main-ci.js';

/**
 * Fix main on its own (wiki autopilot.md › Fix main on its own; ADR 0037 and ADR 0039 amendments 2026-12-07).
 *
 * When BaseChecksService records main failing a declared check (`onMainChanged`) for a project whose board
 * has Autopilot on, with Settings › Agents › Autopilot › Fix main on its own on for it (the default), and no
 * fixer card of the project is open, oIDE adds one card, author `oide`, at the top of that board's queue:
 * "Fix main: Build fails on 9f5b307", with the failing checks and their commands, the commit, the merges
 * since the check last passed, the first 4 KB of the failing part of its output, and the acceptance criteria.
 *
 * - **Approval by setting.** The card counts as approved by the person's setting, not by a move: the record
 *   that says so is oIDE's own (`ui_state` key `main-fix:<project>`), never the board file, and holds only
 *   while the card reads exactly as oIDE wrote it (`cardContentHash`) and sits in the queue. An edit, by
 *   anyone, makes it an ordinary card a person approves.
 * - **Dispatch.** Autopilot starts it before every other card and despite the `main_failing` hold
 *   (`fixerFor`, `spend`); Pause, the usage ceiling and the account lines still apply, the daily cap and the
 *   review limit do not. One fixer per project at a time: while its card is open, no other is added.
 * - **Outcomes** (from the agent's summaries): its fix merged into main → `landed`, and main is looked at
 *   at once (core: `BaseChecksService.lookNow`); main passes → the fixer is done. Its gate failed after its
 *   rounds, its budget ran out, it errored, it was discarded, or main still fails after its fix landed →
 *   `failed`: the person is told, the hold stays, and no second fixer starts for that failure (the same tip);
 *   a failure on a newer tip may start one once its card is closed. Verified in a project that lands through a
 *   person → `waiting_person` ("fix waiting for you").
 * - **Main passes before it started**: the card gets a comment, leaves the queue for a closed column when the
 *   board has one, and loses its approval.
 *
 * Red CI on main (MainCiWatcher, `ciFailing` / `ciLooked`) goes through the same path: a workflow that turns red
 * on main, with the setting on and a board with Autopilot on, adds the fixer card "Fix main: CI fails on 9f5b307"
 * (the run, its failing jobs, the merges since green and the first 4 KB of `gh run view --log-failed`) instead of
 * the watcher's own card. One fixer for both signals: a fixer already there for the same tip gets the other
 * signal as a comment, and ends only once neither is red. A run whose failed jobs never ran (no runner) or were
 * cancelled starts no fixer (the PR CI rule): the watcher's card, as before. After the fix landed, a red run on
 * a commit that has the fix (its merge commit or a descendant) fails the fixer; CI green moves its card to Shipped.
 *
 * Telemetry `main_fix` (outcome only). Never the project, the check, the commit or the agent.
 */

export const MAIN_FIX_KV_PREFIX = 'main-fix:';
/** Merges listed on the card at most (the rest are counted). */
export const MAIN_FIX_MAX_MERGES = 20;

const Ticket = z.object({
  boardId: z.string().min(1).max(128),
  cardId: z.string().min(1).max(64),
  /** `cardContentHash` of the card as oIDE wrote it: the setting approves only that. */
  hash: z.string().max(128),
  /** The tip found failing when the card was made. */
  sha: z.string().max(64),
  checks: z.array(z.object({ id: z.string().max(100), name: z.string().max(200) })).max(20),
  at: z.number(),
  state: z.enum([...MAIN_FIX_STATES, 'landed', 'done']),
  agentId: z.string().max(128).optional(),
  agentTitle: z.string().max(200).optional(),
  /** The tip the fix failed on: no second fixer for it. */
  failedSha: z.string().max(64).optional(),
  /** Red CI on main this fixer fixes too (or only): the workflows and the run that brought it. */
  ci: z
    .object({
      workflows: z.array(z.string().max(200)).max(20),
      runId: z.number().int(),
      url: z.string().max(2000).optional(),
    })
    .optional(),
  /** Once landed: when, and its merge commit when known (a red CI run on a commit with it fails the fixer). */
  landedAt: z.number().optional(),
  landedSha: z.string().max(64).optional(),
});
export type MainFixTicket = z.infer<typeof Ticket>;

export type MainFixOutcome = 'started' | 'landed' | 'failed' | 'waiting_person';
export type MainFixSource = 'checks' | 'ci' | 'both';

/** What the fixer fixes, for telemetry: the declared checks, main's CI, or both. */
function sourceOf(t: MainFixTicket): MainFixSource {
  return t.checks.length && t.ci ? 'both' : t.ci ? 'ci' : 'checks';
}

export interface MainFixDeps {
  settings(): Pick<Settings, 'agents'>;
  kv: { get<T>(key: string, schema: z.ZodType<T>): T | undefined; set(key: string, value: unknown): void; delete(key: string): void };
  project(id: string): { path: string; trusted: boolean } | undefined;
  /** BaseChecksService: what main fails, the excerpt of its output (handed over once), the last passing commit. */
  main: {
    failing(projectId: string): MainFailing | undefined;
    takeExcerpt(projectId: string, sha: string, checkId: string): string | undefined;
    lastPassing(projectId: string, checkId: string): string | undefined;
  };
  /** Red CI on main (MainCiWatcher and the user's own gh). Without it, CI failures never reach the fixer. */
  ci?: {
    /** Main's CI is red for the project, as last seen. */
    red(projectId: string): boolean;
    /** Every job of a run (`gh run view --json jobs`), undefined when gh cannot tell. */
    runJobs(cwd: string, runId: number): Promise<RunJob[] | undefined>;
    /** The first 4 KB of the failed jobs' log (`gh run view --log-failed`). */
    failedLog(cwd: string, runId: number): Promise<string | undefined>;
    /** `ancestor` is `sha` or an ancestor of it (git), undefined when git cannot tell. */
    contains(cwd: string, ancestor: string, sha: string): Promise<boolean | undefined>;
  };
  /** The project's declared checks (their commands). */
  checks(projectId: string): Promise<{ checks: ProjectCheck[] }>;
  /** First-parent commits after `from` up to `to` (newest first), undefined when git cannot tell. */
  merges(cwd: string, from: string, to: string, max: number): Promise<MainCiCommit[] | undefined>;
  boards(): Promise<ArtifactMeta[]>;
  readBoard(id: string): Promise<{ board: KanbanBoard }>;
  updateBoardFrom(id: string, make: (board: KanbanBoard) => BoardOp[], ctx: BoardOpContext): Promise<{ board: KanbanBoard; results: ReadonlyArray<{ cardId?: string }> } | null>;
  /** The board has Autopilot on (on this machine). */
  autopilotOn(boardId: string): boolean;
  notify(level: 'info' | 'warning', message: string, agentId?: string): void;
  /** `source`: what was red when it was made, or joined it (the declared checks, main's CI, or both). */
  track(outcome: MainFixOutcome, source: MainFixSource): void;
  /** Something Autopilot shows or decides on changed (evaluate again). */
  changed(): void;
  log?(message: string, detail?: unknown): void;
  now?(): number;
}

/** One line of untrusted text: no control characters or line breaks, cut. */
function line(s: string, max = 200): string {
  return [...s]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** The fixer card's body. */
export function mainFixCardBody(o: {
  ref: string;
  sha: string;
  checks: Array<{ name: string; command?: string; excerpt?: string }>;
  passedOn: string | undefined;
  merges: MainCiCommit[] | undefined;
  more?: boolean;
}): string {
  const branch = line(o.ref.replace(/^origin\//, ''), 100);
  const out: string[] = [
    `oIDE found ${o.checks.length === 1 ? 'a declared check' : 'declared checks'} failing on \`${branch}\` at \`${o.sha.slice(0, 12)}\`. Autopilot holds every other start for this project until ${o.checks.length === 1 ? 'it passes' : 'they pass'} there again.`,
    '',
    '## Failing checks',
    '',
  ];
  for (const c of o.checks) out.push(`- **${line(c.name, 100)}**${c.command ? `: \`${line(c.command, 300).replace(/`/g, "'")}\`` : ''}`);
  out.push('', `## Merged since it last passed`, '');
  if (!o.passedOn) out.push(`oIDE has not seen ${o.checks.length === 1 ? 'this check' : 'these checks'} pass on \`${branch}\` since it started: look at the latest merges (\`git log --first-parent ${o.sha.slice(0, 12)}\`).`);
  else if (o.merges === undefined) out.push(`oIDE could not read them from git (\`${o.passedOn.slice(0, 12)}..${o.sha.slice(0, 12)}\`).`);
  else if (!o.merges.length) out.push(`Nothing: it passed on \`${o.passedOn.slice(0, 12)}\`, which is not before this commit. It may be flaky or depend on something outside the repository.`);
  else {
    for (const c of o.merges) out.push(`- ${commitLine(c)}`);
    if (o.more) out.push(`- … and more (\`git log --first-parent ${o.passedOn.slice(0, 12)}..${o.sha.slice(0, 12)}\`)`);
  }
  for (const c of o.checks) {
    if (!c.excerpt) continue;
    const f = fence(c.excerpt);
    out.push('', `## Output of ${line(c.name, 100)} (the failing part)`, '', `${f}text`, c.excerpt, f);
  }
  out.push('', '## Acceptance criteria', '');
  for (const c of o.checks) out.push(`- [ ] ${line(c.name, 100)} passes on \`${branch}\`.`);
  out.push('- [ ] No other declared check breaks.');
  const text = out.join('\n');
  return text.length > BOARD_LIMITS.body ? `${text.slice(0, BOARD_LIMITS.body - 200)}\n\n[…cut: run the checks to see the rest]` : text;
}

/**
 * What the fixer agent is asked on top of its card (the card's goal): the smallest change that makes the
 * failing checks pass on main, and no revert of other people's work unless nothing else can fix it.
 */
export const MAIN_FIX_GOAL = [
  '## You are fixing main',
  '',
  "oIDE added this card because main fails a declared check or its CI on GitHub, and the person's setting \"Fix main on its own\" approved it. Other work waits for your fix: Autopilot's starts while a declared check fails, the forge's auto-merge while CI is red.",
  '- Make the failing checks (or CI jobs) pass on main with the smallest change you can. Run them in your worktree before you submit (for a CI job, the commands its log shows): for this card they must pass on your branch (oIDE does not accept "it fails on main too").',
  "- Do not revert other people's work. Only when the failure cannot be fixed otherwise, revert the one merge that broke it (`git revert -m 1 <merge>`), and say in your summary which merge you reverted and why.",
  '- Do not change the checks themselves (`.oide/checks.json`), skip tests or loosen them to make them pass.',
].join('\n');

/** What the fixer fixes, for its messages: the first failing check, else the CI workflow. */
function what(t: MainFixTicket): string {
  return t.checks[0]?.name ?? t.ci?.workflows[0] ?? 'a check';
}

/** What waits for the fixer: Autopilot's starts (a declared check fails), else the forge's auto-merge (CI only). */
function holder(t: MainFixTicket): string {
  return t.checks.length ? 'Autopilot keeps holding' : 'the auto-merge keeps holding';
}

/** The comment on a fixer card when red CI on main joins it (one fixer for both signals). */
export function mainFixCiJoinComment(f: Pick<MainCiFailure, 'branch' | 'workflow' | 'run' | 'jobs'>): string {
  const jobs = f.jobs?.length ? `: ${f.jobs.slice(0, 5).map((j) => line(j.name, 100)).join(', ')}${f.jobs.length > 5 ? ', …' : ''}` : '';
  return `CI on \`${line(f.branch, 100)}\` fails on this commit too: ${line(f.workflow, 100)}${jobs}.${f.run.url ? ` ${f.run.url}` : ''} This fixer fixes both.`;
}

/** The comment on a fixer card when the local checks find main failing on the same commit (one fixer for both). */
export function mainFixChecksJoinComment(checks: ReadonlyArray<{ name: string }>): string {
  return `oIDE's declared checks fail on this commit too: ${checks.map((c) => line(c.name, 100)).join(', ')}. This fixer fixes both.`;
}

/** A fixer that has not ended: its card waits, its agent works, or it waits for a person. */
function active(t: MainFixTicket | undefined): t is MainFixTicket {
  return !!t && (t.state === 'queued' || t.state === 'fixing' || t.state === 'waiting_person');
}

/** A card that is on the board and not in a done column. */
function openCard(board: KanbanBoard, cardId: string): boolean {
  const c = board.cards.find((x) => x.id === cardId);
  return !!c && !resolveRoles(board).done.includes(c.column);
}

/** The board's Priority select and its first-ranked option (P0 before P1), for "at the top of the queue". */
function topPriority(board: KanbanBoard): Record<string, string> {
  const prop = board.properties.find((p) => p.type === 'select' && p.name.trim().toLowerCase() === 'priority');
  const opts = prop?.options ?? [];
  if (!prop || !opts.length) return {};
  const numeric = opts.every((o) => /^p\d+$/i.test(o.name.trim()));
  const top = numeric ? [...opts].sort((a, b) => Number(a.name.trim().slice(1)) - Number(b.name.trim().slice(1)))[0]! : opts[0]!;
  return { [prop.name]: top.name };
}

export class MainFixService {
  private readonly busy = new Set<string>();
  private readonly again = new Set<string>();
  /** One change at a time per project, whichever signal brought it (base checks or CI). */
  private readonly locks = new Map<string, Promise<void>>();
  private disposed = false;

  constructor(private readonly d: MainFixDeps) {}

  private get now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private key(projectId: string): string {
    return `${MAIN_FIX_KV_PREFIX}${projectId}`;
  }

  ticket(projectId: string): MainFixTicket | undefined {
    return this.d.kv.get(this.key(projectId), Ticket);
  }

  private save(projectId: string, t: MainFixTicket): void {
    this.d.kv.set(this.key(projectId), t);
    this.d.changed();
  }

  dispose(): void {
    this.disposed = true;
  }

  private async serial<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(projectId) ?? Promise.resolve();
    let release!: () => void;
    const tail = prev.then(() => new Promise<void>((r) => (release = r)));
    this.locks.set(projectId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(projectId) === tail) this.locks.delete(projectId);
    }
  }

  /** What the fixer fixes is still red: a declared check it was for fails on main, or main's CI. */
  private stillRed(projectId: string, t: MainFixTicket): boolean {
    return (t.checks.length > 0 && !!this.d.main.failing(projectId)) || (!!t.ci && !!this.d.ci?.red(projectId));
  }

  /**
   * Autopilot: the fixer card waiting on this board, approved by the setting (queued, the setting on, main
   * still failing). Whether it still reads as oIDE wrote it is Autopilot's check (`hash`), on the board it read.
   */
  fixerFor(projectId: string, boardId: string): { cardId: string; hash: string; at: number } | undefined {
    const t = this.ticket(projectId);
    if (!t || t.boardId !== boardId || t.state !== 'queued') return undefined;
    if (!fixMainOn(this.d.settings(), projectId) || !this.stillRed(projectId, t)) return undefined;
    return { cardId: t.cardId, hash: t.hash, at: t.at };
  }

  /** The setting's approvals on a board, for the card panel ("Approved by setting: Fix main on its own"). */
  approvals(projectId: string | undefined, boardId: string, board: KanbanBoard): Record<string, { at: number; state: 'approved' | 'changed'; by: 'setting' }> {
    if (!projectId) return {};
    const t = this.ticket(projectId);
    if (!t || t.boardId !== boardId || t.state !== 'queued' || !fixMainOn(this.d.settings(), projectId)) return {};
    const card = board.cards.find((c) => c.id === t.cardId);
    const queue = resolveRoles(board).queue;
    if (!card || !queue || card.column !== queue) return {};
    return { [card.id]: { at: t.at, state: cardContentHash(card) === t.hash ? 'approved' : 'changed', by: 'setting' } };
  }

  /** Spend the setting's approval (one start): true only while the fixer is still queued for that card. */
  spend(projectId: string, cardId: string): boolean {
    const t = this.ticket(projectId);
    if (!t || t.cardId !== cardId || t.state !== 'queued') return false;
    // Fixing from now on (the agent's id follows in `started`): a crash after this never starts a second one.
    this.d.kv.set(this.key(projectId), { ...t, state: 'fixing' } satisfies MainFixTicket);
    return true;
  }

  /** Autopilot spent the approval but the agent could not start: no retry on its own (the person was told). */
  startFailed(projectId: string): void {
    const t = this.ticket(projectId);
    if (t && t.state === 'fixing' && !t.agentId) this.fail(projectId, t, 'its agent could not be started');
  }

  /** Autopilot started the fixer agent. */
  started(projectId: string, agent: Pick<AgentSummary, 'id' | 'title'>): void {
    const t = this.ticket(projectId);
    if (!t) return;
    this.save(projectId, { ...t, state: 'fixing', agentId: agent.id, agentTitle: agent.title.slice(0, 200) });
    this.d.track('started', sourceOf(t));
  }

  /** What the status bar shows for the project's fixer, while there is one (not after it is done). */
  status(projectId: string): MainFixStatus | undefined {
    const t = this.ticket(projectId);
    if (!t || t.state === 'done') return undefined;
    // Landed: Autopilot still holds until main is looked at again; the fix is in.
    const state = t.state === 'landed' ? 'fixing' : t.state;
    if (state === 'queued' && !fixMainOn(this.d.settings(), projectId)) return undefined;
    return { state, cardId: t.cardId, ...(t.agentId ? { agentId: t.agentId } : {}), ...(t.agentTitle ? { agentTitle: t.agentTitle } : {}) };
  }

  /** The agent is a fixer of a failing main (its spec's mark). */
  static isFixer(spec: { autopilot?: { mainFix?: true } } | undefined): boolean {
    return spec?.autopilot?.mainFix === true;
  }

  /** The project lands Verified work through a person: Manual, or Pull request without the forge's auto-merge. */
  private landsThroughPerson(projectId: string): boolean {
    const s = this.d.settings() as Settings;
    const mode = landingModeOf(s, projectId);
    if (mode === 'merge_main') return false;
    if (mode === 'pull_request') return !forgeAutoMergeOn(s, projectId);
    return true;
  }

  // ---------------------------------------------------------------- the agent

  /** A summary of any agent (the supervisor's `summary`): only the project's fixer matters. */
  observe(a: AgentSummary): void {
    if (this.disposed) return;
    const t = this.ticket(a.projectId);
    if (!t || t.agentId !== a.id || (t.state !== 'fixing' && t.state !== 'waiting_person')) return;
    if (a.archived) return this.archived(a);
    const v = a.verification?.state;
    if (v === 'failed') return this.fail(a.projectId, t, 'its verification gate failed after its rounds');
    if (isOverBudget(a)) return this.fail(a.projectId, t, 'it used up its budget per card');
    if (a.status === 'error') return this.fail(a.projectId, t, 'it stopped with an error');
    if (v === 'verified' && a.status === 'ready-for-review' && this.landsThroughPerson(a.projectId)) {
      if (t.state !== 'waiting_person') {
        this.save(a.projectId, { ...t, state: 'waiting_person' });
        this.d.track('waiting_person', sourceOf(t));
        this.d.notify('info', `The fix for main (${what(t)}) is Verified and waits for you to land it. ${t.checks.length ? 'Autopilot holds the other cards' : 'The auto-merge holds the other work'} until it is on main.`, a.id);
      }
    } else if (t.state === 'waiting_person' && v !== 'verified') this.save(a.projectId, { ...t, state: 'fixing' });
  }

  /** The supervisor's `archived`: merged → landed; discarded → failed. */
  archived(a: AgentSummary): void {
    if (this.disposed) return;
    const t = this.ticket(a.projectId);
    if (!t || t.agentId !== a.id || (t.state !== 'fixing' && t.state !== 'waiting_person')) return;
    if (a.archived?.reason === 'merged') {
      const landedSha = a.archived.mergeCommit ?? a.pr?.mergeCommit;
      this.save(a.projectId, { ...t, state: 'landed', landedAt: this.now, ...(landedSha && /^[0-9a-f]{7,64}$/i.test(landedSha) ? { landedSha: landedSha.toLowerCase() } : {}) });
      this.d.track('landed', sourceOf(t));
      return;
    }
    this.fail(a.projectId, t, 'it was discarded');
  }

  /** The supervisor's `removed` (deleted from the Wall). */
  removed(agentId: string, projectId: string | undefined): void {
    if (this.disposed || !projectId) return;
    const t = this.ticket(projectId);
    if (t && t.agentId === agentId && (t.state === 'fixing' || t.state === 'waiting_person')) this.fail(projectId, t, 'it was removed');
  }

  private fail(projectId: string, t: MainFixTicket, why: string, sha?: string): void {
    const failedSha = sha ?? this.d.main.failing(projectId)?.sha ?? t.sha;
    this.save(projectId, { ...t, state: 'failed', failedSha });
    this.d.track('failed', sourceOf(t));
    const check = what(t);
    this.d.notify('warning', `oIDE could not fix main on its own: ${why}. Main still fails ${check}, so ${holder(t)}. The card is in review with what the agent did; oIDE starts no second fixer for this failure.`, t.agentId);
    void this.d
      .updateBoardFrom(
        t.boardId,
        (b) => {
          const c = b.cards.find((x) => x.id === t.cardId);
          if (!c) return [];
          const r = resolveRoles(b);
          const ops: BoardOp[] = [];
          // A landed fix's card was Shipped on its merge (board-follow): back to review, so it stays open until a person
          // closes it (no second fixer starts while it is open).
          if (r.inReview && c.column !== r.inReview && (!r.done.includes(c.column) || t.state === 'landed')) ops.push({ op: 'move_card', cardId: c.id, column: r.inReview });
          if (c.comments.length < BOARD_LIMITS.comments) ops.push({ op: 'add_comment', cardId: c.id, text: `The fixer stopped: ${why}. Main still fails ${check}; ${holder(t)} until a person fixes it or it passes.` });
          return ops;
        },
        { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
      )
      .catch((err: unknown) => this.d.log?.('main fix: could not update the card', err instanceof Error ? err.message : err));
  }

  // ---------------------------------------------------------------- main's state

  /** BaseChecksService's `onMainChanged`: add the fixer card, or end the fixer. Serial per project. */
  async mainChanged(projectId: string): Promise<void> {
    if (this.disposed) return;
    if (this.busy.has(projectId)) {
      this.again.add(projectId);
      return;
    }
    this.busy.add(projectId);
    try {
      do {
        this.again.delete(projectId);
        await this.serial(projectId, () => this.handle(projectId)).catch((err: unknown) => this.d.log?.('main fix failed', err instanceof Error ? err.message : err));
      } while (this.again.has(projectId) && !this.disposed);
    } finally {
      this.busy.delete(projectId);
    }
  }

  private async cardOpen(t: MainFixTicket): Promise<boolean> {
    try {
      return openCard((await this.d.readBoard(t.boardId)).board, t.cardId);
    } catch {
      return false;
    }
  }

  private async handle(projectId: string): Promise<void> {
    const rec = this.d.main.failing(projectId);
    const t = this.ticket(projectId);
    if (!rec) {
      if (!t || t.state === 'done' || t.state === 'failed') return;
      // Main's CI is still red: the fixer goes on for that (it ends once CI is green, `ciLooked`).
      if (t.ci && this.d.ci?.red(projectId)) return;
      await this.end(t);
      this.save(projectId, { ...t, state: 'done' });
      return;
    }
    let cur = t;
    if (cur?.state === 'landed') {
      // The fix is on main and main still fails what it was to fix: the fixer failed (never a loop of fixers).
      if (rec.checks.some((c) => cur!.checks.some((x) => x.id === c.id))) return this.fail(projectId, cur, 'main still fails after its fix landed', rec.sha);
      // A fix for red CI waits for CI's word on it (`ciLooked`): the new failure waits until it is done or failed.
      if (cur.ci && this.d.ci?.red(projectId)) return;
      // Something else fails now: that fixer is done, and this is a new failure.
      cur = { ...cur, state: 'done' };
      this.save(projectId, cur);
    }
    // One fixer card open per project: queued, working, waiting for a person, or failed (in review with what
    // it did) until a person closes it.
    if (cur && cur.state !== 'done' && (await this.cardOpen(cur))) {
      // One fixer for both signals: a fixer for red CI on this same commit fixes the failing checks too.
      if (active(cur) && cur.sha === rec.sha) await this.joinChecks(projectId, cur, rec);
      return;
    }
    // No second fixer for the same failure.
    if (cur?.failedSha === rec.sha) return;
    if (!fixMainOn(this.d.settings(), projectId)) return;
    const p = this.d.project(projectId);
    if (!p?.trusted) return;
    // Only checks that failed on the code (not ones oIDE could not run on main: that is the machine).
    const checks = rec.checks.filter((c) => !rec.unanswered?.[c.id]);
    if (!checks.length) return;
    await this.addCard(projectId, p.path, rec, checks);
  }

  /** Nothing the fixer fixes is red any more: a card still queued is obsolete; a landed fix's card is Shipped. */
  private async end(t: MainFixTicket): Promise<void> {
    if (t.state === 'queued') await this.obsolete(t);
    else if (t.state === 'landed') await this.ship(t);
  }

  /** The fix landed and main is green: its card goes to the board's Shipped column (when it is not done already). */
  private async ship(t: MainFixTicket): Promise<void> {
    await this.d
      .updateBoardFrom(
        t.boardId,
        (b) => {
          const c = b.cards.find((x) => x.id === t.cardId);
          const r = resolveRoles(b);
          if (!c || r.done.includes(c.column)) return [];
          const shipped = b.columns.find((col) => r.done.includes(col.id) && /shipped|done|merged|released/i.test(col.name))?.id ?? r.done[0];
          return shipped ? [{ op: 'move_card', cardId: c.id, column: shipped }] : [];
        },
        { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
      )
      .catch((err: unknown) => this.d.log?.('main fix: could not ship the card', err instanceof Error ? err.message : err));
  }

  private async comment(t: Pick<MainFixTicket, 'boardId' | 'cardId'>, text: string): Promise<void> {
    await this.d
      .updateBoardFrom(
        t.boardId,
        (b) => {
          const c = b.cards.find((x) => x.id === t.cardId);
          return c && c.comments.length < BOARD_LIMITS.comments ? [{ op: 'add_comment', cardId: c.id, text }] : [];
        },
        { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
      )
      .catch((err: unknown) => this.d.log?.('main fix: could not comment on the card', err instanceof Error ? err.message : err));
  }

  /** The local checks fail on the commit a CI fixer works on: it fixes them too (said once per check). */
  private async joinChecks(projectId: string, t: MainFixTicket, rec: MainFailing): Promise<void> {
    const added = rec.checks.filter((c) => !rec.unanswered?.[c.id] && !t.checks.some((x) => x.id === c.id));
    if (!added.length) return;
    const checks = [...t.checks, ...added.map((c) => ({ id: c.id.slice(0, 100), name: c.name.slice(0, 200) }))].slice(0, 20);
    this.save(projectId, { ...t, checks });
    await this.comment(t, mainFixChecksJoinComment(added));
  }

  /** Main passes before the fixer started: say so on the card, and take it out of the queue. */
  private async obsolete(t: MainFixTicket): Promise<void> {
    await this.d
      .updateBoardFrom(
        t.boardId,
        (b) => {
          const c = b.cards.find((x) => x.id === t.cardId);
          if (!c) return [];
          const r = resolveRoles(b);
          // A closed column (Won't do): a done column that is not the first one named like Shipped.
          const closed = b.columns.find((col) => r.done.includes(col.id) && !/shipped|done|merged|released/i.test(col.name));
          const ops: BoardOp[] = [];
          if (c.comments.length < BOARD_LIMITS.comments) ops.push({ op: 'add_comment', cardId: c.id, text: 'Main passes again before a fixer started: nothing to fix.' });
          if (closed && c.column === r.queue) ops.push({ op: 'move_card', cardId: c.id, column: closed.id });
          return ops;
        },
        { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
      )
      .catch((err: unknown) => this.d.log?.('main fix: could not close the card', err instanceof Error ? err.message : err));
  }

  private async addCard(projectId: string, projectPath: string, rec: MainFailing, checks: Array<{ id: string; name: string }>): Promise<void> {
    const meta = await this.autopilotBoard(projectId);
    if (!meta) return;
    const declared = (await this.d.checks(projectId).catch(() => ({ checks: [] as ProjectCheck[] }))).checks;
    const first = checks[0]!;
    const passedOn = this.d.main.lastPassing(projectId, first.id);
    let merges: MainCiCommit[] | undefined;
    if (passedOn) merges = await this.d.merges(projectPath, passedOn, rec.sha, MAIN_FIX_MAX_MERGES + 1).catch(() => undefined);
    const title = mainFixCardTitle(first.name, rec.sha);
    const body = mainFixCardBody({
      ref: rec.ref,
      sha: rec.sha,
      checks: checks.map((c) => {
        const excerpt = this.d.main.takeExcerpt(projectId, rec.sha, c.id);
        const command = declared.find((x) => x.id === c.id)?.command;
        return { name: c.name, ...(command ? { command } : {}), ...(excerpt ? { excerpt } : {}) };
      }),
      passedOn,
      merges: merges?.slice(0, MAIN_FIX_MAX_MERGES),
      more: !!merges && merges.length > MAIN_FIX_MAX_MERGES,
    });
    const card = await this.addQueueCard(meta.id, title, body);
    if (!card) return;
    this.save(projectId, {
      boardId: meta.id,
      cardId: card.id,
      hash: cardContentHash(card),
      sha: rec.sha,
      checks: checks.slice(0, 20).map((c) => ({ id: c.id.slice(0, 100), name: c.name.slice(0, 200) })),
      at: this.now,
      state: 'queued',
    });
    this.d.log?.('main fix: added the fixer card', { project: projectId, board: meta.id, sha: rec.sha.slice(0, 12) });
  }

  /** The project's board with Autopilot on (the oldest when several). */
  private async autopilotBoard(projectId: string): Promise<ArtifactMeta | undefined> {
    const metas = await this.d.boards().catch(() => [] as ArtifactMeta[]);
    return metas
      .filter((m) => m.kind === 'board' && m.projectId === projectId && this.d.autopilotOn(m.id))
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
  }

  /** The fixer card at the top of the queue, author oIDE, Priority first-ranked. Undefined when the board did not take it. */
  private async addQueueCard(boardId: string, title: string, body: string) {
    let twin = false;
    const out = await this.d
      .updateBoardFrom(
        boardId,
        (b) => {
          const queue = resolveRoles(b).queue;
          if (!queue || b.cards.length >= BOARD_LIMITS.cards) return [];
          // A card with this title that is still open, not oIDE's record: never adopted (anyone can write a title).
          if (b.cards.some((c) => c.title === title && openCard(b, c.id))) {
            twin = true;
            return [];
          }
          return [{ op: 'add_card', title, column: queue, index: 0, body, props: topPriority(b) }];
        },
        { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
      )
      .catch((err: unknown) => {
        this.d.log?.('main fix: could not add the card', err instanceof Error ? err.message : err);
        return null;
      });
    if (twin) this.d.log?.('main fix: an open card already has the fixer card title; none added');
    const cardId = out?.results[0]?.cardId;
    return cardId ? out?.board.cards.find((c) => c.id === cardId) : undefined;
  }

  // ---------------------------------------------------------------- red CI on main

  /**
   * MainCiWatcher: a workflow turned red on main. Returns the fixer card it went to (added, or one already there
   * for the same commit), or undefined: the watcher adds its own card, as before (the setting is off, no board
   * with Autopilot on, the failed jobs never ran or were cancelled, or a fixer works on another failure). A run that
   * failed only on jobs no runner took rarely gets here: the watcher passes over it (`failedOnlyWithoutRunner`).
   */
  async ciFailing(projectId: string, cwd: string, f: MainCiFailure): Promise<{ boardId: string; cardId: string } | undefined> {
    if (this.disposed || !this.d.ci || !fixMainOn(this.d.settings(), projectId) || !this.d.project(projectId)?.trusted) return undefined;
    return this.serial(projectId, async () => {
      // Jobs that never ran (no runner) or were cancelled say nothing about the code: no fixer (the PR CI rule).
      if (!(await this.ranAndFailed(cwd, f.run))) return undefined;
      const t = this.ticket(projectId);
      // One fixer for both signals: the fixer for this same commit (working, landed, or failed and in review) takes it.
      if (t && t.sha === f.run.headSha && (t.state !== 'done' || t.landedAt !== undefined)) {
        const workflows = [...new Set([...(t.ci?.workflows ?? []), line(f.workflow)])].slice(0, 20);
        if (t.state !== 'done') this.save(projectId, { ...t, ci: { workflows, runId: f.run.id, ...(f.run.url ? { url: f.run.url } : {}) } });
        await this.comment(t, mainFixCiJoinComment(f));
        return { boardId: t.boardId, cardId: t.cardId };
      }
      // A fix landed for another commit: a red run on a commit that has it fails that fixer (never a second one, never
      // a loop); a run on a commit without it waits for CI to run on the fix. Either way the fixer's card takes it.
      // (Asked before `ciLooked`, and its card may already be Shipped by board-follow.)
      if (t?.state === 'landed') {
        if (await this.carriesFix(cwd, t, f.run)) this.fail(projectId, t, 'CI on main still fails after its fix landed', f.run.headSha);
        return { boardId: t.boardId, cardId: t.cardId };
      }
      // One fixer per project: one for another failure is still open (the watcher's card lets a person decide).
      if (t && t.state !== 'done' && (await this.cardOpen(t))) return undefined;
      // No second fixer for the same failure.
      if (t?.failedSha === f.run.headSha) return undefined;
      const meta = await this.autopilotBoard(projectId);
      if (!meta) return undefined;
      const log = await this.d.ci!.failedLog(cwd, f.run.id).catch(() => undefined);
      const title = mainFixCardTitle(line(f.workflow), f.run.headSha);
      const card = await this.addQueueCard(meta.id, title, mainCiCardBody({ ...f, ...(log ? { log } : {}) }));
      if (!card) return undefined;
      this.save(projectId, {
        boardId: meta.id,
        cardId: card.id,
        hash: cardContentHash(card),
        sha: f.run.headSha,
        checks: [],
        ci: { workflows: [line(f.workflow)], runId: f.run.id, ...(f.run.url ? { url: f.run.url } : {}) },
        at: this.now,
        state: 'queued',
      });
      this.d.log?.('main fix: added the fixer card for red CI', { project: projectId, board: meta.id, sha: f.run.headSha.slice(0, 12) });
      return { boardId: meta.id, cardId: card.id };
    });
  }

  /**
   * MainCiWatcher, after each look: the workflows red on main now. None: CI is green again, and a fixer for it
   * ends (Shipped when it landed). Red on a commit that has the landed fix: the fixer failed (no loop of fixers).
   */
  async ciLooked(projectId: string, cwd: string, red: ReadonlyArray<{ workflow: string; run: GhWorkflowRun }>): Promise<void> {
    if (this.disposed) return;
    let ended = false;
    await this.serial(projectId, async () => {
      const t = this.ticket(projectId);
      if (!t?.ci || t.state === 'done' || t.state === 'failed') return;
      if (!red.length) {
        // A declared check it was for still fails: the fixer goes on for that.
        if (t.checks.length && this.d.main.failing(projectId)) {
          const { ci: _ci, ...rest } = t;
          this.save(projectId, rest);
          return;
        }
        await this.end(t);
        this.save(projectId, { ...t, state: 'done' });
        ended = true;
        return;
      }
      if (t.state !== 'landed') return;
      for (const r of red) {
        if (await this.carriesFix(cwd, t, r.run)) return this.fail(projectId, t, 'CI on main still fails after its fix landed', r.run.headSha);
      }
    });
    // A failing check that waited for this fixer to end gets its own now.
    if (ended && this.d.main.failing(projectId)) void this.mainChanged(projectId);
  }

  /** The run failed on the code: a job that ran (it has steps) failed or timed out. A run gh cannot read counts. */
  private async ranAndFailed(cwd: string, run: GhWorkflowRun): Promise<boolean> {
    if (run.conclusion === 'startup_failure') return false;
    const jobs = await this.d.ci!.runJobs(cwd, run.id).catch(() => undefined);
    if (!jobs) return true;
    return jobs.some((j) => (j.conclusion === 'failure' || j.conclusion === 'timed_out') && j.steps > 0);
  }

  /** The run is on a commit that has the landed fix: its merge commit or a descendant (else: a newer commit, run after it landed). */
  private async carriesFix(cwd: string, t: MainFixTicket, run: GhWorkflowRun): Promise<boolean> {
    if (t.landedSha) return run.headSha === t.landedSha || (await this.d.ci!.contains(cwd, t.landedSha, run.headSha).catch(() => undefined)) === true;
    const created = Date.parse(run.createdAt);
    return run.headSha !== t.sha && t.landedAt !== undefined && Number.isFinite(created) && created >= t.landedAt;
  }
}
