import { buttonClass, cn, Icon, IconButton, type ButtonVariant, type IconName } from '@oide/ui';
import { durationOf, useUi, type ToastLevel } from '../../stores/ui';

/**
 * How each level looks: a status icon in the level's colour and a border tinted to match, the same
 * pairs the status cards use (ok / warn / bad lines). Errors and warnings name their level for
 * screen readers, so the level is never told by colour alone.
 */
const LEVEL: Readonly<
  Record<ToastLevel, { icon: IconName; tone: string; border: string; label?: string; action: ButtonVariant }>
> = {
  info: { icon: 'info', tone: 'text-accent', border: 'border-line-3', action: 'primary' },
  success: { icon: 'check', tone: 'text-ok', border: 'border-ok-line', action: 'primary' },
  warning: { icon: 'warning', tone: 'text-warn', border: 'border-warn-line', label: 'Warning', action: 'warn' },
  error: { icon: 'alert-circle', tone: 'text-bad', border: 'border-bad-line', label: 'Error', action: 'secondary' },
};

/**
 * Toasts: dark raised cards in the app's own palette (ADR 0022; the canvas drew a light pill).
 * Bottom-left, just right of the rail and above the status bar, so they never sit over a screen's
 * action column (Review's Merge / Open pull request, tile buttons, the Focus composer). A screen with buttons along its
 * lower edge lifts them with `--toast-lift` (the line's answer cards). On a phone they take the full width, in the column
 * of BottomLines.tsx, their buttons under the text. At most 3
 * (stores/ui.ts `MAX_TOASTS`); info and success leave after 5 s, warnings after 10 s, errors stay
 * until dismissed. A toast with a second answer drops Dismiss (×) only when it times out: a sticky
 * one keeps it after its buttons, so closing it is never the same as answering. Hover or focus holds a toast. The region is polite; errors announce assertively
 * (`role="alert"`).
 */
export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  const hold = useUi((s) => s.holdToast);
  const release = useUi((s) => s.releaseToast);
  return (
    <div
      className={cn(
        'fixed left-[calc(var(--spacing-rail)+16px)] bottom-[calc(var(--spacing-status)+12px+var(--toast-lift,0px))] flex flex-col items-start gap-2 pointer-events-none phone:z-[46] phone:relative phone:left-0 phone:bottom-0 phone:w-full phone:min-h-0 phone:shrink-[1000] phone:items-stretch phone:overflow-y-auto',
        toasts.some((t) => t.overDialog) ? 'z-[51]' : 'z-40',
      )}
      aria-live="polite"
      aria-label="Notifications"
      role="region"
      data-testid="toasts"
    >
      {toasts.map((t) => {
        const look = LEVEL[t.level];
        return (
          <div
            key={t.id}
            role={t.level === 'error' ? 'alert' : 'status'}
            data-level={t.level}
            onMouseEnter={() => hold(t.id)}
            onMouseLeave={() => release(t.id)}
            onFocus={() => hold(t.id)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) release(t.id);
            }}
            className={cn(
              'pointer-events-auto flex items-start gap-2.5 min-w-[280px] max-w-[480px] py-2 pr-2 pl-3 phone:flex-wrap phone:shrink-0 phone:min-w-0 phone:max-w-none',
              'rounded-lg border bg-raised text-ink text-[12.5px] shadow-toast motion-safe:animate-toast-in',
              look.border,
            )}
          >
            <span className={cn('h-7 flex items-center shrink-0', look.tone)}>
              <Icon name={look.icon} size={16} title={look.label} />
            </span>
            <span className="flex-1 phone:basis-[60%] min-w-0 py-[5.5px] leading-[17px] break-words">
              {t.message}
              {(t.count ?? 1) > 1 && (
                <span className="ml-1.5 px-1 rounded-xs bg-line-2 font-mono text-[11px] text-ink-3 align-[1px]">×{t.count}</span>
              )}
            </span>
            {(t.action || t.secondary) && (
              <span className="flex items-center gap-1.5 shrink-0 phone:order-last phone:w-full phone:justify-end">
                {t.action && (
                  <button
                    type="button"
                    onClick={() => {
                      t.action?.run();
                      dismiss(t.id);
                    }}
                    className={buttonClass(look.action)}
                  >
                    {t.action.label}
                  </button>
                )}
                {t.secondary && (
                  <button
                    type="button"
                    onClick={() => {
                      t.secondary?.run();
                      dismiss(t.id);
                    }}
                    className={buttonClass('secondary')}
                  >
                    {t.secondary.label}
                  </button>
                )}
              </span>
            )}
            {(!t.secondary || durationOf(t) === 0) && (
              <IconButton icon="close" iconSize={14} aria-label={`Dismiss: ${t.message}`} title="Dismiss" onClick={() => dismiss(t.id)} />
            )}
          </div>
        );
      })}
    </div>
  );
}
