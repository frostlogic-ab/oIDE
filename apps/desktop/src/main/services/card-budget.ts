import type { AgentBudget, AgentSpec, AgentStatus, AgentSummary, Settings } from '@oide/protocol';

/**
 * Budget per card for unattended work (ADR 0039, Budget per card; autopilot.md). Autopilot's governor
 * limits starts; this limits what one started card uses: its builder's tokens plus every reviewer's
 * (`spec.reviewOf`), and the working time of both, against Settings › Agents › Autopilot › Per card.
 *
 * - Applies to agents started by Autopilot (`spec.autopilot`) or a schedule (`spec.schedule`), and to
 *   agents started by hand only with `budgetHandStarted` on. Never to reviewers (they count towards
 *   their builder), artifact agents or agents started by agents.
 * - Checked when a turn of the builder or one of its reviewers ends (`result`): spend is read then,
 *   tokens from `usage_samples`, so the Wall shows it per turn.
 * - Over: the gate stops (as a person's Pause stops it), and the builder is paused once it is not in a
 *   turn. A request is never cut (hard rule 6): a builder still working finishes its turn first.
 * - It waits under Needs you with "Over its budget: 2.1M tokens / 3 h". Continue (Resume, or a message
 *   from the person) gives it one more budget, counted from its spend at the hit: limits = Settings ×
 *   budgets + carry, where carry is how far past the limits the card was when it went over.
 * - The hold is `budget.over`, whatever the status (a turn can go over and end in an error): only a
 *   person's Continue clears it. A turn that ends while it holds (a path that went around the hold)
 *   pauses the agent again, without a new hit.
 * - A hit that stopped the gate on submitted work (`regate`) starts the gate again once the person
 *   continues and the agent is back at Ready for review.
 */

/** Statuses in which the agent works a turn: its time counts. */
const RUNNING: ReadonlySet<AgentStatus> = new Set(['starting', 'running']);
/** In a turn (a permission prompt is part of one): a pause would cut it, so it waits. */
const IN_TURN: ReadonlySet<AgentStatus> = new Set(['starting', 'running', 'needs-permission']);
const HOUR_MS = 3_600_000;

export type BudgetKind = 'tokens' | 'time';
type PerCard = Pick<Settings['agents']['autopilot'], 'maxTokens' | 'maxHours' | 'budgetHandStarted'>;

export interface CardBudgetOptions {
  agents: {
    /** A live agent (on the Wall), or undefined. */
    get(agentId: string): AgentSummary | undefined;
    spec(agentId: string): AgentSpec | undefined;
    setBudget(agentId: string, budget: AgentBudget | undefined): void;
    /** Pause between turns (the supervisor's pause: nothing is interrupted when no turn runs). */
    pause(agentId: string): Promise<void>;
  };
  /** The card's tokens so far: the builder's and its reviewers' (UsageRepo.cardTokens). */
  cardTokens(builderId: string): number;
  /** Settings › Agents › Autopilot (read at each check). */
  settings(): PerCard;
  /** Stop the verification gate on the builder (its running checks or reviewer), as Pause does. */
  stopGate(builderId: string): void;
  /** Start the gate again on the builder's submitted work (after a Continue that the hit had stopped it for). */
  restartGate?(builderId: string): void;
  /** The builder went over and was paused: flow event, telemetry, the notice. */
  onHit?(builderId: string, kind: BudgetKind, budget: AgentBudget): void;
  now?: () => number;
  log?: { warn(...args: unknown[]): void };
}

export class CardBudgetService {
  private readonly now: () => number;
  /** Agents (builders and reviewers) in a running turn: since when. */
  private readonly runningSince = new Map<string, number>();
  /** Builders over their budget, to pause once their turn ends. */
  private readonly pending = new Map<string, BudgetKind>();
  /** Builders held over their budget that worked a turn anyway: paused again, with no new hit. */
  private readonly repause = new Set<string>();

  constructor(private readonly o: CardBudgetOptions) {
    this.now = o.now ?? Date.now;
  }

