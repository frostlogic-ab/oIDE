import { z } from 'zod';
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
import { commitLine, type MainCiCommit } from './main-ci.js';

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
});
export type MainFixTicket = z.infer<typeof Ticket>;

export type MainFixOutcome = 'started' | 'landed' | 'failed' | 'waiting_person';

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
  track(outcome: MainFixOutcome): void;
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

/** A code fence longer than any run of backticks in `text`, so the quoted output cannot end it. */
function fence(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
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
  "oIDE added this card because main fails a declared check, and the person's setting \"Fix main on its own\" approved it. Every other Autopilot start of this project waits for your fix.",
  '- Make the failing checks pass on main with the smallest change you can. Run them in your worktree before you submit: for this card they must pass on your branch (oIDE does not accept "it fails on main too").',
  "- Do not revert other people's work. Only when the failure cannot be fixed otherwise, revert the one merge that broke it (`git revert -m 1 <merge>`), and say in your summary which merge you reverted and why.",
  '- Do not change the checks themselves (`.oide/checks.json`), skip tests or loosen them to make them pass.',
].join('\n');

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

  /**
   * Autopilot: the fixer card waiting on this board, approved by the setting (queued, the setting on, main
   * still failing). Whether it still reads as oIDE wrote it is Autopilot's check (`hash`), on the board it read.
   */
  fixerFor(projectId: string, boardId: string): { cardId: string; hash: string; at: number } | undefined {
    const t = this.ticket(projectId);
    if (!t || t.boardId !== boardId || t.state !== 'queued') return undefined;
    if (!fixMainOn(this.d.settings(), projectId) || !this.d.main.failing(projectId)) return undefined;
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
    this.d.track('started');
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
        this.d.track('waiting_person');
        this.d.notify('info', `The fix for main (${t.checks[0]?.name ?? 'a check'}) is Verified and waits for you to land it. Autopilot holds the other cards until it is on main.`, a.id);
      }
    } else if (t.state === 'waiting_person' && v !== 'verified') this.save(a.projectId, { ...t, state: 'fixing' });
  }

  /** The supervisor's `archived`: merged → landed; discarded → failed. */
  archived(a: AgentSummary): void {
    if (this.disposed) return;
    const t = this.ticket(a.projectId);
    if (!t || t.agentId !== a.id || (t.state !== 'fixing' && t.state !== 'waiting_person')) return;
    if (a.archived?.reason === 'merged') {
      this.save(a.projectId, { ...t, state: 'landed' });
      this.d.track('landed');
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
    this.d.track('failed');
    const check = t.checks[0]?.name ?? 'a check';
    this.d.notify('warning', `oIDE could not fix main on its own: ${why}. Main still fails ${check}, so Autopilot keeps holding. The card is in review with what the agent did; oIDE starts no second fixer for this failure.`, t.agentId);
    void this.d
      .updateBoardFrom(
        t.boardId,
        (b) => {
          const c = b.cards.find((x) => x.id === t.cardId);
          if (!c) return [];
          const r = resolveRoles(b);
          const ops: BoardOp[] = [];
          if (r.inReview && c.column !== r.inReview && !r.done.includes(c.column)) ops.push({ op: 'move_card', cardId: c.id, column: r.inReview });
          if (c.comments.length < BOARD_LIMITS.comments) ops.push({ op: 'add_comment', cardId: c.id, text: `The fixer stopped: ${why}. Main still fails ${check}; Autopilot keeps holding until a person fixes it or it passes.` });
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
        await this.handle(projectId).catch((err: unknown) => this.d.log?.('main fix failed', err instanceof Error ? err.message : err));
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
      if (t.state === 'queued') await this.obsolete(t);
      this.save(projectId, { ...t, state: 'done' });
      return;
    }
    let cur = t;
    if (cur?.state === 'landed') {
      // The fix is on main and main still fails what it was to fix: the fixer failed (never a loop of fixers).
      if (rec.checks.some((c) => cur!.checks.some((x) => x.id === c.id))) return this.fail(projectId, cur, 'main still fails after its fix landed', rec.sha);
      // Something else fails now: that fixer is done, and this is a new failure.
      cur = { ...cur, state: 'done' };
      this.save(projectId, cur);
    }
    // One fixer card open per project: queued, working, waiting for a person, or failed (in review with what
    // it did) until a person closes it.
    if (cur && cur.state !== 'done' && (await this.cardOpen(cur))) return;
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
    const metas = await this.d.boards().catch(() => [] as ArtifactMeta[]);
    // The project's board with Autopilot on (the oldest when several).
    const meta = metas
      .filter((m) => m.kind === 'board' && m.projectId === projectId && this.d.autopilotOn(m.id))
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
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
    let twin = false;
    const out = await this.d
      .updateBoardFrom(
        meta.id,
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
    const card = cardId ? out?.board.cards.find((c) => c.id === cardId) : undefined;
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
}
