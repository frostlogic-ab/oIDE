import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { CliInfo } from '@oide/protocol';
import { StatusDot, Tooltip } from '@oide/ui';
import { cliHealth, useCli, type CliHealth } from '../../stores/cli';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useTerminals } from '../../stores/terminals';
import { navigate } from '../../stores/router';
import { formatResetIn, formatResetTime, formatTokens } from '../../lib/format';

type CliId = 'claude' | 'antigravity' | 'codex';
type Tone = 'ok' | 'warn' | 'bad' | 'idle';

/** One agent CLI as the status bar sees it: its state, and whether it needs the person (its own chip then). */
export interface CliEntry {
  id: CliId;
  name: string;
  /** The Settings section that configures it. */
  section: 'cli' | 'antigravity' | 'codex';
  version?: string;
  planName?: string;
  tone: Tone;
  /** "Connected", "Sign-in not checked", "Signed out", "Quota used up · resets in 6 d", … */
  state: string;
  /** Signed out, not found, untested version, or a used-up quota / reached limit: shows its own warn chip. */
  needsYou: boolean;
  signedOut: boolean;
  /** When a used-up quota or reached limit resets, and what its agents do until then. */
  limit?: string;
}

/** The agent CLIs of this computer as the status bar and the phone's Status sheet list them. */
export function useCliEntries(now: number): CliEntry[] {
  const info = useCli((s) => s.info);
  const detected = useCli((s) => s.detected);
  const checking = useCli((s) => s.checking);
  const agy = useAgy((s) => s.info);
  const agyChecking = useAgy((s) => s.checking);
  const codex = useCodex((s) => s.info);
  const codexChecking = useCodex((s) => s.checking);
  return cliEntries({ info, detected, checking }, { info: agy, checking: agyChecking }, { info: codex, checking: codexChecking }, now);
}

function limitText(id: 'antigravity' | 'codex', info: CliInfo, until: number, now: number): string {
  const resets = `It resets ${formatResetIn(until, now)} (${formatResetTime(until, now)}).`;
  return id === 'antigravity'
    ? `${info.planName ? `${info.planName}: ` : ''}quota used up. ${resets} Antigravity agents wait; oIDE does not retry.`
    : `Codex usage limit reached. ${resets} Codex agents wait; oIDE does not retry.`;
}

const TONE: Record<Tone, string> = { ok: 'var(--color-ok)', warn: 'var(--color-warn)', bad: 'var(--color-bad)', idle: 'var(--color-ink-4)' };

/** Found, but neither the CLI nor an agent has said yet whether it is signed in: a neutral dot, never "Connected". */
const SIGN_IN_CHECKING = 'Checking sign-in…';
const SIGN_IN_UNKNOWN = 'Sign-in not checked';

const CLAUDE_STATE: Record<CliHealth, { tone: Tone; state: string }> = {
  connected: { tone: 'ok', state: 'Connected' },
  'sign-in': { tone: 'warn', state: 'Signed out' },
  'sign-in-checking': { tone: 'idle', state: SIGN_IN_CHECKING },
  'sign-in-unknown': { tone: 'idle', state: SIGN_IN_UNKNOWN },
  missing: { tone: 'bad', state: 'Not found' },
  untested: { tone: 'warn', state: 'Untested version' },
  checking: { tone: 'idle', state: 'Checking…' },
  unknown: { tone: 'idle', state: 'Status unknown' },
};

/** What a CLI's store holds: the last answer, whether one came, and whether a check runs now. */
interface CliSnapshot {
  info: CliInfo | null;
  detected: boolean;
  checking: boolean;
}

/** Claude Code always (it may be missing); Antigravity and Codex only once installed. */
export function cliEntries({ info: claude, detected, checking }: CliSnapshot, agy: Omit<CliSnapshot, 'detected'>, codex: Omit<CliSnapshot, 'detected'>, now: number): CliEntry[] {
  const health = cliHealth(claude, detected, checking);
  const list: CliEntry[] = [
    {
      id: 'claude',
      name: 'Claude Code',
      section: 'cli',
      ...(claude?.version ? { version: claude.version } : {}),
      ...CLAUDE_STATE[health],
      needsYou: health === 'sign-in' || health === 'missing' || health === 'untested',
      signedOut: health === 'sign-in',
    },
  ];
  for (const [id, name, { info, checking: rechecking }, limitWord] of [
    ['antigravity', 'Antigravity', agy, 'Quota used up'],
    ['codex', 'Codex', codex, 'Limit reached'],
  ] as const) {
    if (!info?.found) continue;
    const until = info.rateLimitedUntil ?? 0;
    const limited = until > now;
    const signedOut = !limited && info.signedIn === 'no';
    const untested = !limited && !signedOut && !info.inTestedRange;
    const confirmed = info.signedIn === 'yes';
    list.push({
      id,
      name,
      section: id,
      ...(info.version ? { version: info.version } : {}),
      ...(info.planName ? { planName: info.planName } : {}),
      tone: limited || signedOut || untested ? 'warn' : confirmed ? 'ok' : 'idle',
      state: limited
        ? `${limitWord} · resets ${formatResetIn(until, now)}`
        : signedOut
          ? 'Signed out'
          : untested
            ? 'Untested version'
            : confirmed
              ? 'Connected'
              : rechecking
                ? SIGN_IN_CHECKING
                : SIGN_IN_UNKNOWN,
      needsYou: limited || signedOut || untested,
      signedOut,
      ...(limited ? { limit: limitText(id, info, until, now) } : {}),
    });
  }
  return list;
}

