import { DEFAULT_ACCOUNT, SetupStep, accountKeys, type AccountUsage, type AccountsSettings, type AgentProvider, type OrchestratorSettings, type OrchestratorStatus, type SetupState, type VaultStatus, type VoiceSetupStatus } from '@oide/protocol';
import { claudeProblem, cliProblem, type Detection } from '../cliReady';

/**
 * When a step of first-run setup is done (wiki setup.md › When a step is done). Read from the real settings, CLIs, Vault
 * and projects, so what was set elsewhere in oIDE counts. Pure: `facts.ts` reads the stores.
 */

/** What the setup screen can show: the six steps, then Ready. */
export type SetupPage = SetupStep | 'finish';

export const SETUP_STEPS: readonly SetupStep[] = SetupStep.options;
export const SETUP_PAGES: readonly SetupPage[] = [...SETUP_STEPS, 'finish'];

export const SETUP_LABELS: Readonly<Record<SetupPage, string>> = {
  how: 'How you work',
  agents: 'Agents',
  voice: 'Voice',
  suggested: 'Suggested settings',
  vault: 'Vault',
  project: 'First project',
  finish: 'Ready',
};

/** What the rules read. Null: main has not answered yet. */
export interface SetupFacts {
  setup: SetupState | null;
  clis: { claude: Detection; codex: Detection; antigravity: Detection };
  accounts: AccountsSettings | undefined;
  accountUsage: readonly AccountUsage[];
  orchestrator: Pick<OrchestratorSettings, 'enabled' | 'voiceMode'> | null;
  /** Which cloud voice providers have a key. */
  realtimeKeys: OrchestratorStatus['realtimeKeys'] | null;
  voice: VoiceSetupStatus | null;
  vault: VaultStatus | null;
  /** How many projects oIDE has. */
  projects: number | null;
}

/** Done, not done, or not known yet: then nothing is said of the step. */
export type StepDone = boolean | undefined;

/** The CLIs an agent can start on (found and not known to be signed out), and whether one of them is known to be signed in. */
function agentClis({ clis, accounts, accountUsage }: SetupFacts): { ready: AgentProvider[]; usable: StepDone; proven: boolean } {
  const { claude, codex, antigravity } = clis;
  // Claude Code has a sign-in per account: one that works is enough.
  const keys = (accounts ? accountKeys(accounts) : [DEFAULT_ACCOUNT]).filter((key) => claude.info && !claudeProblem(claude.info, key, accountUsage));
  const others = (['codex', 'antigravity'] as const).filter((provider) => clis[provider].info && !cliProblem(provider, clis[provider].info));
  const ready: AgentProvider[] = [...(keys.length ? (['claude'] as const) : []), ...others];
  const proven =
    keys.some((key) => (key === DEFAULT_ACCOUNT && claude.info?.signedIn === 'yes') || accountUsage.some((u) => u.accountId === key && u.signedIn === 'yes')) || others.some((provider) => clis[provider].info?.signedIn === 'yes');
  return { ready, usable: ready.length > 0 || (claude.detected && codex.detected && antigravity.detected ? false : undefined), proven };
}

/** Whether an agent can start on any CLI: the Agents step then goes on with Continue, before it counts as done. */
export const agentsUsable = (f: SetupFacts): StepDone => agentClis(f).usable;

/** The CLI the orchestrator can run on: the one in Settings, or another one here when that one cannot start an agent. */
export function orchestratorCli(f: SetupFacts, chosen: AgentProvider): AgentProvider {
  const { ready } = agentClis(f);
  // One that has not answered yet is not replaced.
  return ready.includes(chosen) || !f.clis[chosen].detected ? chosen : (ready[0] ?? chosen);
}

/** Local voice works: both on-device models are here. */
const localVoiceReady = (v: VoiceSetupStatus): boolean => v.available && v.stt.installed && v.tts.installed;

