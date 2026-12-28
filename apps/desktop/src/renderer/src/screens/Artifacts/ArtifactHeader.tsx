/**
 * The header of an open artifact (screen-artifacts.md › Header, kanban-boards.md › The header): every
 * kind gets the same shell, so the title and Back sit in the same place and the header keeps the
 * same height whatever the artifact shows.
 *
 * Row 1, one line that never wraps: Back to Artifacts, the title (cut short, full text in its
 * `title`) over one meta line, then the actions on the right. An optional strip under it holds
 * status that changes (a board's Autopilot and sync lines), so a hold reason or a warning coming
 * and going never moves the actions.
 *
 * The wrapper is a container (`@container`): the actions and the strip answer to the width the
 * header has, not the window's, with `@max-[…]` variants. Tailwind needs the classes spelled out, so
 * the widths (px) at which a board's header gives way are listed here and written literally where used:
 * - below 1040: the flow line hides (its text moves into the strip's info icon);
 * - below 900: Plan with an agent… and Research… show their icons only;
 * - below 820: the sync line hides (Sync now's tooltip says it);
 * - below 760: Search cards becomes an icon button that opens the field.
 *
 * On a phone Back is its icon only and the strip wraps; `actions` holds what fits there (screen-artifacts.md › An open artifact on a phone),
 * and `instead` takes the whole of row 1 (a board's open search).
 */
import type { ReactNode, Ref } from 'react';
import { Button, cn } from '@oide/ui';

export interface ArtifactHeaderProps {
  title: string;
  /** The line under the title: "Board · oide · in the repo · v3 · 12 cards · last change by you 1m ago". One line, cut short. */
  meta: ReactNode;
  /** The meta line in full, for its tooltip when it is cut short. */
  metaTitle?: string;
  onBack: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
  /** Shown right after the title ("Unsaved changes"). */
  badge?: ReactNode;
  /** A turned phone: the switches that are a row of their own upright (ArtifactPartSwitch), between the title and the actions. */
  switches?: ReactNode;
  /** Row 1's right side, in order. */
  actions: ReactNode;
  /** A strip under row 1 (ArtifactHeaderStrip), or nothing. */
  strip?: ReactNode;
  /** Shown in row 1 in place of Back, the title and the actions. */
  instead?: ReactNode;
  /** Out of the way, still mounted: a turned phone with the keyboard open has room for the message box only (`useWritingLow`). */
  hidden?: boolean;
}

export function ArtifactHeader({ title, meta, metaTitle, onBack, headingRef, badge, switches, actions, strip, instead, hidden }: ArtifactHeaderProps) {
  return (
    <div className={cn('@container shrink-0', hidden && 'hidden')} data-testid="artifact-header">
      <div className="h-14 flex items-center gap-3 px-5 phone:gap-1.5 phone:px-1.5 border-b border-line bg-panel" data-testid="artifact-header-row">
        {instead || (
          <>
            <Button size={32} icon="chevron-left" onClick={onBack} className="shrink-0 phone:w-11 phone:px-0 phone:border-transparent">
              <span className="phone:sr-only">Artifacts</span>
            </Button>
            <div className="flex-1 min-w-0 turned:min-w-[140px] flex items-center gap-3">
              <div className="min-w-0 flex flex-col gap-0.5">
                <h2 ref={headingRef} tabIndex={-1} className="m-0 text-[16px] leading-5 font-semibold outline-none truncate" title={title}>
                  {title}
                </h2>
                <span className="text-[12px] leading-4 text-ink-3 truncate" title={metaTitle}>
                  {meta}
                </span>
              </div>
              {badge && <div className="shrink-0 phone:sr-only">{badge}</div>}
            </div>
            {switches}
            <div className="shrink-0 flex items-center gap-2" data-testid="artifact-header-actions">
              {actions}
            </div>
          </>
        )}
      </div>
      {strip}
    </div>
  );
}

/** A part of a board's strip: on a phone a row of its own, its text in full (STRIP_TEXT) with its buttons beside or under it. */
export const STRIP_ROW = 'phone:w-full phone:flex-wrap phone:gap-x-3 phone:gap-y-0 phone:border-line phone:not-first:border-t';
/** The text of such a row: beside a short button, otherwise over the whole width. */
export const STRIP_TEXT = 'phone:flex-[1_1_12rem] phone:py-1.5 phone:whitespace-normal phone:overflow-visible phone:wrap-anywhere';

/** The thin bar under row 1: status on the left, more status and its actions on the right. Wraps on a phone only. */
export function ArtifactHeaderStrip({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className={cn('h-8 flex items-center gap-4 px-5 phone:h-auto phone:min-h-8 phone:flex-wrap phone:gap-x-3 phone:gap-y-0 phone:px-3 phone:py-1 border-b border-line bg-panel text-[12px]', className)} data-testid="artifact-header-strip">
      {children}
    </div>
  );
}
