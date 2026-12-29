import { z } from 'zod';
import { Id } from './id.js';
import type { ProjectStatusReport } from './orchestrator-guide.js';
import { UiOpenInput } from './ui-open.js';

/**
 * The orchestrator's plans (ADR 0059, wiki orchestrator.md › Plans): the plan it proposed for the person's task,
 * whatever steps it composed from the feature map, kept across conversations and restarts so the person can say
 * "let's continue the Todo app" tomorrow. Its panel shows the active one as a stepper. Steps are never a template: the
 * orchestrator writes them with `plan_update` when it proposes a plan, re-plans or finishes a step; a re-plan replaces
 * the steps and keeps the done ones; on resume (`plans_list`) a step the person did by hand counts as done when
 * `project_status` shows it.
 */

/** The orchestrator's plan tools (offered to `kind: 'orchestrator'` only). */
export const ORCHESTRATOR_PLAN_TOOLS = {
  /** Propose a plan, re-plan, or record a step's progress. */
  update: 'plan_update',
  /** The kept plans, newest first, each checked against `project_status` (resume). */
  list: 'plans_list',
} as const;

export const PLAN_LIMITS = {
  /** Plans kept in `<userData>/orchestrator/plans.json`: the newest by last update. */
  plans: 20,
  /** Steps one `plan_update` gives. */
  steps: 20,
  /** Steps a stored plan holds: the given ones plus done ones a re-plan kept. */
  storedSteps: 40,
  title: 120,
  name: 120,
  note: 300,
  /** Artifacts a plan names. */
  artifacts: 20,
  /** Artifact ids remembered as already there when the plan was proposed (not done by hand). */
  known: 200,
  /** How long the panel highlights the steps a re-plan changed. */
  highlightMs: 2_500,
} as const;

export const PlanStepState = z.enum(['todo', 'doing', 'done', 'skipped']);
export type PlanStepState = z.infer<typeof PlanStepState>;

/** A feature id from the feature map (`design`, `plan-the-build`). */
const FeatureId = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9-]+$/, 'a feature id from oide_guide, such as "design"');

/** One step as the orchestrator gives it. */
export const PlanStepInput = z
  .object({
    /** What the step does, in a few words ("Plan the board"). */
    name: z.string().trim().min(1).max(PLAN_LIMITS.name),
    /** The oIDE feature it uses, from the feature map. */
    feature: FeatureId.optional(),
    state: PlanStepState,
    /** One short line: what it produced, or why it was skipped. */
    note: z.string().trim().min(1).max(PLAN_LIMITS.note).optional(),
    /** What it produced, opened as `ui_open` opens it (an artifact, a card, an agent, a screen, a Settings block). */
    produced: UiOpenInput.optional(),
  })
  .strict();
export type PlanStepInput = z.infer<typeof PlanStepInput>;

/** `plan_update`: a new plan (no `id`), or a re-plan / progress on a kept one (its `id`). */
export const PlanUpdateInput = z
  .object({
    id: Id.optional(),
    title: z.string().trim().min(1).max(PLAN_LIMITS.title),
    projectId: Id.optional(),
    artifacts: z.array(Id).max(PLAN_LIMITS.artifacts).optional(),
    steps: z.array(PlanStepInput).min(1).max(PLAN_LIMITS.steps),
    /** The index in `steps` of the step under way (or next). */
    current: z.number().int().min(0),
  })
  .strict()
  .refine((v) => v.current < v.steps.length, { message: 'current is the index of a step in steps.', path: ['current'] });
export type PlanUpdateInput = z.infer<typeof PlanUpdateInput>;

/** `plans_list` takes nothing. */
export const PlansListInput = z.object({}).strict();
export type PlansListInput = z.infer<typeof PlansListInput>;

/** A kept step. `byHand`: done outside the plan, seen in `project_status`. */
export const OrchestratorPlanStep = PlanStepInput.extend({ byHand: z.boolean().optional() });
export type OrchestratorPlanStep = z.infer<typeof OrchestratorPlanStep>;

/** A kept plan. */
export const OrchestratorPlan = z.object({
  id: Id,
  title: z.string().max(PLAN_LIMITS.title),
  projectId: Id.optional(),
  artifacts: z.array(Id).max(PLAN_LIMITS.artifacts),
  steps: z.array(OrchestratorPlanStep).min(1).max(PLAN_LIMITS.storedSteps),
  current: z.number().int().min(0),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** Ended by the person (End plan) or the orchestrator: kept for `plans_list`, never active. */
  ended: z.boolean(),
  /** Counts every change; the panel highlights `changed` once per revision. */
  revision: z.number().int().min(0),
  /** Indexes of the steps the last change added or moved to another state. */
  changed: z.array(z.number().int().min(0)),
  /** The project's artifacts when the plan was proposed: none of them makes a step done by hand. */
  known: z.array(Id).max(PLAN_LIMITS.known).optional(),
});
export type OrchestratorPlan = z.infer<typeof OrchestratorPlan>;

