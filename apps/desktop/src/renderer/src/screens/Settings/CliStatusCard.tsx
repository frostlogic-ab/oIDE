import type { ReactNode } from 'react';
import { TESTED_AGY_RANGE, TESTED_CLI_RANGE, TESTED_CODEX_RANGE, type AgentProvider, type CliInfo, type Settings } from '@oide/protocol';
import { cn } from '@oide/ui';
import { openCliPath } from '../../components/CliNotReady';
import { useAgy } from '../../stores/agy';
import { agyHealth, cliHealth, codexHealth, useCli, type CliHealth } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { isWebMode } from '../../lib/web/bridge';
import { useTerminals } from '../../stores/terminals';
import { CliInstallHelp } from './CliInstallHelp';

type Tone = 'ok' | 'warn' | 'bad' | 'idle';

const TONE: Record<CliHealth, Tone> = {
  missing: 'bad',
  'sign-in': 'warn',
  untested: 'ok',
  checking: 'warn',
  unknown: 'warn',
  'sign-in-checking': 'idle',
  'sign-in-unknown': 'idle',
  connected: 'ok',
};

const CARD: Record<Tone, string> = {
  ok: 'border-ok-line bg-ok-bg-2',
  warn: 'border-warn-line bg-warn-bg',
  bad: 'border-bad-line bg-bad-bg',
  idle: 'border-line-2 bg-card',
};
const DOT: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', idle: 'bg-ink-4' };
const TITLE: Record<Tone, string> = { ok: 'text-[#C9E9DA]', warn: 'text-warn', bad: 'text-bad-bright', idle: 'text-ink' };
const BUTTON: Record<Tone, string> = {
  ok: 'border-ok-line text-[#C9E9DA]',
  warn: 'border-warn-line text-warn',
  bad: 'border-bad-line text-bad-bright',
  idle: 'border-line-3 text-ink-2',
};
const button = 'h-[30px] touch:min-h-11 px-3 rounded-[7px] border bg-transparent text-[12.5px] disabled:opacity-50';

interface CliCopy {
  /** What a found CLI is called in the title: "CLI found…", "Codex CLI found…". */
  found: string;
  missing: string;
  checking: string;
  command: string;
  tested: { min: string; max: string };
  /** Whether Sign in is there for every found CLI, or only for one known to be signed out. */
  signInWhenFound: boolean;
  /** The sign-in is only learned from an agent; until then the card says so instead of claiming it. */
  signInHint: (info: CliInfo | null, tone: Tone) => boolean;
}

const COPY: Record<AgentProvider, CliCopy> = {
  claude: {
    found: 'CLI',
    missing: 'Claude Code CLI not found',
    checking: 'Looking for the CLI…',
    command: 'claude',
    tested: TESTED_CLI_RANGE,
    signInWhenFound: false,
    signInHint: (_info, tone) => tone === 'idle',
  },
  antigravity: {
    found: 'Antigravity CLI',
    missing: 'Antigravity CLI not found',
    checking: 'Looking for the Antigravity CLI…',
    command: 'agy',
    tested: TESTED_AGY_RANGE,
    signInWhenFound: true,
    signInHint: (info) => Boolean(info?.found) && info?.signedIn !== 'yes',
  },
  codex: {
    found: 'Codex CLI',
    missing: 'Codex CLI not found',
    checking: 'Looking for the Codex CLI…',
    command: 'codex',
    tested: TESTED_CODEX_RANGE,
    signInWhenFound: true,
    // `codex login status` answers without an agent.
    signInHint: () => false,
  },
};

/** Beside the cards of other CLIs, "CLI found" has to say which. */
const NAMED_CLAUDE: Pick<CliCopy, 'found' | 'checking'> = { found: 'Claude Code CLI', checking: 'Looking for the Claude Code CLI…' };

function titleOf(health: CliHealth, copy: CliCopy): string {
  switch (health) {
    case 'missing':
      return copy.missing;
    case 'sign-in':
      return `${copy.found} found, not signed in`;
    case 'untested':
      return `${copy.found} found, version not tested with oIDE`;
    case 'checking':
      return copy.checking;
    case 'unknown':
      return `${copy.found} status unknown`;
    case 'sign-in-checking':
      return `${copy.found} found, checking sign-in…`;
    case 'sign-in-unknown':
      return `${copy.found} found, sign-in not checked`;
    case 'connected':
      return `${copy.found} found and signed in`;
  }
}

/** Health, detection and sign-in of one CLI, from its own store. */
function useCliStatus(provider: AgentProvider) {
  const claude = useCli();
  const agy = useAgy();
  const codex = useCodex();
  const { info, detected, checking, detect } = provider === 'claude' ? claude : provider === 'codex' ? codex : agy;
  const health = (provider === 'claude' ? cliHealth : provider === 'codex' ? codexHealth : agyHealth)(info, detected, checking);
  return { info, checking, health, check: () => void detect(true) };
}

