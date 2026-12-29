import { useAccounts } from '../../stores/accounts';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useOrchestrator } from '../../stores/orchestrator';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import { useSetup } from '../../stores/setup';
import { useVault } from '../../stores/vault';
import { useVoiceSetup } from '../voice/voiceSetup';
import type { SetupFacts } from './steps';

/** What the steps of setup are judged by (`steps.ts`), as the window's stores have it now. */
export function readSetupFacts(): SetupFacts {
  const settings = useSettings.getState().settings;
  const { info, detected } = useCli.getState();
  const codex = useCodex.getState();
  const agy = useAgy.getState();
  const projects = useProjects.getState();
  return {
    setup: useSetup.getState().state,
    clis: { claude: { info, detected }, codex: { info: codex.info, detected: codex.detected }, antigravity: { info: agy.info, detected: agy.detected } },
    accounts: settings?.accounts,
    accountUsage: useAccounts.getState().usage,
    orchestrator: settings?.orchestrator ?? null,
    realtimeKeys: useOrchestrator.getState().status?.realtimeKeys ?? null,
    voice: useVoiceSetup.getState().status,
    vault: useVault.getState().status,
    projects: projects.loaded ? projects.list.length : null,
  };
}

/** `readSetupFacts`, drawn again whenever one of them changes. */
export function useSetupFacts(): SetupFacts {
  useSetup((s) => s.state);
  useSettings((s) => s.settings);
  useCli((s) => s.info);
  useCli((s) => s.detected);
  useCodex((s) => s.info);
  useCodex((s) => s.detected);
  useAgy((s) => s.info);
  useAgy((s) => s.detected);
  useAccounts((s) => s.usage);
  useOrchestrator((s) => s.status?.realtimeKeys);
  useVoiceSetup((s) => s.status);
  useVault((s) => s.status);
  useProjects((s) => s.list);
  useProjects((s) => s.loaded);
  return readSetupFacts();
}