/** "3 CLIs" with more than one; the CLI's own name with one. */
export function cliSummaryLabel(entries: CliEntry[]): string {
  return entries.length === 1 ? entries[0]!.name : `${entries.length} CLIs`;
}

/** What the status bar can no longer show on a narrow bar: the CLI popover's footer lists it. */
export interface StatusExtras {
  counts: string;
  projects: string;
  tokensToday?: number;
}

/**
 * The left of the status bar: one Agent CLIs chip (a dot per installed CLI and "3 CLIs", or the CLI's name
 * when only Claude Code is installed) that opens a popover with each CLI's version, state and Settings. A CLI
 * that needs the person (signed out, not found, untested version, quota or limit reached) also shows its own
 * warn chip beside it, with the same action as before, so a problem never hides behind the summary.
 */
export function AgentClis({ now, extras }: { now: number; extras: StatusExtras }) {
  const claude = useCli((s) => s.info);
  const agy = useAgy((s) => s.info);
  const codex = useCodex((s) => s.info);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const entries = useCliEntries(now);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };
  const tip = (
    <>
      {entries.map((e) => (
        <span key={e.id} className="block">
          {e.name}: {e.state.toLowerCase()}
        </span>
      ))}
      <span className="block mt-1 font-normal">Click for versions and settings.</span>
    </>
  );
  return (
    <div role="group" aria-label="Agent CLIs" className="h-[22px] flex items-center gap-3 shrink-0">
      <Tooltip content={tip} placement="top-start" portal>
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
          className="h-[22px] flex items-center gap-1.5 px-1.5 -ml-1.5 border-0 rounded-[5px] bg-transparent text-ink-3 text-[11.5px] hover:bg-selected hover:text-ink focus-visible:bg-selected"
          data-testid="cli-status"
        >
          <span className="flex items-center gap-[3px]" aria-hidden="true">
            {entries.map((e) => (
              <StatusDot key={e.id} color={TONE[e.tone]} size={6} />
            ))}
          </span>
          {cliSummaryLabel(entries)}
        </button>
      </Tooltip>
      {entries.map((e) => (e.needsYou ? <CliProblem key={e.id} entry={e} now={now} claude={claude} agy={agy} codex={codex} /> : null))}
      {open && <CliPopover triggerRef={triggerRef} entries={entries} extras={extras} onClose={close} />}
    </div>
  );
}

const WARN_CHIP = 'flex items-center gap-1.5 shrink-0 border-0 bg-transparent p-0 text-[11.5px] hover:underline';

/** A CLI that needs the person, as its own chip: the same text and action as the status bar had before. */
function CliProblem({ entry, now, claude, agy, codex }: { entry: CliEntry; now: number; claude: CliInfo | null; agy: CliInfo | null; codex: CliInfo | null }) {
  const openSignIn = useTerminals((s) => s.openSignIn);
  const dot = <StatusDot color={TONE[entry.tone]} size={6} />;
  const id = entry.id;
  if (id === 'claude') {
    if (entry.signedOut) {
      return (
        <button type="button" onClick={() => openSignIn()} className={`${WARN_CHIP} text-warn`}>
          {dot}
          Sign in to Claude Code CLI
        </button>
      );
    }
    return (
      <button type="button" onClick={() => navigate('settings', { section: 'cli' })} title="Set the Claude Code CLI path in Settings" className={`${WARN_CHIP} text-ink-3`}>
        {dot}
        {entry.state === 'Not found' ? 'Claude Code CLI not found' : `Claude Code CLI ${claude?.version ?? ''} (untested version)`}
      </button>
    );
  }
  const info = entry.id === 'antigravity' ? agy : codex;
  const until = info?.rateLimitedUntil ?? 0;
  if (until > now) {
    return (
      <Tooltip content={entry.limit} placement="top-start" portal>
        <button type="button" onClick={() => navigate('settings', { section: entry.section })} className={`${WARN_CHIP} text-warn`}>
          {dot}
          {entry.id === 'antigravity' ? 'Antigravity quota used up' : 'Codex limit reached'} · resets {formatResetIn(until, now)}
        </button>
      </Tooltip>
    );
  }
  if (entry.signedOut) {
    return (
      <button type="button" onClick={() => openSignIn(undefined, entry.name, id)} className={`${WARN_CHIP} text-warn`}>
        {dot}
        Sign in to {entry.name}
      </button>
    );
  }
  return (
    <button type="button" onClick={() => navigate('settings', { section: entry.section })} title={`Untested ${entry.name} version`} className={`${WARN_CHIP} text-ink-3`}>
      {dot}
      {entry.name} CLI {entry.version ?? ''} (untested version)
    </button>
  );
}

