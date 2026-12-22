import { z } from 'zod';
import { DISPATCH_WAIT_REASONS, DispatchWaitReason, type AutopilotHoldReason, type FlowDispatch } from '@oide/protocol';
import type { AutopilotKv } from './autopilot.js';

/**
 * Why each approved card waits before Autopilot starts it (autopilot.md › Why a card waited): per board and card, the
 * approval's time, the reason it waits on now and since when, and the milliseconds of every reason before that. One
 * reason holds at a time, so the times of a started card add up to approval → start.
 *
 * `AutopilotService` drives it on dispatching passes only: `begin` when the pass starts, `take` for a card it started,
 * `update` with every approved queue card at its end. Between two passes the reason found by the earlier one holds.
 * oIDE closed (from the last saved pass to the first one after a start) and the computer asleep (more than 5 minutes
 * between passes) count as `closed`, except on a board that is off, whose cards stay `off`.
 *
 * Kept in `ui_state` under its own key. Written once at the end of a pass, and when a board is switched on or off or
 * deleted; never in between.
 */
export const DISPATCH_WAITS_KV_KEY = 'autopilot:waits';
/** A longer gap between two passes (the safety net runs every minute): the computer slept. */
export const DISPATCH_CLOSED_GAP_MS = 5 * 60_000;

const Ms = z.number().int().nonnegative();
const Entry = z.object({
  approvedAt: Ms,
  /** What it waits on, since when; `ms` has the time before `since`. */
  reason: DispatchWaitReason,
  since: Ms,
  ms: z.partialRecord(DispatchWaitReason, Ms),
});
type Entry = z.infer<typeof Entry>;

const Persisted = z.object({
  /** The last dispatching pass. */
  at: Ms.optional(),
  boards: z.record(z.string(), z.object({ /** When Autopilot was last switched on for it. */ onAt: Ms.optional(), cards: z.record(z.string(), Entry) })).default({}),
});
type Persisted = z.infer<typeof Persisted>;

/** An approved queue card as a pass found it. */
export interface WaitingCard {
  approvedAt: number;
  /** A card in Blocked by is not done. */
  blocked: boolean;
  /** With triage on and no `ready` verdict: sent back to the person, or waiting for the verdict. */
  triage?: 'needs_person' | 'triaging';
}

/** What holds the card's board in a pass. */
export interface BoardHolds {
  paused: boolean;
  holding?: AutopilotHoldReason;
  /** The account line that holds the board's triage. */
  triageHold?: DispatchWaitReason;
  /** Main fails and only its fixer may start (the board itself reports no hold then). */
  mainFailing?: boolean;
}

/** The one reason a card waits on: the first that applies. */
export function dispatchWaitReason(card: Omit<WaitingCard, 'approvedAt'>, board: BoardHolds): DispatchWaitReason {
  if (card.blocked) return 'blocked';
  if (board.holding === 'untrusted') return 'untrusted';
  if (board.paused) return 'paused';
  if (card.triage === 'needs_person') return 'needs_person';
  if (card.triage) return board.triageHold ?? 'triaging';
  switch (board.holding) {
    case undefined:
      return board.mainFailing ? 'main_failing' : 'no_slot';
    // About the board's other cards: this one is ready, so it waits for its turn (or for its own live agent to end).
    case 'nothing_eligible':
    case 'triaging':
      return 'no_slot';
    default:
      return board.holding;
  }
}

/** The reason that took the most of a wait (undefined: it did not wait). */
export function waitedMost(d: FlowDispatch): DispatchWaitReason | undefined {
  let most: DispatchWaitReason | undefined;
  for (const r of DISPATCH_WAIT_REASONS) if ((d.ms[r] ?? 0) > (most ? d.ms[most]! : 0)) most = r;
  return most;
}

/** Count the time up to `to` on `reason`. */
function spend(e: Pick<Entry, 'since' | 'ms'>, reason: DispatchWaitReason, to: number): void {
  if (to <= e.since) return;
  e.ms[reason] = (e.ms[reason] ?? 0) + (to - e.since);
  e.since = to;
}

interface Closed {
  from: number;
  to: number;
}

export class DispatchWaits {
  private readonly state: Persisted;
  /** This run of oIDE had a pass already. */
  private ran = false;
  /** The current pass: the time before it that oIDE was closed or asleep, and whether it is the first pass ever. */
  private pass: { closed?: Closed; first: boolean } = { first: false };

