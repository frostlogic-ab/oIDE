// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, SetupState, type CliInfo, type OideBridge, type SetupAnswers } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { seedLibrarySettings } from '../../../lib/mock/library';
import { useAgy } from '../../../stores/agy';
import { useCli } from '../../../stores/cli';
import { useCodex } from '../../../stores/codex';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useSetup } from '../../../stores/setup';
import { useUi } from '../../../stores/ui';
import Suggested from './Suggested';

type Tree = Record<string, unknown>;
const isTree = (v: unknown): v is Tree => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Main's deep merge: objects merge, everything else replaces. */
const merge = (a: Tree, b: Tree): Tree => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isTree(v) && isTree(a[k]) ? merge(a[k], v) : v;
  return out;
};

let current: Settings;
let refuse = false;
const patches: unknown[] = [];
const used: unknown[] = [];
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command === 'settings.update') {
    if (refuse) throw new Error('[internal] the disk is full');
    const { patch } = input as { patch: Tree };
    patches.push(patch);
    current = Settings.parse(merge(current, patch));
    return current;
  }
  if (command === 'telemetry.track') {
    const e = input as { name: string; props: unknown };
    if (e.name === 'setup_suggestion_used') used.push(e.props);
  }
  return null;
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' });

const cli = (p: Partial<CliInfo> = {}): CliInfo => ({ found: true, inTestedRange: true, signedIn: 'yes', features: {}, ...p });
const given = (patch: Tree) => {
  current = Settings.parse(merge(current, patch));
  useSettings.setState({ settings: current });
};

beforeEach(() => {
  patches.length = 0;
  used.length = 0;
  refuse = false;
  current = seedLibrarySettings(Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} }));
  given({ privacy: { usageAnalytics: true } });
  useCli.setState({ info: cli(), detected: true });
  useCodex.setState({ info: cli({ provider: 'codex' }), detected: true });
  useAgy.setState({ info: null, detected: true });
  useRouter.setState({ route: { screen: 'setup', params: { step: 'suggested' } }, back: [], forward: [] });
});
afterEach(() => cleanup());

const show = (answers: SetupAnswers | null) => {
  useSetup.setState({ state: answers && SetupState.parse({ origin: 'fresh', tabShown: true, answers }) });
  return render(<Suggested />);
};
const press = (el: HTMLElement) => act(async () => void fireEvent.click(el));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const badges = () => screen.queryAllByText(/^Suggested: /).map((b) => b.textContent);
const titles = (region: string) => [...within(screen.getByRole('region', { name: region })).getByRole('heading').closest('section')!.querySelectorAll('[data-settings-row] [data-row-label].font-semibold')].map((t) => t.textContent);

const AUTO: SetupAnswers = { subs: ['claude', 'codex'], multi: true, work: 'auto', land: 'pull_request', care: 'balance' };

