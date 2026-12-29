import { useRef } from 'react';
import { AGENT_PROVIDER_LABELS, type AgentProvider, type SetupAnswers } from '@oide/protocol';
import { Button } from '@oide/ui';
import { ipcErrorMessage } from '../../../lib/bridge';
import { isWebMode } from '../../../lib/web/bridge';
import { useCli } from '../../../stores/cli';
import { useSettings } from '../../../stores/settings';
import { useSetup } from '../../../stores/setup';
import { toast } from '../../../stores/ui';
import { AccountsList } from '../../Settings/AccountsList';
import { CliStatusCard } from '../../Settings/CliStatusCard';
import { StepIntro } from '../StepIntro';
import { ComputerTools } from './ComputerTools';

/** The agent CLIs in the order setup shows them. */
const CLIS: readonly AgentProvider[] = ['claude', 'codex', 'antigravity'];
const NO_ANSWERS: SetupAnswers = {};

/**
 * Step 2 of setup: the agent CLIs on this computer and their sign-ins, then git and gh. A card for each subscription of
 * step 1; "Also works with" adds a CLI to that answer. The cards and the account list are those of Settings.
 */
export default function Agents() {
  const settings = useSettings((s) => s.settings);
  const answers = useSetup((s) => s.state?.answers) ?? NO_ANSWERS;
  const claudeFound = useCli((s) => s.info?.found === true);
  /** The CLI just added: its card takes the focus, as the button that added it is gone. */
  const added = useRef<AgentProvider | null>(null);

  const chosen = CLIS.filter((c) => answers.subs?.includes(c));
  const shown = chosen.length ? chosen : (['claude'] as const);
  const others = CLIS.filter((c) => !shown.some((s) => s === c));

  const add = async (provider: AgentProvider) => {
    added.current = provider;
    try {
      await useSetup.getState().update({ answers: { subs: [...shown, provider] } });
    } catch (err) {
      added.current = null;
      toast(`Could not add ${AGENT_PROVIDER_LABELS[provider]}: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  const extraAccounts = settings?.accounts.list.length ?? 0;
  // The answer stays when Claude is unticked in step 1, and then says nothing.
  const several = answers.multi === true && chosen.includes('claude');
  const accounts = settings && claudeFound && (several || extraAccounts > 0) ? <AccountsList settings={settings} startAdding={extraAccounts === 0} /> : undefined;

  return (
    <>
      <StepIntro title="Add your agents">
        oIDE runs the agent CLIs on {isWebMode() ? 'the computer its server runs on' : 'this computer'}, on your own sign-in and plan. You sign in inside the CLI itself; oIDE never sees your credentials.
      </StepIntro>
      {settings && (
        <div className="flex flex-col gap-3 mt-5">
          {shown.map((provider) => (
            <section
              key={provider}
              aria-label={AGENT_PROVIDER_LABELS[provider]}
              tabIndex={-1}
              className="rounded-xl"
              ref={(el) => {
                if (!el || added.current !== provider) return;
                added.current = null;
                el.focus();
              }}
            >
              <CliStatusCard provider={provider} settings={settings} place="notice" accounts={provider === 'claude' ? accounts : undefined} />
            </section>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap mt-4">
          <span className="text-[12.5px] text-ink-3">Also works with</span>
          {others.map((provider) => (
            <Button key={provider} icon="plus" onClick={() => void add(provider)}>
              {AGENT_PROVIDER_LABELS[provider]}
            </Button>
          ))}
        </div>
      )}
      <ComputerTools pullRequests={answers.land === 'pull_request'} />
    </>
  );
}
