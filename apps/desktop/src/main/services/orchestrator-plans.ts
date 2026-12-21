import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { ArtifactContext, OrchestratorPlansBackend } from '@oide/mcp-server';
import {
  applyPlanUpdate,
  countBucket,
  markDoneByHand,
  newestPlans,
  OrchestratorPlan,
  OrchestratorPlansFile,
  withKnown,
  type OrchestratorPlans,
  type PlanUpdateInput,
  type ProjectStatusReport,
  type TelemetryEventProps,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';

/**
 * The orchestrator's plans (ADR 0059, wiki orchestrator.md › Plans): main's side of `plan_update` and `plans_list`
 * (orchestrator only) and of the panel's `orchestrator.listPlans` / `switchPlan` / `endPlan`.
 * - Kept in `<userData>/orchestrator/plans.json` (written whole, through a temporary file), the newest 20 by last
 *   update, so a plan survives restarts and the person can pick it up days later.
 * - A re-plan replaces the steps and keeps the done ones (`applyPlanUpdate`).
 * - On resume (`plans_list`, Switch plan) each open plan is checked against `project_status`: a step the person did
 *   by hand counts as done (`markDoneByHand`). A new plan remembers the project's artifacts of the moment, so
 *   something that was already there never counts.
 * - Every change pushes `orchestrator.event` `plans` to the window (the stepper).
 */

export interface OrchestratorPlansDeps {
  /** `<userData>/orchestrator/plans.json`. */
  file: string;
  isOrchestrator(agentId: string): boolean;
  /** `project_status`'s report for one project, or undefined when it cannot be read. */
  status(projectId: string): Promise<ProjectStatusReport | undefined>;
  /** Push the plans to the window. */
  emit(plans: OrchestratorPlans): void;
  track?(props: TelemetryEventProps<'orchestrator_plan'>): void;
  log?(message: string, detail?: unknown): void;
  now?(): number;
  newId?(): string;
}

const NOT_ORCHESTRATOR = "These tools are only for oIDE's orchestrator.";

/** A plan as the orchestrator reads it back: no bookkeeping, the next step named. */
function forOrchestrator(p: OrchestratorPlan, activeId: string | null) {
  const next = p.steps[p.current];
  const open = p.steps.some((s) => s.state === 'todo' || s.state === 'doing');
  return {
    id: p.id,
    title: p.title,
    ...(p.projectId ? { projectId: p.projectId } : {}),
    ...(p.artifacts.length ? { artifacts: p.artifacts } : {}),
    active: p.id === activeId,
    ended: p.ended,
    updated: new Date(p.updatedAt).toISOString(),
    current: p.current,
    ...(open && next ? { next: next.name } : { finished: true }),
    steps: p.steps.map((s) => ({ name: s.name, state: s.state, ...(s.feature ? { feature: s.feature } : {}), ...(s.note ? { note: s.note } : {}), ...(s.produced ? { produced: s.produced } : {}), ...(s.byHand ? { byHand: true } : {}) })),
  };
}

export class OrchestratorPlansService implements OrchestratorPlansBackend {
  private state?: { activeId: string | null; plans: OrchestratorPlan[] };
  /** Changes run one at a time: a status read awaits in between. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: OrchestratorPlansDeps) {}

  isOrchestrator(agentId: string): boolean {
    return this.d.isOrchestrator(agentId);
  }

  // ---- the panel ----

  /** The kept plans, newest first, and the active one. */
  list(): OrchestratorPlans {
    const s = this.load();
    return { activeId: s.activeId, plans: s.plans };
  }

  /** Make a plan active (Switch plan): an ended one is picked up again; its open steps are checked against live state. */
  switchPlan(id: string): Promise<OrchestratorPlans> {
    return this.serial(async () => {
      const s = this.load();
      const plan = s.plans.find((p) => p.id === id);
      if (!plan) throw new IpcError('No such plan. It may have been one of the oldest, which oIDE does not keep.', 'not_found');
      const { plan: checked, marked } = await this.checked({ ...plan, ended: false });
      this.put({ ...checked, updatedAt: this.now() }, true);
      this.track('switched', checked, marked);
      return this.list();
    });
  }

  /** End a plan (End plan): kept for `plans_list`, no longer active. */
  endPlan(id: string): Promise<OrchestratorPlans> {
    return this.serial(async () => {
      const s = this.load();
      const plan = s.plans.find((p) => p.id === id);
      if (!plan) throw new IpcError('No such plan.', 'not_found');
      const ended = { ...plan, ended: true, changed: [] };
      s.plans = s.plans.map((p) => (p.id === id ? ended : p));
      if (s.activeId === id) s.activeId = null;
      this.save();
      this.track('ended', ended, 0);
      return this.list();
    });
  }

  // ---- the orchestrator's tools ----

  /** `plan_update`: a new plan, a re-plan or progress on a kept one. It becomes the active plan. */
  update(ctx: ArtifactContext, input: PlanUpdateInput): Promise<unknown> {
    this.caller(ctx);
    return this.serial(async () => {
      const s = this.load();
      const prev = input.id ? s.plans.find((p) => p.id === input.id) : undefined;
      if (input.id && !prev) throw new IpcError(`No plan ${input.id}. Call plans_list for the kept plans, or leave id out to propose a new one.`, 'not_found');
      let plan = applyPlanUpdate(prev, input, { id: this.d.newId?.() ?? `plan-${randomUUID()}`, now: this.now() });
      if (!prev && plan.projectId) {
        // What the project has now never counts as a step done by hand.
        const report = await this.d.status(plan.projectId).catch(() => undefined);
        if (report) plan = { ...plan, known: withKnown([...report.artifacts.items.map((a) => a.id), ...report.boards.map((b) => b.id)], plan.known ?? []) };
      }
      this.put(plan, true);
      const action = !prev ? 'proposed' : sameNames(prev, plan) ? 'progress' : 'replanned';
      this.track(action, plan, 0);
      return { ok: true, plan: forOrchestrator(plan, plan.id), note: 'The person sees this plan as a stepper in your panel.' };
    });
  }

  /** `plans_list`: every kept plan, newest first, the open ones checked against `project_status` first (resume). */
  listForOrchestrator(ctx: ArtifactContext): Promise<unknown> {
    this.caller(ctx);
    return this.serial(async () => {
      const s = this.load();
      let marked = 0;
      const reports = new Map<string, Promise<ProjectStatusReport | undefined>>();
      for (const plan of s.plans) {
        if (plan.ended || !plan.projectId) continue;
        if (!reports.has(plan.projectId)) reports.set(plan.projectId, this.d.status(plan.projectId).catch(() => undefined));
        const report = await reports.get(plan.projectId)!;
        if (!report) continue;
        const r = markDoneByHand(plan, report, this.now());
        if (!r.marked) continue;
        marked += r.marked;
        s.plans = s.plans.map((p) => (p.id === plan.id ? r.plan : p));
      }
      if (marked) {
        s.plans = newestPlans(s.plans);
        this.save();
      }
      const active = s.plans.find((p) => p.id === s.activeId);
      if (active) this.track('resumed', active, marked);
      return {
        activeId: s.activeId,
        plans: s.plans.map((p) => forOrchestrator(p, s.activeId)),
        note: s.plans.length
          ? 'Offer to continue the active plan (or the newest open one) in one sentence, naming its next step. Steps marked byHand were done outside the plan.'
          : 'No plans yet. Propose one with plan_update when a request needs more than one step.',
      };
    });
  }

  // ---- storage ----

  private load(): { activeId: string | null; plans: OrchestratorPlan[] } {
    if (this.state) return this.state;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.d.file, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.d.log?.('plans.json could not be read; starting with no plans', (err as Error).message);
      this.state = { activeId: null, plans: [] };
      return this.state;
    }
    const whole = OrchestratorPlansFile.safeParse(raw);
    if (whole.success) {
      const plans = newestPlans(whole.data.plans);
      this.state = { activeId: plans.some((p) => p.id === whole.data.activeId && !p.ended) ? whole.data.activeId : null, plans };
      return this.state;
    }
    // Keep every plan that still reads; drop the rest.
    const list = raw && typeof raw === 'object' && Array.isArray((raw as { plans?: unknown }).plans) ? ((raw as { plans: unknown[] }).plans) : [];
    const plans = newestPlans(list.flatMap((p) => {
      const r = OrchestratorPlan.safeParse(p);
      return r.success ? [r.data] : [];
    }));
    this.d.log?.('plans.json had plans that do not read; kept the others', { kept: plans.length, total: list.length });
    // The active plan stays active when it is one of those that still read.
    const activeId = raw && typeof raw === 'object' ? (raw as { activeId?: unknown }).activeId : undefined;
    this.state = { activeId: typeof activeId === 'string' && plans.some((p) => p.id === activeId && !p.ended) ? activeId : null, plans };
    return this.state;
  }

  private put(plan: OrchestratorPlan, activate: boolean): void {
    const s = this.load();
    s.plans = newestPlans([plan, ...s.plans.filter((p) => p.id !== plan.id)]);
    if (activate) s.activeId = plan.id;
    if (s.activeId && !s.plans.some((p) => p.id === s.activeId)) s.activeId = null;
    this.save();
  }

  private save(): void {
    const s = this.load();
    const file: OrchestratorPlansFile = { version: 1, activeId: s.activeId, plans: s.plans };
    try {
      mkdirSync(dirname(this.d.file), { recursive: true });
      const tmp = `${this.d.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(file, null, 1), 'utf8');
      renameSync(tmp, this.d.file);
    } catch (err) {
      this.d.log?.('plans.json could not be written', (err as Error).message);
    }
    this.d.emit(this.list());
  }

  private async checked(plan: OrchestratorPlan): Promise<{ plan: OrchestratorPlan; marked: number }> {
    if (!plan.projectId) return { plan, marked: 0 };
    const report = await this.d.status(plan.projectId).catch(() => undefined);
    return report ? markDoneByHand(plan, report, this.now()) : { plan, marked: 0 };
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private track(action: TelemetryEventProps<'orchestrator_plan'>['action'], plan: OrchestratorPlan, byHand: number): void {
    // Counts only: never the title, a step or an id.
    this.d.track?.({ action, steps: countBucket(plan.steps.length), by_hand: countBucket(byHand) });
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private caller(ctx: ArtifactContext): void {
    if (!this.d.isOrchestrator(ctx.agentId)) throw new IpcError(NOT_ORCHESTRATOR, 'forbidden');
  }
}

/** True when a plan's steps are the same, by name and order (only states or notes changed). */
function sameNames(a: OrchestratorPlan, b: OrchestratorPlan): boolean {
  return a.steps.length === b.steps.length && a.steps.every((s, i) => s.name.trim().toLowerCase() === b.steps[i]!.name.trim().toLowerCase());
}
