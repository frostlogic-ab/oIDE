/**
 * A reviewer's answers to the acceptance criteria (kanban-boards.md › Acceptance criteria): "3 of 4
 * criteria met", then each criterion with met / not met and the reviewer's note. Shown in Review's
 * card block (with the verdict for work without a card) and on the board card of the agent. Criteria and notes are untrusted text: plain text only.
 */
import { Icon, cn } from '@oide/ui';
import type { ReviewVerdict } from '@oide/protocol';

type Criteria = NonNullable<ReviewVerdict['criteria']>;

/** "3 of 4 criteria met" ("1 of 1 criterion met"). */
export function criteriaLine(criteria: Criteria): string {
  const met = criteria.filter((c) => c.met).length;
  return `${met} of ${criteria.length} ${criteria.length === 1 ? 'criterion' : 'criteria'} met`;
}

export const CRITERIA_CHANGED = "The card's criteria changed since this agent started";

export function CriteriaChecklist({ criteria, changed, compact = false }: { criteria: Criteria; changed?: boolean; compact?: boolean }) {
  const line = criteriaLine(criteria);
  return (
    <div className="flex flex-col gap-1.5" role="group" aria-label={line}>
      <span className={cn('font-semibold text-ink-2', compact ? 'text-[11.5px]' : 'text-[12px]')}>{line}</span>
      <ul className="list-none m-0 p-0 flex flex-col gap-1.5">
        {criteria.map((c, i) => (
          <li key={i} className={cn('flex items-start gap-2 leading-[1.45]', compact ? 'text-[12px]' : 'text-[12.5px]')}>
            <Icon name={c.met ? 'check' : 'close'} size={13} className="shrink-0 mt-[2px]" style={{ color: c.met ? '#7FC8A9' : '#F08A8A' }} />
            <span className="min-w-0 flex flex-col gap-0.5">
              <span className="text-ink break-words">
                <span className="sr-only">{c.met ? 'Met: ' : 'Not met: '}</span>
                {c.text}
              </span>
              {c.note && <span className="text-ink-3 break-words whitespace-pre-wrap">{c.note}</span>}
            </span>
          </li>
        ))}
      </ul>
      {changed && <span className="text-[12px] text-warn">{CRITERIA_CHANGED}</span>}
    </div>
  );
}
