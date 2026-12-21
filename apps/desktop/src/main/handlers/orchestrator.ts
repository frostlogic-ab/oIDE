import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/** The `orchestrator.*` commands (ADR 0059, wiki orchestrator.md), in registry order. */
export const ORCHESTRATOR_COMMANDS = ['orchestrator.start', 'orchestrator.stop', 'orchestrator.send', 'orchestrator.status', 'orchestrator.setRealtimeKey'] as const;

/**
 * The orchestrator's commands (ADR 0059), on main's `OrchestratorService`. In web mode each answers `unavailable`
 * (desktop first). `orchestrator.setRealtimeKey` stays `unavailable` until the cloud realtime voice card stores keys.
 */
export function registerOrchestratorHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  const service = () => {
    if (s.platform.web) throw new IpcError('The orchestrator needs the desktop app.', 'unavailable');
    return s.orchestrator;
  };
  router.register('orchestrator.start', () => service().start());
  router.register('orchestrator.stop', () => service().stop());
  router.register('orchestrator.send', async ({ text, source }) => {
    await service().send(text, source);
    return { ok: true as const };
  });
  router.register('orchestrator.status', () => service().status());
  router.register('orchestrator.setRealtimeKey', () => {
    service();
    throw new IpcError('Cloud realtime voice is not available in this version of oIDE yet.', 'unavailable');
  });
}
