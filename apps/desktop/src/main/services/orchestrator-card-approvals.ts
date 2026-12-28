import {
  blockersOf,
  cardContentHash,
  cardsConfirmLabel,
  cardsConfirmSpoken,
  countBucket,
  parseBoard,
  resolveRoles,
  type AutopilotStatus,
  type BoardCard,
  type CardApproval,
  type CardsApproveAnswer,
  type CardsApproveInput,
  type CardsApproveOutcome,
  type CardsApproveTracked,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  type CountBucket,
  type IpcResult,
  type KanbanBoard,
} from '@oide/protocol';
import { withoutInternalIds } from '../voice/kokoro-text.js';
import type { ConfirmResult } from './orchestrator-approvals.js';
import type { OrchestratorDriveService } from './orchestrator-drive.js';

/**
 * `cards_approve` (ADR 0037 amendment 2026-12-22, wiki orchestrator.md › Voice approvals): the orchestrator approves
 * board cards for the person.
 *
 * - Only in a turn the person's words started: a turn one of oIDE's notices woke approves nothing, Bypass or not.
 * - Only what the orchestrator read: each card must still hash (`cardContentHash`) as it did at the board `version` it
 *   names, before the countdown and again after it. One card that changed stops the whole call.
 * - One countdown for the call (`ConfirmationService`), with the titles on the pill; the voice says the title of one card, or how many.
 * - `say` and each `reason` hold no id, since the orchestrator may repeat them aloud: `cardId` and `readAgain` do.
 * - In drive mode the window opens the board on the first card to approve before the countdown, and that card pulses
 *   once approved. While the person has the window it goes on as in background, countdown included. Background mode never moves the window.
 * - The approvals are written by the window's own commands (`artifacts.boardApply`, `artifacts.boardApprove`), which
 *   check the same hash under the board's lock. Nothing here writes one.
 */
export interface OrchestratorCardApprovalsDeps {
  /** The running turn was started by the person's words (`OrchestratorService.turnFromPerson`). */
  turnFromPerson(): boolean;
  readBoard(id: string): Promise<{ board: KanbanBoard }>;
  /** `board.json` as it was at a version; throws when that version is no longer kept. */
  readVersion(id: string, version: number): Promise<string>;
  /** The window's router (`ctx.invoke`). */
  dispatch(request: { command: string; input?: unknown }): Promise<IpcResult<unknown>>;
  /** The approval countdown (`ConfirmationService.confirm` for a command): the pill's label, and what the voice says. */
  confirm(label: string, spoken: string, signal?: AbortSignal): Promise<ConfirmResult>;
  /** Drive or background, as `oide_invoke` (wiki orchestrator.md › Drive or background). Unset: always background. */
  drive?: Pick<OrchestratorDriveService, 'modeFor' | 'before' | 'after'>;
  track?(props: { outcome: CardsApproveTracked; cards: CountBucket }): void;
}

/** Refused outright, before any card is looked at: the reason, for the orchestrator. */
export class CardsApproveRefused extends Error {
  constructor(
    message: string,
    readonly outcome: 'not-asked' | 'refused' = 'refused',
  ) {
    super(message);
  }
}

export const NOT_ASKED_REFUSAL =
  "Nothing was approved: the person did not start this turn (one of oIDE's notices or a subagent's report did). Ask them in your reply whether to approve these cards, and call cards_approve in the turn their answer starts.";

/** Where one card stands: to approve (and how), or its answer already. */
type Standing = { approve: 'move' | 'in-place'; ready: boolean } | { result: 'already-approved' } | { result: 'not-approved'; reason: string };

interface Look {
  board: KanbanBoard;
  /** The queue column's id. */
  queue: string;
  /** Cards that no longer read as they did at the version the orchestrator read (or are gone). */
  changed: string[];
  standing: Map<string, Standing>;
}

const NOTHING_ELSE = 'Another card changed since you read it, so nothing was approved.';

const COUNTDOWN_LINES: Record<Exclude<ConfirmResult, 'allowed'>, { reason: string; say: string }> = {
  cancelled: { reason: 'The person cancelled it.', say: 'Cancelled: the person stopped it, and nothing was approved. Do not try again; ask what they want.' },
  'denied-no-ui': { reason: 'Nobody could see the countdown.', say: 'Nothing was approved: no oIDE window was open to show the countdown, and no voice session could say it. Say so.' },
  aborted: { reason: 'The call was cancelled.', say: 'Nothing was approved: the call was cancelled before it ran.' },
};