  constructor(private readonly kv: AutopilotKv) {
    this.state = kv.get(DISPATCH_WAITS_KV_KEY, Persisted) ?? { boards: {} };
  }

  private save(now: number): void {
    this.kv.set(DISPATCH_WAITS_KV_KEY, this.state, now);
  }

  /** A dispatching pass starts: the time oIDE was closed or asleep before it goes to `closed`. In memory until `update`. */
  begin(now: number): void {
    const closed = this.closedBefore(now);
    this.pass = { first: this.state.at === undefined, ...(closed ? { closed } : {}) };
    this.ran = true;
    this.state.at = now;
    if (!closed) return;
    for (const b of Object.values(this.state.boards)) {
      for (const e of Object.values(b.cards)) this.spendTo(e, e.reason, now);
    }
  }

  /** oIDE was closed (no pass since it started) or asleep from the last pass until `now`. */
  private closedBefore(now: number): Closed | undefined {
    const last = this.state.at;
    return last !== undefined && now > last && (!this.ran || now - last > DISPATCH_CLOSED_GAP_MS) ? { from: last, to: now } : undefined;
  }

  /** Count up to `to` on `reason`, but the time oIDE was closed or asleep on `closed` (a board that is off is off then too). */
  private spendTo(e: Pick<Entry, 'since' | 'ms'>, reason: DispatchWaitReason, to: number, closed = this.pass.closed): void {
    if (closed && reason !== 'off') {
      spend(e, reason, Math.min(closed.from, to));
      spend(e, 'closed', Math.min(closed.to, to));
    }
    spend(e, reason, to);
  }

  /** A card seen for the first time since this approval: what its time so far was. */
  private enter(boardId: string, approvedAt: number, reason: DispatchWaitReason, now: number): Entry {
    const e: Entry = { approvedAt, reason, since: approvedAt, ms: {} };
    const onAt = this.state.boards[boardId]?.onAt;
    if (onAt !== undefined) spend(e, 'off', Math.min(onAt, now));
    // Approved before oIDE kept this ledger, on a board that was on already: nobody knows why it waited until now.
    else if (this.pass.first) e.since = Math.max(e.since, now);
    this.spendTo(e, reason, now);
    return e;
  }

  /** Every approved queue card of the boards this pass evaluated, with its reason: entries of other cards on them go. Writes once. */
  update(boards: ReadonlyMap<string, ReadonlyMap<string, { approvedAt: number; reason: DispatchWaitReason }>>, now: number): void {
    for (const [boardId, cards] of boards) {
      const board = (this.state.boards[boardId] ??= { cards: {} });
      const next: Record<string, Entry> = {};
      for (const [cardId, { approvedAt, reason }] of cards) {
        const e = board.cards[cardId];
        if (!e || e.approvedAt !== approvedAt) next[cardId] = this.enter(boardId, approvedAt, reason, now);
        else {
          if (e.reason !== reason) {
            this.spendTo(e, e.reason, now);
            e.reason = reason;
          }
          next[cardId] = e;
        }
      }
      board.cards = next;
    }
    if (boards.size) this.save(now);
  }

  /** The card started: its times, up to `now`. Its entry goes (saved by the pass's `update`). */
  take(boardId: string, cardId: string, approvedAt: number, now: number): FlowDispatch {
    const cards = this.state.boards[boardId]?.cards;
    const known = cards?.[cardId];
    // Started by the first pass that saw it: the moment until that pass is the start itself.
    const e = known?.approvedAt === approvedAt ? known : this.enter(boardId, approvedAt, 'no_slot', now);
    this.spendTo(e, e.reason, now);
    if (cards) delete cards[cardId];
    return { ms: e.ms };
  }

  /** Autopilot went on for the board: a card approved before that waited on `off`. */
  switchedOn(boardId: string, now: number): void {
    (this.state.boards[boardId] ??= { cards: {} }).onAt = now;
    this.save(now);
  }

  /** Autopilot went off for the board: its cards wait on `off` until it is on again. */
  switchedOff(boardId: string, now: number): void {
    const board = this.state.boards[boardId];
    if (!board) return;
    delete board.onAt;
    const closed = this.closedBefore(now);
    for (const e of Object.values(board.cards)) {
      this.spendTo(e, e.reason, now, closed);
      e.reason = 'off';
    }
    this.save(now);
  }

  /** The board is gone. */
  forget(boardId: string, now: number): void {
    if (!this.state.boards[boardId]) return;
    delete this.state.boards[boardId];
    this.save(now);
  }
}
