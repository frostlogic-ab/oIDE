/**
 * Settings building blocks, copied from Settings.dc.html: `.row`, `.rl`, `.rt`, `.rd`, `.sec`, `.inp`.
 */
import { createContext, useContext, useId, type ReactNode } from 'react';
import { Icon, Tooltip, cn } from '@oide/ui';
import type { Settings } from '@oide/protocol';
import { ipcErrorMessage } from '../../lib/bridge';
import { useSettings } from '../../stores/settings';
import { toast } from '../../stores/ui';

/** `.inp`: 34px, radius 8, line-3 border, card fill. */
export const inp = 'h-[34px] touch:min-h-11 px-2.5 rounded-md border border-line-3 bg-card text-ink text-[13px] outline-none focus:border-accent box-border min-w-0 placeholder:text-ink-3 disabled:opacity-50';
/**
 * `.inp` at 12px. Not `cn(inp, 'text-[12px]')`: `cn` does not merge classes, and Tailwind emits
 * `text-[13px]` after `text-[12px]`, so the 13px would win.
 */
export const inpSm = inp.replace('text-[13px]', 'text-[12px]');
export const inpInvalid = '!border-bad';
/** Small outline button (h30/32 in the design). */
export const outlineBtn =
  'inline-flex items-center justify-center h-[30px] touch:min-h-11 touch:min-w-11 px-3 rounded-[7px] border border-line-3 bg-transparent text-ink text-[12.5px] hover:bg-raised disabled:opacity-50 whitespace-nowrap';

/** The filled button that saves a form. */
export const primaryBtn =
  'inline-flex items-center justify-center h-[30px] touch:min-h-11 px-3 rounded-[7px] border border-transparent bg-accent text-on-accent font-semibold text-[12.5px] hover:brightness-110 disabled:opacity-50';
/** A field with a width of its own has the whole row on a phone. */
export const fullOnPhone = 'phone:w-full';

/** A section's heading. On a phone the bar with the Back button names the section instead (index.tsx). */
export function H1({ children }: { children: ReactNode }) {
  return <h1 className="phone:hidden m-0 mb-1.5 text-[20px] font-semibold">{children}</h1>;
}

export function Rd({ children, className, id, 'data-row-label': rowLabel }: { children: ReactNode; className?: string; id?: string; 'data-row-label'?: boolean }) {
  return (
    <span id={id} data-row-label={rowLabel || undefined} className={cn('text-[12.5px] text-ink-3 leading-[1.45]', className)}>
      {children}
    </span>
  );
}

/** A list that failed to load: the reason and a Try again, in place of a "Loading…" that would never end. */
export function LoadFailed({ what, error, onRetry, className }: { what: string; error: string; onRetry(): void; className?: string }) {
  return (
    <div role="alert" className={cn('flex items-center gap-3 text-[12.5px] text-bad leading-[1.45]', className)}>
      <span className="flex-1 min-w-0">
        Couldn't load {what}: {error}
      </span>
      <button type="button" className={outlineBtn} onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

/** A section heading. `id`: an anchor another screen opens Settings on (`settingsAnchorId`); it takes focus then. */
export function Sec({ children, className, id }: { children: ReactNode; className?: string; id?: string }) {
  return (
    <h2 id={id} tabIndex={id ? -1 : undefined} className={cn('m-0 mt-[22px] text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3 outline-none scroll-mt-4', className)}>
      {children}
    </h2>
  );
}

/** A group heading inside a Settings › Projects panel (Checks, Landing): small caps, like `Sec` one size down. */
export function GroupHeading({ children, id, info, infoLabel }: { children: ReactNode; id?: string; info?: ReactNode; infoLabel?: string }) {
  return (
    <h4 className="m-0 mt-3.5 mb-0.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
      <span id={id}>{children}</span>
      {info && <InfoTip label={infoLabel ?? 'About this group'}>{info}</InfoTip>}
    </h4>
  );
}

/**
 * An info button (stroke "i") whose shared tooltip holds the full explanation of a setting whose
 * description is cut to one line. Keyboard-reachable: Tab focuses it and the tooltip shows on focus.
 * By touch a tap shows it, and a second one or a tap elsewhere closes it; 44px around it take the tap.
 */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip content={children} placement="bottom-start" portal showOnTap className="whitespace-normal! w-max max-w-[340px] text-left leading-[1.45]">
      <button
        type="button"
        aria-label={label}
        className="inline-flex items-center justify-center w-5 h-5 -my-0.5 rounded-full border-0 bg-transparent text-ink-3 hover:text-ink focus-visible:text-ink touch:relative touch:after:absolute touch:after:-inset-3"
      >
        <Icon name="info" size={14} />
      </button>
    </Tooltip>
  );
}

/**
 * Rows drawn narrow (the Autopilot screen's inspector): the description moves behind the info tip next to the title
 * and the row stacks its control under the title. Settings itself leaves it off.
 */
export const CompactRows = createContext(false);

/**
 * One settings row: title + description on the left, the control on the right. `control` receives
 * the ids to wire `aria-labelledby` / `aria-describedby`. `info`: the full explanation, behind an
 * info tooltip next to the title, when `desc` is the one-line version. `badge` stands beside the title and is part
 * of `descId`. On a phone a control that does not fit beside the text goes below it, and is never wider than the row.
 */
