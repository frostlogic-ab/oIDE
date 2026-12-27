/**
 * Autopilot readiness (wiki autopilot.md › Setup): the stations of the line for one board. The function lives in
 * `@oide/protocol` (autopilot-readiness.ts) so main's `project_status` runs the very same one for the orchestrator.
 */
export {
  accountsStation,
  readinessStations,
  readyCount,
  type AutoMergeGuard,
  type ChecksInfo,
  type HumanPathsInfo,
  type MainCiInfo,
  type PrAvailable,
  type ReadinessAction,
  type ReadinessInput,
  type Station,
  type StationAction,
  type StationId,
  type StationState,
} from '@oide/protocol';
