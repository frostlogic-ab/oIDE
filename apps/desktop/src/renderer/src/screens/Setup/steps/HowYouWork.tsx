import { useId, useRef, useState, type ReactNode } from 'react';
import { AgentProvider, type LandingMode, type SetupAnswers, type SetupCare, type SetupUpdateInput, type SetupWork } from '@oide/protocol';
import { Icon, cn } from '@oide/ui';
import { ipcErrorMessage } from '../../../lib/bridge';
import { useSetup } from '../../../stores/setup';
import { toast } from '../../../stores/ui';
import { StepIntro } from '../StepIntro';

interface Choice<T extends string> {
  value: T;
  label: string;
  desc: string;
}

const SUBS: ReadonlyArray<Choice<AgentProvider>> = [
  { value: 'claude', label: 'Claude', desc: 'Runs Claude Code agents' },
  { value: 'codex', label: 'ChatGPT', desc: 'Runs Codex agents' },
  { value: 'antigravity', label: 'Google', desc: 'Runs Antigravity agents' },
];
const WORK: ReadonlyArray<Choice<SetupWork>> = [
  { value: 'auto', label: 'On their own, from a board', desc: 'Autopilot starts an agent for each card you approve. This is what oIDE does best.' },
  { value: 'many', label: 'Several side by side', desc: 'You start each one, and they work at the same time.' },
  { value: 'one', label: 'One at a time, with me', desc: 'You follow along and answer as it goes.' },
];
const LAND: ReadonlyArray<Choice<LandingMode>> = [
  { value: 'pull_request', label: 'Pull request', desc: 'oIDE opens it, your team’s rules take over.' },
  { value: 'merge_main', label: 'Merge into main', desc: 'oIDE merges once the checks pass.' },
  { value: 'manual', label: 'Manual', desc: 'Nothing lands without your click.' },
];
const CARE: ReadonlyArray<Choice<SetupCare>> = [
  { value: 'mistakes', label: 'Catching mistakes', desc: 'Uses more of your plan.' },
  { value: 'balance', label: 'A balance', desc: 'Close to oIDE’s own defaults.' },
  { value: 'plan', label: 'Making my plan last', desc: 'Fewer extra agents.' },
];

type Answers = NonNullable<SetupUpdateInput['answers']>;

/**
 * The answers, each shown at once and saved in the order given: the next click builds on what the person sees, not on what
 * main has answered so far. One that could not be saved goes back to what is kept.
 */