export class OrchestratorCardApprovals {
  constructor(private readonly d: OrchestratorCardApprovalsDeps) {}

  /** Approve the cards. Throws `CardsApproveRefused` when the call is refused outright. */
  async approve(input: CardsApproveInput, signal?: AbortSignal): Promise<CardsApproveAnswer> {
    const ids = [...new Set(input.cardIds)];
    const track = (outcome: CardsApproveTracked) => this.d.track?.({ outcome, cards: countBucket(ids.length) });
    try {
      const answer = await this.run(input, ids, signal);
      track(answer.outcome);
      return answer;
    } catch (err) {
      track(err instanceof CardsApproveRefused ? err.outcome : 'refused');
      throw err;
    }
  }

  private async run(input: CardsApproveInput, ids: string[], signal?: AbortSignal): Promise<CardsApproveAnswer> {
    if (!this.d.turnFromPerson()) throw new CardsApproveRefused(NOT_ASKED_REFUSAL, 'not-asked');
    const { boardId, asIs = false } = input;

    // What the orchestrator read. A version that is gone (or never was) leaves nothing to compare with.
    const seen = await this.hashesAt(boardId, input.version);
    const before = await this.look(boardId, ids, seen, asIs);
    if (!seen) return this.changed(before.board, ids, ids, `Version ${input.version} of the board is not kept any more, so oIDE cannot tell whether the cards changed.`);
    if (before.changed.length) return this.changed(before.board, ids, before.changed);

    const named = ids.filter((id) => isToApprove(before.standing.get(id)));
    if (!named.length) return this.answer(boardId, before.board, ids, before.standing);

    // Drive mode: the board opens on the card before the countdown names it.
    const mode = this.d.drive?.modeFor(input.mode) ?? 'background';
    await this.d.drive?.before(mode, { to: 'artifact', artifactId: boardId, cardId: named[0]! });

    const sentBack = named.filter((id) => overrides(before.standing.get(id))).length;
    const titles = named.map((id) => cardOf(before.board, id)!.title);
    const result = await this.d.confirm(cardsConfirmLabel(titles, sentBack), cardsConfirmSpoken(titles, sentBack), signal);
    const ended: Exclude<ConfirmResult, 'allowed'> | undefined = result !== 'allowed' ? result : signal?.aborted ? 'aborted' : undefined;
    if (ended) {
      const { reason, say } = COUNTDOWN_LINES[ended];
      return { outcome: ended, cards: ids.map((id) => cardAnswer(before.board, id, isToApprove(before.standing.get(id)) ? { result: 'not-approved', reason } : before.standing.get(id)!)), say };
    }

    // The countdown took seconds: the cards must still read the same.
    const now = await this.look(boardId, ids, seen, asIs);
    if (now.changed.length) return this.changed(now.board, ids, now.changed);
    const done = new Map(now.standing);
    // The person saw only the cards the pill named: one that became approvable since waits for another call.
    for (const id of ids) {
      if (isToApprove(done.get(id)) && !named.includes(id)) done.set(id, { result: 'not-approved', reason: 'It moved while the countdown ran, so the person did not see it named. Call cards_approve again for it.' });
      else if (overrides(done.get(id)) && !overrides(before.standing.get(id))) done.set(id, { result: 'not-approved', reason: 'Triage sent it back while the countdown ran. Ask the person, then call cards_approve again for it.' });
    }
    const readAgain = await this.write(boardId, now, seen!, done);
    // The card the board opened on, unless only a later one was approved.
    const shown = named.find((id) => isToApprove(done.get(id)));
    if (shown) await this.d.drive?.after(mode, { kind: 'card', cardId: shown });
    return this.answer(boardId, (await this.d.readBoard(boardId).catch(() => now)).board, ids, done, readAgain);
  }