/** Every kept plan (newest first) and the active one, the panel's stepper. */
export const OrchestratorPlans = z.object({ activeId: Id.nullable(), plans: z.array(OrchestratorPlan).max(PLAN_LIMITS.plans) });
export type OrchestratorPlans = z.infer<typeof OrchestratorPlans>;

/** `orchestrator.planSwitch` / `orchestrator.planEnd`. */
export const OrchestratorPlanIdInput = z.object({ id: Id }).strict();
export type OrchestratorPlanIdInput = z.infer<typeof OrchestratorPlanIdInput>;

/** The file's shape on disk (`<userData>/orchestrator/plans.json`). */
export const OrchestratorPlansFile = z.object({ version: z.literal(1), activeId: Id.nullable(), plans: z.array(OrchestratorPlan) });
export type OrchestratorPlansFile = z.infer<typeof OrchestratorPlansFile>;

const stepKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
const OPEN: ReadonlySet<PlanStepState> = new Set(['todo', 'doing']);

/** The artifact a step's `produced` names: the artifact itself, or the board of a card or a readiness panel. */
function producedArtifact(p: UiOpenInput | undefined): string | undefined {
  return p?.target === 'artifact' || p?.target === 'readiness' ? p.id : p?.target === 'card' ? p.boardId : undefined;
}

/** The artifacts the plan itself names: those `plan_update` recorded and those its steps produced. */
export function planOwnArtifacts(plan: Pick<OrchestratorPlan, 'artifacts' | 'steps'>): string[] {
  return [...new Set([...plan.artifacts, ...plan.steps.flatMap((s) => producedArtifact(s.produced) ?? [])])];
}

/** `known` with more ids added (no repeats), at most `PLAN_LIMITS.known`, the newest kept. */
export function withKnown(known: readonly string[] | undefined, more: readonly string[]): string[] {
  return [...new Set([...(known ?? []), ...more])].slice(-PLAN_LIMITS.known);
}

/**
 * A plan after `plan_update`: new when `prev` is undefined. A re-plan replaces the steps and keeps the done ones: a
 * step done before stays done (and keeps what it produced) when the new list names it again, and a done step the new
 * list leaves out is kept in front of it, so the plan's history stays. `changed` lists the steps that are new or in
 * another state than before (none for a new plan).
 */
export function applyPlanUpdate(prev: OrchestratorPlan | undefined, input: PlanUpdateInput, at: { id: string; now: number }): OrchestratorPlan {
  const given: OrchestratorPlanStep[] = input.steps.map((s) => ({ ...s }));
  if (!prev) {
    const artifacts = input.artifacts ?? [];
    return {
      id: at.id,
      title: input.title,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      artifacts,
      steps: given,
      current: input.current,
      createdAt: at.now,
      updatedAt: at.now,
      ended: false,
      revision: 0,
      changed: [],
      // What the plan names itself is never done by hand.
      known: withKnown(undefined, planOwnArtifacts({ artifacts, steps: given })),
    };
  }
  const before = new Map(prev.steps.map((s) => [stepKey(s.name), s] as const));
  const named = new Set(given.map((s) => stepKey(s.name)));
  const merged = given.map((s) => {
    const old = before.get(stepKey(s.name));
    if (!old) return s;
    const produced = s.produced ?? old.produced;
    const kept: OrchestratorPlanStep = { ...s, ...(produced ? { produced } : {}) };
    if (old.state === 'done' && s.state !== 'done') return { ...kept, state: 'done' as const, ...(old.note && !s.note ? { note: old.note } : {}), ...(old.byHand ? { byHand: true } : {}) };
    return kept;
  });
  const keptDone = prev.steps.filter((s) => s.state === 'done' && !named.has(stepKey(s.name)));
  const steps = [...keptDone, ...merged].slice(-PLAN_LIMITS.storedSteps);
  const shift = steps.length - merged.length;
  const changed = steps.flatMap((s, i) => {
    const old = before.get(stepKey(s.name));
    return !old || old.state !== s.state ? [i] : [];
  });
  const artifacts = input.artifacts ?? prev.artifacts;
  return {
    ...prev,
    title: input.title,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    artifacts,
    // Everything the orchestrator ever recorded or produced for this plan stays known, even when a re-plan drops it.
    known: withKnown(prev.known, planOwnArtifacts({ artifacts, steps })),
    steps,
    current: Math.min(steps.length - 1, Math.max(0, input.current + shift)),
    updatedAt: at.now,
    ended: false,
    revision: prev.revision + 1,
    changed,
  };
}