/** Opens a terminal running the CLI's own sign-in. */
function openSignIn(provider: AgentProvider): void {
  const { openSignIn: open } = useTerminals.getState();
  if (provider === 'claude') open();
  else open(undefined, provider === 'codex' ? 'Codex' : 'Antigravity', provider);
}

/**
 * Whether an agent CLI is found, tested and signed in, with Check again, Sign in and, when it is missing, how to
 * install it. Settings › Agent CLIs draws it for each CLI.
 *
 * `place`: `settings` has the CLI path field below the card; anywhere else is `notice`, where a missing CLI gets a
 * Set path button that opens that field. There the card is neutral with only its dot coloured, the title names the CLI, a
 * sign-in nobody confirmed is explained, and Sign in is there until the CLI is signed in. `children`: lines only this CLI has, such as its plan usage; they take the card's quiet text colour.
 * `accounts`: Claude Code's `AccountsList`, drawn inside the card; each account then has its own Sign in, so the card has none.
 */
export function CliStatusCard({ provider, settings, place = 'settings', className, children, accounts }: { provider: AgentProvider; settings: Settings; place?: 'settings' | 'notice'; className?: string; children?: ReactNode; accounts?: ReactNode }) {
  const { info, checking, health, check } = useCliStatus(provider);
  const notice = place === 'notice';
  const copy = notice && provider === 'claude' ? { ...COPY.claude, ...NAMED_CLAUDE } : COPY[provider];
  const tone = TONE[health];
  const look = notice ? 'idle' : tone;
  const missing = health === 'missing';
  const signedOut = health === 'sign-in';
  const unproven = notice && Boolean(info?.found) && info?.signedIn === 'unknown';
  const box = cn('rounded-xl border', CARD[look], className);

  const status = (
    <div role="status" className={cn('flex items-center gap-3 p-3.5 flex-wrap', !accounts && box)}>
      <span aria-hidden="true" className={cn('w-[9px] h-[9px] rounded-full', DOT[tone])} />
      <div className={cn('flex-1 min-w-[240px] flex flex-col gap-0.5', look === 'ok' ? 'text-[#A8C9BA]' : 'text-ink-3')}>
        <span className={cn('font-semibold', TITLE[look])}>{titleOf(health, copy)}</span>
        {info?.found && <span className="font-mono text-[12px]">{`${info.path ?? copy.command} · ${info.version ?? 'unknown version'}`}</span>}
        {missing && <CliInstallHelp provider={provider} cliPath={settings[provider].cliPath} place={place} />}
        {(!notice || health === 'untested') && (
          <span className="text-[11.5px]">
            Tested with {copy.tested.min} – {copy.tested.max}
            {!notice && copy.signInHint(info, tone) ? ' · Signed-in state is known once an agent starts' : ''}
            {info?.planName ? ` · Plan: ${info.planName}` : ''}
          </span>
        )}
        {unproven && !accounts && (
          <span className="mt-1 text-[12.5px] leading-[1.45]">
            If <span className="font-mono text-[12px] text-ink-2">{copy.command}</span> already works in {isWebMode() ? 'a terminal on the computer oIDE’s server runs on' : 'your terminal'}, you are signed in and can go on. oIDE knows for sure once an agent starts.
          </span>
        )}
        {children}
      </div>
      {!accounts && (signedOut || (info?.found && (notice ? info.signedIn !== 'yes' : copy.signInWhenFound))) && (
        <button
          type="button"
          onClick={() => openSignIn(provider)}
          className={cn(
            'h-[30px] touch:min-h-11 px-3 rounded-[7px] font-semibold text-[12.5px]',
            signedOut ? 'border-0 bg-accent text-on-accent' : look === 'idle' ? 'border border-line-3 bg-transparent text-ink-2' : 'border border-ok-line bg-transparent text-[#C9E9DA]',
          )}
        >
          Sign in
        </button>
      )}
      {missing && notice && (
        <button type="button" onClick={() => openCliPath(provider)} className={cn(button, BUTTON[look])}>
          Set path
        </button>
      )}
      <button type="button" onClick={check} disabled={checking} className={cn(button, BUTTON[look])}>
        {checking ? 'Checking…' : 'Check again'}
      </button>
    </div>
  );
  if (!accounts) return status;
  // Outside the status: a screen reader would read out every change in the list.
  return (
    <div className={box}>
      {status}
      <div className="flex flex-col px-3.5 pb-3.5 -mt-3">{accounts}</div>
    </div>
  );
}
