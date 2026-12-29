// @vitest-environment jsdom
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Settings, type CliInfo, type OideBridge } from '@oide/protocol';
import { Badge } from '@oide/ui';
import { installFallbackBridge } from '../../lib/bridge';
import { seedLibrarySettings } from '../../lib/mock/library';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useSettings } from '../../stores/settings';
import { OrchestratorAnnounceSwitch } from './OrchestratorSection';
import { AgentCliSetting, AutoFixPrsSetting, KeepCurrentSetting, PoolSetting, ReviewerSetting, RunChecksSetting, TriageSetting, type SuggestedRowProps } from './autopilotRows';
import { AllowBypassSetting, AutoFixPrsSwitch, DefaultFocusSetting, DesktopNotificationsSwitch, MaxRunningSetting } from './setupRows';

/** The rows first-run setup suggests: a reason and a badge of their own, and the patch each one saves. */

type Tree = Record<string, unknown>;
const isTree = (v: unknown): v is Tree => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Main's deep merge: objects merge, everything else replaces. */
const merge = (a: Tree, b: Tree): Tree => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isTree(v) && isTree(a[k]) ? merge(a[k], v) : v;
  return out;
};

let current: Settings;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command === 'settings.update') {
    current = Settings.parse(merge(current, (input as { patch: Tree }).patch));
    return current;
  }
  throw new Error(`[not_implemented] ${command}`);
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' };
const cli = (p: Partial<CliInfo>): CliInfo => ({ found: true, inTestedRange: true, signedIn: 'yes', features: {}, ...p });
const updates = () => invoke.mock.calls.filter(([c]) => c === 'settings.update').map(([, i]) => (i as { patch: unknown }).patch);

/** Change settings before the row is drawn. */
const given = (patch: Tree) => {
  current = Settings.parse(merge(current, patch));
  useSettings.setState({ settings: current });
};
const click = (el: HTMLElement) => act(async () => void fireEvent.click(el));

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  current = seedLibrarySettings(Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} }));
  useSettings.setState({ settings: current });
  useCli.setState({ info: cli({}), detected: true });
  useAgy.setState({ info: cli({ provider: 'antigravity' }), detected: true });
  useCodex.setState({ info: cli({ provider: 'codex' }), detected: true });
});
afterEach(() => cleanup());

interface Case {
  name: string;
  Component: ComponentType<SuggestedRowProps>;
  title: string;
  /** Some of the usual description. */
  usual: RegExp;
  before?: Tree;
  change: () => Promise<unknown>;
  patch: unknown;
}

const flip = (name: string) => () => click(screen.getByRole('switch', { name }));
const pick = (name: string | RegExp) => () => click(screen.getByRole('radio', { name }));