/** What makes a step that uses a feature done by hand: a check of `project_status`, with what it shows. */
type DoneCheck = (report: ProjectStatusReport, isNew: (id: string) => boolean) => UiOpenInput | null;

const newArtifactOf =
  (kind: string): DoneCheck =>
  (r, isNew) => {
    const a = r.artifacts.items.find((x) => x.kind === kind && isNew(x.id));
    return a ? { target: 'artifact', id: a.id } : null;
  };

/**
 * Features whose step `project_status` can see done: a new doc, design, whiteboard or board (`isNew`: not known to
 * the plan, see `markDoneByHand`), a new board planned from a design, Autopilot on, checks declared and accepted.
 * Other features (an agent's work, a review) only the orchestrator marks done.
 */
export const PLAN_DONE_CHECKS: Readonly<Record<string, DoneCheck>> = {
  doc: newArtifactOf('doc'),
  research: newArtifactOf('doc'),
  design: newArtifactOf('design'),
  whiteboard: newArtifactOf('whiteboard'),
  board: newArtifactOf('board'),
  'plan-the-build': (r, isNew) => {
    const b = r.boards.find((x) => x.plannedFrom.length > 0 && x.cards.total > 0 && isNew(x.id));
    return b ? { target: 'artifact', id: b.id } : null;
  },
  autopilot: (r) => (r.boards.some((b) => b.autopilot.on) ? { target: 'screen', id: 'autopilot' } : null),
  'verification-gate': (r) => (r.checks && r.checks.declared > 0 && r.checks.accepted ? { target: 'settings', anchor: 'checks', projectId: r.project.id } : null),
};

/**
 * The plan with each step still to do that `project_status` shows done marked done by hand, and the current step
 * moved past it; `marked` counts them (0: the plan as it was). Only for the plan's own project.
 * - An artifact counts only when it is new: not in the project when the plan was proposed, never recorded or produced
 *   by the plan itself (`known`, `planOwnArtifacts`).
 * - One new artifact is given to one step at most (two design steps need two new designs).
 * - A step under way (`doing`) is the orchestrator's own work and is left alone: an artifact agent may still be
 *   writing the design it makes.
 */
export function markDoneByHand(plan: OrchestratorPlan, report: ProjectStatusReport, now: number): { plan: OrchestratorPlan; marked: number } {
  if (plan.ended || !plan.projectId || plan.projectId !== report.project.id) return { plan, marked: 0 };
  const known = new Set([...(plan.known ?? []), ...planOwnArtifacts(plan)]);
  const isNew = (id: string) => !known.has(id);
  const changed: number[] = [];
  const credited: string[] = [];
  const steps = plan.steps.map((s, i) => {
    if (s.state !== 'todo' || !s.feature) return s;
    const shown = PLAN_DONE_CHECKS[s.feature]?.(report, isNew);
    if (!shown) return s;
    const id = producedArtifact(shown);
    if (id) {
      known.add(id);
      credited.push(id);
    }
    changed.push(i);
    return { ...s, state: 'done' as const, byHand: true, produced: s.produced ?? shown };
  });
  if (!changed.length) return { plan, marked: 0 };
  const open = (i: number) => OPEN.has(steps[i]!.state);
  let current = plan.current;
  if (!open(current)) {
    const after = steps.findIndex((_, i) => i > current && open(i));
    const any = steps.findIndex((_, i) => open(i));
    current = after >= 0 ? after : any >= 0 ? any : current;
  }
  return { plan: { ...plan, steps, current, known: withKnown(plan.known, credited), updatedAt: now, revision: plan.revision + 1, changed }, marked: changed.length };
}

/** The plans to keep: the newest `limit` by last update, newest first. */
export function newestPlans(plans: readonly OrchestratorPlan[], limit: number = PLAN_LIMITS.plans): OrchestratorPlan[] {
  return [...plans].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

/** The active plan, if any. */
export function activePlan(p: OrchestratorPlans | null | undefined): OrchestratorPlan | undefined {
  return p?.activeId ? p.plans.find((x) => x.id === p.activeId && !x.ended) : undefined;
}

/** "Todo app, step 3 of 6: Plan the board" (the top bar button's tooltip). */
export function planProgressLine(plan: OrchestratorPlan): string {
  const step = plan.steps[plan.current];
  const allDone = plan.steps.every((s) => !OPEN.has(s.state));
  if (allDone || !step) return `${plan.title}, every step done`;
  return `${plan.title}, step ${plan.current + 1} of ${plan.steps.length}: ${step.name}`;
}
