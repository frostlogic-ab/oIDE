import type { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/** The orchestrator's plan commands (wiki orchestrator.md › Plans), the panel's stepper. */
export const ORCHESTRATOR_PLAN_COMMANDS = ['orchestrator.listPlans', 'orchestrator.switchPlan', 'orchestrator.endPlan'] as const;

/** The panel's stepper on main's `OrchestratorPlansService`: the kept plans, Switch plan and End plan. */
export function registerOrchestratorPlanHandlers(router: IpcRouter, s: Pick<Services, 'orchestratorPlans'>): void {
  router.register('orchestrator.listPlans', () => s.orchestratorPlans.list());
  router.register('orchestrator.switchPlan', ({ id }) => s.orchestratorPlans.switchPlan(id));
  router.register('orchestrator.endPlan', ({ id }) => s.orchestratorPlans.endPlan(id));
}
