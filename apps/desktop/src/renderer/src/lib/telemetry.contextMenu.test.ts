import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTEXT_MENU_SURFACES, Settings, validateTelemetryEvent, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from './bridge';
import { trackContextMenuOpened } from './telemetry';
import { useSettings } from '../stores/settings';

const invoke = vi.fn(async (): Promise<unknown> => ({ ok: true }));
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => undefined, platform: 'win32' };

const settings = (usageAnalytics: boolean) =>
  Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {}, privacy: { usageAnalytics } });

const tracked = () => invoke.mock.calls.filter((c: unknown[]) => c[0] === 'telemetry.track').map((c: unknown[]) => c[1]);

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
});

describe('trackContextMenuOpened', () => {
  it('sends context_menu_opened with the surface and how it was opened', () => {
    useSettings.setState({ settings: settings(true) });
    trackContextMenuOpened('files_tab', 'pointer');
    trackContextMenuOpened('files_tree', 'key');
    trackContextMenuOpened('wall_project', 'pointer');
    expect(tracked()).toEqual([
      { type: 'event', name: 'context_menu_opened', props: { surface: 'files_tab', via: 'pointer' } },
      { type: 'event', name: 'context_menu_opened', props: { surface: 'files_tree', via: 'key' } },
      { type: 'event', name: 'context_menu_opened', props: { surface: 'wall_project', via: 'pointer' } },
    ]);
  });

  it('sends nothing when usage analytics is off', () => {
    useSettings.setState({ settings: settings(false) });
    trackContextMenuOpened('files_tree', 'key');
    expect(tracked()).toEqual([]);
  });

  it('every surface and via passes the catalogue (main accepts it from the renderer)', () => {
    for (const surface of CONTEXT_MENU_SURFACES)
      for (const via of ['pointer', 'touch', 'key'] as const)
        expect(validateTelemetryEvent('context_menu_opened', { surface, via }, 'renderer')).toEqual({ name: 'context_menu_opened', props: { surface, via } });
    expect(validateTelemetryEvent('context_menu_opened', { surface: 'somewhere', via: 'key' }, 'renderer')).toBeNull();
  });
});
