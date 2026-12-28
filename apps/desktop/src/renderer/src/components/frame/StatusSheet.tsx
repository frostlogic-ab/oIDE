import { useId, type ReactNode } from 'react';
import { Button, cn } from '@oide/ui';
import { DEFAULT_ACCOUNT, type AccountUsage } from '@oide/protocol';
import { formatResetTime, formatResetWhen, formatTokens } from '../../lib/format';
import { codexWindowLabel, liveCodexWindows, orderedWindows, pctOf, windowLabel } from '../../lib/planWindows';
import { resumeNotifications, snoozeNotifications, useSnoozedUntil } from '../../lib/snooze';
import { navigate } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { LandingHoldFix } from '../LandingHoldFix';
import { ago } from './AccountsUsage';
import { AutopilotBoards, useAutopilotLine } from './AutopilotStatus';
import { CliRows, useCliEntries } from './CliStatus';
import { codexPct } from './CodexUsage';
import { GATE_BATCH_ABOUT, useGateBatchLine } from './GateBatchStatus';
import { PhoneSheet } from './PhoneSheet';
import { useLandingLine, useStatusData } from './StatusBar';
import { useVaultLocked } from './VaultStatus';
import { openVaultDialog } from '../../stores/vault';

const NO_RETRY = 'Agents wait, they do not retry in a loop.';

/**
 * What in Status needs the person, a few words each: what the status bar shows in amber, apart from a pause (their own
 * choice) and work that is tried again by itself.
 */
export function useStatusNeeds(): string[] {
  const { now, accountUsage, perAccount, limited } = useStatusData();
  const clis = useCliEntries(now);
  const autopilot = useAutopilotLine();
  const landing = useLandingLine();
  const vault = useVaultLocked();
  return [
    ...(vault ? [`Vault locked · ${vault} waiting`] : []),
    ...clis.filter((c) => c.needsYou).map((c) => `${c.name}: ${c.state.split(' · ')[0]!.toLowerCase()}`),
    ...(perAccount ? accountUsage.filter((a) => a.accountId !== DEFAULT_ACCOUNT && a.signedIn === 'no').map((a) => `${a.label}: signed out`) : []),
    ...((perAccount ? accountUsage.some((a) => (a.rateLimitedUntil ?? 0) > now) : limited) ? ['Rate limited'] : []),
    ...(autopilot.on.length && autopilot.needsYou ? ['Autopilot waits for you'] : []),
    ...(landing?.needsYou ? ['Landing waits for you'] : []),
  ];
}

/**
 * The status bar on a phone (More › Status): the same parts from the same data, each in a block of its own, with what the bar
 * keeps in tooltips and popovers as text.
 */
