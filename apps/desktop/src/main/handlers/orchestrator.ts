import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/** The `orchestrator.*` commands (ADR 0059, wiki orchestrator.md), in registry order. */
export const ORCHESTRATOR_COMMANDS = ['orchestrator.start', 'orchestrator.stop', 'orchestrator.send', 'orchestrator.status', 'orchestrator.setRealtimeKey'] as const;

/**
 * The orchestrator's commands (ADR 0059). Until the orchestrator service card lands, each answers `unavailable`
 * (after its input is validated); in web mode they stay `unavailable` (desktop first). The service card replaces
 * these with the real handlers.
 */
export function registerOrchestratorHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  for (const name of ORCHESTRATOR_COMMANDS) {
    router.register(name, () => {
      if (s.platform.web) throw new IpcError('The orchestrator needs the desktop app.', 'unavailable');
      throw new IpcError('The orchestrator is not available in this version of oIDE yet.', 'unavailable');
    });
  }
}
