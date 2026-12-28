import type { CSSProperties } from 'react';
import { Icon, cn, type IconName } from '@oide/ui';
import type { LineMark } from '../lib/line';

/** A filled or outlined 16px circle with an icon in it: the marks that ask for a look. The others are a 10px dot. */
const ICONS: Partial<Record<LineMark, { icon?: IconName; size: number; className: string }>> = {
  vault: { icon: 'key', size: 11, className: 'border-warn bg-warn text-on-accent' },
  permission: { icon: 'terminal', size: 11, className: 'border-warn bg-warn text-on-accent' },
  question: { icon: 'comment', size: 11, className: 'border-warn bg-warn text-on-accent' },
  stopped: { icon: 'close', size: 11, className: 'border-bad bg-bad text-on-accent' },
  limit: { icon: 'pause', size: 10, className: 'border-warn text-warn' },
  // Both wait for the person, so they share a mark; the column says which. Never the look of work oIDE is still on.
  failed: { icon: 'exclamation', size: 12, className: 'border-warn bg-warn text-on-accent' },
  unchecked: { icon: 'exclamation', size: 12, className: 'border-warn bg-warn text-on-accent' },
  failing: { icon: 'refresh', size: 10, className: 'border-bad text-bad' },
  ci: { icon: 'exclamation', size: 12, className: 'border-bad text-bad' },
  conflicts: { icon: 'branch', size: 10, className: 'border-warn text-warn' },
  fixing: { icon: 'refresh', size: 10, className: 'border-warn text-warn' },
  person: { icon: 'eye', size: 11, className: 'border-review text-review' },
  // Empty: the place where Verified work has its check.
  unverified: { size: 0, className: 'border-review' },
  ready: { icon: 'check', size: 12, className: 'border-review bg-review text-on-accent' },
};

/** `checks` is an empty ring and `review` a half-filled one: the same green, so the shape tells them apart. */
const DOTS: Partial<Record<LineMark, string>> = {
  queued: 'border-dashed border-line-hover',
  ended: 'border-ink-3 bg-ink-3',
  running: 'border-[color-mix(in_srgb,var(--color-ok)_70%,var(--color-ground))] bg-[color-mix(in_srgb,var(--color-ok)_40%,var(--color-ground))]',
  checks: 'border-ok',
  review: 'border-ok bg-[linear-gradient(90deg,var(--color-ok)_50%,transparent_50%)]',
  landed: 'border-line-3 bg-line-3',
};

/** Thicker than the icons' own stroke: they are drawn at 10 to 12px. Inline, because `.ico` sets a stroke width. */
const STROKE: CSSProperties = { strokeWidth: 2.6 };

/** An agent's status on the line and in Focus's agent list, 16px wide. Decorative: what shows it says the status in words. */
export function StatusMark({ mark }: { mark: LineMark }) {
  const icon = ICONS[mark];
  return (
    <span aria-hidden="true" data-mark={mark} className="w-4 h-4 shrink-0 grid place-items-center">
      {icon ? (
        <span className={cn('w-4 h-4 box-border grid place-items-center rounded-full border-[1.5px]', icon.className)}>
          {icon.icon && <Icon name={icon.icon} size={icon.size} style={STROKE} />}
        </span>
      ) : (
        <span className={cn('w-2.5 h-2.5 box-border rounded-full border-[1.5px]', DOTS[mark])} />
      )}
    </span>
  );
}