const CASES: Case[] = [
  {
    name: 'MaxRunningSetting',
    Component: MaxRunningSetting,
    title: 'Max agents running at once',
    usual: /count toward one limit/,
    change: () => act(async () => void fireEvent.change(screen.getByRole('spinbutton', { name: 'Max agents running at once' }), { target: { value: '4' } })),
    patch: { agents: { maxRunning: 4 } },
  },
  { name: 'DefaultFocusSetting', Component: DefaultFocusSetting, title: 'Default focus', usual: /Preselected when you spawn an agent/, change: pick('Quality'), patch: { models: { defaultPresetId: 'quality' } } },
  {
    name: 'AllowBypassSetting',
    Component: AllowBypassSetting,
    title: 'Allow Bypass permissions',
    usual: /Shows Bypass in the mode list/,
    change: () => click(screen.getByRole('checkbox', { name: 'Allowed' })),
    patch: { claude: { allowBypass: false } },
  },
  { name: 'AgentCliSetting', Component: AgentCliSetting, title: 'Agent CLI for new agents', usual: /Which CLI Spawn picks first/, change: pick('Codex'), patch: { spawn: { defaultProvider: 'codex' } } },
  {
    name: 'ReviewerSetting',
    Component: ReviewerSetting,
    title: 'Ask an independent reviewer',
    usual: /a read-only reviewer agent reads the work/,
    change: flip('Ask an independent reviewer'),
    patch: { agents: { verification: { reviewer: true } } },
  },
  {
    name: 'PoolSetting',
    Component: PoolSetting,
    title: 'Accounts Autopilot uses',
    usual: /how it picks one for each start/,
    before: { agents: { autopilot: { pool: [{ provider: 'claude', account: 'default' }, { provider: 'codex' }] } } },
    change: pick(/^Least usage/),
    patch: { agents: { autopilot: { pool: [{ provider: 'claude', account: 'default' }, { provider: 'codex' }], pick: 'least_usage' } } },
  },
  {
    name: 'KeepCurrentSetting',
    Component: KeepCurrentSetting,
    title: 'Keep waiting branches current with main',
    usual: /After each background fetch/,
    change: flip('Keep waiting branches current with main'),
    patch: { agents: { landing: { keepCurrent: true } } },
  },
  {
    name: 'RunChecksSetting',
    Component: RunChecksSetting,
    title: "Run the project's checks when an agent submits",
    usual: /oIDE runs the commands in the project's/,
    change: flip("Run the project's checks when an agent submits"),
    patch: { agents: { verification: { checks: false } } },
  },
  {
    name: 'AutoFixPrsSetting',
    Component: AutoFixPrsSetting,
    title: 'Fix pull requests on their own',
    usual: /oIDE sends the agent the problem/,
    change: () => click(screen.getByRole('checkbox', { name: 'Fix failing CI' })),
    patch: { agents: { autoFixPrs: { ci: false } } },
  },
  {
    name: 'TriageSetting',
    Component: TriageSetting,
    title: 'Triage approved cards before an agent starts them',
    usual: /triage agent checks each approved card/,
    change: flip('Triage approved cards before an agent starts them'),
    patch: { agents: { autopilot: { triage: false } } },
  },
  {
    name: 'OrchestratorAnnounceSwitch',
    Component: OrchestratorAnnounceSwitch,
    title: 'Tell me when agents finish or need me',
    usual: /oIDE tells the orchestrator when an agent finishes/,
    change: flip('Tell me when agents finish or need me'),
    patch: { orchestrator: { announceEvents: false } },
  },
  {
    name: 'DesktopNotificationsSwitch',
    Component: DesktopNotificationsSwitch,
    title: 'Notify me when an agent…',
    usual: /is ready or hits an error/,
    change: flip('Notify me when an agent…'),
    patch: { agents: { notifications: { needsPermission: false, hasQuestion: false, readyForReview: false, error: false } } },
  },
  {
    name: 'AutoFixPrsSwitch',
    Component: AutoFixPrsSwitch,
    title: 'Fix pull requests on their own',
    usual: /failing CI go back to the agent/,
    change: flip('Fix pull requests on their own'),
    patch: { agents: { autoFixPrs: { conflicts: false, ci: false } } },
  },
];

describe.each(CASES)('$name', ({ Component, title, usual, before, change, patch }) => {
  beforeEach(() => {
    if (before) given(before);
  });

  it('shows the given reason in place of the usual one, and the badge beside the title', () => {
    render(<Component settings={current} desc="You run several agents at once." badge={<Badge tone="accent">Suggested: on</Badge>} />);
    expect(screen.getByText('You run several agents at once.')).toBeTruthy();
    expect(screen.queryByText(usual)).toBeNull();
    // Beside the title, not in it: the control keeps its name.
    const label = screen.getByText(title, { selector: '[data-row-label]' });
    expect(label.textContent).toBe(title);
    expect(label.parentElement!.contains(screen.getByText('Suggested: on'))).toBe(true);
  });

  it('is the usual row without them', () => {
    render(<Component settings={current} />);
    expect(screen.getByText(usual)).toBeTruthy();
    expect(screen.queryByText('Suggested: on')).toBeNull();
  });

  it('saves its patch, also with a reason and a badge', async () => {
    render(<Component settings={current} desc="A reason." badge="Suggested" />);
    await change();
    expect(updates()).toEqual([patch]);
  });
});

