import type { z } from 'zod';
import { APP_EVENTS } from './events/app.js';
import { AGENT_EVENTS } from './events/agents.js';
import { SOURCE_CONTROL_EVENTS } from './events/source-control.js';
import { FILE_EVENTS } from './events/files.js';
import { ARTIFACT_EVENTS } from './events/artifacts.js';
import { DESIGN_EVENTS } from './events/design.js';
import { BOARD_EVENTS } from './events/boards.js';
import { AUTOPILOT_EVENTS } from './events/autopilot.js';
import { WORKSPACE_EVENTS } from './events/workspace.js';
import { USAGE_EVENTS } from './events/usage.js';
import { ORCHESTRATOR_EVENTS } from './events/orchestrator.js';
import { VOICE_EVENTS } from './events/voice.js';
import { VAULT_EVENTS } from './events/vault.js';
import { SETUP_EVENTS } from './events/setup.js';

/** Every event section, in catalogue order. A new section is added here and spread into `TELEMETRY_EVENTS`. */
export const TELEMETRY_EVENT_SECTIONS = [
  APP_EVENTS,
  AGENT_EVENTS,
  SOURCE_CONTROL_EVENTS,
  FILE_EVENTS,
  ARTIFACT_EVENTS,
  DESIGN_EVENTS,
  BOARD_EVENTS,
  AUTOPILOT_EVENTS,
  WORKSPACE_EVENTS,
  USAGE_EVENTS,
  ORCHESTRATOR_EVENTS,
  VOICE_EVENTS,
  VAULT_EVENTS,
  SETUP_EVENTS,
] as const;

/** The whole catalogue: every section spread into one object (a name declared twice is caught by telemetry.test.ts). */
export const TELEMETRY_EVENTS = {
  ...APP_EVENTS,
  ...AGENT_EVENTS,
  ...SOURCE_CONTROL_EVENTS,
  ...FILE_EVENTS,
  ...ARTIFACT_EVENTS,
  ...DESIGN_EVENTS,
  ...BOARD_EVENTS,
  ...AUTOPILOT_EVENTS,
  ...WORKSPACE_EVENTS,
  ...USAGE_EVENTS,
  ...ORCHESTRATOR_EVENTS,
  ...VOICE_EVENTS,
  ...VAULT_EVENTS,
  ...SETUP_EVENTS,
} as const;

export type TelemetryEventName = keyof typeof TELEMETRY_EVENTS;
export type TelemetryEventProps<K extends TelemetryEventName> = z.input<
  (typeof TELEMETRY_EVENTS)[K]['props']
>;
export const TELEMETRY_EVENT_NAMES = Object.keys(TELEMETRY_EVENTS) as TelemetryEventName[];

export function isTelemetryEventName(name: unknown): name is TelemetryEventName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(TELEMETRY_EVENTS, name);
}

/** A value Umami event data may hold after validation. */
export type TelemetryValue = string | number | boolean;

/**
 * Validate one event against the catalogue. Returns the cleaned properties (unknown properties
 * removed), or null when the name is unknown, the event may not come from `from`, or a declared
 * property is invalid. Never throws.
 */
export function validateTelemetryEvent(
  name: unknown,
  props: unknown,
  from?: 'main' | 'renderer',
): { name: TelemetryEventName; props: Record<string, TelemetryValue> } | null {
  if (!isTelemetryEventName(name)) return null;
  const d = TELEMETRY_EVENTS[name];
  // The renderer may only report renderer events; main may emit any (it observes the rest itself).
  if (from === 'renderer' && d.from !== 'renderer') return null;
  const r = d.props.safeParse(props ?? {});
  if (!r.success) return null;
  const out: Record<string, TelemetryValue> = {};
  for (const [k, v] of Object.entries(r.data as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      out[k] = v;
  }
  return { name, props: out };
}
