import { create } from 'zustand';
import { ipcErrorMessage } from '../../../lib/bridge';
import { voiceOut } from '../../../lib/voice/voiceOut';
import { useVoiceSetup } from '../../../lib/voice/voiceSetup';
import { useOrchestrator } from '../../../stores/orchestrator';
import { useSettings } from '../../../stores/settings';
import { trackOrchestratorPanel } from '../../../lib/telemetry';
import { useSetup } from '../../../stores/setup';
import { toast } from '../../../stores/ui';
import type { OrchestratorPrefs } from '../../Settings/orchestratorPatch';
import { switchOrchestrator } from '../../Settings/useOrchestratorSwitch';

/**
 * What the Voice step of setup switches on and off (wiki setup.md › Voice). Kept outside the step: the download goes on
 * when the person leaves it, and Cancel must still know who turned the orchestrator on when they come back.
 */
interface VoiceSwitch {
  /** The orchestrator is being switched, or the download is being started or stopped. */
  busy: boolean;
  /** Why it did not start or stop, for the page. */
  failed: { what: 'start' | 'stop'; reason: string } | null;
  /** Set up voice turned the orchestrator on, and its download has not finished: Cancel turns it off again. */
  turnedOn: boolean;
  /** Typing or talking, while that choice is being saved. */
  choosing: 'type' | 'talk' | null;
}

export const useVoiceSwitch = create<VoiceSwitch>()(() => ({ busy: false, failed: null, turnedOn: false, choosing: null }));

type Prefs = Partial<Pick<OrchestratorPrefs, 'voiceMode' | 'provider' | 'model'>>;

const isOn = () => useSettings.getState().settings?.orchestrator.enabled ?? false;

/** It is on and its CLI did not stop. */
export function orchestratorRuns(enabled: boolean, state: string | undefined): boolean {
  return enabled && state !== undefined && state !== 'off' && state !== 'error';
}

/** Saves `prefs` and starts the orchestrator, unless it runs with them already. */
async function start(prefs: Prefs): Promise<boolean> {
  if (!Object.keys(prefs).length && orchestratorRuns(isOn(), useOrchestrator.getState().status?.state)) return true;
  const r = await switchOrchestrator(true, prefs);
  // Not when it runs all the same: started elsewhere meanwhile.
  if (!r.ok && r.failed !== 'save' && !orchestratorRuns(isOn(), useOrchestrator.getState().status?.state)) useVoiceSwitch.setState({ failed: { what: r.failed, reason: r.reason } });
  return r.ok;
}

/** A start that failed is over once it runs, also when it was started elsewhere: by the push to talk keys, or its panel. */
useOrchestrator.subscribe(({ status }) => {
  if (useVoiceSwitch.getState().failed?.what === 'start' && orchestratorRuns(isOn(), status?.state)) useVoiceSwitch.setState({ failed: null });
});

/** Start on another CLI, after its own stopped and cannot start here (`OrchestratorStopNotice`). What was said stays on the page. */
export async function startOnOther(prefs: Prefs): Promise<void> {
  trackOrchestratorPanel('start-again');
  const r = await switchOrchestrator(true, prefs);
  if (!r.ok && r.failed !== 'save') toast(`Could not start the orchestrator: ${r.reason}`, 'error');
}

/** One at a time: a second click while one runs does nothing. */
async function alone(run: () => Promise<void>): Promise<void> {
  if (useVoiceSwitch.getState().busy) return;
  useVoiceSwitch.setState({ busy: true, failed: null });
  try {
    await run();
  } finally {
    useVoiceSwitch.setState({ busy: false });
  }
}

let stopWatching: (() => void) | undefined;

/** Cancel no longer turns it off once voice is ready, or once it was turned off elsewhere (then the next "on" is not ours). */
function rememberTurnedOn(): void {
  useVoiceSwitch.setState({ turnedOn: true });
  stopWatching?.();
  const offs = [
    useSettings.subscribe(() => void (!isOn() && forgetTurnedOn())),
    useVoiceSetup.subscribe((s, before) => void (s.status?.ready && !before.status?.ready && forgetTurnedOn())),
  ];
  stopWatching = () => offs.forEach((off) => off());
}

function forgetTurnedOn(): void {
  stopWatching?.();
  stopWatching = undefined;
  useVoiceSwitch.setState({ turnedOn: false });
}

/** Set up voice, and Try again: the orchestrator on, then the download of what is missing. */
export const setUpVoice = (prefs: Prefs) =>
  alone(async () => {
    const wasOn = isOn();
    const started = await start(prefs);
    if (!wasOn && isOn()) rememberTurnedOn();
    if (started) await useVoiceSetup.getState().start();
  });

/** Cancel: the download stops, and the orchestrator goes off when Set up voice had turned it on. */
export const cancelVoice = () =>
  alone(async () => {
    const { turnedOn } = useVoiceSwitch.getState();
    await useVoiceSetup.getState().cancel();
    if (!turnedOn) return;
    forgetTurnedOn();
    const r = await switchOrchestrator(false);
    if (!r.ok && r.failed !== 'save') useVoiceSwitch.setState({ failed: { what: r.failed, reason: r.reason } });
  });

/** A cloud voice whose key is stored: the orchestrator on, with that mode in the same save. */
export const switchOnCloud = (prefs: Prefs) =>
  alone(async () => {
    // Theirs now: cancelling a download that still runs leaves it on.
    if (await start(prefs)) forgetTurnedOn();
  });

/** I'd rather type: the orchestrator on without voice, and voice is not offered again in this session. */
export const chooseTyping = (prefs: Prefs) =>
  alone(async () => {
    if (!(await saveChoice('type'))) return;
    forgetTurnedOn();
    const voice = useVoiceSetup.getState();
    if (voice.status?.download) await voice.cancel();
    // Before it is on, so that its panel never shows the offer; and a reply it cannot speak offers no download either.
    await voice.dismiss('offer');
    voiceOut?.dismissModelPrompt();
    await start(prefs);
  });

/** Back to talking, from I'd rather type. Switches nothing on or off. */
export const chooseTalking = () => saveChoice('talk');

async function saveChoice(choosing: 'type' | 'talk'): Promise<boolean> {
  useVoiceSwitch.setState({ choosing, failed: null });
  try {
    await useSetup.getState().update({ voice: choosing === 'type' ? 'type' : null });
    return true;
  } catch (err) {
    toast(`Could not save your choice: ${ipcErrorMessage(err)}`, 'error');
    return false;
  } finally {
    useVoiceSwitch.setState({ choosing: null });
  }
}
