import type { ReactNode } from 'react';

/**
 * What shows over the lower edge of the window: the voice lines, the web connection banner and the toasts. Each has its own
 * fixed place, and this draws nothing. On a phone, where each is as wide as the window, they stand in one column instead, so
 * none covers another: the first child lowest, above the bottom bar (`--frame-bottom`, PhoneNav.tsx) and above the buttons a
 * screen has at its lower edge (`--toast-lift`). No z-index here: each line keeps its own, under or over the dialogs.
 */
export function BottomLines({ children }: { children: ReactNode }) {
  return (
    <div
      data-testid="bottom-lines"
      className="contents phone:absolute phone:inset-x-2 phone:bottom-[calc(var(--frame-bottom,0px)+8px+var(--toast-lift,0px))] phone:max-h-[calc(100%-var(--spacing-header)-var(--frame-bottom,0px)-var(--toast-lift,0px)-16px)] phone:flex phone:flex-col-reverse phone:items-center phone:gap-2 phone:pointer-events-none"
    >
      {children}
    </div>
  );
}
