import type { ReactNode, Ref } from 'react';
import { Icon, cn } from '@oide/ui';

/** Below this width of the status bar (its container query) a tab leaves out what it can do without. */
export const TAB_NARROW_HIDDEN = '@max-[1100px]/status:hidden';

export interface DockTabProps {
  /** What the tab is about, for the group of its two buttons. */
  group: string;
  testId: string;
  title: string;
  detail: ReactNode;
  /** Opens what waits in the tab: the accessible name and the hover text. */
  open: { name: string; hint: string; run: () => void; ref?: Ref<HTMLButtonElement> };
  close: { name: string; hint: string; run: () => void };
  /** Keeps its text when the bar gets narrow (it is short); otherwise the detail truncates. */
  whole?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/** Something put aside that waits as a tab in the status bar, with its own × (Spawn's draft, unfinished setup). On a phone a full-width chip above the bottom bar. */
export function DockTab({ group, testId, title, detail, open, close, whole = false, ref }: DockTabProps) {
  return (
    <div
      ref={ref}
      role="group"
      aria-label={group}
      data-testid={testId}
      className={cn(
        'h-[22px] max-w-[320px] phone:h-[46px] phone:max-w-none flex items-center rounded-[5px] phone:rounded-md border border-line-3 bg-card text-ink-2',
        whole ? 'shrink-0' : 'min-w-[92px] shrink',
      )}
    >
      <button
        ref={open.ref}
        type="button"
        onClick={open.run}
        title={open.hint}
        aria-label={open.name}
        className="h-full min-w-0 phone:flex-1 flex items-center gap-1.5 pl-2 phone:pl-3 pr-1.5 phone:pr-3 border-0 rounded-l-[5px] bg-transparent text-[11.5px] phone:text-[13px] text-ink-2 hover:bg-selected hover:text-ink focus-visible:bg-selected"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" aria-hidden="true" />
        <span className="shrink-0 font-semibold text-ink">{title}</span>
        <span className="min-w-0 phone:flex-1 text-left truncate">{detail}</span>
        <Icon name="restore" size={12} className={cn('shrink-0 text-ink-3', TAB_NARROW_HIDDEN)} />
      </button>
      <button
        type="button"
        onClick={close.run}
        aria-label={close.name}
        title={close.hint}
        className="h-full w-[22px] phone:w-11 shrink-0 flex items-center justify-center border-0 border-l border-line-3 rounded-r-[5px] bg-transparent text-ink-3 hover:bg-selected hover:text-ink focus-visible:bg-selected"
      >
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}
