// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { countBucket, Settings, SetupState, TELEMETRY_EVENTS, type OideBridge, type TelemetryStatus } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { percentile, takePerfSummary, recordIpc, recordWallRender, IPC_SAMPLE_EVERY, trackCommand } from '../lib/telemetry';
import { usePrivacyQuestion } from '../stores/privacyQuestion';
import { useRouter } from '../stores/router';
import { useSettings } from '../stores/settings';
import { useSetup } from '../stores/setup';
import { CONSENT_DELAY_MS, TelemetryConsent } from './TelemetryConsent';

let status: TelemetryStatus;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command === 'telemetry.status') return status;
  if (command === 'telemetry.consent') {
    const c = (input as { choice: string }).choice;
    if (c !== 'shown') status = { ...status, showPrompt: false };
    return status;
  }
  return { ok: true };
});
const bridge: OideBridge = {
  invoke: invoke as unknown as OideBridge['invoke'],
  on: () => () => undefined,
  platform: 'win32',
};

const settings = (privacy: Partial<Settings['privacy']> = {}) =>
  Settings.parse({
    claude: {},
    models: {},
    agents: { notifications: {} },
    techniques: [],
    permissions: {},
    ui: {},
    privacy,
  });

const seedSetup = (p: Partial<SetupState>) => useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, ...p }) });