  /** Whether an agent carries a budget of its own (a builder; reviewers count towards theirs). */
  applies(spec: AgentSpec | undefined): boolean {
    if (!spec || spec.reviewOf !== undefined || spec.artifactId !== undefined || spec.startedBy !== undefined) return false;
    if (spec.autopilot || spec.schedule) return true;
    return this.o.settings().budgetHandStarted;
  }

  /** The builder whose card an agent's work counts towards (itself, or the builder it reviews), if budgeted. */
  builderOf(agentId: string): string | undefined {
    const spec = this.o.agents.spec(agentId);
    if (!spec) return undefined;
    const id = spec.reviewOf ?? agentId;
    return this.applies(id === agentId ? spec : this.o.agents.spec(id)) ? id : undefined;
  }

  /** Every published summary: working time, and a pause that waited for the turn to end. */
  noteSummary(s: AgentSummary): void {
    const since = this.runningSince.get(s.id);
    if (RUNNING.has(s.status)) {
      if (since === undefined) this.runningSince.set(s.id, this.now());
    } else if (since !== undefined) {
      this.runningSince.delete(s.id);
      this.addTime(s.id, this.now() - since);
    }
    if ((this.pending.has(s.id) || this.repause.has(s.id)) && !IN_TURN.has(s.status)) this.pauseNow(s.id);
    // Continued after a hit that stopped the gate on submitted work: the gate runs again once the agent
    // is back at Ready for review. New work (it runs a turn) gets its own gate at its next submit.
    const b = s.budget;
    if (b?.regate && !b.over) {
      if (s.status === 'ready-for-review') {
        this.o.agents.setBudget(s.id, this.withoutRegate(b));
        this.o.restartGate?.(s.id);
      } else if (RUNNING.has(s.status)) this.o.agents.setBudget(s.id, this.withoutRegate(b));
    }
  }

  /**
   * A turn of `agentId` ended (`result`, seen before the gate's own turn-end hook): refresh its card's
   * spend and, over either limit, stop the gate and pause the builder once it is between turns.
   */
  noteTurnEnded(agentId: string): void {
    const builder = this.builderOf(agentId);
    if (!builder || !this.o.agents.get(builder)) return;
    const b = this.refresh(builder);
    if (this.pending.has(builder)) return;
    if (b.over) {
      // Held, yet it worked a turn (something went around the hold): pause it again once the turn is over.
      this.repause.add(builder);
      this.o.stopGate(builder);
      queueMicrotask(() => {
        const a = this.o.agents.get(builder);
        if (a && !IN_TURN.has(a.status)) this.pauseNow(builder);
      });
      return;
    }
    const live = b.workingMs + this.openMs(builder);
    const kind: BudgetKind | undefined = b.tokens > b.maxTokens ? 'tokens' : live > b.maxMs ? 'time' : undefined;
    if (!kind) return;
    this.pending.set(builder, kind);
    // Stop the gate first, so its turn-end hook (after this one) starts no checks or reviewer.
    this.o.stopGate(builder);
    // A reviewer's turn ended while the builder waits: pause now. A builder whose own turn is ending is
    // still `running` in its summary: it is paused on the summary that shows the turn over.
    queueMicrotask(() => {
      const a = this.o.agents.get(builder);
      if (a && !IN_TURN.has(a.status)) this.pauseNow(builder);
    });
  }

  /**
   * The person continues an agent that is over its budget (Resume, or a message): one more budget.
   * Call before resuming. Nothing for an agent that is not over. `resumeGate`: a plain Resume, so a gate
   * the hit stopped on submitted work runs again; a message is new work and takes over from the gate.
   */
  noteContinue(agentId: string, opts: { resumeGate?: boolean } = {}): void {
    this.pending.delete(agentId);
    this.repause.delete(agentId);
    const a = this.o.agents.get(agentId);
    const b = a?.budget;
    if (!b?.over) return;
    // One more whole budget from where the card is: a turn is never cut, so it can end well past its limits.
    const rest: Omit<AgentBudget, 'over'> = {
      tokens: b.tokens,
      workingMs: b.workingMs,
      maxTokens: b.maxTokens,
      maxMs: b.maxMs,
      budgets: Math.min(1000, b.budgets + 1),
      carryTokens: (b.carryTokens ?? 0) + Math.max(0, b.tokens - b.maxTokens),
      carryMs: (b.carryMs ?? 0) + Math.max(0, b.workingMs - b.maxMs),
      ...(b.regate && opts.resumeGate ? { regate: true } : {}),
    };
    this.o.agents.setBudget(agentId, this.withLimits(rest));
  }

