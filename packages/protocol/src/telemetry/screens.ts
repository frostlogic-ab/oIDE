import { z } from 'zod';

/** Settings sections (renderer `screens/Settings/index.tsx`), for `/settings/<section>` pageviews. */
export const SETTINGS_SECTION_IDS = [
  'first-run',
  'cli',
  'models',
  'antigravity',
  'codex',
  'agents',
  'orchestrator',
  'tech',
  'perms',
  'projects',
  'artifacts',
  'ext',
  'keys',
  'look',
  'editor',
  'notify',
  'privacy',
  'updates',
  'diag',
] as const;
export const TELEMETRY_SCREENS = [
  'wall',
  'focus',
  'spawn',
  'source-control',
  'vault',
  'autopilot',
  'review',
  'files',
  'artifacts',
  'marketplace',
  'settings',
  'usage',
  'extension',
  'setup',
] as const;
export const TelemetryScreen = z.enum(TELEMETRY_SCREENS);
export type TelemetryScreen = z.infer<typeof TelemetryScreen>;

/** The synthetic pageview URL of a screen: `/wall`, `/settings/privacy`. Never ids or names. */
export function screenPath(screen: TelemetryScreen, section?: string): string {
  if (screen === 'settings')
    return (SETTINGS_SECTION_IDS as readonly string[]).includes(section ?? '')
      ? `/settings/${section}`
      : '/settings/cli';
  return `/${screen}`;
}
/** Every pageview path oIDE can send (docs and tests). */
export const TELEMETRY_PATHS: string[] = TELEMETRY_SCREENS.flatMap((s) =>
  s === 'settings' ? SETTINGS_SECTION_IDS.map((x) => `/settings/${x}`) : [`/${s}`],
);