export function Row({
  id,
  setting,
  title,
  desc: fullDesc,
  info: fullInfo,
  badge,
  children,
  error,
  className,
}: {
  /** An anchor another screen opens Settings on (`settingsAnchorId`); the row takes focus then. */
  id?: string | undefined;
  /** `data-setting`: the settings path the row edits (`agents.verification.maxRounds`); drive mode pulses the row by it. */
  setting?: string | undefined;
  title: ReactNode;
  desc?: ReactNode;
  info?: ReactNode;
  /** Beside the title (setup's "Suggested"): it describes the control and is not part of its name. */
  badge?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: (ids: { titleId: string; descId?: string; errorId?: string }) => ReactNode;
}) {
  const compact = useContext(CompactRows);
  const desc = compact ? undefined : fullDesc;
  const info = compact ? (fullInfo ?? fullDesc) : fullInfo;
  const base = useId();
  const titleId = `${base}-t`;
  const descId = desc ? `${base}-d` : undefined;
  const badgeId = badge ? `${base}-b` : undefined;
  const errorId = error ? `${base}-e` : undefined;
  const titleEl = (
    <span id={titleId} data-row-label className="font-semibold">
      {title}
    </span>
  );
  return (
    <div
      id={id}
      data-settings-row
      {...(setting ? { 'data-setting': setting } : {})}
      tabIndex={-1}
      className={cn(
        'flex items-center border-b border-line-6 flex-wrap scroll-mt-4 data-found:rounded-md outline-hidden',
        compact ? 'gap-x-3 gap-y-2 py-2.5' : 'gap-4 py-3.5 phone:gap-y-2.5',
        'phone:*:max-w-full',
        // Landed on by Search settings: the accent outline for a moment (index.tsx `FOUND_MS`), fading
        // out unless the person prefers reduced motion.
        'outline-offset-2 transition-[outline-color] duration-500 motion-reduce:transition-none data-found:outline-2 data-found:outline-solid data-found:outline-accent',
        className,
      )}
    >
      <div className={cn('flex-1 flex flex-col gap-[3px]', compact ? 'min-w-[150px]' : 'min-w-[260px] phone:min-w-[180px]')}>
        {info || badge ? (
          <span className={cn('flex items-center', badge ? 'gap-2 flex-wrap' : 'gap-1.5')}>
            {titleEl}
            {info && <InfoTip label={`About ${typeof title === 'string' ? title : 'this setting'}`}>{info}</InfoTip>}
            {badge && (
              <span id={badgeId} className="inline-flex">
                {badge}
              </span>
            )}
          </span>
        ) : (
          titleEl
        )}
        {desc && (
          <Rd id={descId} data-row-label>
            {desc}
          </Rd>
        )}
        {error && (
          <span id={errorId} role="alert" className="text-[12px] text-bad">
            {error}
          </span>
        )}
      </div>
      {children({ titleId, descId: describedBy(badgeId, descId), errorId })}
    </div>
  );
}

/** `aria-describedby` from optional ids. */
export const describedBy = (...ids: Array<string | undefined>) => ids.filter(Boolean).join(' ') || undefined;

/** Save a deep-merge patch through the settings store; errors become toasts. */
export async function savePatch(patch: Record<string, unknown>): Promise<Settings | null> {
  try {
    return await useSettings.getState().update(patch);
  } catch (err) {
    toast(`Could not save: ${ipcErrorMessage(err)}`, 'error');
    return null;
  }
}

/** Pills radiogroup like the design's model pills (accent-free, selected = `selected`). */
export function Pills<T extends string>({
  label,
  options,
  value,
  onChange,
  size = 26,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T | undefined;
  onChange: (v: T) => void;
  size?: 26 | 28;
}) {
  const move = (dir: 1 | -1) => {
    const i = Math.max(0, options.findIndex((o) => o.value === value));
    const next = options[(i + dir + options.length) % options.length]!;
    onChange(next.value);
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex flex-wrap gap-1 p-[3px] phone:max-w-full rounded-md bg-chrome border border-line-2"
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          move(1);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          move(-1);
        }
      }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (value === undefined && o === options[0]) ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cn(
              'border-0 rounded-sm px-3 whitespace-nowrap touch:min-h-11 touch:min-w-11 phone:max-w-full phone:whitespace-normal',
              size === 26 ? 'h-[26px] text-[12px]' : 'h-7 text-[12.5px]',
              on ? 'bg-selected text-ink font-semibold' : 'bg-transparent text-ink-3 hover:text-ink-2',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Under a control that saves to the project's `.oide/<file>` in the project folder: committing it is the team's call. */
export const savedToProjectText = (file: string) => `Saved to .oide/${file} in the project folder. Commit it to share it with the team.`;

export function SavedToProject({ file, className }: { file: string; className?: string }) {
  return (
    <Rd className={cn('block', className)}>
      Saved to <span className="font-mono">.oide/{file}</span> in the project folder. Commit it to share it with the team.
    </Rd>
  );
}
