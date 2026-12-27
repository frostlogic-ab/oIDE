import { useEffect, useId, type Ref } from 'react';
import { AGENT_PROVIDER_LABELS, accountLabel, type AgentProvider } from '@oide/protocol';
import { Button, cn } from '@oide/ui';
import { noCliProblem, type CliProblem } from '../lib/cliReady';
import { trackCliNotice } from '../lib/telemetry';
import { CliInstallHelp } from '../screens/Settings/CliInstallHelp';
import { useAccounts } from '../stores/accounts';
import { useAgy } from '../stores/agy';
import { useCli } from '../stores/cli';
import { useCodex } from '../stores/codex';
import { navigate } from '../stores/router';
import { useSettings } from '../stores/settings';
import { useTerminals } from '../stores/terminals';

const SETTINGS_SECTION = { claude: 'cli', antigravity: 'antigravity', codex: 'codex' } as const;

/** Runs detection in main again, unless one runs already. */
function checkAgain(provider: AgentProvider): void {
  const cli = provider === 'claude' ? useCli.getState() : provider === 'codex' ? useCodex.getState() : useAgy.getState();
  // `true`: detect again instead of the last answer. Claude Code's always does; there it would also forget a known
  // "signed out", and this only looks for a missing CLI.
  if (!cli.checking) void cli.detect(provider !== 'claude');
}

/** Opens the Settings section with the CLI path of `provider`. */
export function openCliPath(provider: AgentProvider): void {
  navigate('settings', { section: SETTINGS_SECTION[provider] });
}

/**
 * "Claude Code is not installed" or "You are signed out of Claude Code", with the action that fixes it. The caller
 * works out `problem` from the CLI stores (lib/cliReady.ts), so the notice goes away by itself once the CLI works. A CLI
 * installed meanwhile is looked for when the window gets the focus back, as nothing else tells oIDE about it.
 */
export function CliNotReady({ problem, where, onSetPath = openCliPath, ref, className }: { problem: CliProblem; where: 'spawn' | 'agents'; onSetPath?: (provider: AgentProvider) => void; ref?: Ref<HTMLDivElement>; className?: string }) {
  const { provider, kind, account } = problem;
  const missing = kind === 'missing';
  const label = AGENT_PROVIDER_LABELS[provider];
  const claudeChecking = useCli((s) => s.checking);
  const agyChecking = useAgy((s) => s.checking);
  const codexChecking = useCodex((s) => s.checking);
  const checking = provider === 'claude' ? claudeChecking : provider === 'codex' ? codexChecking : agyChecking;
  const settings = useSettings((s) => s.settings);
  const titleId = useId();
  const textId = useId();

  useEffect(() => {
    if (!missing) return;
    const onFocus = () => checkAgain(provider);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [missing, provider]);

  const track = (action: 'sign_in' | 'set_path' | 'check_again') => trackCliNotice(problem, where, action);
  const accountName = account && settings ? accountLabel(settings.accounts, account) : undefined;
  const signIn = () => {
    track('sign_in');
    useTerminals.getState().openSignIn(account, accountName ?? label, provider === 'claude' ? undefined : provider);
  };

  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={titleId}
      aria-describedby={textId}
      tabIndex={-1}
      className={cn('shrink-0 flex flex-col gap-2 px-3.5 py-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] text-ink-2 outline-none focus:border-accent', className)}
    >
      <span id={titleId} role="alert" className="font-semibold text-warn">
        {missing ? `${label} is not installed` : `You are signed out of ${label}`}
      </span>
      <span id={textId}>
        {missing
          ? `Agents on ${label} cannot start until oIDE finds its CLI on ${where === 'spawn' ? 'your computer. What you typed here is kept' : 'your computer'}.`
          : `Agents${accountName ? ` on the account ${accountName}` : ''} cannot start until you sign in, in ${label}’s own terminal.${where === 'spawn' ? ' What you typed here is kept.' : ''}`}
      </span>
      {missing && <CliInstallHelp provider={provider} cliPath={settings?.[provider].cliPath} place="notice" />}
      <div className="flex gap-2 flex-wrap">
        {missing ? (
          <>
            <Button
              size={28}
              onClick={() => {
                track('set_path');
                onSetPath(provider);
              }}
            >
              Set path
            </Button>
            <Button
              size={28}
              disabled={checking}
              onClick={() => {
                track('check_again');
                checkAgain(provider);
              }}
            >
              {checking ? 'Checking…' : 'Check again'}
            </Button>
          </>
        ) : (
          <Button size={28} variant="primary" onClick={signIn}>
            Sign in
          </Button>
        )}
      </div>
    </div>
  );
}

/** The notice on the empty Agents screen: only when no CLI can run an agent. */
export function NoCliNotice() {
  const claude = useCli((s) => s.info);
  const claudeDetected = useCli((s) => s.detected);
  const agy = useAgy((s) => s.info);
  const agyDetected = useAgy((s) => s.detected);
  const codex = useCodex((s) => s.info);
  const codexDetected = useCodex((s) => s.detected);
  const usage = useAccounts((s) => s.usage);
  const accounts = useSettings((s) => s.settings?.accounts);
  const problem = noCliProblem(
    { info: claude, detected: claudeDetected },
    { antigravity: { info: agy, detected: agyDetected }, codex: { info: codex, detected: codexDetected } },
    { accounts, usage },
  );
  return problem ? <CliNotReady problem={problem} where="agents" /> : null;
}
