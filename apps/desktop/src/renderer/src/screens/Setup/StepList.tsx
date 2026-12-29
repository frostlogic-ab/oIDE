import { Icon, cn } from '@oide/ui';
import { SETUP_LABELS, SETUP_PAGES, stepMark, stepsDone, voicePercent, type SetupFacts, type SetupPage, type StepMark } from '../../lib/setup/steps';

/** The six steps and Ready, each open at any time, with its mark: the current one, done, or skipped (never an error). */
export function StepList({ page, facts, onOpen, className }: { page: SetupPage; facts: SetupFacts; onOpen: (page: SetupPage) => void; className?: string }) {
  const done = stepsDone(facts);
  const percent = voicePercent(facts.voice);
  return (
    <ol className={cn('m-0 p-0 list-none flex flex-col gap-0.5', className)}>
      {SETUP_PAGES.map((id) => {
        const mark = stepMark(id, page, done, facts.setup);
        const loading = id === 'voice' && percent !== undefined && !done.voice;
        const note = loading ? `${percent}%` : mark === 'skipped' ? 'Skipped' : null;
        return (
          <li key={id}>
            <button
              type="button"
              aria-current={mark === 'current' ? 'step' : undefined}
              onClick={() => onOpen(id)}
              className={cn(
                'relative w-full h-8 touch:h-11 px-2.5 flex items-center gap-2 rounded-[7px] border-0 text-left text-[13px]',
                mark === 'current' ? 'bg-selected text-ink font-semibold' : 'bg-transparent text-ink-2 hover:bg-raised',
              )}
            >
              <Mark mark={mark} />
              {SETUP_LABELS[id]}
              {mark === 'done' && <span className="sr-only">, done</span>}
              {note && (
                <span className="ml-auto text-[11px] font-normal text-ink-3">
                  {loading && <span className="sr-only">downloading </span>}
                  {note}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export function Mark({ mark }: { mark: StepMark }) {
  if (mark === 'done')
    return (
      <span className="size-4 shrink-0 flex items-center justify-center text-ok">
        <Icon name="check" size={14} />
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-4 shrink-0 flex items-center justify-center rounded-full border-[1.5px]',
        mark === 'current' ? 'border-accent' : 'border-line-hover',
        mark === 'skipped' && 'border-dashed',
      )}
    >
      {mark === 'current' && <span className="size-[7px] rounded-full bg-accent" />}
    </span>
  );
}
