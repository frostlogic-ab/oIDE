// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AgentSummary, InstalledExtension, type AgentSpec, type CliInfo, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { projects, settings } from '../../lib/mock/fixtures';
import { useAccounts } from '../../stores/accounts';
import { useAgents } from '../../stores/agents';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { openNewProject } from '../../stores/newProject';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { useWall } from '../Wall/wallState';
import { useSpawnDock } from '../../stores/spawnDock';
import { SIGN_IN_GROUP, useTerminals } from '../../stores/terminals';
import { useUi } from '../../stores/ui';
import { NewProjectDialog } from '../../components/NewProjectDialog';
import { Toasts } from '../../components/frame/Toasts';
import { SpawnDockTab } from '../../components/frame/SpawnDockTab';
import SpawnScreen, { dockLabel } from './index';

const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command === 'agents.spawn') {
    const spec = input as AgentSpec;
    return Array.from({ length: spec.attempts ?? 1 }, (_, i) =>
      AgentSummary.parse({ id: `new-${i}`, projectId: spec.projectId, title: spec.title, status: 'queued', mode: spec.mode ?? 'auto', model: spec.strategy.lead.model, createdAt: Date.now() + i, updatedAt: Date.now() }),
    );
  }
  if (command === 'schedules.save') {
    const i = input as { spec: unknown; rule: unknown; enabled: boolean };
    return { id: 'sch-1', spec: i.spec, rule: i.rule, enabled: i.enabled, anchorAt: 1, createdAt: 1, updatedAt: 1 };
  }
  if (command === 'dialog.pickFiles') return { attachments: [{ kind: 'file', path: '/tmp/spec.pdf', name: 'spec.pdf', size: 2048 }], rejected: [] };
  if (command === 'settings.forProject') {
    const d = projectDefaults[(input as { projectId: string }).projectId];
    if (d) return { ...d, techniques: [] };
  }
  if (command === 'extensions.installed' && installed.length) return installed;
  if (command === 'extensions.enabledFor' && installed.length) return enabledFor[(input as { projectId: string }).projectId] ?? [];
  throw new Error(`[not_implemented] ${command}`);
});
/** The installed extensions (none: not implemented), and the ids main answers as on per project. */
let installed: InstalledExtension[] = [];
let enabledFor: Record<string, string[]> = {};
/** `settings.forProject` answers per project (`.oide/config.json` under trust); others are not implemented. */
let projectDefaults: Record<string, { defaultMode: string; presetId: string }> = {};
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

let detach: () => void;

beforeEach(() => {
  invoke.mockClear();
  projectDefaults = {};
  installed = [];
  enabledFor = {};
  useAgents.setState({ byId: {}, order: [], events: {}, loaded: true });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings: { ...settings, claude: { ...settings.claude, allowBypass: true } } });
  useScope.setState({ scope: 'all' });
  useWall.setState({ filter: 'all', focusedId: null, highlighted: {}, compactFor: null });
  useSpawnDock.setState({ docked: null });
  useCli.setState({ info: null, detected: false, checking: false });
  useCodex.setState({ info: null, detected: false, checking: false });
  useAccounts.setState({ usage: [] });
  useTerminals.setState({ sessions: {}, groups: {} });
  useRouter.setState({
    route: { screen: 'spawn', params: { projectId: 'oide', context: [{ kind: 'artifact', id: 'art-main-v2', title: 'Main window v2' }] } },
    back: [{ screen: 'wall', params: {} }],
    forward: [],
  });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
});

function spawnCall(): AgentSpec | undefined {
  return invoke.mock.calls.find((c) => c[0] === 'agents.spawn')?.[1] as AgentSpec | undefined;
}