  /** Archived or removed. */
  forget(agentId: string): void {
    this.runningSince.delete(agentId);
    this.pending.delete(agentId);
    this.repause.delete(agentId);
  }

  /** The builder's budget with fresh tokens and the limits in force (written to its summary). */
  private refresh(builderId: string): AgentBudget {
    const cur = this.o.agents.get(builderId)?.budget;
    let tokens = cur?.tokens ?? 0;
    try {
      tokens = this.o.cardTokens(builderId);
    } catch (err) {
      this.o.log?.warn('card budget: tokens could not be read', err);
    }
    const b = this.withLimits({ ...(cur ?? { workingMs: 0, budgets: 1 }), tokens });
    this.o.agents.setBudget(builderId, b);
    return b;
  }

  private withLimits<T extends Omit<AgentBudget, 'maxTokens' | 'maxMs'>>(b: T): T & Pick<AgentBudget, 'maxTokens' | 'maxMs'> {
    const s = this.o.settings();
    return { ...b, maxTokens: s.maxTokens * b.budgets + (b.carryTokens ?? 0), maxMs: s.maxHours * HOUR_MS * b.budgets + (b.carryMs ?? 0) };
  }

  private withoutRegate(b: AgentBudget): AgentBudget {
    const { regate: _regate, ...rest } = b;
    void _regate;
    return rest;
  }

  /** Running time not yet added: the builder's open turn and its reviewers'. */
  private openMs(builderId: string): number {
    const now = this.now();
    let ms = 0;
    for (const [id, since] of this.runningSince) if (id === builderId || this.o.agents.spec(id)?.reviewOf === builderId) ms += now - since;
    return ms;
  }

  private addTime(agentId: string, ms: number): void {
    if (ms <= 0) return;
    const builder = this.builderOf(agentId);
    if (!builder || !this.o.agents.get(builder)) return;
    const cur = this.o.agents.get(builder)?.budget;
    this.o.agents.setBudget(builder, this.withLimits({ ...(cur ?? { tokens: 0, budgets: 1 }), workingMs: (cur?.workingMs ?? 0) + ms }));
  }

  private pauseNow(builderId: string): void {
    const a = this.o.agents.get(builderId);
    if (this.repause.has(builderId)) {
      // Held already: pause again between turns, no new hit.
      if (!a || !a.budget?.over) return void this.repause.delete(builderId);
      if (IN_TURN.has(a.status)) return;
      this.repause.delete(builderId);
      if (a.status !== 'stopped' && a.status !== 'error' && a.status !== 'paused' && a.status !== 'done') {
        void this.o.agents.pause(builderId).catch((err: unknown) => this.o.log?.warn('card budget: pause failed', builderId, err));
      }
      return;
    }
    const kind = this.pending.get(builderId);
    if (!kind) return;
    this.pending.delete(builderId);
    if (!a || a.budget?.over) return;
    // Only between turns: a turn in progress (a fix the gate sent before it stopped) ends first.
    if (IN_TURN.has(a.status)) {
      this.pending.set(builderId, kind);
      return;
    }
    // Work submitted for review whose gate this stops: the gate runs again after the person's Continue.
    const regate = a.status === 'ready-for-review' && !a.reviewOf;
    const b = this.withLimits({ ...(a.budget ?? { tokens: 0, workingMs: 0, budgets: 1 }), ...(regate ? { regate: true } : {}), over: { kind, at: this.now() } });
    this.o.agents.setBudget(builderId, b);
    this.o.stopGate(builderId);
    // A stopped, errored or finished agent is not working anyway: it carries the hold, which only a
    // person's Continue (Resume, a message) clears, with one more budget.
    if (a.status !== 'stopped' && a.status !== 'error' && a.status !== 'paused' && a.status !== 'done') {
      void this.o.agents.pause(builderId).catch((err: unknown) => this.o.log?.warn('card budget: pause failed', builderId, err));
    }
    this.o.onHit?.(builderId, kind, b);
  }
}