describe('Suggested settings', () => {
  it('from the answers: each setting with its reason and what is suggested, and opening it saves nothing', async () => {
    show(AUTO);
    await act(async () => {});
    expect(screen.getByText(/Based on how you said you work/)).toBeTruthy();
    expect(titles('4 to consider')).toEqual(['Ask an independent reviewer', 'Max agents running at once', 'Accounts Autopilot uses', 'Keep waiting branches current with main']);
    expect(badges()).toEqual(['Suggested: on', 'Suggested: 4', 'Suggested: Least usage', 'Suggested: on']);
    expect(screen.getByText(/You have 2 sign-ins/)).toBeTruthy();
    expect(button('Use all 4')).toBeTruthy();
    cleanup();
    expect(patches).toEqual([]);
    expect(used).toEqual([]);
  });

  it('Use all sends one patch with every open suggestion, then all are in use', async () => {
    given({ agents: { maxRunning: 6 } });
    show(AUTO);
    await press(button('Use all 3'));
    expect(patches).toEqual([
      {
        agents: {
          verification: { reviewer: true },
          autopilot: { pick: 'least_usage', pool: [{ provider: 'claude', account: 'default' }, { provider: 'codex' }] },
          landing: { keepCurrent: true },
        },
      },
    ]);
    expect(current.agents.maxRunning).toBe(6);
    expect(screen.getByText('All in use')).toBeTruthy();
    expect(badges()).toEqual([]);
    expect(titles('Suggestions')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /^Use/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Suggestions' }));
    expect(used).toEqual(['reviewer', 'autopilot_pick', 'keep_current'].map((setting) => ({ setting, all: true })));
  });

  it('one switch saves one setting; off again is no use of it', async () => {
    show(AUTO);
    const reviewer = () => screen.getByRole('switch', { name: 'Ask an independent reviewer' });
    await press(reviewer());
    expect(patches).toEqual([{ agents: { verification: { reviewer: true } } }]);
    expect(used).toEqual([{ setting: 'reviewer', all: false }]);
    expect(button('Use all 3')).toBeTruthy();
    expect(badges()).toHaveLength(3);
    await press(reviewer());
    expect(patches).toHaveLength(2);
    expect(used).toHaveLength(1);
    expect(button('Use all 4')).toBeTruthy();
  });

  it('Least usage counts as used once it is chosen for two sign-ins', async () => {
    show({ work: 'auto', care: 'balance' });
    await press(screen.getByRole('checkbox', { name: /^Codex/ }));
    expect(used).toEqual([]);
    await press(screen.getByRole('radio', { name: /^Least usage/ }));
    expect(patches).toHaveLength(2);
    expect(used).toEqual([{ setting: 'autopilot_pick', all: false }]);
  });

  it('catching mistakes: Quality and Bypass off come with it', () => {
    show({ ...AUTO, care: 'mistakes' });
    expect(titles('6 to consider').slice(-2)).toEqual(['Default focus', 'Allow Bypass permissions']);
    expect(badges().slice(-2)).toEqual(['Suggested: Quality', 'Suggested: off']);
  });

  it('questions skipped: says it assumes Autopilot, with the way back to them', async () => {
    show({});
    expect(screen.getByText(/You skipped the questions, so these suit working with Autopilot/)).toBeTruthy();
    expect(titles('3 to consider')).toEqual(['Ask an independent reviewer', 'Max agents running at once', 'Accounts Autopilot uses']);
    await press(button('Answer them'));
    expect(useRouter.getState().route).toEqual({ screen: 'setup', params: { step: 'how' } });
  });

  it('only how agents work left open: says that', () => {
    show({ subs: ['claude'], care: 'plan' });
    expect(screen.getByText(/You did not say how agents should work for you/)).toBeTruthy();
    expect(button('Answer that')).toBeTruthy();
  });

  it('nothing to suggest: says so, and what is already on still shows', () => {
    show({ subs: ['claude'], multi: false, work: 'one', land: 'manual', care: 'balance' });
    expect(screen.getByText(/Your answers match oIDE’s defaults/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Use/ })).toBeNull();
    expect(titles('Already on')).toEqual([
      "Run the project's checks when an agent submits",
      'Fix pull requests on their own',
      'Triage approved cards before an agent starts them',
      'Tell me when agents finish or need me',
      'Notify me when an agent…',
    ]);
  });

  it('one suggestion left: Use it', async () => {
    show({ work: 'one', land: 'merge_main' });
    await press(button('Use it'));
    expect(patches).toEqual([{ agents: { landing: { keepCurrent: true } } }]);
  });

  it('what could not be saved stays to consider', async () => {
    refuse = true;
    show(AUTO);
    await press(button('Use all 4'));
    expect(button('Use all 4')).toBeTruthy();
    expect(used).toEqual([]);
    expect(useUi.getState().toasts.map((t) => t.message).join()).toContain('Could not save');
  });

  it('suggests nothing before the answers are known', () => {
    show(null);
    expect(screen.queryByText(/skipped the questions/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Use/ })).toBeNull();
  });
});