beforeEach(() => {
  vi.useFakeTimers();
  installFallbackBridge(bridge);
  invoke.mockClear();
  status = { available: true, usageAnalytics: false, errorReports: false, showPrompt: true };
  useSettings.setState({ settings: settings() });
  seedSetup({ origin: 'existing' });
  usePrivacyQuestion.setState({ over: false });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const wait = (ms = CONSENT_DELAY_MS + 10) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function appear() {
  render(<TelemetryConsent />);
  await wait();
}

const choices = () =>
  invoke.mock.calls
    .filter((c) => c[0] === 'telemetry.consent')
    .map((c) => (c[1] as { choice: string }).choice);

describe('first-run telemetry question', () => {
  it('appears after the window is ready, as an accessible dialog with the plea, the promise and the disclosure', async () => {
    await appear();
    const dialog = screen.getByRole('dialog', { name: 'Help make oIDE better for you' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.textContent).toMatch(/No personal data, code, prompts or project information is ever sent/);
    expect(dialog.textContent).toMatch(/What’s included/);
    expect(dialog.textContent).toMatch(/Settings › Privacy/);
    expect(screen.getByRole('button', { name: 'Share usage and crash reports' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'No thanks' })).toBeTruthy();
    expect(choices()).toEqual(['shown']);
  });

  it('does not appear when main says not to (answered, asked twice, unavailable)', async () => {
    status = { ...status, showPrompt: false };
    await appear();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(choices()).toEqual([]);
  });

  it('"Share usage and crash reports" accepts', async () => {
    await appear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Share usage and crash reports' }));
    });
    expect(choices()).toEqual(['shown', 'accept']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('"No thanks" declines', async () => {
    await appear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    });
    expect(choices()).toEqual(['shown', 'decline']);
  });

  it('Esc is "not now"', async () => {
    await appear();
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    });
    expect(choices()).toEqual(['shown', 'later']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the question and first-run setup', () => {
  const dialog = () => screen.queryByRole('dialog');
  const over = () => usePrivacyQuestion.getState().over;
  const go = (route: 'setup' | 'wall') => act(async () => useRouter.getState().navigate(route, {}));

  it('waits while setup that opened by itself is open, and opens without a restart once it was left', async () => {
    seedSetup({ opened: true });
    useRouter.getState().replace('setup', { step: 'how' });
    await appear();
    await wait(60_000);
    expect(dialog()).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    await go('wall');
    act(() => seedSetup({ opened: true, left: true }));
    await wait();
    expect(dialog()).toBeTruthy();
    expect(choices()).toEqual(['shown']);
    expect(over()).toBe(false);
  });

  it('waits in a window that never showed setup too', async () => {
    seedSetup({ opened: true });
    await appear();
    await wait(60_000);
    expect(dialog()).toBeNull();
    act(() => seedSetup({ opened: true, left: true }));
    await wait();
    expect(dialog()).toBeTruthy();
  });

  it('waits until main has said how setup stands', async () => {
    useSetup.setState({ state: null });
    await appear();
    expect(dialog()).toBeNull();
    act(() => seedSetup({ origin: 'existing' }));
    await wait();
    expect(dialog()).toBeTruthy();
  });

  it('a new profile that setup never opened on is asked as before', async () => {
    seedSetup({});
    await appear();
    expect(dialog()).toBeTruthy();
  });

  it('setup opened again: the question waits under it, before it showed and after', async () => {
    seedSetup({ opened: true, left: true });
    await go('setup');
    await appear();
    expect(dialog()).toBeNull();
    await go('wall');
    await wait();
    expect(dialog()).toBeTruthy();
    // The orchestrator can open setup with the question on screen.
    await go('setup');
    expect(dialog()).toBeNull();
    await go('wall');
    expect(dialog()).toBeTruthy();
  });

  it('closed with "not now", it does not come back after a later visit to setup', async () => {
    await appear();
    await act(async () => void fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }));
    await go('setup');
    await go('wall');
    await wait();
    expect(dialog()).toBeNull();
  });

  it('answered in another window, it closes here', async () => {
    await appear();
    await act(async () => useSettings.setState({ settings: settings({ consentAnswered: true }) }));
    expect(dialog()).toBeNull();
    expect(choices()).toEqual(['shown']);
    expect(over()).toBe(true);
  });

  it.each([
    ['an answer', async () => fireEvent.click(screen.getByRole('button', { name: 'No thanks' }))],
    ['nothing to ask', undefined],
  ])('is over after %s, so the tip on the Setup tab may show', async (_what, answer) => {
    if (!answer) status = { ...status, showPrompt: false };
    await appear();
    expect(over()).toBe(!answer);
    if (answer) await act(async () => void (await answer()));
    expect(over()).toBe(true);
  });
});

describe('renderer telemetry helpers', () => {
  it('percentiles and an aggregated, sampled perf summary', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeUndefined();
    takePerfSummary(1);
    for (let i = 1; i <= 100 * IPC_SAMPLE_EVERY; i++) recordIpc(i % 50);
    const s = takePerfSummary(30);
    expect(s.window_min).toBe(30);
    expect(s.ipc_samples).toBe(100);
    expect(typeof s.ipc_p50_ms).toBe('number');
    expect(takePerfSummary(30).ipc_samples).toBe(0);
  });

  it('the perf summary never mixes the render times of the Line and the tiles', () => {
    takePerfSummary(1);
    recordWallRender('tiles', 400, 90);
    for (const ms of [30, 10, 20]) recordWallRender('line', ms, 60);
    const s = takePerfSummary(30);
    expect(s).toMatchObject({ wall_view: 'line', wall_render_ms: 20, wall_agents: countBucket(60) });
    expect(TELEMETRY_EVENTS.perf_summary.props.safeParse(s).success).toBe(true);
    expect(takePerfSummary(30)).not.toHaveProperty('wall_view');
  });

  it('reports only built-in commands, only when usage analytics is on', () => {
    trackCommand('oide.spawn', 'core');
    useSettings.setState({ settings: settings({ usageAnalytics: true }) });
    trackCommand('acme.deploy', 'extension');
    trackCommand('oide.spawn', 'extension');
    trackCommand('oide.spawn', 'core');
    const tracked = invoke.mock.calls.filter((c) => c[0] === 'telemetry.track').map((c) => c[1]);
    expect(tracked).toEqual([
      { type: 'event', name: 'command_palette_used', props: { command: 'oide.spawn' } },
    ]);
  });
});
