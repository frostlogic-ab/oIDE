import type { OrchestratorRenewalReason } from '@oide/protocol';

/**
 * When the orchestrator gets a fresh session (ADR 0066, wiki orchestrator.md › Renewing the session): its context is
 * large, its cache is probably cold, or the person began another topic. `decideRenewal` is the pure policy; `OrchestratorContext` asks it on every
 * change and by timer, runs the renewal and remembers how the last ones went. The person sees none of it.
 */
export const RENEWAL = {
  /** Above this it is renewed at the first quiet moment. */
  largeTokens: 100_000,
  /** Above this it is renewed as soon as its turn ends, however short ago the last renewal was. */
  hugeTokens: 150_000,
  /** Quiet: this long since the person's last words, or since the reply to them. */
  quietMs: 2 * 60_000,
  /** Idle this long, the CLI's cache is probably gone: the next turn would write the whole context again. */
  coldMs: 60 * 60_000,
  /** What a renewal must be able to drop: a session never grew less than this past its start size. */
  grownTokens: 20_000,
  /** The person began another topic: renewed when that turn ended this far above the start, as most of it is about something else. */
  topicTokens: 30_000,
  /** Between two renewals (not above `hugeTokens`). */
  gapMs: 10 * 60_000,
  /** After one that was refused or failed. */
  retryMs: 5 * 60_000,
  /** Refused or failed this often within `failureWindowMs`: it waits until the first of them is that old. */
  failures: 3,
  failureWindowMs: 60 * 60_000,
  /** It looks again at least this often: a countdown can end without a word, and a timer stands still while the computer sleeps. */
  checkMs: 60_000,
} as const;

/** Why its session must stay as it is now. */
export type RenewalHold =
  /** Off, starting, paused, ended, in error or paused by a plan limit. */
  | 'not-idle'
  | 'turn'
  /** The person's words wait to go out. */
  | 'words'
  | 'prompt'
  | 'countdown'
  /** A drive is under way or paused. */
  | 'drive'
  /** Its turn is over, but a subagent or command it left running would end with the process. */
  | 'background'
  | 'talking';

export interface RenewalFacts {
  /** The context its last call read. */
  used: number;
  /** The context of the session's first call; undefined when it is not known (a session from before oIDE kept it). */
  start?: number | undefined;
  /** When its CLI last worked: nothing read its cache since. */
  activeAt: number;
  /** When the person last said something, or got the reply to it; undefined: not since oIDE started. */
  personAt?: number | undefined;
  /** The context when the turn that began a new topic had ended; undefined: none began in this session, or its turn still runs. */
  topicUsed?: number | undefined;
  holds: readonly RenewalHold[];
}

export interface RenewalHistory {
  renewedAt?: number | undefined;
  /** When renewals were refused or failed, oldest first. */
  failedAt: readonly number[];
}

/** `at`: the time from which it may be renewed, if nothing changes. */
export type RenewalDecision = { renew: OrchestratorRenewalReason } | { at: number } | 'keep';

export function decideRenewal(f: RenewalFacts, h: RenewalHistory, now: number): RenewalDecision {
  // Against the start size: a new session starts at about that size again, however large it is.
  if (f.holds.length || !(f.used - (f.start ?? 0) >= RENEWAL.grownTokens)) return 'keep';
  const huge = f.used > RENEWAL.hugeTokens;
  const large = f.used > RENEWAL.largeTokens;
  // Later growth is about the new topic itself: only what the topic's first turn ended with counts.
  const topic = f.topicUsed !== undefined && f.topicUsed - (f.start ?? 0) >= RENEWAL.topicTokens;
  const due = huge || topic ? now : large ? (f.personAt === undefined ? now : f.personAt + RENEWAL.quietMs) : f.activeAt + RENEWAL.coldMs;
  const failed = recentFailures(h, now);
  const at = Math.max(
    due,
    !huge && h.renewedAt !== undefined ? h.renewedAt + RENEWAL.gapMs : 0,
    failed.length ? failed.at(-1)! + RENEWAL.retryMs : 0,
    failed.length >= RENEWAL.failures ? failed.at(-RENEWAL.failures)! + RENEWAL.failureWindowMs : 0,
  );
  return at > now ? { at } : { renew: topic && !huge ? 'topic' : large ? 'large' : 'cold' };
}

function recentFailures(h: RenewalHistory, now: number): number[] {
  return h.failedAt.filter((t) => now - t < RENEWAL.failureWindowMs);
}

export interface OrchestratorContextDeps {
  /** How things stand now; undefined while there is no orchestrator. */
  facts(): RenewalFacts | undefined;
  /** `supervisor.renewSession` for its agent. */
  renew(): Promise<{ renewed: true } | { renewed: false; reason: string; message: string }>;
  /** It is over, renewed or not: what was held meanwhile goes out. */
  over(): void;
  track?(props: { reason: OrchestratorRenewalReason; used: number; ok: boolean }): void;
  log?(message: string, detail?: unknown): void;
  now(): number;
}

export class OrchestratorContext {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private renewedAt: number | undefined;
  private failedAt: number[] = [];
  private running = false;
  private closed = false;

  constructor(private readonly d: OrchestratorContextDeps) {}

  /** Its session is being replaced: nothing may be sent to it now, or it would reach the new one without the note. */
  get renewing(): boolean {
    return this.running;
  }

  /** Something changed. A renewal never starts inside this call, so its caller can finish what it is doing. */
  changed(): void {
    if (this.closed || this.running) return;
    clearTimeout(this.timer);
    const facts = this.d.facts();
    if (!facts) return;
    const now = this.d.now();
    const next = decideRenewal(facts, this.history(), now);
    const wait = next === 'keep' ? RENEWAL.checkMs : 'renew' in next ? 0 : Math.min(next.at - now, RENEWAL.checkMs);
    this.timer = setTimeout(() => this.look(), wait);
    this.timer.unref?.();
  }

  dispose(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  // ------------------------------------------------------------------ internals

  private look(): void {
    const facts = this.closed || this.running ? undefined : this.d.facts();
    const next = facts && decideRenewal(facts, this.history(), this.d.now());
    if (facts && next && next !== 'keep' && 'renew' in next) void this.run(next.renew, facts.used);
    else this.changed();
  }

  private async run(reason: OrchestratorRenewalReason, used: number): Promise<void> {
    this.running = true;
    let ok = false;
    let why = '';
    try {
      const r = await this.d.renew();
      ok = r.renewed;
      if (!r.renewed) why = `${r.reason}: ${r.message}`;
    } catch (err) {
      why = (err as Error).message;
    }
    this.running = false;
    // Quit meanwhile: every process ends, and nothing more is sent.
    if (this.closed) return;
    const now = this.d.now();
    if (ok) this.renewedAt = now;
    else {
      this.failedAt = [...recentFailures(this.history(), now), now];
      const last = this.failedAt.length >= RENEWAL.failures ? `; ${RENEWAL.failures} times within an hour, so it waits` : '';
      this.d.log?.(`the orchestrator's session was not renewed (${reason})${last}`, why);
    }
    this.d.track?.({ reason, used, ok });
    this.d.over();
    this.changed();
  }

  private history(): RenewalHistory {
    return { renewedAt: this.renewedAt, failedAt: this.failedAt };
  }
}
