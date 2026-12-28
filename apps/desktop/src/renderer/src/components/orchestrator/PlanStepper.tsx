/**
 * The active plan's stepper, above the orchestrator panel's transcript (wiki orchestrator.md › Plans): the steps the
 * orchestrator composed for the person's task (never a template), each with its state, the current one highlighted.
 * A re-plan (or a step found done by hand) briefly highlights the steps it changed; opening the panel after a restart
 * highlights nothing. A step that produced something opens it as `ui_open` would. The ⋯ menu offers Switch plan (any
 * other kept plan) and End plan.
 */
import { useEffect, useRef, useState } from 'react';
import { Icon, Menu, cn, isPhone, type MenuItem } from '@oide/ui';
import { activePlan, PLAN_LIMITS, uiOpenRequestOf, type OrchestratorPlanStep, type PlanStepState, type UiOpenRequest } from '@oide/protocol';
import { openUiRequest } from '../../lib/uiOpen';
import { trackOrchestratorPanel } from '../../lib/telemetry';
import { conversationArtifact, useAgents } from '../../stores/agents';
import { useOrchestrator } from '../../stores/orchestrator';

const STATE_WORD: Record<PlanStepState, string> = { todo: 'to do', doing: 'under way', done: 'done', skipped: 'skipped' };

const NONE: ReadonlySet<number> = new Set();

/** Open what a step produced; an agent of an artifact opens in its artifact's Agent panel, as `ui_open` does. */
function openProduced(step: OrchestratorPlanStep): void {
  if (!step.produced) return;
  trackOrchestratorPanel('plan-step');
  // A phone's panel would cover it.
  if (isPhone()) useOrchestrator.getState().closePanel();
  const open: UiOpenRequest = uiOpenRequestOf(step.produced);
  if (open.to === 'agent') {
    const artifactId = conversationArtifact(useAgents.getState().byId[open.agentId]);
    openUiRequest(artifactId ? { ...open, artifactId } : open);
    return;
  }
  openUiRequest(open);
}

