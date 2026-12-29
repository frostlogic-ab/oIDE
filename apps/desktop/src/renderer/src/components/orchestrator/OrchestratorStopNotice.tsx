/**
 * Why the orchestrator stopped, with Start again (wiki orchestrator.md › The top bar button): above the panel's text
 * box while its state is `error`. A plan limit is told apart from a crash, with its reset time when known, and is never
 * retried by oIDE. A CLI that is missing or signed out links to its settings. What the CLI said is plain text: one short
 * line, the whole of it behind Show details. First-run setup shows it too, where the way on is a button: Sign in, or Add
 * an agent (`inSetup`), and Start on another CLI when only that one can start here (`other`).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Button, cn } from '@oide/ui';
import { AGENT_PROVIDER_LABELS, providerOf, type AgentProvider, type OrchestratorStatus } from '@oide/protocol';
import { formatResetTime } from '../../lib/format';
import { trackOrchestratorPanel } from '../../lib/telemetry';
import { useAgents } from '../../stores/agents';
import { useOrchestrator } from '../../stores/orchestrator';
import { navigate } from '../../stores/router';
import { useSetting } from '../../stores/settings';
import { useTerminals } from '../../stores/terminals';
import { useIsPast } from '../../screens/Wall/actions';

/** The most of a reason that shows before Show details. */
export const STOP_REASON_MAX = 160;

const DAY_MS = 24 * 60 * 60_000;

const SECTION: Record<AgentProvider, 'cli' | 'antigravity' | 'codex'> = { claude: 'cli', antigravity: 'antigravity', codex: 'codex' };

/** "Your plan's limit is reached. It resets at 15:40."; without a time when its CLI said none. */
function limitText(resetAt: number | undefined, past: boolean): string {
  if (resetAt === undefined) return "Your plan's limit is reached.";
  // A time a day or more away reads "Mon 30 Nov, 9:00 AM".
  const when = `${Math.abs(resetAt - Date.now()) < DAY_MS ? 'at' : 'on'} ${formatResetTime(resetAt)}`;
  return past ? `Your plan's limit was reached. It reset ${when}.` : `Your plan's limit is reached. It resets ${when}.`;
}

/** The CLI the orchestrator runs on: its agent's, else the one in Settings. */
export function useOrchestratorCli(status: OrchestratorStatus | null): AgentProvider {
  const agent = useAgents((s) => {
    const a = status?.agentId ? s.byId[status.agentId] : undefined;
    return a && providerOf(a);
  });
  const chosen = useSetting((s) => s.orchestrator.provider, 'claude');
  return agent ?? chosen;
}

/** Another CLI that can start here when the orchestrator's own cannot, and how it starts on that one. */
export interface OtherCli {
  provider: AgentProvider;
  start(): Promise<void>;
}

export function OrchestratorStopNotice({ status, inSetup = false, other, onStarted, onSettings }: { status: OrchestratorStatus; inSetup?: boolean; other?: OtherCli | undefined; onStarted?(): void; onSettings?(): void }) {
  const provider = useOrchestratorCli(status);
  const past = useIsPast(status.limitResetAt);
  const [starting, setStarting] = useState(false);
  const [details, setDetails] = useState(false);
  const detailsId = useId();

  // The button goes away with the message: the keyboard goes on in the text box, unless the person moved it elsewhere.
  const pressed = useRef(false);
  const started = useRef(onStarted);
  useEffect(() => {
    started.current = onStarted;
  });
  useEffect(
    () => () => {
      if (pressed.current && (!document.activeElement || document.activeElement === document.body)) started.current?.();
    },
    [],
  );

  const kind = status.stopKind ?? 'error';
  const cli = `${AGENT_PROVIDER_LABELS[provider]} CLI`;
  const said = status.error?.trim() ?? '';
  const line = said.replace(/\s+/g, ' ');
  const short = line.length > STOP_REASON_MAX ? `${line.slice(0, STOP_REASON_MAX - 1).trimEnd()}…` : line;
  const otherName = other && AGENT_PROVIDER_LABELS[other.provider];
  const text =
    kind === 'plan-limit'
      ? limitText(status.limitResetAt, past)
      : kind === 'cli-missing'
        ? `The ${cli} was not found. ${otherName ? `The orchestrator can run on ${otherName}.` : 'Install it or set its path, then start again.'}`
        : kind === 'signed-out'
          ? `The ${cli} is signed out. ${otherName ? `Sign in, or start the orchestrator on ${otherName}.` : 'Sign in, then start again.'}`
          : short
            ? `It stopped: ${short}`
            : 'It stopped, and its CLI gave no reason.';
  // A plan limit's own words add nothing; an error's only when the line above cut them.
  const more = kind === 'plan-limit' ? false : kind === 'error' ? short !== said : said !== '';

  const start = async () => {
    pressed.current = true;
    setStarting(true);
    await (other ? other.start() : useOrchestrator.getState().startAgain());
    setStarting(false);
  };

  return (
    <div className={cn('rounded-md border px-2.5 py-2 flex flex-col gap-2 text-[12.5px] leading-normal', kind === 'plan-limit' ? 'border-warn-line bg-warn-bg' : 'border-bad-line bg-bad-bg')}>
      <p role="alert" className="text-ink break-words">
        {text}
      </p>
      {more && details && (
        <p id={detailsId} className="max-h-[120px] overflow-y-auto whitespace-pre-wrap break-words text-[11.5px] text-ink-2">
          {said}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {inSetup && kind === 'signed-out' && (
          <Button variant="primary" size={28} onClick={() => useTerminals.getState().openSignIn(undefined, undefined, provider === 'claude' ? undefined : provider)}>
            Sign in
          </Button>
        )}
        {inSetup && kind === 'cli-missing' && (
          <Button variant={other ? 'secondary' : 'primary'} size={28} onClick={() => navigate('setup', { step: 'agents' })}>
            Add an agent
          </Button>
        )}
        <Button variant={other && kind !== 'signed-out' ? 'primary' : 'secondary'} size={28} disabled={starting} onClick={() => void start()}>
          {otherName ? `Start on ${otherName}` : 'Start again'}
        </Button>
        {!inSetup && (kind === 'cli-missing' || kind === 'signed-out') && (
          <button
            type="button"
            onClick={() => {
              trackOrchestratorPanel('fix-link');
              onSettings?.();
              navigate('settings', { section: SECTION[provider] });
            }}
            className="text-[12px] text-link hover:underline"
          >
            {AGENT_PROVIDER_LABELS[provider]} settings
          </button>
        )}
        {more && (
          <button type="button" aria-expanded={details} aria-controls={details ? detailsId : undefined} onClick={() => setDetails(!details)} className="text-[12px] text-link hover:underline">
            {details ? 'Hide details' : 'Show details'}
          </button>
        )}
      </div>
    </div>
  );
}
