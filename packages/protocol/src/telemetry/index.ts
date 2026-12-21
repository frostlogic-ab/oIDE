/**
 * Opt-in usage analytics and error reports (docs/wiki/pages/telemetry.md, ADR 0011).
 *
 * This folder is the ONE allow-list. Main is the only sender: it drops any event whose name is not in
 * `TELEMETRY_EVENTS`, strips any property the event does not declare, and drops the event when a
 * declared property has a value outside its schema. Values are enums, booleans, bounded numbers and
 * buckets, never free text.
 *
 * To add an event: add it to the section file for the feature it measures in `events/` (`app.ts`,
 * `agents.ts`, `source-control.ts`, `files.ts`, `artifacts.ts`, `design.ts`, `boards.ts`, `autopilot.ts`,
 * `workspace.ts`, `usage.ts`, `orchestrator.ts`) with `def(...)` and the product question it answers, emit it from main (or list it as
 * `from: 'renderer'`), and add it to the wiki page in the same change. Shared buckets go in
 * `buckets.ts`, shared enums in `values.ts`. To add a section: create `events/<section>.ts` exporting
 * `<SECTION>_EVENTS = { ... } as const`, then add it to `TELEMETRY_EVENT_SECTIONS` and spread it into
 * `TELEMETRY_EVENTS` in `catalogue.ts`. An event name may be declared in one section only
 * (telemetry.test.ts checks).
 *
 * Never send: file paths, project / repo / branch names, agent titles or goals, prompts, model
 * output, tool inputs, commit messages, artifact contents, extension settings, env values, URLs the
 * user visits, Claude account information, or ids of custom / local extensions.
 */

export * from './buckets.js';
export * from './values.js';
export * from './screens.js';
export {
  TELEMETRY_EVENTS,
  TELEMETRY_EVENT_NAMES,
  isTelemetryEventName,
  validateTelemetryEvent,
  type TelemetryEventName,
  type TelemetryEventProps,
  type TelemetryValue,
} from './catalogue.js';
export * from './ipc.js';
