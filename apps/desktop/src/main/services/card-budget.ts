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
 *   from the person) gives it one more budget: the limits become Settings × budgets.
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
    if (this.pending.has(s.id) && !IN_TURN.has(s.status)) this.pauseNow(s.id);
  }

  /**
   * A turn of `agentId` ended (`result`, seen before the gate's own turn-end hook): refresh its card's
   * spend and, over either limit, stop the gate and pause the builder once it is between turns.
   */
  noteTurnEnded(agentId: string): void {
    const builder = this.builderOf(agentId);
    if (!builder || !this.o.agents.get(builder)) return;
    const b = this.refresh(builder);
    if (b.over || this.pending.has(builder)) return;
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
   * Call before resuming. Nothing for an agent that is not over.
   */
  noteContinue(agentId: string): void {
    this.pending.delete(agentId);
    const a = this.o.agents.get(agentId);
    const b = a?.budget;
    if (!b?.over) return;
    const rest: Omit<AgentBudget, 'over'> = { tokens: b.tokens, workingMs: b.workingMs, maxTokens: b.maxTokens, maxMs: b.maxMs, budgets: Math.min(1000, b.budgets + 1) };
    this.o.agents.setBudget(agentId, this.withLimits(rest));
  }

  /** Archived or removed. */
  forget(agentId: string): void {
    this.runningSince.delete(agentId);
    this.pending.delete(agentId);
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
    return { ...b, maxTokens: s.maxTokens * b.budgets, maxMs: s.maxHours * HOUR_MS * b.budgets };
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
    const kind = this.pending.get(builderId);
    if (!kind) return;
    this.pending.delete(builderId);
    const a = this.o.agents.get(builderId);
    if (!a || a.budget?.over) return;
    // Only between turns: a turn in progress (a fix the gate sent before it stopped) ends first.
    if (IN_TURN.has(a.status)) {
      this.pending.set(builderId, kind);
      return;
    }
    const b = this.withLimits({ ...(a.budget ?? { tokens: 0, workingMs: 0, budgets: 1 }), over: { kind, at: this.now() } });
    this.o.agents.setBudget(builderId, b);
    this.o.stopGate(builderId);
    // A stopped, errored or finished agent is not working anyway: it only carries the note.
    if (a.status !== 'stopped' && a.status !== 'error' && a.status !== 'paused' && a.status !== 'done') {
      void this.o.agents.pause(builderId).catch((err: unknown) => this.o.log?.warn('card budget: pause failed', builderId, err));
    }
    this.o.onHit?.(builderId, kind, b);
  }
}
