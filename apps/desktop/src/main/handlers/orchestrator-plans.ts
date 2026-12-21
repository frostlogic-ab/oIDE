import { IpcError, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/** The orchestrator's plan commands (wiki orchestrator.md › Plans), the panel's stepper. */
export const ORCHESTRATOR_PLAN_COMMANDS = ['orchestrator.listPlans', 'orchestrator.switchPlan', 'orchestrator.endPlan'] as const;

/**
 * The panel's stepper on main's `OrchestratorPlansService`: the kept plans, Switch plan and End plan. In web mode each
 * answers `unavailable`, as every `orchestrator.*` command does (desktop first).
 */
export function registerOrchestratorPlanHandlers(router: IpcRouter, s: Pick<Services, 'platform' | 'orchestratorPlans'>): void {
  const plans = () => {
    if (s.platform.web) throw new IpcError('The orchestrator needs the desktop app.', 'unavailable');
    return s.orchestratorPlans;
  };
  router.register('orchestrator.listPlans', () => plans().list());
  router.register('orchestrator.switchPlan', ({ id }) => plans().switchPlan(id));
  router.register('orchestrator.endPlan', ({ id }) => plans().endPlan(id));
}
