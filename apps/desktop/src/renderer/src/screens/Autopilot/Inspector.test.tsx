// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { LINE_NODES, LINE_SETTING_DEFS, Settings, type OideBridge, type Technique } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { settings as fxSettings } from '../../lib/mock/fixtures';
import { useAutopilot } from '../../stores/autopilot';
import { useRouter, type ScreenParams } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import AutopilotScreen from './index';

/** The Autopilot inspector's Settings parts (wiki screen-autopilot.md › Changing the line). */

const TECHNIQUE: Technique = {
  id: 'tech-plan-first',
  name: 'Plan first',
  description: 'Write a plan before editing.',
  text: 'Plan first.',
  placement: 'first-message',
  builtIn: false,
  enabledByDefault: false,
  scope: 'global',
};

/** A deep merge like main's `settings.update`. */
function merge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object' || Array.isArray(base)) return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) out[k] = merge(out[k], v);
  return out;
}

let current: Settings;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'settings.update':
      current = Settings.parse(merge(current, (input as { patch: unknown }).patch));
      return current;
    case 'settings.saveTechnique':
      return (input as { technique: Technique }).technique;
    case 'autopilot.pause':
      return { paused: (input as { paused: boolean }).paused, boards: [] };
    default:
      return null;
  }
});

function setSettings(edit: (s: Settings) => void = () => undefined) {
  const s = structuredClone(current);
  edit(s);
  current = Settings.parse(s);
  useSettings.setState({ settings: current });
}

const graph = () => screen.getByTestId('line-graph');
const inspector = () => screen.getByRole('complementary', { name: 'Inspector' });
const nodeButton = (title: string) => within(graph()).getByRole('button', { name: new RegExp(`^${title},`) });
const open = (params: ScreenParams['autopilot']) => useRouter.setState({ route: { screen: 'autopilot', params } });
const updates = () => invoke.mock.calls.filter((c) => c[0] === 'settings.update').map((c) => (c[1] as { patch: unknown }).patch);
const tracked = () => invoke.mock.calls.filter((c) => c[0] === 'telemetry.track').map((c) => c[1]);
const edgeItems = () => within(screen.getByRole('list', { name: 'Edges' })).getAllByRole('listitem').map((li) => li.textContent);

/** jsdom lays nothing out: give each block a box, so the edges are routed (and the send-back edges can be clicked). */
function layOut() {
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const id = this.dataset.node;
    const i = id ? LINE_NODES.indexOf(id as never) : -1;
    const side = id === 'needs_you' || id === 'closed';
    const box = i < 0 ? { x: 0, y: 0, width: 800, height: 1400 } : { x: side ? 420 : 60, y: 20 + i * 110, width: side ? 200 : 260, height: 70 };
    return { ...box, left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height, toJSON: () => box } as DOMRect;
  });
}

