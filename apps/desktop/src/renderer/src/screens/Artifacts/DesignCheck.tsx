/**
 * Design checks (Artifacts › open view › Preview › Check). The design frame's picker script runs a
 * bounded rule set on the page at the frame's current width (`oide-check` → `oide-check-result`,
 * artifact-preview.ts): text contrast, images without alt, controls without an accessible name, tap
 * targets under 24×24 px and horizontal overflow, at most 100 findings. The list sits over the
 * preview; a row outlines its element in the frame (`oide-highlight`), and Add to feedback turns it
 * into a pin in the Feedback tray, so Send N to agent sends it like any comment. Esc closes the list
 * (its own keymap scope, above the Viewer's, so Esc never leaves the artifact while it is open);
 * Check again runs the checks once more (after a timeout it reloads the preview first).
 *
 * The result is untrusted (the page can post anything): it counts only from the frame's window, for
 * the check that is pending, when it parses with `PreviewPickerMessage`; the words of each finding
 * are built here from its rule and numbers (model.ts `findingDetail`).
 */
import type { ReactNode } from 'react';
import type { DesignCheckFinding, DesignCheckRule, PreviewCheckResult } from '@oide/protocol';
import { Button } from '@oide/ui';
import { useKeymapScope } from '../../lib/useKeymap';
import { CHECK_RULE_LABEL, findingCounts, findingDetail } from './model';

const svg = (children: ReactNode, size = 14) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" className="ico shrink-0" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);

/** A checklist mark for the toolbar's Check button. */
export function CheckIcon({ size = 14 }: { size?: number }) {
  return svg(
    <>
      <path d="M4 6.5l1.8 1.8L9 5" />
      <path d="M12 7h8" />
      <path d="M4 13.5l1.8 1.8L9 12" />
      <path d="M12 14h8" />
      <path d="M5 20h4M12 20h8" />
    </>,
    size,
  );
}

/** One icon per rule, always shown with the rule's name (never colour alone). */
export function RuleIcon({ rule }: { rule: DesignCheckRule }) {
  switch (rule) {
    case 'contrast':
      return svg(
        <>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
        </>,
      );
    case 'alt':
      return svg(
        <>
          <rect x="3.5" y="5" width="17" height="14" rx="2" />
          <circle cx="9" cy="10" r="1.6" />
          <path d="M20.5 15.5l-4.5-4.5-8 8" />
        </>,
      );
    case 'name':
      return svg(
        <>
          <path d="M3.5 12.5V5a1.5 1.5 0 0 1 1.5-1.5h7.5l8 8-9 9z" />
          <circle cx="8" cy="8" r="1.3" />
        </>,
      );
    case 'tap-size':
      return svg(
        <>
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3.5" />
        </>,
      );
    case 'overflow':
      return svg(
        <>
          <path d="M3 12h18" />
          <path d="M7 8l-4 4 4 4M17 8l4 4-4 4" />
        </>,
      );
  }
}

/** The preview toolbar's Check button. */
export function CheckButton({ running, onCheck, disabledReason }: { running: boolean; onCheck: () => void; disabledReason?: string }) {
  return (
    <button
      type="button"
      disabled={!!disabledReason || running}
      aria-busy={running || undefined}
      title={disabledReason ?? 'Check the preview for low contrast, missing alt text, unnamed controls, small tap targets and overflow'}
      onClick={onCheck}
      className="h-7 touch:min-h-11 px-2.5 rounded-md border border-line-3 bg-transparent text-ink-2 hover:bg-raised text-[12px] flex items-center gap-1.5 shrink-0 disabled:opacity-50"
    >
      <CheckIcon />
      {running ? 'Checking…' : 'Check'}
    </button>
  );
}

export type CheckState = { id: number; status: 'running' } | { id: number; status: 'timeout' } | { id: number; status: 'done'; result: PreviewCheckResult };

export interface CheckFindingsProps {
  state: CheckState;
  /** Indexes of the findings already added to the Feedback tray. */
  added: ReadonlySet<number>;
  onHighlight: (selector: string | null) => void;
  onAdd: (indexes: readonly number[]) => void;
  /** Check again (after a timeout, the preview reloads first). */
  onRecheck?: () => void;
  onClose: () => void;
}

