import { ipcErrorMessage, oide } from '../../lib/bridge';
import { useOrchestrator } from '../../stores/orchestrator';
import { saveOrchestrator, type OrchestratorPrefs } from './orchestratorPatch';

/** `save`: the setting was not saved (`savePatch` said so in a toast) and nothing was started or stopped. */
export type OrchestratorSwitchResult = { ok: true } | { ok: false; failed: 'save' } | { ok: false; failed: 'start' | 'stop'; reason: string };

/**
 * The orchestrator's on/off switch: saves `orchestrator.enabled` (with `also`, in one save), then starts or stops the
 * service. A start or stop that fails gives its reason to the caller, who shows it (Settings in a toast, setup on the
 * page); the setting stays saved. A CLI that fails after the start was accepted reports it in the status
 * (`useOrchestrator`: state `error`), not here.
 */
export async function switchOrchestrator(on: boolean, also: Partial<OrchestratorPrefs> = {}): Promise<OrchestratorSwitchResult> {
  if (!(await saveOrchestrator({ ...also, enabled: on }))) return { ok: false, failed: 'save' };
  try {
    useOrchestrator.getState().setStatus(await oide.invoke(on ? 'orchestrator.start' : 'orchestrator.stop', undefined));
    return { ok: true };
  } catch (err) {
    return { ok: false, failed: on ? 'start' : 'stop', reason: ipcErrorMessage(err) };
  }
}

export const useOrchestratorSwitch = (): typeof switchOrchestrator => switchOrchestrator;