  /** The approvals, through the window's commands. `done` takes each card that was refused after all; returns the cards to read again. */
  private async write(boardId: string, now: Look, seen: ReadonlyMap<string, string>, done: Map<string, Standing>): Promise<string[]> {
    const todo = [...done].flatMap(([id, s]) => (isToApprove(s) ? [{ id, ...s }] : []));
    const moves = todo.filter((t) => t.approve === 'move');
    const readAgain: string[] = [];
    if (moves.length) {
      const r = await this.invoke('artifacts.boardApply', {
        id: boardId,
        ops: moves.map(({ id }) => ({ op: 'move_card' as const, cardId: id, column: now.queue })),
        seen: Object.fromEntries(moves.map(({ id }) => [id, seen.get(id)!])),
      });
      if (!r.ok) {
        // All or nothing: the batch did not apply, and no other card is approved either.
        for (const { id } of todo) done.set(id, { result: 'not-approved', reason: withoutInternalIds(r.error.message) });
        return readAgain;
      }
      for (const { id } of moves) {
        if (r.value.approved?.includes(id)) continue;
        done.set(id, { result: 'not-approved', reason: 'It changed at the last moment: it is in the queue now, but not approved. Read it again.' });
        readAgain.push(id);
      }
    }
    for (const { id, approve, ready } of todo) {
      if (approve !== 'in-place') continue;
      const r = await this.invoke('artifacts.boardApprove', { id: boardId, cardId: id, seen: seen.get(id)!, ...(ready ? { ready: true as const } : {}) });
      if (r.ok) continue;
      done.set(id, { result: 'not-approved', reason: withoutInternalIds(r.error.message) });
      if (r.error.code === 'conflict') readAgain.push(id);
    }
    return readAgain;
  }

  /** Each card's content hash at a board version; undefined when that version cannot be read. */
  private async hashesAt(boardId: string, version: number): Promise<Map<string, string> | undefined> {
    const text = await this.d.readVersion(boardId, version).catch(() => undefined);
    if (text === undefined) return undefined;
    try {
      return new Map(parseBoard(text).cards.map((c) => [c.id, cardContentHash(c)]));
    } catch {
      return undefined;
    }
  }

  /** The board as it is now: which cards changed since they were read, and where each one stands. */
  private async look(boardId: string, ids: readonly string[], seen: ReadonlyMap<string, string> | undefined, asIs: boolean): Promise<Look> {
    const { board } = await this.d.readBoard(boardId).catch((err: unknown) => {
      throw new CardsApproveRefused(`Nothing was approved: ${(err as Error).message}`);
    });
    const roles = resolveRoles(board);
    const queue = roles.queue;
    if (!queue) throw new CardsApproveRefused('Nothing was approved: this board has no queue column. The person chooses one in Board settings › Columns.');
    const r = await this.invoke('artifacts.boardApprovals', { id: boardId });
    if (!r.ok) throw new CardsApproveRefused(`Nothing was approved: ${r.error.message}`);
    const started = new Set([roles.inProgress, roles.inReview, ...roles.done]);
    const changed: string[] = [];
    const standing = new Map<string, Standing>();
    for (const id of ids) {
      const card = cardOf(board, id);
      if (!card || seen?.get(id) !== cardContentHash(card)) {
        changed.push(id);
        continue;
      }
      standing.set(id, standingOf(card, { queue, started, approval: r.value.cards[id], asIs, column: board.columns.find((c) => c.id === card.column)?.name ?? '' }));
    }
    return { board, queue, changed, standing };
  }

  /** Nothing was approved because cards no longer read as they did: which ones to read again. */
  private changed(board: KanbanBoard, ids: readonly string[], changed: readonly string[], why?: string): CardsApproveAnswer {
    const cards = ids.map((id) => {
      const reason = !changed.includes(id) ? NOTHING_ELSE : (why ?? (cardOf(board, id) ? 'It changed since you read it. Read it again.' : 'It is not on the board (deleted, or a wrong id). Read the board again.'));
      return cardAnswer(board, id, { result: 'not-approved', reason });
    });
    const names = listed(changed.map((id) => ({ title: cardOf(board, id)?.title })));
    return { outcome: 'changed', cards, readAgain: [...changed], say: `Nothing was approved. ${why ? `${why} Read again: ${names}.` : `Changed since you read the board: ${names}.`} Tell the person what changed before you try again.` };
  }