export function PlanStepper() {
  const plans = useOrchestrator((s) => s.plans);
  const plan = activePlan(plans);
  const [highlight, setHighlight] = useState<ReadonlySet<number>>(NONE);
  const seen = useRef<{ id: string; revision: number } | null>(null);
  const currentRef = useRef<HTMLLIElement>(null);
  const listRef = useRef<HTMLOListElement>(null);

  // Highlight what a change made while the panel was open; never what was there when it opened.
  useEffect(() => {
    if (!plan) {
      seen.current = null;
      setHighlight(NONE);
      return;
    }
    const prev = seen.current;
    seen.current = { id: plan.id, revision: plan.revision };
    if (!prev || prev.id !== plan.id || prev.revision === plan.revision || !plan.changed.length) {
      setHighlight(NONE);
      return;
    }
    setHighlight(new Set(plan.changed));
    const t = setTimeout(() => setHighlight(NONE), PLAN_LIMITS.highlightMs);
    return () => clearTimeout(t);
    // The plan object changes with every push; its id and revision say whether it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan?.id, plan?.revision]);

  const planId = plan?.id;
  const currentStep = plan?.current;
  // Centre the current step in the list. Only the list scrolls: scrollIntoView would also scroll the window's own boxes.
  useEffect(() => {
    const li = currentRef.current;
    const list = listRef.current;
    if (li && list) list.scrollLeft = Math.max(0, li.offsetLeft - (list.clientWidth - li.offsetWidth) / 2);
  }, [planId, currentStep]);

  if (!plan || !plans) return null;

  const done = plan.steps.filter((s) => s.state === 'done' || s.state === 'skipped').length;
  const others = plans.plans.filter((p) => p.id !== plan.id);
  const { switchPlan, endPlan } = useOrchestrator.getState();
  const items: MenuItem[] = [
    ...(others.length
      ? others.map((p) => ({ id: `switch-${p.id}`, icon: 'swap' as const, label: `Switch to ${p.title}${p.ended ? ' (ended)' : ''}`, onSelect: () => void switchPlan(p.id) }))
      : [{ id: 'switch', icon: 'swap' as const, label: 'Switch plan', disabled: true, title: 'No other plan is kept', onSelect: () => {} }]),
    { id: 'end', icon: 'stop', label: 'End plan', danger: true, onSelect: () => void endPlan(plan.id) },
  ];

  return (
    <section aria-label={`Plan: ${plan.title}`} className="shrink-0 border-b border-line px-3 pt-2 pb-2.5 flex flex-col gap-1.5">
      <div className="flex items-center gap-2 min-w-0">
        <h3 className="text-[12.5px] font-semibold text-ink truncate" title={plan.title}>
          {plan.title}
        </h3>
        <span className="shrink-0 text-[11.5px] text-ink-3">
          {done} of {plan.steps.length} done
        </span>
        <span className="flex-1" />
        <Menu
          trigger={<Icon name="more" size={18} />}
          label="Plan actions"
          triggerTitle="Switch plan or end it"
          align="end"
          items={items}
          triggerClassName="h-6 w-7 px-0 justify-center border-line-2 text-ink-2 hover:text-ink"
        />
      </div>
      <ol ref={listRef} aria-label="Plan steps" className="relative flex items-stretch gap-1 overflow-x-auto pb-0.5">
        {plan.steps.map((step, i) => (
          <Step key={`${i}-${step.name}`} step={step} index={i} current={i === plan.current} changed={highlight.has(i)} liRef={i === plan.current ? currentRef : undefined} />
        ))}
      </ol>
    </section>
  );
}

function Step({ step, index, current, changed, liRef }: { step: OrchestratorPlanStep; index: number; current: boolean; changed: boolean; liRef?: React.Ref<HTMLLIElement> | undefined }) {
  const status = `${STATE_WORD[step.state]}${step.byHand ? ', done by hand' : ''}${current ? ', current step' : ''}`;
  const tip = [`${index + 1}. ${step.name}`, step.note, step.byHand ? 'Done by hand, outside the plan.' : undefined, step.produced ? 'Click to open what it produced.' : undefined].filter(Boolean).join('\n');
  const body = (
    <>
      <Mark state={step.state} />
      <span className={cn('truncate max-w-[140px]', step.state === 'skipped' && 'line-through')}>{step.name}</span>
      <span className="sr-only">, {status}</span>
    </>
  );
  const look = cn(
    'h-6 touch:h-11 px-2 flex items-center gap-1.5 rounded-md border text-[11.5px] whitespace-nowrap transition-colors',
    current ? 'border-accent text-ink bg-[color-mix(in_srgb,var(--color-accent)_14%,transparent)]' : 'border-line-2 bg-card',
    !current && (step.state === 'done' ? 'text-ink-2' : step.state === 'skipped' ? 'text-ink-4' : 'text-ink-3'),
    changed && 'ring-1 ring-warn bg-[color-mix(in_srgb,var(--color-warn)_14%,transparent)] motion-safe:animate-orch-pulse',
  );
  return (
    <li ref={liRef} className="shrink-0" data-state={step.state} data-changed={changed || undefined} aria-current={current ? 'step' : undefined}>
      {step.produced ? (
        <button type="button" title={tip} onClick={() => openProduced(step)} className={cn(look, 'hover:border-line-3 hover:text-ink cursor-pointer')}>
          {body}
        </button>
      ) : (
        <span title={tip} className={look}>
          {body}
        </span>
      )}
    </li>
  );
}

function Mark({ state }: { state: PlanStepState }) {
  switch (state) {
    case 'done':
      return <Icon name="check" size={12} className="text-ok" />;
    case 'doing':
      return (
        <span aria-hidden="true" className="size-3 flex items-center justify-center">
          <span className="size-2 rounded-full bg-accent motion-safe:animate-orch-pulse" />
        </span>
      );
    case 'skipped':
      return (
        <span aria-hidden="true" className="size-3 flex items-center justify-center">
          <span className="w-2 h-px bg-ink-4" />
        </span>
      );
    default:
      return (
        <span aria-hidden="true" className="size-3 flex items-center justify-center">
          <span className="size-2 rounded-full border border-ink-4" />
        </span>
      );
  }
}