beforeEach(() => {
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  invoke.mockClear();
  current = Settings.parse({ ...structuredClone(fxSettings), techniques: [TECHNIQUE], privacy: { usageAnalytics: true } });
  useSettings.setState({ settings: current });
  useRouter.setState({ route: { screen: 'autopilot', params: {} }, back: [], forward: [] });
  useScope.setState({ scope: 'all' });
  useAutopilot.setState({ paused: false, boards: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as { oide?: unknown }).oide;
});

describe('Autopilot inspector › Settings', () => {
  it('every global setting row carries its settings path as data-setting, on the stage lineStageOfSetting names', () => {
    setSettings((s) => {
      s.agents.verification.reviewer = true;
    });
    const rows = () => [...inspector().querySelectorAll('[data-setting]')].map((el) => el.getAttribute('data-setting'));
    const want = (at: { node?: string; edge?: string }) =>
      LINE_SETTING_DEFS.filter((d) => !d.perProject && !d.row && d.node !== 'needs_you' && (at.node ? d.node === at.node : d.edge === at.edge)).map((d) => d.path);
    for (const node of ['dispatch', 'build', 'checks', 'review', 'landing'] as const) {
      open({ node });
      const { unmount } = render(<AutopilotScreen />);
      expect(rows().sort(), node).toEqual(want({ node }).sort());
      unmount();
    }
    open({ edge: 'checks-build' });
    render(<AutopilotScreen />);
    expect(rows()).toEqual(['agents.verification.maxRounds']);
  });

  it('a send-back edge the settings no longer draw selects the one they do (checks off: Review sends back)', () => {
    setSettings((s) => {
      s.agents.verification.reviewer = true;
      s.agents.verification.checks = false;
    });
    open({ edge: 'checks-build' });
    render(<AutopilotScreen />);
    expect(within(inspector()).getByRole('heading', { name: 'Review sends back to Build' })).toBeTruthy();
    expect(inspector().querySelector('[data-setting="agents.verification.maxRounds"]')).toBeTruthy();
  });

  it('turns the reviewer on from Review: saves it, and Review is no longer drawn off', async () => {
    open({ node: 'review' });
    render(<AutopilotScreen />);
    expect(nodeButton('Review').getAttribute('aria-label')).toMatch(/, off$/);
    await act(async () => {
      fireEvent.click(within(inspector()).getByRole('switch', { name: 'Ask an independent reviewer' }));
    });
    expect(updates()).toEqual([{ agents: { verification: { reviewer: true } } }]);
    expect(nodeButton('Review').getAttribute('aria-label')).not.toMatch(/off/);
    expect(inspector().textContent).not.toContain('Off:');
    expect(tracked()).toContainEqual({ type: 'event', name: 'autopilot_line_setting_changed', props: { node: 'review', setting: 'reviewer' } });
    // Review's part has the reviewer's CLI and its order, and ends with Open in Settings.
    expect(within(inspector()).getByRole('group', { name: 'Reviewer' })).toBeTruthy();
    expect(within(inspector()).getByRole('list', { name: 'Order to try' })).toBeTruthy();
    fireEvent.click(within(inspector()).getByRole('button', { name: 'Open in Settings' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor: 'verify' } });
  });

  it('selects a send-back edge like a stage; send back at most 2 saves maxRounds and both loops read "at most 2 rounds"', async () => {
    layOut();
    setSettings((s) => {
      s.agents.verification.reviewer = true;
    });
    render(<AutopilotScreen />);
    const hit = within(graph()).getByRole('button', { name: 'Checks sends work back to Build, at most 3 rounds' });
    fireEvent.click(hit);
    expect(useRouter.getState().route.params).toEqual({ edge: 'checks-build' });
    expect(hit.getAttribute('aria-current')).toBe('true');
    expect(within(inspector()).getByRole('heading', { name: 'Checks sends back to Build' })).toBeTruthy();
    await act(async () => {
      fireEvent.change(within(inspector()).getByRole('combobox', { name: 'Send back at most' }), { target: { value: '2' } });
    });
    expect(updates()).toEqual([{ agents: { verification: { maxRounds: 2 } } }]);
    expect(edgeItems()).toContain('Checks sends work back to Build, at most 2 rounds');
    expect(edgeItems()).toContain('Review sends work back to Build, at most 2 rounds');
    // The loops' lane label on the graph.
    expect(graph().querySelector('svg text')?.textContent).toBe('at most 2 rounds');
    expect(tracked()).toContainEqual({ type: 'event', name: 'autopilot_line_setting_changed', props: { node: 'send_back', setting: 'max_rounds' } });
    // Keyboard: Enter on the other loop selects it.
    fireEvent.keyDown(within(graph()).getByRole('button', { name: 'Review sends work back to Build, at most 2 rounds' }), { key: 'Enter' });
    expect(useRouter.getState().route.params).toEqual({ edge: 'review-build' });
  });

  it("a usage ceiling of 5% shows Settings' validation message and saves nothing", () => {
    open({ node: 'dispatch' });
    render(<AutopilotScreen />);
    const input = within(inspector()).getByRole('spinbutton', { name: 'Hold starts at plan usage' });
    fireEvent.change(input, { target: { value: '5' } });
    expect(within(inspector()).getByRole('alert').textContent).toBe('Choose between 10 and 100');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(updates()).toEqual([]);
    expect(nodeButton('Dispatch').getAttribute('aria-label')).toContain('Usage ceiling 80%');
  });

  it('turns a technique on by default from Build: saved like Settings › Techniques, and shown as a chip on Build', async () => {
    open({ node: 'build' });
    render(<AutopilotScreen />);
    expect(nodeButton('Build').getAttribute('aria-label')).not.toContain('Plan first');
    await act(async () => {
      fireEvent.click(within(inspector()).getByRole('switch', { name: 'Plan first on by default' }));
    });
    expect(invoke).toHaveBeenCalledWith('settings.saveTechnique', { technique: { ...TECHNIQUE, enabledByDefault: true } });
    expect(nodeButton('Build').getAttribute('aria-label')).toContain('Plan first');
    expect(within(within(inspector()).getByRole('list', { name: 'Build settings' })).getByText('Plan first')).toBeTruthy();
    expect(tracked()).toContainEqual({ type: 'event', name: 'autopilot_line_setting_changed', props: { node: 'build', setting: 'technique_default' } });
  });

  it('pauses every board from Dispatch', async () => {
    open({ node: 'dispatch' });
    render(<AutopilotScreen />);
    await act(async () => {
      fireEvent.click(within(inspector()).getByRole('button', { name: 'Pause every board' }));
    });
    expect(invoke).toHaveBeenCalledWith('autopilot.pause', { paused: true });
    expect(within(inspector()).getByRole('button', { name: 'Resume every board' })).toBeTruthy();
  });

  it('Landing edits the parts that are not per project, and opens Settings › Agents › Landing', async () => {
    open({ node: 'landing' });
    render(<AutopilotScreen />);
    await act(async () => {
      fireEvent.click(within(inspector()).getByRole('switch', { name: 'Keep waiting branches current with main' }));
    });
    expect(updates()).toEqual([{ agents: { landing: { keepCurrent: true } } }]);
    expect(within(inspector()).getByRole('checkbox', { name: 'Fix failing CI' })).toBeTruthy();
    fireEvent.click(within(inspector()).getByRole('button', { name: 'Open in Settings' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor: 'agent-landing' } });
  });

  it('shows a change made in the settings store while the screen is open, in the graph and the inspector, without a reload', () => {
    open({ node: 'dispatch' });
    render(<AutopilotScreen />);
    expect((within(inspector()).getByRole('spinbutton', { name: 'Hold starts at plan usage' }) as HTMLInputElement).value).toBe('80');
    act(() =>
      setSettings((s) => {
        s.agents.autopilot.usageCeiling = 0.6;
        s.agents.verification.checks = false;
      }),
    );
    expect(nodeButton('Dispatch').getAttribute('aria-label')).toContain('Usage ceiling 60%');
    expect((within(inspector()).getByRole('spinbutton', { name: 'Hold starts at plan usage' }) as HTMLInputElement).value).toBe('60');
    expect(nodeButton('Checks').getAttribute('aria-label')).toMatch(/, off$/);
    fireEvent.click(nodeButton('Checks'));
    expect((within(inspector()).getByRole('switch', { name: "Run the project's checks when an agent submits" }) as HTMLElement).getAttribute('aria-checked')).toBe('false');
    expect(updates()).toEqual([]);
  });
});