  private async answer(boardId: string, board: KanbanBoard, ids: readonly string[], standing: ReadonlyMap<string, Standing>, readAgain: readonly string[] = []): Promise<CardsApproveAnswer> {
    const done = new Set(resolveRoles(board).done);
    const cards = ids.map((id) => {
      const s = standing.get(id)!;
      const answer = cardAnswer(board, id, isToApprove(s) ? { result: 'approved' } : s);
      if (answer.result === 'not-approved') return answer;
      const card = cardOf(board, id);
      const open = card ? blockersOf(board, card).filter((c) => !done.has(c.column)).map((c) => c.title) : [];
      return open.length ? { ...answer, blockedBy: open } : answer;
    });
    const of = (result: CardApproval['result']) => cards.filter((c) => c.result === result);
    const approved = of('approved');
    const already = of('already-approved');
    const not = of('not-approved');
    const outcome: CardsApproveOutcome = approved.length ? 'approved' : readAgain.length ? 'changed' : already.length ? 'already-approved' : 'not-approved';
    const holds = [...approved, ...already];
    const autopilot = holds.length ? await this.autopilot(boardId) : undefined;
    const say = [
      ...(approved.length ? [`Approved ${listed(approved)}.`] : []),
      ...(already.length ? [`Already approved: ${listed(already)}.`] : []),
      ...not.map((c) => `Not approved: ${listed([c])}. ${c.reason ?? ''}`.trim()),
      ...(autopilot ? [AUTOPILOT_LINES[autopilot]] : []),
      ...holds.flatMap((c) => (c.blockedBy ? [`${listed([c])} waits for ${c.blockedBy.map((t) => `"${t}"`).join(', ')}.`] : [])),
    ].join(' ');
    return { outcome, cards, ...(readAgain.length ? { readAgain: [...readAgain] } : {}), ...(autopilot ? { autopilot } : {}), say };
  }

  /** Whether Autopilot starts approved cards of this board. */
  private async autopilot(boardId: string): Promise<NonNullable<CardsApproveAnswer['autopilot']>> {
    const r = await this.invoke('autopilot.status', { boardId });
    if (!r.ok) return 'unknown';
    const status: AutopilotStatus = r.value;
    if (!status.boards.find((b) => b.boardId === boardId)?.enabled) return 'off';
    return status.paused ? 'paused' : 'on';
  }

  private async invoke<K extends CommandName>(command: K, input: CommandInput<K>): Promise<IpcResult<CommandOutput<K>>> {
    // The router checked the output against the command's schema.
    return (await this.d.dispatch({ command, input })) as IpcResult<CommandOutput<K>>;
  }
}

const AUTOPILOT_LINES: Record<NonNullable<CardsApproveAnswer['autopilot']>, string> = {
  on: 'Autopilot is on for this board and starts approved cards when nothing holds it back.',
  off: 'Autopilot is off for this board, so no agent starts by itself.',
  paused: 'Autopilot is paused, so no agent starts until the person resumes it.',
  unknown: 'oIDE could not tell whether Autopilot is on for this board.',
};

function standingOf(
  card: BoardCard,
  at: { queue: string; started: ReadonlySet<string | undefined>; column: string; asIs: boolean; approval: CommandOutput<'artifacts.boardApprovals'>['cards'][string] | undefined },
): Standing {
  if (card.column !== at.queue) {
    if (at.started.has(card.column)) return { result: 'not-approved', reason: `It is in ${at.column}: only a card no one has started can be approved.` };
    return { approve: 'move', ready: false };
  }
  const sentBack = at.approval?.triage?.verdict === 'needs_person';
  if (at.approval?.state !== 'approved') return { approve: 'in-place', ready: sentBack && at.asIs };
  if (!sentBack) return { result: 'already-approved' };
  if (at.asIs) return { approve: 'in-place', ready: true };
  const note = at.approval.triage?.note;
  return { result: 'not-approved', reason: `Triage sent it back to the person${note ? `: "${note}"` : ''}. Ask them; to approve it as it is, call again with asIs: true.` };
}

function isToApprove(s: Standing | undefined): s is Extract<Standing, { approve: string }> {
  return !!s && 'approve' in s;
}

/** Approving it overrides triage, which sent it back to the person (`asIs`). */
function overrides(s: Standing | undefined): boolean {
  return isToApprove(s) && s.ready;
}

function cardOf(board: KanbanBoard, id: string): BoardCard | undefined {
  return board.cards.find((c) => c.id === id);
}

function cardAnswer(board: KanbanBoard, id: string, s: Standing | { result: 'approved' }): CardApproval {
  const title = cardOf(board, id)?.title;
  const result = 'result' in s ? s.result : 'not-approved';
  return { cardId: id, ...(title ? { title } : {}), result, ...('reason' in s ? { reason: s.reason } : {}) };
}

/** The cards by title; those with none to show (deleted, or a wrong id) by their count, never by id. */
function listed(cards: ReadonlyArray<Pick<CardApproval, 'title'>>): string {
  const titles = cards.flatMap((c) => (c.title ? [`"${c.title}"`] : []));
  const gone = cards.length - titles.length;
  return [...titles, ...(gone ? [gone === 1 ? 'a card that is no longer on the board' : `${gone} cards that are no longer on the board`] : [])].join(', ');
}