function voiceDone({ setup, orchestrator, realtimeKeys, voice }: SetupFacts): StepDone {
  if (!orchestrator) return undefined;
  if (!orchestrator.enabled) return false;
  if (setup?.voice === 'type' || (voice && localVoiceReady(voice))) return true;
  const mode = orchestrator.voiceMode;
  if (mode !== 'local' && realtimeKeys?.[mode]) return true;
  return setup && voice && (mode === 'local' || realtimeKeys) ? false : undefined;
}

export function stepDone(step: SetupStep, f: SetupFacts): StepDone {
  switch (step) {
    case 'how':
      return f.setup ? Boolean(f.setup.answers.work && f.setup.answers.subs?.length) : undefined;
    case 'agents': {
      const { usable, proven } = agentClis(f);
      if (!usable || proven) return usable;
      return f.setup ? f.setup.visited.includes('agents') : undefined;
    }
    case 'voice':
      return voiceDone(f);
    case 'suggested':
      return f.setup ? f.setup.visited.includes('suggested') : undefined;
    case 'vault':
      return f.vault ? f.vault.state !== 'none' : undefined;
    case 'project':
      return f.projects === null ? undefined : f.projects > 0;
  }
}

export type StepsDone = Readonly<Record<SetupStep, StepDone>>;

export const stepsDone = (f: SetupFacts): StepsDone => Object.fromEntries(SETUP_STEPS.map((step) => [step, stepDone(step, f)])) as Record<SetupStep, StepDone>;

export const doneCount = (done: StepsDone): number => SETUP_STEPS.filter((step) => done[step]).length;

/** The CLIs an agent can start on now, Claude Code first. */
export const readyClis = (f: SetupFacts): AgentProvider[] => agentClis(f).ready;

/** Where voice runs when a person talks now: the cloud voice in use when it has its key, else the local models; null when neither is ready. */
export function voiceRuns({ orchestrator, realtimeKeys, voice }: Pick<SetupFacts, 'orchestrator' | 'realtimeKeys' | 'voice'>): OrchestratorSettings['voiceMode'] | null {
  const mode = orchestrator?.voiceMode ?? 'local';
  if (mode !== 'local' && realtimeKeys?.[mode]) return mode;
  return voice && localVoiceReady(voice) ? 'local' : null;
}

/**
 * What the Setup tab counts, or null when there is none; undefined while main has not answered for every step, as the count
 * and where a click leads would be wrong. A new profile gets it once setup was left; one that used oIDE before only when the
 * person switched it on in Settings › Setup, and then at once.
 */
export function setupTab(f: SetupFacts): number | null | undefined {
  const { setup } = f;
  if (!setup) return undefined;
  if (!setup.tabShown || !(setup.left || setup.origin === 'existing')) return null;
  const done = stepsDone(f);
  if (SETUP_STEPS.some((step) => done[step] === undefined)) return undefined;
  const count = doneCount(done);
  return count < SETUP_STEPS.length ? count : null;
}

/** Where setup opens: the first step that is not done, else Ready. */
export const firstOpenPage = (done: StepsDone): SetupPage => SETUP_STEPS.find((step) => !done[step]) ?? 'finish';

/** How a step looks in the list. `skipped`: gone through and not done, which is never an error. */
export type StepMark = 'current' | 'done' | 'skipped' | 'open';

export function stepMark(page: SetupPage, current: SetupPage, done: StepsDone, setup: SetupState | null): StepMark {
  if (page === current) return 'current';
  if (page === 'finish') return 'open';
  if (done[page]) return 'done';
  return done[page] === false && setup?.visited.includes(page) ? 'skipped' : 'open';
}

/** The voice download under way, in whole percent. */
export function voicePercent(voice: VoiceSetupStatus | null): number | undefined {
  const d = voice?.download;
  return d ? (d.total ? Math.min(100, Math.floor((d.received / d.total) * 100)) : 0) : undefined;
}

/** The step has nothing left to ask for now: the bar says Continue, else Skip this step. */
export function goesOn(step: SetupStep, f: SetupFacts): boolean {
  if (stepDone(step, f) || step === 'suggested') return true;
  if (step === 'agents') return agentsUsable(f) === true;
  return step === 'voice' && f.voice?.download !== undefined;
}
