import { Fragment } from 'react';
import type { CliInfo } from '@oide/protocol';
import { Tooltip, cn } from '@oide/ui';
import { formatResetWhen } from '../../lib/format';
import { codexWindowLabel, codexWindowShort, liveCodexWindows } from '../../lib/planWindows';
import { navigate } from '../../stores/router';

type CodexWindow = NonNullable<CliInfo['usage']>[number];

/**
 * One bar keeps the meter narrow beside Claude Code's (the status bar must fit 1100px with every chip); the tooltip
 * lists every window.
 */
const MAX_BARS = 1;

/** The windows that get a bar: the ones closest to their limit (MAX_BARS of them), shortest first. */
export function codexMeterWindows(usage: CliInfo['usage'], now: number): CodexWindow[] {
  const live = liveCodexWindows(usage, now);
  if (live.length <= MAX_BARS) return live;
  const keep = new Set([...live].sort((a, b) => b.usedPercent - a.usedPercent).slice(0, MAX_BARS));
  return live.filter((u) => keep.has(u));
}

export const codexPct = (u: CodexWindow): number => Math.round(Math.min(100, Math.max(0, u.usedPercent)));

/**
 * Status-bar meter of the Codex plan (ADR 0040): the usage windows Codex itself reported
 * (`account/rateLimits/updated`, kept in main's `CliInfo.usage`), never a guessed number. Shown once Codex reported
 * one and while it is not known to be signed out; hover lists each window with its reset. Opens Settings › Codex.
 */
export function CodexUsageMeter({ info, now }: { info: CliInfo | null; now: number }) {
  if (!info?.found || info.signedIn === 'no') return null;
  const all = liveCodexWindows(info.usage, now);
  const meters = codexMeterWindows(info.usage, now);
  if (!meters.length) return null;
  const lines = [
    ...(info.planName ? [`Codex plan: ${info.planName}`] : []),
    ...all.map((u) => `${codexWindowLabel(u.windowMinutes)}: ${codexPct(u)}% used${u.resetsAt !== undefined ? ` · resets ${formatResetWhen(u.resetsAt, now)}` : ''}`),
    'Reported by the Codex CLI',
  ];
  return (
    <Tooltip
      content={
        <>
          {lines.map((l, i) => (
            <span key={i} className="block">
              {l}
            </span>
          ))}
        </>
      }
      placement="top-end"
      portal
    >
      <button
        type="button"
        onClick={() => navigate('settings', { section: 'codex' })}
        aria-label={`Codex plan usage: ${meters.map((u) => `${codexWindowLabel(u.windowMinutes)} ${codexPct(u)}%`).join(', ')}`}
        className="h-[22px] flex items-center gap-1.5 px-2 border-0 rounded-[5px] bg-transparent text-ink-3 text-[11.5px] hover:bg-selected hover:text-ink focus-visible:bg-selected"
      >
        <span aria-hidden="true">Codex</span>
        {meters.map((u, i) => (
          <Fragment key={u.windowMinutes ?? `w${i}`}>
            {codexWindowShort(u.windowMinutes) && (
              <span aria-hidden="true" className={cn(i > 0 && 'ml-0.5')}>
                {codexWindowShort(u.windowMinutes)}
              </span>
            )}
            <span aria-hidden="true" className="w-10 h-[5px] rounded-[3px] bg-line-2 inline-block overflow-hidden">
              <span className="block h-[5px]" style={{ width: `${codexPct(u)}%`, background: u.usedPercent >= 60 ? 'var(--color-warn)' : 'var(--color-accent)' }} />
            </span>
            <span aria-hidden="true" className="text-ink">
              {codexPct(u)}%
            </span>
          </Fragment>
        ))}
      </button>
    </Tooltip>
  );
}