const LINK = 'shrink-0 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12px] whitespace-nowrap touch:min-h-11 touch:px-1.5';

/** Each CLI with its version, state and plan, Sign in when it is signed out, and its Settings section. `act` runs first (closes what shows them). */
export function CliRows({ entries, act }: { entries: CliEntry[]; act: (fn: () => void) => () => void }) {
  const openSignIn = useTerminals((s) => s.openSignIn);
  return (
    <ul className="m-0 py-1 px-0 list-none">
      {entries.map((e) => (
        <li key={e.id} className="flex items-center gap-2 px-3 py-1.5" data-testid="cli-row">
          <StatusDot color={TONE[e.tone]} size={7} />
          <span className="flex-1 min-w-0 flex flex-col">
            <span className="flex items-baseline gap-1.5 min-w-0">
              <span className="text-ink">{e.name}</span>
              {e.version && <span className="font-mono text-[11px] text-ink-3">{e.version}</span>}
            </span>
            <span className={`truncate phone:whitespace-normal text-[11.5px] ${e.needsYou ? 'text-warn' : 'text-ink-3'}`}>
              {e.state}
              {e.planName ? ` · ${e.id === 'codex' ? `Plan: ${e.planName}` : e.planName}` : ''}
            </span>
            {e.limit && <span className="hidden phone:block text-[11.5px] text-ink-3">{e.limit}</span>}
          </span>
          {e.signedOut && (
            <button type="button" data-cli-item className={LINK} onClick={act(() => (e.id === 'claude' ? openSignIn() : openSignIn(undefined, e.name, e.id)))} aria-label={`Sign in to ${e.name}`}>
              Sign in
            </button>
          )}
          <button type="button" data-cli-item className={LINK} onClick={act(() => navigate('settings', { section: e.section }))} aria-label={`Open Settings › ${e.name}`}>
            Settings
          </button>
        </li>
      ))}
    </ul>
  );
}

const POPOVER_WIDTH = 360;

/**
 * Each agent CLI with its version, state and plan, a Sign in link when it is signed out, and its Settings
 * section; below, what a narrow status bar hides (sessions, projects open, tokens today). Arrow keys, Home /
 * End and Tab move between the controls, Esc closes back to the chip.
 */
function CliPopover({ triggerRef, entries, extras, onClose }: { triggerRef: RefObject<HTMLButtonElement | null>; entries: CliEntry[]; extras: StatusExtras; onClose: (refocus?: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const place = (): CSSProperties => {
    const r = triggerRef.current?.getBoundingClientRect();
    return r ? { bottom: window.innerHeight - r.top + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - POPOVER_WIDTH - 8)) } : { bottom: 30, left: 8 };
  };
  const [pos, setPos] = useState<CSSProperties>(place);
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[data-cli-item]') ?? [])];

  useEffect(() => {
    items()[0]?.focus();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || triggerRef.current?.contains(t)) return;
      onClose(false);
    };
    const onResize = () => setPos(place());
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onResize);
    };
    // Once on open: focus lands on the first control.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKey = (e: KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => list[(i + list.length) % list.length]?.focus();
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) go(at + 1);
    else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) go(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const act = (fn: () => void) => () => {
    onClose(false);
    fn();
  };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-labelledby={headingId}
      onKeyDown={onKey}
      style={pos}
      className="fixed z-40 w-[360px] max-w-[calc(100vw-16px)] rounded-md border border-line-3 bg-card shadow-dialog text-[12.5px] text-ink"
      data-testid="cli-popover"
    >
      <div className="flex items-center px-3 h-9 border-b border-line">
        <span id={headingId} className="text-ink-2">
          Agent CLIs
        </span>
      </div>
      <CliRows entries={entries} act={act} />
      <Footer extras={extras} act={act} />
    </div>,
    document.body,
  );
}

function Footer({ extras, act }: { extras: StatusExtras; act: (fn: () => void) => () => void }): ReactNode {
  return (
    <div className="flex flex-col gap-0.5 px-3 py-2 border-t border-line text-[11.5px] text-ink-3" data-testid="cli-popover-extras">
      <span>{extras.counts}</span>
      <span className="flex items-center gap-2">
        <span className="flex-1">{extras.projects}</span>
        {extras.tokensToday !== undefined && (
          <button type="button" data-cli-item className={LINK} onClick={act(() => navigate('usage', {}))} aria-label={`Tokens today ${formatTokens(extras.tokensToday)}: open Usage`}>
            Tokens today {formatTokens(extras.tokensToday)}
          </button>
        )}
      </span>
    </div>
  );
}
