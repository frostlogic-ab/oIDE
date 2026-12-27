// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { trackWallView } from '../../lib/telemetry';
import { useSettings } from '../../stores/settings';
import { connectStartView, pickView } from './startView';
import { useWall } from './wallState';

vi.mock('../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../lib/telemetry')>()), trackWallView: vi.fn() }));

/** What main keeps in the settings file. */
let file: Record<string, unknown>;
const read = () => Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: file });
installFallbackBridge({
  invoke: (async (command: string, input: { patch: { ui: Record<string, unknown> } }) => {
    if (command === 'settings.update') Object.assign(file, input.patch.ui);
    return read();
  }) as unknown as OideBridge['invoke'],
  on: () => () => {},
  platform: 'win32',
});

let off = () => {};
/** A window opens on the settings file. */
function start(): Promise<void> {
  off();
  useSettings.setState({ settings: null });
  useWall.setState(useWall.getInitialState(), true);
  off = connectStartView();
  return useSettings.getState().load();
}
const view = () => useWall.getState().view;

beforeEach(() => {
  file = {};
  vi.mocked(trackWallView).mockClear();
});
afterEach(() => off());

describe('the view Agents opens on', () => {
  it('a settings file from before the Line opens on Line', async () => {
    file = { accent: '#7FC8A9', filesLegendHidden: true };
    await start();
    expect(view()).toBe('line');
    expect(useSettings.getState().settings!.ui).toMatchObject({ accent: '#7FC8A9', agentsView: 'line' });
  });

  it('Tiles is kept after a restart, and so is going back to Line', async () => {
    await start();
    pickView('active');
    await vi.waitFor(() => expect(file.agentsView).toBe('tiles'));
    await start();
    expect(view()).toBe('active');
    pickView('line');
    await vi.waitFor(() => expect(file.agentsView).toBe('line'));
    await start();
    expect(view()).toBe('line');
    expect(vi.mocked(trackWallView).mock.calls).toEqual([['tiles'], ['line']]);
  });

  it('Archived is never kept: the next start opens on the view before it', async () => {
    file = { agentsView: 'tiles' };
    await start();
    pickView('archived');
    expect(view()).toBe('archived');
    expect(file.agentsView).toBe('tiles');
    await start();
    expect(view()).toBe('active');
  });

  it('a pick made before the settings are read stays, and Archived opened that early leads back to the kept view', async () => {
    file = { agentsView: 'tiles' };
    let loading = start();
    pickView('archived');
    await loading;
    expect(view()).toBe('archived');
    useWall.getState().showLive();
    expect(view()).toBe('active');

    file = { agentsView: 'line' };
    loading = start();
    pickView('active');
    await loading;
    expect(view()).toBe('active');
  });

  it('a pick in another window does not move this one', async () => {
    await start();
    useSettings.getState().apply({ ...read(), ui: { ...read().ui, agentsView: 'tiles' } });
    expect(view()).toBe('line');
  });
});
