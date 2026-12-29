// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupState, applySetupUpdate, type OideBridge, type SetupUpdateInput } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { stubMedia } from '../../lib/mediaTestHelper';
import { projects, settings as fxSettings } from '../../lib/mock/fixtures';
import { leaveSetup, openSetup } from '../../lib/setup/open';
import type { SetupPage } from '../../lib/setup/steps';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { SetupHeader } from '../../components/frame/SetupHeader';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useSetup } from '../../stores/setup';
import { useVault } from '../../stores/vault';
import SetupScreen from './index';

const updates: SetupUpdateInput[] = [];
const events: Array<{ name: string; props: Record<string, unknown> }> = [];
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command === 'setup.update') {
    updates.push(input as SetupUpdateInput);
    return applySetupUpdate(useSetup.getState().state!, input as SetupUpdateInput);
  }
  // The Voice step asks again when it opens.
  if (command === 'voiceSetup.status') return useVoiceSetup.getState().status;
  if (command === 'telemetry.track') events.push(input as (typeof events)[number]);
  return null;
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' });

const missing = { info: null, detected: true };

beforeEach(() => {
  updates.length = 0;
  events.length = 0;
  useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true }) });
  useSettings.setState({ settings: { ...structuredClone(fxSettings), privacy: { ...fxSettings.privacy, usageAnalytics: true } } });
  useCli.setState(missing);
  useCodex.setState(missing);
  useAgy.setState(missing);
  useProjects.setState({ list: [], loaded: true });
  useVault.setState({ status: { state: 'none' } as never });
  useVoiceSetup.setState({ status: null });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The app's frame in short: setup while its route is open. */
function Frame() {
  const on = useRouter((s) => s.route.screen === 'setup');
  return on ? (
    <>
      <SetupHeader title="Set up oIDE" />
      <SetupScreen />
    </>
  ) : (
    <p>Another screen</p>
  );
}
const show = (step?: SetupPage) => {
  useRouter.setState({ route: { screen: 'setup', params: step ? { step } : {} } });
  return render(<Frame />);
};
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const row = (name: string) => within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('button', { name: new RegExp(`^${name}`) });
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const route = () => useRouter.getState().route;

describe('Setup', () => {
  it('opens the steps in any order, the current one marked, with the focus on its heading', async () => {
    show('how');
    expect(heading()).toBe('How do you want to work?');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    for (const [name, title] of [
      ['Vault', 'Give agents credentials safely'],
      ['Agents', 'Add your agents'],
      ['First project', 'Add your first project'],
      ['Ready', 'Nothing is set up yet'],
      ['Voice', 'Talk to oIDE'],
      ['Suggested settings', 'Suggested for you'],
      ['How you work', 'How do you want to work?'],
    ] as const) {
      await act(async () => void fireEvent.click(row(name)));
      expect(heading()).toBe(title);
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
      expect(row(name).getAttribute('aria-current')).toBe('step');
      expect(document.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
    }
  });

  it('Back and Skip this step go one step; the first has no Back and a skipped one says so', async () => {
    show('how');
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(row('How you work').textContent).not.toContain('Skipped');
    await press('Skip this step');
    expect(heading()).toBe('Add your agents');
    expect(updates).toEqual([{ visited: ['how'] }]);
    await waitFor(() => expect(row('How you work').textContent).toContain('Skipped'));
    expect(row('Voice').textContent).not.toContain('Skipped');
    await press('Back');
    expect(heading()).toBe('How do you want to work?');
  });

  it('Continue takes the place of Skip this step once the step is done, and its row gets a tick', async () => {
    show('project');
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    act(() => useProjects.setState({ list: projects.slice(0, 1) }));
    expect(screen.queryByRole('button', { name: 'Skip this step' })).toBeNull();
    await press('Continue');
    expect(route()).toEqual({ screen: 'setup', params: { step: 'finish' } });
    expect(row('First project').textContent).toBe('First project, done');
  });

  it.each(['how', 'agents', 'voice', 'suggested', 'vault', 'project'] as const)('Skip setup leaves from %s', async (step) => {
    show(step);
    await press('Skip setup');
    expect(route().screen).toBe('wall');
    expect(updates).toEqual([{ visited: [step], left: true }]);
    expect(events.filter((e) => e.name === 'setup_left').map((e) => e.props)).toEqual([{ step, done: step === 'suggested' ? 1 : 0 }]);
  });

  it('Ready leaves with Go to Agents, and has no Skip setup', async () => {
    show('finish');
    expect(screen.queryByRole('button', { name: 'Skip setup' })).toBeNull();
    await press('Go to Agents');
    expect(route().screen).toBe('wall');
    expect(updates).toEqual([{ visited: [], left: true }]);
  });

  it('shows the voice download in percent while it runs, also after the step was skipped', async () => {
    useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, visited: ['voice'] }) });
    useVoiceSetup.setState({ status: { available: true, offer: false, stt: { installed: false }, tts: { installed: false }, bytes: 0, download: { received: 42, total: 100, part: 'stt' }, ready: false } as never });
    show('voice');
    expect(row('Voice').textContent).toContain('42%');
    await press('Continue');
    expect(row('Voice').textContent).toContain('42%');
    expect(row('Voice').textContent).not.toContain('Skipped');
  });

  it('without a step it opens at the first one that is not done, and stays there when that is done', async () => {
    useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, answers: { work: 'auto', subs: ['claude'] } }) });
    show();
    expect(route()).toEqual({ screen: 'setup', params: { step: 'agents' } });
    act(() => useCli.setState({ info: { found: true, signedIn: 'yes', inTestedRange: true, features: {} } }));
    expect(heading()).toBe('Add your agents');
  });

  it('openSetup goes to the first step that is not done and says from where, once', () => {
    act(() => openSetup('settings'));
    act(() => openSetup('settings'));
    expect(route()).toEqual({ screen: 'setup', params: { step: 'how' } });
    expect(events).toEqual([{ type: 'event', name: 'setup_opened', props: { from: 'settings' } }]);
  });

  it('reports a step that becomes done while setup is open, not what was done before or loaded late', async () => {
    useProjects.setState({ list: [], loaded: false });
    show('vault');
    act(() => useProjects.setState({ list: projects.slice(0, 1), loaded: true }));
    act(() => useVault.setState({ status: { state: 'unlocked', unlockedSince: 1 } as never }));
    act(() => leaveSetup());
    await waitFor(() => expect(events.map((e) => [e.name, e.props])).toEqual([
      ['setup_step_done', { step: 'vault' }],
      ['setup_left', { step: 'vault', done: 2 }],
    ]));
  });

  it('is not left by React mounting it twice', () => {
    useRouter.setState({ route: { screen: 'setup', params: { step: 'how' } } });
    render(<StrictMode><Frame /></StrictMode>);
    expect(updates).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe('Setup on a phone', () => {
  beforeEach(() => stubMedia({ phone: true, touch: true }));

  it('has the step list behind "Step 2 of 6"', async () => {
    show('agents');
    expect(screen.queryByRole('navigation', { name: 'Setup steps' })).toBeNull();
    await press('Step 2 of 6');
    const sheet = screen.getByRole('dialog', { name: 'Setup steps' });
    expect(within(sheet).getByRole('button', { name: 'Agents' }).getAttribute('aria-current')).toBe('step');
    await act(async () => void fireEvent.click(within(sheet).getByRole('button', { name: 'Vault' })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(heading()).toBe('Give agents credentials safely');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(screen.getByRole('button', { name: 'Step 5 of 6' })).toBeTruthy();
  });
});