describe('Spawn', () => {
  it('pre-fills context chips from the route and spawns routed parallel attempts', async () => {
    render(<SpawnScreen />);
    expect(screen.getByText('Main window v2')).toBeTruthy();
    expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe('oide');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Add a usage panel to the status bar.' } });
    fireEvent.click(screen.getByRole('button', { name: 'More attempts' }));
    fireEvent.click(screen.getByRole('button', { name: 'More attempts' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Spawn 3 agents/ }));
    });
    const spec = spawnCall()!;
    expect(spec).toMatchObject({
      projectId: 'oide',
      goal: 'Add a usage panel to the status bar.',
      mode: 'auto',
      attempts: 3,
      context: [{ kind: 'artifact', id: 'art-main-v2', title: 'Main window v2' }],
      strategy: { kind: 'routed', lead: { model: 'opus', effort: 'high' }, simple: { model: 'haiku' }, standard: { model: 'sonnet' }, complex: { model: 'opus' } },
    });
    expect(spec.attemptGroup).toBeTruthy();
    // Back on the Wall with the new tiles highlighted
    expect(useRouter.getState().route.screen).toBe('wall');
    expect(Object.keys(useWall.getState().highlighted)).toEqual(['new-0', 'new-1', 'new-2']);
    expect(useAgents.getState().order).toHaveLength(3);
  });

  describe('Tools from extensions', () => {
    const ext = (id: string, displayName: string) =>
      InstalledExtension.parse({
        id,
        name: id,
        version: '1.0.0',
        displayName,
        source: 'marketplace',
        path: `/ext/${id}`,
        manifest: { name: id, version: '1.0.0', oide: { engine: '^1.0.0', displayName, mcpServers: { [id]: { command: 'node', args: [], tools: { run: { risk: 'read' } } } } } },
      });
    const box = (name: string) => screen.findByRole('checkbox', { name: new RegExp(`^${name}`) }) as Promise<HTMLInputElement>;
    beforeEach(() => {
      // Off in both records: only main knows that oide's .oide/extensions.json turns Team tools on.
      installed = [ext('team', 'Team tools'), ext('other', 'Other tools')];
      enabledFor = { oide: ['team'], 'billing-api': ['other'] };
    });

    it('starts with the ones main says are on for the project ticked, and follows the project', async () => {
      render(<SpawnScreen />);
      expect((await box('Team tools')).checked).toBe(true);
      expect((await box('Other tools')).checked).toBe(false);
      fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'billing-api' } });
      expect((await box('Team tools')).checked).toBe(false);
      expect((await box('Other tools')).checked).toBe(true);
    });

    it('the last selection wins over what is on for the project', async () => {
      const s = useSettings.getState().settings!;
      useSettings.setState({ settings: { ...s, spawn: { ...s.spawn, lastExtensions: { team: false, other: true } } } });
      render(<SpawnScreen />);
      expect((await box('Team tools')).checked).toBe(false);
      expect((await box('Other tools')).checked).toBe(true);
    });

    it('a choice made in the dialog stays when the project changes', async () => {
      render(<SpawnScreen />);
      fireEvent.click(await box('Team tools'));
      fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'billing-api' } });
      expect((await box('Team tools')).checked).toBe(false);
      expect((await box('Other tools')).checked).toBe(false);
    });

    it('with every extension unticked, Spawn asks for an agent with none', async () => {
      render(<SpawnScreen />);
      fireEvent.click(await box('Team tools'));
      fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the flaky test' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
      });
      expect(spawnCall()).toMatchObject({ extensions: [], extensionsOnly: true });
    });

    it('with every extension unticked, Save as schedule… saves a spec with none', async () => {
      render(<SpawnScreen />);
      fireEvent.click(await box('Team tools'));
      fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Bump the dependencies.' } });
      fireEvent.click(screen.getByRole('radio', { name: /^Auto/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save as schedule…' }));
      await act(async () => {
        fireEvent.click(within(screen.getByRole('dialog', { name: 'Save as schedule' })).getByRole('button', { name: 'Save schedule' }));
      });
      const call = invoke.mock.calls.find((c) => c[0] === 'schedules.save')?.[1] as { spec: Record<string, unknown> };
      expect(call.spec).toMatchObject({ extensions: [], extensionsOnly: true });
    });
  });

  it('shows no account picker with a single Claude Code account', () => {
    render(<SpawnScreen />);
    expect(screen.queryByLabelText('Account')).toBeNull();
  });

  it('picks the Settings default account, offers the others with their usage, and spawns on the chosen one', async () => {
    const now = Date.now();
    useSettings.setState({ settings: { ...settings, accounts: { defaultLabel: 'Personal', list: [{ id: 'acc-work01', label: 'Work' }, { id: 'acc-client', label: 'Client' }], spawnDefault: 'acc-work01' } } });
    useAccounts.setState({
      usage: [
        { accountId: 'default', label: 'Personal', signedIn: 'yes', windows: [{ window: 'five_hour', status: 'allowed', utilization: 0.42, resetsAt: now + 3_600_000, seenAt: now }], tokensToday: 0 },
        { accountId: 'acc-work01', label: 'Work', signedIn: 'yes', windows: [], tokensToday: 0 },
        { accountId: 'acc-client', label: 'Client', signedIn: 'no', windows: [], tokensToday: 0 },
      ],
    });
    render(<SpawnScreen />);
    const select = screen.getByLabelText('Account') as HTMLSelectElement;
    expect(select.value).toBe('acc-work01');
    const options = [...select.options].map((o) => [o.textContent, o.disabled]);
    expect(options).toEqual([
      ['Personal · Session 42%', false],
      ['Work', false],
      ['Client (not signed in)', true],
    ]);
    fireEvent.change(select, { target: { value: 'default' } });
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the flaky test' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
    });
    expect(spawnCall()!.accountId).toBeUndefined();
    useAccounts.setState({ usage: [] });
  });

  it('Ctrl+Enter spawns', async () => {
    render(<SpawnScreen />);
    const goal = screen.getByLabelText('Goal');
    fireEvent.change(goal, { target: { value: 'Fix the flaky test' } });
    await act(async () => {
      fireEvent.keyDown(goal, { key: 'Enter', ctrlKey: true });
    });
    expect(spawnCall()).toMatchObject({ title: 'Fix the flaky test', attempts: 1 });
  });

  it('does not spawn without a goal', async () => {
    render(<SpawnScreen />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
    });
    expect(spawnCall()).toBeUndefined();
    expect(screen.getByText('Describe what the agent should do.')).toBeTruthy();
    // The goal gets focus, marked invalid and described by its error.
    const goal = screen.getByLabelText('Goal');
    expect(document.activeElement).toBe(goal);
    expect(goal.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(goal.getAttribute('aria-describedby')!)?.textContent).toBe('Describe what the agent should do.');
  });

  describe('takes the person to the first error', () => {
    let scrolled: Element[];
    beforeEach(() => {
      // jsdom has no layout, so no scrollIntoView: record what was brought into view instead.
      scrolled = [];
      const proto = Element.prototype as { scrollIntoView?: (arg?: unknown) => void };
      const had = Object.prototype.hasOwnProperty.call(proto, 'scrollIntoView');
      const prev = proto.scrollIntoView;
      proto.scrollIntoView = function (this: Element) {
        scrolled.push(this);
      };
      onTestFinished(() => {
        if (had) proto.scrollIntoView = prev;
        else delete proto.scrollIntoView;
      });
    });

    it('Save as schedule… with Bypass focuses the Mode control, which its error describes', () => {
      render(<SpawnScreen />);
      fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Bump the dependencies.' } });
      fireEvent.click(screen.getByRole('radio', { name: /Bypass permissions/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save as schedule…' }));
      const error = screen.getByText(/A schedule never runs in Bypass/);
      expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Bypass permissions/ }));
      const group = screen.getByRole('radiogroup', { name: 'Mode' });
      expect(group.getAttribute('aria-invalid')).toBe('true');
      expect(document.getElementById(group.getAttribute('aria-describedby')!)).toBe(error);
      expect(scrolled.some((el) => el.contains(error))).toBe(true);
      // Picking another mode clears the error and its link.
      fireEvent.click(screen.getByRole('radio', { name: /^Auto/ }));
      expect(group.getAttribute('aria-invalid')).toBeNull();
      expect(group.getAttribute('aria-describedby')).toBeNull();
    });

    it('a form-level error (attachments on a schedule) is an alert scrolled into view; focus stays put', async () => {
      render(<SpawnScreen />);
      fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Read the spec.' } });
      expect(screen.getByRole('button', { name: 'Sketch' }).parentElement!.previousElementSibling).toBe(screen.getByRole('button', { name: 'Attach file' }));
      fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
      await screen.findByRole('button', { name: 'Remove spec.pdf' });
      const button = screen.getByRole('button', { name: 'Save as schedule…' });
      button.focus();
      fireEvent.click(button);
      const alert = screen.getAllByRole('alert').find((a) => /Attachments are not saved with a schedule/.test(a.textContent ?? ''));
      expect(alert).toBeTruthy();
      expect(scrolled).toContain(alert);
      expect(document.activeElement).toBe(button);
    });

    it('the first field in form order wins (goal before mode)', () => {
      render(<SpawnScreen />);
      fireEvent.click(screen.getByRole('radio', { name: /Bypass permissions/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save as schedule…' }));
      expect(document.activeElement).toBe(screen.getByLabelText('Goal'));
    });
  });

  it('offers Bypass together with the project folder, and warns that it edits the checkout (ADR 0043)', () => {
    render(<SpawnScreen />);
    const workIn = screen.getByLabelText('Work in') as HTMLSelectElement;
    fireEvent.click(screen.getByRole('radio', { name: /Bypass permissions/ }));
    expect(screen.getByRole('alert').textContent).toMatch(/will not ask/);
    const folder = [...workIn.options].find((o) => o.value === 'project-folder')!;
    expect(folder.disabled).toBe(false);
    expect(folder.textContent).not.toMatch(/not with Bypass/);

    fireEvent.change(workIn, { target: { value: 'project-folder' } });
    const bypass = screen.getByRole('radio', { name: /Bypass permissions/ });
    expect(bypass.getAttribute('aria-disabled')).not.toBe('true');
    expect(bypass.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('alert').textContent).toMatch(/edits your checkout directly/);
  });

  it('Save as schedule… refuses Bypass, then saves the spec Spawn would start with the chosen rule', async () => {
    render(<SpawnScreen />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Bump the dependencies.' } });
    fireEvent.click(screen.getByRole('radio', { name: /Bypass permissions/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save as schedule…' }));
    expect(screen.getByText(/A schedule never runs in Bypass/)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Save as schedule' })).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: /^Auto/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save as schedule…' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as schedule' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Daily' }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save schedule' }));
    });
    const call = invoke.mock.calls.find((c) => c[0] === 'schedules.save')?.[1] as { spec: Record<string, unknown>; rule: unknown; enabled: boolean };
    expect(call.rule).toEqual({ kind: 'daily', time: '02:00' });
    expect(call.enabled).toBe(true);
    expect(call.spec).toMatchObject({ projectId: 'oide', goal: 'Bump the dependencies.', mode: 'auto' });
    expect(call.spec).not.toHaveProperty('attempts');
    expect(call.spec).not.toHaveProperty('workIn');
    expect(spawnCall()).toBeUndefined();
  });

  it('Ctrl+Enter in the schedule dialog does not start an agent now', async () => {
    render(<SpawnScreen />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Bump the dependencies.' } });
    fireEvent.click(screen.getByRole('radio', { name: /^Auto/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save as schedule…' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as schedule' });
    await act(async () => {
      fireEvent.keyDown(within(dialog).getByLabelText('At'), { key: 'Enter', ctrlKey: true });
    });
    expect(spawnCall()).toBeUndefined();
  });

  it('Save as schedule… refuses parallel attempts (each run is one agent in a new worktree)', () => {
    render(<SpawnScreen />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Bump the dependencies.' } });
    fireEvent.click(screen.getByRole('radio', { name: /^Auto/ }));
    fireEvent.click(screen.getByRole('button', { name: 'More attempts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save as schedule…' }));
    expect(screen.getByText(/one agent in a new worktree from main/)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Save as schedule' })).toBeNull();
  });

  it('hides Bypass when Settings › Allow Bypass is off', () => {
    useSettings.setState({ settings: { ...settings, claude: { ...settings.claude, allowBypass: false } } });
    render(<SpawnScreen />);
    expect(screen.queryByRole('radio', { name: /Bypass permissions/ })).toBeNull();
  });

  it("takes the default mode and preset from the project's .oide/config.json (settings.forProject)", async () => {
    projectDefaults = { oide: { defaultMode: 'acceptEdits', presetId: 'quality' } };
    await act(async () => {
      render(<SpawnScreen />);
    });
    expect(invoke).toHaveBeenCalledWith('settings.forProject', { projectId: 'oide' });
    expect(screen.getByRole('radio', { name: /^Edit automatically/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /Quality/ }).getAttribute('aria-checked')).toBe('true');
    // Another project without its own defaults: the global ones; a mode the user picked stays.
    fireEvent.click(screen.getByRole('radio', { name: /^Plan/ }));
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'billing-api' } });
    });
    expect(screen.getByRole('radio', { name: /^Plan/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Tidy the README' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
    });
    expect(spawnCall()).toMatchObject({ projectId: 'billing-api', mode: 'plan' });
  });

  it('switches the focus to Custom when a slot changes', () => {
    render(<SpawnScreen />);
    expect(screen.getByRole('radio', { name: /Balanced/ }).getAttribute('aria-checked')).toBe('true');
    const adv = screen.getByRole('button', { name: 'Advanced model settings' });
    expect(adv.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('radiogroup', { name: 'Simple subagent tasks: model' })).toBeNull();
    fireEvent.click(adv);
    fireEvent.click(screen.getByRole('radiogroup', { name: 'Simple subagent tasks: model' }).querySelector('[role="radio"]:nth-child(2)')!);
    expect(screen.getByRole('radio', { name: /Custom/ }).getAttribute('aria-checked')).toBe('true');
  });

  describe('discard guard', () => {
    const route = () => useRouter.getState().route;
    it('closes at once when nothing was entered (route-prefilled context is not lost work)', () => {
      render(<SpawnScreen />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog', { name: 'Discard this agent?' })).toBeNull();
      expect(route().screen).toBe('wall');
    });

    it('asks before discarding a typed goal; Keep editing stays, Discard closes', () => {
      render(<SpawnScreen />);
      fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the flaky test' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByRole('dialog', { name: 'Discard this agent?' })).toBeTruthy();
      expect(route().screen).toBe('spawn');
      fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
      expect(screen.queryByRole('dialog', { name: 'Discard this agent?' })).toBeNull();
      expect((screen.getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('Fix the flaky test');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(route().screen).toBe('wall');
    });

    it('guards the Edit presets link', () => {
      render(<SpawnScreen />);
      fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Something' } });
      fireEvent.click(screen.getByRole('link', { name: 'Edit presets' }));
      expect(route().screen).toBe('spawn');
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(route()).toMatchObject({ screen: 'settings', params: { section: 'models' } });
    });

    it('the Techniques link opens Settings on the tech section, after the guard', () => {
      useSettings.setState({
        settings: {
          ...settings,
          claude: { ...settings.claude, allowBypass: true },
          techniques: [
            {
              id: 't1',
              name: 'Plan first',
              description: '',
              text: 'Plan.',
              placement: 'first-message',
              builtIn: false,
              enabledByDefault: false,
              scope: 'global',
            },
          ],
        },
      });
      render(<SpawnScreen />);
      fireEvent.click(screen.getByRole('button', { name: /Advanced techniques/ }));
      fireEvent.click(screen.getByRole('link', { name: /Edit the text or add your own techniques/ }));
      expect(route()).toMatchObject({ screen: 'settings', params: { section: 'tech' } });
    });

    it('asks before leaving through the Techniques link once a goal is typed', () => {
      useSettings.setState({
        settings: {
          ...settings,
          claude: { ...settings.claude, allowBypass: true },
          techniques: [
            {
              id: 't1',
              name: 'Plan first',
              description: '',
              text: 'Plan.',
              placement: 'first-message',
              builtIn: false,
              enabledByDefault: false,
              scope: 'global',
            },
          ],
        },
      });
      render(<SpawnScreen />);
      fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Something' } });
      fireEvent.click(screen.getByRole('button', { name: /Advanced techniques/ }));
      fireEvent.click(screen.getByRole('link', { name: /Edit the text or add your own techniques/ }));
      expect(route().screen).toBe('spawn');
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(route()).toMatchObject({ screen: 'settings', params: { section: 'tech' } });
    });
  });
});

describe('Spawn › On a phone', () => {
  const matchMedia = (matches: boolean) => vi.stubGlobal('matchMedia', () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }));
  const dialog = (name: string) => screen.queryByRole('dialog', { name });
  const type = (goal: string) => fireEvent.change(screen.getByLabelText('Goal'), { target: { value: goal } });
  /** The history steps settle in tasks of their own (lib/backStep.ts). */
  const settled = () => act(() => new Promise((r) => setTimeout(r, 30)));
  const back = async () => {
    window.history.back();
    await settled();
  };
  beforeEach(() => matchMedia(true));
  afterEach(async () => {
    cleanup();
    await settled();
    vi.unstubAllGlobals();
  });

  it('Back asks before typed text is lost, then closes the question and not Spawn', async () => {
    render(<SpawnScreen />);
    type('Fix the login test');
    await settled();
    await back();
    expect(dialog('Discard this agent?')).toBeTruthy();
    await back();
    expect(dialog('Discard this agent?')).toBeNull();
    expect((screen.getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('Fix the login test');
    expect(useRouter.getState().route.screen).toBe('spawn');
  });

  it('Back closes the schedule dialog first, and Spawn at once when there is nothing to lose', async () => {
    render(<SpawnScreen />);
    type('Fix the login test');
    fireEvent.click(screen.getByRole('button', { name: 'Save as schedule…' }));
    expect(dialog('Save as schedule')).toBeTruthy();
    await settled();
    await back();
    expect(dialog('Save as schedule')).toBeNull();
    expect(dialog('Discard this agent?')).toBeNull();
    type('');
    await back();
    expect(useRouter.getState().route.screen).toBe('wall');
  });

  it('takes no history step in a wide window with a mouse', async () => {
    matchMedia(false);
    render(<SpawnScreen />);
    await settled();
    expect((window.history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0).toBe(0);
  });

  it('covers the visible window, with Spawn agent on a row of its own and no key hints by touch', () => {
    render(<SpawnScreen />);
    expect(dialog('Spawn an agent')!.className).toContain('phone:h-(--app-height)');
    const spawn = screen.getByRole('button', { name: /Spawn agent/ });
    expect(spawn.className).toMatch(/phone:order-first.*phone:basis-96/);
    expect(spawn.querySelector('kbd')!.className).toContain('touch:hidden');
    expect(screen.getByText(/^Shift \+ Tab/).className).toContain('touch:hidden');
  });

  it('puts the modes in one column and the presets in two, as before at other widths', () => {
    render(<SpawnScreen />);
    const modes = screen.getByRole('radiogroup', { name: 'Mode' });
    const presets = screen.getByRole('radiogroup', { name: 'Models' });
    expect(modes.className).toContain('phone:grid-cols-1');
    expect(presets.className).toContain('phone:grid-cols-2');
    expect(modes.style.getPropertyValue('--cards')).toBe('repeat(5, minmax(0, 1fr))');
    expect(presets.style.getPropertyValue('--cards')).toBe('repeat(4, minmax(0, 1fr))');
  });
});

describe('Spawn › Minimize', () => {
  /** What AppFrame's SpawnHost and the status bar do: keep Spawn mounted while docked, show the tab. */
  function Host() {
    const onSpawn = useRouter((s) => s.route.screen === 'spawn');
    const docked = useSpawnDock((s) => s.docked !== null);
    return (
      <>
        {(onSpawn || docked) && <SpawnScreen />}
        <SpawnDockTab />
      </>
    );
  }
  const route = () => useRouter.getState().route;
  const spawnDialog = () => screen.queryByRole('dialog', { name: 'Spawn an agent' });

  it('docks the draft as a tab, goes back, and the tab brings the draft back as it was', () => {
    render(<Host />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Fix the flaky test\nwith more detail' } });
    fireEvent.click(screen.getByRole('button', { name: 'More attempts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(route().screen).toBe('wall');
    expect(spawnDialog()).toBeNull();
    const tab = screen.getByRole('button', { name: 'Restore Spawn an agent: Fix the flaky test' });
    fireEvent.click(tab);
    expect(route().screen).toBe('spawn');
    expect(spawnDialog()).toBeTruthy();
    expect(screen.queryByTestId('spawn-dock-tab')).toBeNull();
    expect((screen.getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('Fix the flaky test\nwith more detail');
    expect(screen.getByLabelText('2 attempts')).toBeTruthy();
    expect(screen.getByText('Main window v2')).toBeTruthy();
  });

  it('the dock tab × asks before discarding typed work, then removes the draft', () => {
    render(<Host />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Something' } });
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard the minimized agent draft' }));
    expect(screen.getByRole('dialog', { name: 'Discard this agent?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep the draft' }));
    expect(useSpawnDock.getState().docked).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Discard the minimized agent draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(useSpawnDock.getState().docked).toBeNull();
    expect(screen.queryByTestId('spawn-dock-tab')).toBeNull();
    expect(route().screen).toBe('wall');
  });

  it('discards an untouched draft from the tab without asking', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(screen.getByRole('button', { name: 'Restore Spawn an agent: New agent' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Discard the minimized agent draft' }));
    expect(screen.queryByRole('dialog', { name: 'Discard this agent?' })).toBeNull();
    expect(useSpawnDock.getState().docked).toBeNull();
  });

  it('opening Spawn again restores the edited draft and adds the new context chip', () => {
    render(<Host />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Keep me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    act(() => {
      useRouter.getState().navigate('spawn', { projectId: 'oide', goal: 'Another goal', context: [{ kind: 'artifact', id: 'art-2', title: 'Second artifact' }] });
    });
    expect(spawnDialog()).toBeTruthy();
    expect((screen.getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('Keep me');
    expect(screen.getByText('Main window v2')).toBeTruthy();
    expect(screen.getByText('Second artifact')).toBeTruthy();
    expect(useUi.getState().toasts.some((t) => t.message.includes('keeps its own goal'))).toBe(true);
  });

  it('moves focus to the dock tab on minimize', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Restore Spawn an agent/ }));
  });

  it('keeps an edited draft for another project unchanged when Spawn opens for a different one', () => {
    render(<Host />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Keep me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    const other = projects.find((p) => p.id !== 'oide')!;
    act(() => {
      useRouter.getState().navigate('spawn', { projectId: other.id, context: [{ kind: 'file', path: 'src/foo.ts' }] });
    });
    expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe('oide');
    expect(screen.queryByText('src/foo.ts')).toBeNull();
    expect(useUi.getState().toasts.some((t) => t.message.includes('for another project'))).toBe(true);
  });

  it('back / forward through history brings the draft back without merging or toasting again', () => {
    render(<Host />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Keep me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(route().screen).toBe('wall');
    useUi.setState({ toasts: [] });
    act(() => useRouter.getState().goForward());
    expect(spawnDialog()).toBeTruthy();
    expect(useSpawnDock.getState().docked).toBeNull();
    expect(useUi.getState().toasts).toHaveLength(0);
  });

  it('a goal adopted into an empty edited draft is not counted as typed work', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'More attempts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    act(() => {
      useRouter.getState().navigate('spawn', { projectId: 'oide', goal: 'Run this again', context: [{ kind: 'artifact', id: 'art-main-v2', title: 'Main window v2' }] });
    });
    expect((screen.getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('Run this again');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Discard this agent?' })).toBeNull();
  });

  it('cannot be minimized while spawning', async () => {
    let finish!: (v: unknown) => void;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation((command, input) => (command === 'agents.spawn' ? new Promise((r) => (finish = r)) : original(command, input)));
    onTestFinished(() => void invoke.mockImplementation(original));
    render(<Host />);
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Go' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Spawn agent/ }));
    });
    expect((screen.getByRole('button', { name: 'Minimize' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish([]));
  });

  it('labels the tab with the first line of the goal', () => {
    expect(dockLabel('  ')).toBe('New agent');
    expect(dockLabel('First line\r\nsecond')).toBe('First line');
    expect(dockLabel('x'.repeat(100))).toHaveLength(80);
  });
});

describe('Spawn › a project added from it', () => {
  const shop = { id: 'shop', name: 'shop', path: '/code/shop', trusted: false, createdAt: 0 };
  const project = () => screen.getByLabelText('Project') as HTMLSelectElement;
  /** From the notice in Spawn, which only shows while no project is open; else as the rest of oIDE opens it. */
  const addShop = async () => {
    const button = screen.queryByRole('button', { name: 'New project' });
    if (button) fireEvent.click(button);
    else act(() => openNewProject('open'));
    const choose = await screen.findByRole('button', { name: 'Choose folder…' });
    invoke.mockImplementationOnce(async () => shop.path).mockImplementationOnce(async () => shop);
    fireEvent.click(choose);
    await screen.findByText('Opened shop');
  };
  const open = () =>
    render(
      <>
        <SpawnScreen />
        <NewProjectDialog />
        <Toasts />
      </>,
    );

  it('leaves the draft as it was, also when the toast then opens the setup list', async () => {
    useProjects.setState({ list: [], loaded: true });
    useRouter.setState({ route: { screen: 'spawn', params: {} } });
    useUi.setState({ toasts: [] });
    open();
    const goal = () => screen.getByLabelText('Goal') as HTMLTextAreaElement;
    fireEvent.change(goal(), { target: { value: 'Half a goal' } });
    fireEvent.click(screen.getByRole('button', { name: 'More attempts' }));

    await addShop();
    expect(project().value).toBe('shop');
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull();
    expect(useRouter.getState().route).toEqual({ screen: 'spawn', params: {} });
    expect(goal().value).toBe('Half a goal');
    expect(screen.getByRole('button', { name: /Spawn 2 agents/ })).toBeTruthy();
    // Over the Spawn dialog (z-50), or its button could not be pressed.
    expect(screen.getByTestId('toasts').className.split(' ')).toContain('z-[51]');

    fireEvent.click(screen.getByRole('button', { name: 'Set it up' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { anchor: 'project-setup', projectId: 'shop' } });
    act(() => useSpawnDock.getState().docked!.restore());
    expect(goal().value).toBe('Half a goal');
    expect(screen.getByRole('button', { name: /Spawn 2 agents/ })).toBeTruthy();
  });

  it('gives the first project to a typed draft that has none, clears "Pick a project." and spawns in it', async () => {
    projectDefaults = { shop: { defaultMode: 'plan', presetId: 'quality' } };
    useProjects.setState({ list: [], loaded: true });
    useRouter.setState({ route: { screen: 'spawn', params: {} } });
    useUi.setState({ toasts: [] });
    open();
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Half a goal' } });
    fireEvent.click(screen.getByRole('button', { name: 'More attempts' }));
    // The button is off without a project; the shortcut says why.
    await act(async () => void fireEvent.keyDown(screen.getByLabelText('Goal'), { key: 'Enter', ctrlKey: true }));
    expect(screen.getByText('Pick a project.')).toBeTruthy();
    expect(spawnCall()).toBeUndefined();

    await addShop();
    // The browser shows the only option even while the draft has no project: the spawn call below is the proof.
    expect(project().value).toBe('shop');
    expect(screen.queryByText('Pick a project.')).toBeNull();
    // Its own defaults load as when it is picked by hand.
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Plan/ }).getAttribute('aria-checked')).toBe('true'));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Spawn 2 agents/ })));
    expect(screen.queryByText('Pick a project.')).toBeNull();
    expect(spawnCall()).toMatchObject({ projectId: 'shop', goal: 'Half a goal', attempts: 2, mode: 'plan' });
  });

  it('keeps the mode the person picked before there was a project', async () => {
    projectDefaults = { shop: { defaultMode: 'plan', presetId: 'quality' } };
    useProjects.setState({ list: [], loaded: true });
    useRouter.setState({ route: { screen: 'spawn', params: {} } });
    useUi.setState({ toasts: [] });
    open();
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Half a goal' } });
    fireEvent.click(screen.getByRole('radio', { name: /^Edit automatically/ }));
    await addShop();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.forProject', { projectId: 'shop' }));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Spawn agent/ })));
    expect(spawnCall()).toMatchObject({ projectId: 'shop', mode: 'acceptEdits' });
  });

  it('leaves a typed draft that has a project on it', async () => {
    useRouter.setState({ route: { screen: 'spawn', params: {} } });
    useUi.setState({ toasts: [] });
    open();
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Half a goal' } });
    fireEvent.change(project(), { target: { value: 'billing-api' } });
    await addShop();
    expect([...project().options].map((o) => o.value)).toContain('shop');
    expect(project().value).toBe('billing-api');
  });
});

describe('Spawn while the chosen CLI cannot run', () => {
  const ready: CliInfo = { found: true, path: '/claude', version: '2.1.354', inTestedRange: true, signedIn: 'yes', features: {} };
  const missing: CliInfo = { found: false, inTestedRange: false, signedIn: 'unknown', features: {} };
  const signedOut: CliInfo = { ...ready, signedIn: 'no' };
  const setCli = (info: CliInfo) => act(() => useCli.setState({ info, detected: true }));
  const notice = (name: string) => screen.queryByRole('group', { name });
  const goal = () => screen.getByLabelText('Goal') as HTMLTextAreaElement;
  const type = (value: string) => fireEvent.change(goal(), { target: { value } });
  const NOT_INSTALLED = 'Claude Code is not installed';
  const SIGNED_OUT = 'You are signed out of Claude Code';

  it('says that it is not installed, takes the button and Ctrl+Enter to the notice, and goes away once it is found', async () => {
    setCli(missing);
    render(<SpawnScreen />);
    // The dialog puts the focus in the goal as it opens.
    await waitFor(() => expect(document.activeElement).toBe(goal()));
    expect(within(notice(NOT_INSTALLED)!).getByRole('button', { name: 'Copy the Claude Code install command' })).toBeTruthy();
    type('Add a usage panel');
    fireEvent.click(screen.getByRole('button', { name: 'More attempts' }));

    const spawn = screen.getByRole('button', { name: /Spawn 2 agents/ }) as HTMLButtonElement;
    expect(spawn.disabled).toBe(false);
    await act(async () => void fireEvent.click(spawn));
    expect(document.activeElement).toBe(notice(NOT_INSTALLED));
    goal().focus();
    await act(async () => void fireEvent.keyDown(goal(), { key: 'Enter', ctrlKey: true }));
    expect(document.activeElement).toBe(notice(NOT_INSTALLED));
    expect(spawnCall()).toBeUndefined();

    setCli({ ...ready, signedIn: 'unknown' });
    expect(notice(NOT_INSTALLED)).toBeNull();
    // Focus was on the notice: it goes on in the goal, not nowhere.
    expect(document.activeElement).toBe(goal());
    expect(goal().value).toBe('Add a usage panel');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Spawn 2 agents/ })));
    expect(spawnCall()).toMatchObject({ goal: 'Add a usage panel', attempts: 2 });
  });

  it('looks for a missing CLI again on Check again and when the window gets the focus back', async () => {
    setCli(missing);
    render(<SpawnScreen />);
    const detections = () => invoke.mock.calls.filter(([c]) => c === 'cli.detect').length;
    invoke.mockImplementationOnce(async () => missing);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Check again' })));
    expect(detections()).toBe(1);
    expect(notice(NOT_INSTALLED)).toBeTruthy();
    invoke.mockImplementationOnce(async () => ready);
    await act(async () => void window.dispatchEvent(new Event('focus')));
    expect(detections()).toBe(2);
    expect(notice(NOT_INSTALLED)).toBeNull();
  });

  it('Set path opens Settings and keeps the draft in the status bar', () => {
    setCli(missing);
    render(<SpawnScreen />);
    type('Keep me');
    fireEvent.click(screen.getByRole('button', { name: 'Set path' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'cli' } });
    expect(screen.queryByRole('dialog')).toBeNull();
    setCli(ready);
    act(() => useSpawnDock.getState().docked!.restore());
    expect(goal().value).toBe('Keep me');
    expect(notice(NOT_INSTALLED)).toBeNull();
  });

  it('signed out: Sign in opens the sign-in, Ctrl+Enter waits for it, and the draft is still there after', async () => {
    setCli(signedOut);
    render(<SpawnScreen />);
    type('Add a usage panel');
    fireEvent.click(within(notice(SIGNED_OUT)!).getByRole('button', { name: 'Sign in' }));
    const { groups, sessions, close } = useTerminals.getState();
    const session = sessions[groups[SIGN_IN_GROUP]!.active!]!;
    expect(session).toMatchObject({ kind: 'signin', title: 'Claude Code' });
    // Main forgets the old "signed out" as the sign-in opens.
    setCli({ ...ready, signedIn: 'unknown' });
    expect(notice(SIGNED_OUT)).toBeNull();
    await act(async () => void fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true }));
    expect(spawnCall()).toBeUndefined();
    act(() => close(session.key));
    await act(async () => void fireEvent.keyDown(goal(), { key: 'Enter', ctrlKey: true }));
    expect(spawnCall()).toMatchObject({ goal: 'Add a usage panel' });
  });

  it('shows nothing before detection answered or while the sign-in is not known', () => {
    render(<SpawnScreen />);
    expect(notice(NOT_INSTALLED)).toBeNull();
    setCli({ ...ready, signedIn: 'unknown' });
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });

  it('shows nothing with another working CLI chosen, and starts an agent on it', async () => {
    setCli(missing);
    useCodex.setState({ info: { ...ready, provider: 'codex', path: '/codex' }, detected: true });
    render(<SpawnScreen />);
    expect(notice(NOT_INSTALLED)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }));
    expect(notice(NOT_INSTALLED)).toBeNull();
    type('Fix the login');
    await act(async () => void fireEvent.keyDown(goal(), { key: 'Enter', ctrlKey: true }));
    expect(spawnCall()).toMatchObject({ provider: 'codex', goal: 'Fix the login' });
  });

  it('a Codex that gets signed out after it was chosen says so', () => {
    setCli(ready);
    const codex: CliInfo = { ...ready, provider: 'codex', path: '/codex' };
    useCodex.setState({ info: codex, detected: true });
    render(<SpawnScreen />);
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }));
    act(() => useCodex.setState({ info: { ...codex, signedIn: 'no' } }));
    fireEvent.click(within(notice('You are signed out of Codex')!).getByRole('button', { name: 'Sign in' }));
    expect(Object.values(useTerminals.getState().sessions)[0]).toMatchObject({ kind: 'signin', provider: 'codex' });
  });

  it('goes by the sign-in of the chosen account', () => {
    setCli(signedOut);
    const s = useSettings.getState().settings!;
    const id = 'acc-work01';
    useSettings.setState({ settings: { ...s, accounts: { ...s.accounts, list: [{ id, label: 'Work'}], spawnDefault: id } } });
    render(<SpawnScreen />);
    expect((screen.getByLabelText('Account') as HTMLSelectElement).value).toBe(id);
    expect(notice(SIGNED_OUT)).toBeNull();
    act(() => useAccounts.setState({ usage: [{ accountId: id, label: 'Work', signedIn: 'no', windows: [], tokensToday: 0 } as never] }));
    fireEvent.click(within(notice(SIGNED_OUT)!).getByRole('button', { name: 'Sign in' }));
    expect(Object.values(useTerminals.getState().sessions)[0]).toMatchObject({ kind: 'signin', account: id, title: 'Work' });
  });
});