function summary(result: PreviewCheckResult): string {
  const n = result.findings.length;
  const at = `at ${Math.round(result.viewport.w)} px`;
  if (!n) return `No problems found ${at}.`;
  return `${result.truncated ? `First ${n}` : n} problem${n === 1 ? '' : 's'} found ${at}.`;
}

/** The findings list over the preview. */
export function CheckFindings({ state, added, onHighlight, onAdd, onRecheck, onClose }: CheckFindingsProps) {
  // Esc closes the list first: without this it falls through to the Viewer's view.back and leaves the artifact.
  useKeymapScope('artifact-design-check', { 'view.back': () => onClose() });
  const findings: readonly DesignCheckFinding[] = state.status === 'done' ? state.result.findings : [];
  const counts = findingCounts(findings);
  const open = findings.map((_f, i) => i).filter((i) => !added.has(i));
  return (
    <section
      aria-label="Design check"
      className="absolute z-20 top-2 right-2 w-[360px] max-w-[calc(100%-16px)] max-h-[calc(100%-16px)] flex flex-col rounded-[10px] border border-line-3 bg-card shadow-dialog text-[12.5px]"
      onMouseLeave={() => onHighlight(null)}
    >
      <header className="flex items-center gap-2 px-3 py-2 border-b border-line-2">
        <CheckIcon />
        <h2 className="text-[12.5px] font-semibold text-ink flex-1 min-w-0">Design check</h2>
        {open.length > 0 && (
          <Button size={28} variant="outline" onClick={() => onAdd(open)}>
            Add all
          </Button>
        )}
        {onRecheck && state.status === 'done' && (
          <Button size={28} variant="ghost" onClick={onRecheck} title="Run the checks again on the preview as it is now">
            Check again
          </Button>
        )}
        <button type="button" aria-label="Close design check" title="Close" onClick={onClose} className="h-7 w-7 grid place-items-center rounded-md text-ink-3 hover:bg-raised hover:text-ink">
          {svg(<path d="M6 6l12 12M18 6L6 18" />)}
        </button>
      </header>
      <p className="px-3 py-2 text-ink-2" aria-live="polite">
        {state.status === 'running' ? 'Checking the preview…' : state.status === 'timeout' ? 'The preview did not answer.' : summary(state.result)}
      </p>
      {state.status === 'timeout' && onRecheck && (
        <div className="px-3 pb-2">
          <Button size={28} variant="outline" onClick={onRecheck} title="Reload the preview and run the checks again">
            Reload and check again
          </Button>
        </div>
      )}
      {findings.length > 0 && (
        <>
          <p className="px-3 pb-2 flex flex-wrap gap-x-3 gap-y-1 text-ink-3 text-[11.5px]">
            {(Object.keys(CHECK_RULE_LABEL) as DesignCheckRule[])
              .filter((r) => counts[r] > 0)
              .map((r) => (
                <span key={r} className="inline-flex items-center gap-1">
                  <RuleIcon rule={r} />
                  {CHECK_RULE_LABEL[r]} {counts[r]}
                </span>
              ))}
          </p>
          <ul className="flex-1 min-h-0 overflow-auto border-t border-line-2" aria-label="Findings">
            {findings.map((f, i) => {
              const detail = findingDetail(f);
              const done = added.has(i);
              return (
                <li key={i} className="flex items-start gap-2 px-3 py-2 border-b border-line-2 last:border-b-0">
                  <button
                    type="button"
                    className="flex-1 min-w-0 text-left flex gap-2 rounded-md -m-1 p-1 hover:bg-raised focus-visible:bg-raised"
                    onClick={() => onHighlight(f.selector)}
                    onMouseEnter={() => onHighlight(f.selector)}
                    onFocus={() => onHighlight(f.selector)}
                    title="Show it in the preview"
                  >
                    <span className="text-warn mt-[1px]">
                      <RuleIcon rule={f.rule} />
                    </span>
                    <span className="min-w-0 flex flex-col gap-0.5">
                      <span className="text-ink">{detail}</span>
                      <span className="font-mono text-[11.5px] text-ink-3 truncate" title={f.selector}>
                        {f.selector || `<${f.tag}>`}
                      </span>
                    </span>
                  </button>
                  <Button size={28} variant={done ? 'ghost' : 'outline'} disabled={done} onClick={() => onAdd([i])} aria-label={done ? `Added: ${detail}` : `Add to feedback: ${detail}`}>
                    {done ? 'Added' : 'Add to feedback'}
                  </Button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