export function StatusSheet({ onClose }: { onClose: () => void }) {
  const { now, usage, codexInfo, accountUsage, perAccount, single, planUsage, limited, resetAt, countsText, projectsText } = useStatusData();
  const clis = useCliEntries(now);
  const autopilot = useAutopilotLine();
  const landing = useLandingLine();
  const checks = useGateBatchLine();
  const vault = useVaultLocked();
  const codexWindows = codexInfo?.found && codexInfo.signedIn !== 'no' ? liveCodexWindows(codexInfo.usage, now) : [];
  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const accounts = perAccount ? accountUsage : single ? [single] : [];

  return (
    <PhoneSheet title="Status" onClose={onClose}>
      {vault !== undefined && (
        <Part
          title="Vault"
          action={
            <Button variant={vault ? 'warn' : 'secondary'} icon="lock" onClick={act(() => openVaultDialog('unlock'))}>
              Unlock…
            </Button>
          }
        >
          <p className={cn('m-0', vault > 0 && 'text-warn')}>{vault ? `Vault locked · ${vault} waiting` : 'Locked. No agent waits for it yet.'}</p>
        </Part>
      )}
      <Part title="Agent CLIs" flush>
        <CliRows entries={clis} act={act} />
      </Part>
      <Part title="Plan usage">
        {limited && resetAt !== undefined && !perAccount && (
          <p className="m-0 text-warn">
            Rate limited · resets {formatResetWhen(resetAt, now)}. {NO_RETRY}
          </p>
        )}
        {accounts.map((a) => (
          <Account key={a.accountId} account={a} now={now} named={perAccount} fallback={perAccount ? undefined : planUsage} />
        ))}
        {!accounts.length && (planUsage ? <Meter name={windowLabel(planUsage.window).long} {...meterOf(planUsage)} now={now} /> : <Quiet>No plan usage yet: it is reported while an agent runs.</Quiet>)}
        {codexWindows.length > 0 && codexInfo && (
          <div role="group" aria-label="Codex" className="flex flex-col gap-2">
            <strong className="font-semibold text-ink">Codex{codexInfo.planName ? ` · ${codexInfo.planName}` : ''}</strong>
            {codexWindows.map((u, i) => (
              <Meter key={u.windowMinutes ?? `w${i}`} name={codexWindowLabel(u.windowMinutes)} pct={codexPct(u)} resetsAt={u.resetsAt} now={now} />
            ))}
            <Quiet>Reported by the Codex CLI</Quiet>
          </div>
        )}
      </Part>
      {usage && (
        <Part title="Tokens today" action={<Button onClick={act(() => navigate('usage', {}))}>Open Usage</Button>}>
          <p className="m-0">
            <span className="font-mono text-ink">{formatTokens(usage.tokensToday)}</span> used by oIDE agents today (cache included).
          </p>
        </Part>
      )}
      {autopilot.on.length > 0 && (
        <Part
          title="Autopilot"
          action={
            <Button aria-label={autopilot.paused ? 'Resume Autopilot' : 'Pause Autopilot'} onClick={autopilot.toggle}>
              {autopilot.paused ? 'Resume' : 'Pause'}
            </Button>
          }
          after={<AutopilotBoards groups={autopilot.groups} paused={autopilot.paused} act={act} />}
        >
          <p className={cn('m-0', autopilot.amber && 'text-warn')}>{autopilot.text}</p>
          <Quiet>{autopilot.paused ? 'Resume starts every board again.' : 'Pause stops every Autopilot start at once. Agents already running keep going.'}</Quiet>
        </Part>
      )}
      {checks && (
        <Part title="Checks">
          <p className="m-0">{checks}</p>
          <Quiet>{GATE_BATCH_ABOUT}</Quiet>
        </Part>
      )}
      {landing && (
        <Part
          title="Landing"
          action={
            <Button aria-label={landing.paused ? 'Resume landing' : 'Pause landing'} onClick={landing.toggle}>
              {landing.paused ? 'Resume' : 'Pause'}
            </Button>
          }
        >
          <p className={cn('m-0', landing.amber && 'text-warn')}>{landing.full}</p>
          <Quiet>{landing.about}</Quiet>
          {!landing.paused && <LandingHoldFix reason={landing.holding} />}
          {/* The first one is in the line already, unless landing is paused. */}
          {(landing.paused || landing.named.length > 1) && landing.named.map((w, i) => <Quiet key={i}>{w}</Quiet>)}
        </Part>
      )}
      <Notifications />
      <Part title="Open now">
        <p className="m-0">{countsText}</p>
        <p className="m-0">{projectsText}</p>
      </Part>
    </PhoneSheet>
  );
}

const Quiet = ({ children }: { children: ReactNode }) => <p className="m-0 text-[12px] text-ink-3">{children}</p>;

/** `flush`: the content brings its own margins. `after` goes under it, at full width. */
function Part({ title, action, flush = false, after, children }: { title: string; action?: ReactNode; flush?: boolean; after?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="py-2.5 border-b border-line last:border-b-0 text-[13px] text-ink-2 leading-[1.45] break-words">
      <div className="px-4 flex items-center gap-2">
        <h3 id={id} className="m-0 flex-1 text-[13px] font-semibold text-ink">
          {title}
        </h3>
        {action}
      </div>
      <div className={flush ? '' : 'px-4 pt-1.5 flex flex-col gap-2'}>{children}</div>
      {after && <div className="px-1 pt-1">{after}</div>}
    </section>
  );
}

