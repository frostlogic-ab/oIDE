import type { ReactNode } from 'react';

/**
 * What shows over the lower edge of the window: the countdown, the voice lines, on a phone the driving banner, the web
 * connection banner and the toasts. Each has its own fixed place, and this draws nothing. On a phone, where each is as wide
 * as the window, they stand in one column instead, so none covers another: the first child lowest, above the bottom bar
 * (`--frame-bottom`, PhoneNav.tsx) and above the buttons at the lower edge of a screen (`--toast-lift`) or of the
 * orchestrator's panel over it (`--panel-lift`). That distance is the `before:` box: in a window too low for everything
 * the toasts give way first, then it does, and the lines stay in view. No z-index here: each line keeps its own, under or
 * over the dialogs.
 */
export function BottomLines({ children }: { children: ReactNode }) {
  return (
    <div
      data-testid="bottom-lines"
      className="contents phone:absolute phone:inset-x-2 phone:bottom-(--frame-bottom,0px) phone:top-[calc(var(--spacing-header)+8px)] phone:before:h-[var(--panel-lift,var(--toast-lift,0px))] phone:before:content-[''] phone:flex phone:flex-col-reverse phone:items-center phone:gap-2 phone:pointer-events-none"
    >
      {children}
    </div>
  );
}