describe('a row with a badge', () => {
  it('describes its control with the badge and the reason', () => {
    render(<ReviewerSetting settings={current} desc="Autopilot works while you are away." badge="Suggested: on" />);
    const ids = screen.getByRole('switch', { name: 'Ask an independent reviewer' }).getAttribute('aria-describedby')!.split(' ');
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual(['Suggested: on', 'Autopilot works while you are away.']);
  });
});

describe('Allow Bypass permissions', () => {
  it('off also moves a Bypass default mode to Auto', async () => {
    given({ claude: { allowBypass: true, defaultMode: 'bypassPermissions' } });
    render(<AllowBypassSetting settings={current} />);
    await click(screen.getByRole('checkbox', { name: 'Allowed' }));
    expect(updates()).toEqual([{ claude: { allowBypass: false, defaultMode: 'auto' } }]);
    expect(current.claude).toMatchObject({ allowBypass: false, defaultMode: 'auto' });
  });

  it('off leaves another default mode, and on never changes the mode', async () => {
    given({ claude: { allowBypass: true, defaultMode: 'plan' } });
    const { rerender } = render(<AllowBypassSetting settings={current} />);
    await click(screen.getByRole('checkbox', { name: 'Allowed' }));
    rerender(<AllowBypassSetting settings={current} />);
    await click(screen.getByRole('checkbox', { name: 'Allowed' }));
    expect(updates()).toEqual([{ claude: { allowBypass: false } }, { claude: { allowBypass: true } }]);
    expect(current.claude.defaultMode).toBe('plan');
  });
});

describe('one switch over the four desktop notifications', () => {
  const ALL_ON = { needsPermission: true, hasQuestion: true, readyForReview: true, error: true };
  const ALL_OFF = { needsPermission: false, hasQuestion: false, readyForReview: false, error: false };
  const toggle = () => screen.getByRole('switch', { name: 'Notify me when an agent…' });

  it.each([
    ['all four on', ALL_ON, true, ALL_OFF],
    ['only one on', { ...ALL_OFF, error: true }, true, ALL_OFF],
    ['three on', { ...ALL_ON, readyForReview: false }, true, ALL_OFF],
    ['all four off', ALL_OFF, false, ALL_ON],
  ])('%s', async (_, saved, on, after) => {
    // Neither the badge nor Do not disturb counts, or changes.
    given({ agents: { notifications: { ...saved, badge: !on, snoozedUntil: 12_345 } } });
    render(<DesktopNotificationsSwitch settings={current} />);
    expect(toggle().getAttribute('aria-checked')).toBe(String(on));
    await click(toggle());
    expect(updates()).toEqual([{ agents: { notifications: after } }]);
    expect(current.agents.notifications).toMatchObject({ ...after, badge: !on, snoozedUntil: 12_345 });
  });
});

describe('one switch over the two Fix pull requests settings', () => {
  const toggle = () => screen.getByRole('switch', { name: 'Fix pull requests on their own' });

  it.each([
    ['both on', { conflicts: true, ci: true }, true],
    ['only conflicts on', { conflicts: true, ci: false }, true],
    ['only failing CI on', { conflicts: false, ci: true }, true],
    ['both off', { conflicts: false, ci: false }, false],
  ])('%s', async (_, saved, on) => {
    given({ agents: { autoFixPrs: saved } });
    render(<AutoFixPrsSwitch settings={current} />);
    expect(toggle().getAttribute('aria-checked')).toBe(String(on));
    await click(toggle());
    expect(updates()).toEqual([{ agents: { autoFixPrs: { conflicts: !on, ci: !on } } }]);
  });
});