const meterOf = (w: { utilization?: number | undefined; resetsAt?: number | undefined }) => ({ pct: typeof w.utilization === 'number' ? pctOf(w) : undefined, resetsAt: w.resetsAt });

/** "Session limit  42%", its bar, "Resets 16:00 (in 2 h)". Without a percentage from the CLI it says so, never a guess. */
function Meter({ name, pct, resetsAt, now }: { name: string; pct?: number | undefined; resetsAt?: number | undefined; now: number }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-baseline gap-2">
        <span className="flex-1 min-w-0">{name}</span>
        <span className={pct === undefined ? 'text-[12px] text-ink-3' : 'text-ink'}>{pct === undefined ? 'no percentage reported' : `${pct}%`}</span>
      </span>
      {pct !== undefined && (
        <span aria-hidden="true" className="h-[5px] rounded-[3px] bg-line-2 overflow-hidden">
          <span className={cn('block h-full', pct >= 60 ? 'bg-warn' : 'bg-accent')} style={{ width: `${pct}%` }} />
        </span>
      )}
      {resetsAt !== undefined && resetsAt > now && <Quiet>Resets {formatResetWhen(resetsAt, now)}</Quiet>}
    </div>
  );
}

/** One Claude Code account: its windows, and with several accounts its name, sign-in, limit and tokens too. */
function Account({ account: a, now, named, fallback }: { account: AccountUsage; now: number; named: boolean; fallback?: ReturnType<typeof useStatusData>['planUsage'] }) {
  const live = orderedWindows(a.windows, now);
  return (
    <div role="group" aria-label={a.label} className="flex flex-col gap-2">
      <strong className="font-semibold text-ink">{named ? a.label : 'Claude Code'}</strong>
      {named && a.signedIn === 'no' && <p className="m-0 text-warn">Not signed in. Sign in from Settings › Claude Code.</p>}
      {named && a.rateLimitedUntil !== undefined && a.rateLimitedUntil > now && (
        <p className="m-0 text-warn">
          Rate limited · resets {formatResetWhen(a.rateLimitedUntil, now)}. {NO_RETRY}
        </p>
      )}
      {live.map((w) => (
        <Meter key={w.window} name={windowLabel(w.window).long} {...meterOf(w)} now={now} />
      ))}
      {live.length > 0 ? (
        <Quiet>Seen {ago(Math.max(...live.map((w) => w.seenAt)), now)} (reported by the Claude Code CLI)</Quiet>
      ) : fallback ? (
        <Meter name={windowLabel(fallback.window).long} {...meterOf(fallback)} now={now} />
      ) : (
        a.signedIn !== 'no' && <Quiet>No plan usage yet: it is reported while an agent runs on this account.</Quiet>
      )}
      {named && <Quiet>Tokens today: {formatTokens(a.tokensToday)}</Quiet>}
    </div>
  );
}

/** The bell's menu (NotificationsMenu.tsx) with its choices in view. */
function Notifications() {
  const until = useSnoozedUntil();
  const orchestratorOn = useSettings((s) => s.settings?.orchestrator.enabled ?? false);
  return (
    <Part title="Notifications" action={until !== undefined && <Button onClick={() => void resumeNotifications()}>Resume notifications</Button>}>
      {until !== undefined ? (
        <p className="m-0 text-warn">
          {orchestratorOn ? 'Pop-ups and orchestrator voice paused' : 'Paused'} until {formatResetTime(until)}
        </p>
      ) : (
        <>
          <p className="m-0">On: oIDE notifies you when an agent needs you or finishes.</p>
          <div role="group" aria-label="Pause notifications" className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink-3">Pause for</span>
            <Button aria-label="Pause notifications for 1 hour" onClick={() => void snoozeNotifications('1h')}>
              1 hour
            </Button>
            <Button aria-label="Pause notifications for 4 hours" onClick={() => void snoozeNotifications('4h')}>
              4 hours
            </Button>
            <Button aria-label="Pause notifications until tomorrow" onClick={() => void snoozeNotifications('tomorrow')}>
              Until tomorrow
            </Button>
          </div>
          {orchestratorOn && <Quiet>Also silences the orchestrator.</Quiet>}
        </>
      )}
    </Part>
  );
}