function useAnswers(): { answers: SetupAnswers; ready: boolean; save(patch: Answers): void } {
  const kept = useSetup((s) => s.state?.answers);
  const [pending, setPending] = useState<readonly Answers[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const save = (patch: Answers) => {
    setPending((list) => [...list, patch]);
    queue.current = queue.current
      .then(() => useSetup.getState().update({ answers: patch }))
      .catch((err: unknown) => void toast(`Couldn't save your answer: ${ipcErrorMessage(err)}`, 'error'))
      .finally(() => setPending((list) => list.filter((p) => p !== patch)));
  };
  return { answers: Object.assign({}, kept, ...pending) as SetupAnswers, ready: kept !== undefined, save };
}

/** Step 1 of setup: four questions, whose answers decide what setup suggests. No answer changes a setting. */
export default function HowYouWork() {
  const { answers, ready, save } = useAnswers();
  const subs = answers.subs ?? [];
  return (
    <>
      <StepIntro title="How do you want to work?">Your answers decide what setup suggests. Nothing changes until you switch it on.</StepIntro>
      <Question
        legend="Which subscriptions do you have?"
        options={SUBS}
        multi
        picked={subs}
        disabled={!ready}
        onPick={(value, on) => save({ subs: AgentProvider.options.filter((p) => (p === value ? on : subs.includes(p))) })}
      >
        {subs.includes('claude') && <AccountsQuestion value={answers.multi} onChange={(multi) => save({ multi })} />}
      </Question>
      <Question legend="How should agents work for you?" options={WORK} columns={1} picked={[answers.work]} disabled={!ready} onPick={(work) => save({ work })} />
      <Question legend="How should finished work land?" options={LAND} picked={[answers.land]} disabled={!ready} onPick={(land) => save({ land })} />
      <Question legend="What matters more?" options={CARE} picked={[answers.care]} disabled={!ready} onPick={(care) => save({ care })} />
    </>
  );
}

/** One question: native radios, or checkboxes with `multi`, each in a card that is its label. */
function Question<T extends string>({
  legend,
  options,
  picked,
  onPick,
  multi = false,
  columns = 3,
  disabled,
  children,
}: {
  legend: string;
  options: ReadonlyArray<Choice<T>>;
  picked: ReadonlyArray<T | undefined>;
  onPick: (value: T, on: boolean) => void;
  multi?: boolean;
  columns?: 1 | 3;
  disabled: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <fieldset role={multi ? undefined : 'radiogroup'} disabled={disabled} className="m-0 mt-[22px] p-0 border-0 min-w-0">
      <legend className="p-0 text-[13px] font-semibold">{legend}</legend>
      <div className={cn('grid gap-2 pt-2.5', columns === 3 && 'grid-cols-3 phone:grid-cols-1')}>
        {options.map((o) => {
          const on = picked.includes(o.value);
          return (
            <label
              key={o.value}
              className={cn(
                'flex items-start gap-2.5 min-w-0 touch:min-h-11 px-3 py-2.5 rounded-[10px] border text-[13px] text-ink cursor-pointer',
                'has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-accent',
                on ? 'border-accent bg-selected-2' : 'border-line-2 bg-card hover:border-line-hover',
              )}
            >
              <span className="relative size-3.5 mt-px shrink-0 flex">
                <input
                  type={multi ? 'checkbox' : 'radio'}
                  name={id}
                  value={o.value}
                  checked={on}
                  aria-labelledby={`${id}-${o.value}`}
                  aria-describedby={`${id}-${o.value}-d`}
                  onChange={(e) => onPick(o.value, e.target.checked)}
                  className={cn(
                    'appearance-none m-0 size-full border-[1.5px] outline-none cursor-pointer',
                    multi ? 'rounded-[3px]' : 'rounded-full',
                    on ? 'border-accent bg-accent' : 'border-ink-4 bg-transparent',
                    on && !multi && 'shadow-[inset_0_0_0_2.5px_var(--color-selected-2)]',
                  )}
                />
                {multi && on && (
                  <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center text-on-accent pointer-events-none">
                    <Icon name="check" size={11} />
                  </span>
                )}
              </span>
              <span className="min-w-0">
                <span id={`${id}-${o.value}`}>{o.label}</span>
                <span id={`${id}-${o.value}-d`} className="block mt-[3px] text-[12px] leading-[1.45] text-ink-3">
                  {o.desc}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {children}
    </fieldset>
  );
}

/** Asked under the subscriptions while Claude is one of them. Not a SegmentedControl: that one always has a choice made. */
function AccountsQuestion({ value, onChange }: { value: boolean | undefined; onChange: (multi: boolean) => void }) {
  const id = useId();
  return (
    <div role="radiogroup" aria-labelledby={`${id}-t`} className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <span id={`${id}-t`} className="text-[13px]">
        More than one Claude account, such as work and personal?
      </span>
      <span className="inline-flex gap-1 p-[3px] rounded-lg border border-line-2 bg-chrome">
        {([true, false] as const).map((multi) => (
          <label
            key={String(multi)}
            className={cn(
              'relative h-[26px] touch:h-11 touch:min-w-11 px-3 flex items-center justify-center rounded-md text-[12px] cursor-pointer',
              'has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-accent',
              value === multi ? 'bg-selected text-ink font-semibold' : 'text-ink-3 hover:text-ink-2',
            )}
          >
            <input type="radio" name={id} checked={value === multi} onChange={() => onChange(multi)} className="appearance-none absolute inset-0 m-0 outline-none cursor-pointer" />
            {multi ? 'Yes' : 'No'}
          </label>
        ))}
      </span>
    </div>
  );
}
