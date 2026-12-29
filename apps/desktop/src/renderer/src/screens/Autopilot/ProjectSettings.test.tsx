// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Settings, defaultBoard, lineStageOfSetting, serializeBoard, type ArtifactMeta, type CommandOutput, type LineNode, type OideBridge, type Project } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { settings as fxSettings } from '../../lib/mock/fixtures';
import { useAutopilot } from '../../stores/autopilot';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { useUi } from '../../stores/ui';
import { NO_CHECKS_FOR_MERGE_MAIN } from '../Settings/ProjectLanding';
import { useReadinessPanel } from '../Artifacts/Board/openReadiness';
import { NewArtifactDialogHost } from '../Artifacts/NewArtifactDialogHost';
import AutopilotScreen from './index';

/** The Autopilot inspector's project parts (wiki screen-autopilot.md › A project's settings). */

const PROJECT: Project = { id: 'p-shop', name: 'shop', path: '/code/shop', trusted: true, createdAt: 1764547200000 };
const BOARD: ArtifactMeta = {
  id: 'b-shop',
  slug: 'shop-backlog',
  title: 'Shop backlog',
  kind: 'board',
  projectId: PROJECT.id,
  location: 'app-data',
  version: 1,
  entry: 'board.json',
  createdAt: 1764547200000,
  updatedAt: 1764547200000,
};

/** A deep merge like main's `settings.update`. */
function merge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object' || Array.isArray(base)) return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) out[k] = merge(out[k], v);
  return out;
}

let current: Settings;
let checks: CommandOutput<'checks.forProject'>;
let boards: ArtifactMeta[] = [BOARD];
/** `git.mainCi`'s answer (null: it could not be read). */
let mainCi: CommandOutput<'git.mainCi'> | null = null;
const enabled = new Set<string>();
const status = () => ({ paused: false, boards: [...enabled].map((boardId) => ({ boardId, enabled: true, waiting: 0, unapproved: 0 })) });

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'settings.update':
      current = Settings.parse(merge(current, (input as { patch: unknown }).patch));
      return current;
    case 'artifacts.list':
      return boards;
    case 'artifacts.get':
      return { meta: BOARD, content: serializeBoard(defaultBoard()), uses: [], versions: [] };
    case 'artifacts.create':
      return BOARD;
    case 'autopilot.status':
      return status();
    case 'autopilot.setEnabled': {
      const { boardId, enabled: on } = input as { boardId: string; enabled: boolean };
      if (on) enabled.add(boardId);
      else enabled.delete(boardId);
      return status();
    }
    case 'checks.forProject':
      return checks;
    case 'git.mainCi':
      return mainCi;
    case 'settings.humanPaths':
      return { builtIn: ['.github/workflows/**'], global: [], project: [], projectTrusted: true };
    case 'extensions.installed':
    case 'extensions.enabledFor':
      return [];
    case 'git.prAvailable':
      return { available: true };
    default:
      return null;
  }
});

/** No readiness station of the board missing: checks accepted, main's CI green. */
function allReady() {
  checks = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: true, hash: 'h1', exists: true, errors: [], setup: { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install' } };
  mainCi = { projectId: PROJECT.id, state: 'green', workflows: [], holding: false };
}

const inspector = () => screen.getByRole('complementary', { name: 'Inspector' });
const part = () => within(inspector()).getByTestId('project-settings');
const updates = () => invoke.mock.calls.filter((c) => c[0] === 'settings.update').map((c) => (c[1] as { patch: unknown }).patch);
const tracked = () => invoke.mock.calls.filter((c) => c[0] === 'telemetry.track').map((c) => c[1]);

function show(node: LineNode, scope: string = PROJECT.id) {
  useScope.setState({ scope: scope as never });
  useRouter.setState({ route: { screen: 'autopilot', params: { node } }, back: [], forward: [] });
  render(<AutopilotScreen />);
}

beforeEach(() => {
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  invoke.mockClear();
  enabled.clear();
  boards = [BOARD];
  mainCi = null;
  checks = { checks: [], trusted: true, accepted: false, hash: 'h0', exists: false, errors: [] };
  current = Settings.parse({ ...structuredClone(fxSettings), privacy: { usageAnalytics: true } });
  useSettings.setState({ settings: current });
  useProjects.setState({ list: [PROJECT], loaded: true });
  useAutopilot.setState({ paused: false, boards: {} });
  useReadinessPanel.setState({ boardId: null, from: null });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as { oide?: unknown }).oide;
});

describe("Autopilot inspector › a project's settings", () => {
  it.each<[LineNode, string[]]>([
    ['setup', ['agents.worktrees.pool.p-shop']],
    ['build', ['agents.autopilot.models.p-shop', 'agents.autopilot.extensions.p-shop']],
    ['checks', ['agents.verification.gateBatch.p-shop']],
    ['needs_you', ['permissions.humanPaths']],
    ['landing', ['agents.landing.mode.p-shop', 'agents.landing.localMerge.p-shop', 'agents.landing.batch.p-shop', 'agents.landing.keepBoth.p-shop', 'agents.autopilot.fixMain.p-shop']],
  ])('%s: each project row carries its settings path as data-setting, on the stage lineStageOfSetting names', async (node, want) => {
    current = Settings.parse({ ...current, agents: { ...current.agents, landing: { ...current.agents.landing, mode: { [PROJECT.id]: 'merge_main' } } } });
    useSettings.setState({ settings: current });
    show(node);
    const rows = () => [...part().querySelectorAll('[data-setting]')].map((el) => el.getAttribute('data-setting')!);
    await waitFor(() => expect(rows()).toEqual(expect.arrayContaining(want)));
    for (const setting of rows()) {
      const at = lineStageOfSetting(setting);
      expect(at?.node, setting).toBe(node);
      expect(at?.setting, setting).toBe(setting);
    }
  });

  it('Landing: Pull request saves the project’s choice and the Landing chip reads Pull request', async () => {
    show('landing');
    const pr = within(part()).getByRole('radio', { name: /^Pull request/ });
    await act(async () => {
      fireEvent.click(pr);
    });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { landing: { mode: { [PROJECT.id]: 'pull_request' } } } }));
    const chips = within(inspector()).getByRole('list', { name: 'Landing settings' });
    expect(within(chips).getByText('Pull request')).toBeTruthy();
    expect(tracked()).toContainEqual({ type: 'event', name: 'autopilot_line_setting_changed', props: { node: 'landing', setting: 'landing_mode' } });
    // Keep both sides and Fix main on its own sit under it.
    expect(within(part()).getByRole('switch', { name: 'Resolve conflicts where both sides only added lines' })).toBeTruthy();
    expect(within(part()).getByRole('switch', { name: 'Fix main on its own in shop' })).toBeTruthy();
  });

  it("Landing: Merge into main is disabled without declared checks, with Settings' reason", async () => {
    show('landing');
    const mergeMain = within(part()).getByRole('radio', { name: /^Merge into main/ }) as HTMLInputElement;
    await waitFor(() => expect(mergeMain.disabled).toBe(true));
    expect(within(part()).getByText(NO_CHECKS_FOR_MERGE_MAIN)).toBeTruthy();
  });

  it('Landing: Fix main on its own saves the project’s switch', async () => {
    show('landing');
    await act(async () => {
      fireEvent.click(within(part()).getByRole('switch', { name: 'Fix main on its own in shop' }));
    });
    expect(updates()).toContainEqual({ agents: { autopilot: { fixMain: { [PROJECT.id]: false } } } });
    expect(tracked()).toContainEqual({ type: 'event', name: 'autopilot_line_setting_changed', props: { node: 'landing', setting: 'fix_main' } });
  });

  it('Approved: switched on while a station is missing, the board opens with its readiness panel', async () => {
    show('approved');
    fireEvent.click(await within(part()).findByRole('switch', { name: 'Autopilot on Shop backlog' }));
    // No checks are declared.
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: BOARD.id, open: true } }));
    expect(useReadinessPanel.getState()).toMatchObject({ boardId: BOARD.id, from: 'autopilot_screen' });
    expect(enabled.has(BOARD.id)).toBe(true);
  });

  it('Approved: declined in the first-time dialog, Autopilot stays off and no panel opens', async () => {
    const answer = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, input) => {
      if (command === 'autopilot.setEnabled') throw new Error('[forbidden] Autopilot was not switched on.');
      return answer(command, input);
    });
    show('approved');
    const sw = (await within(part()).findByRole('switch', { name: 'Autopilot on Shop backlog' })) as HTMLButtonElement;
    fireEvent.click(sw);
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.message.startsWith('Autopilot is still off'))).toBe(true));
    await waitFor(() => expect(sw.disabled).toBe(false));
    expect(useRouter.getState().route.screen).toBe('autopilot');
    expect(useReadinessPanel.getState().boardId).toBeNull();
    invoke.mockImplementation(answer);
  });

  it("Approved: a board's Autopilot switch calls autopilot.setEnabled, and Open board opens it; ready, it stays here", async () => {
    allReady();
    show('approved');
    const sw = await within(part()).findByRole('switch', { name: 'Autopilot on Shop backlog' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.click(sw);
    });
    expect(invoke).toHaveBeenCalledWith('autopilot.setEnabled', { boardId: BOARD.id, enabled: true });
    expect(within(part()).getByRole('switch', { name: 'Autopilot on Shop backlog' }).getAttribute('aria-checked')).toBe('true');
    expect(tracked()).toContainEqual({ type: 'event', name: 'autopilot_line_setting_changed', props: { node: 'approved', setting: 'board_autopilot' } });
    // Its stations were read, and none is missing.
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.mainCi', { projectId: PROJECT.id }));
    await act(async () => {});
    expect(useRouter.getState().route.screen).toBe('autopilot');
    expect(useReadinessPanel.getState().boardId).toBeNull();
    fireEvent.click(within(part()).getByRole('button', { name: 'Open board Shop backlog' }));
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: BOARD.id, open: true } });
  });

  it('Approved: without a board, Create a board… makes one for the project through New artifact, and it opens', async () => {
    boards = [];
    show('approved');
    render(<NewArtifactDialogHost />);
    expect(await within(part()).findByText('Autopilot works through the cards you approve on a board.')).toBeTruthy();
    fireEvent.click(within(part()).getByRole('button', { name: 'Create a board…' }));
    const dialog = await screen.findByRole('dialog', { name: 'New artifact' });
    expect(within(dialog).getByRole('radio', { name: 'Board' }).getAttribute('aria-checked')).toBe('true');
    expect((within(dialog).getByLabelText('Project') as HTMLSelectElement).value).toBe(PROJECT.id);
    expect(tracked()).toContainEqual({ type: 'event', name: 'new_board_opened', props: { from: 'autopilot' } });
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Shop backlog' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: BOARD.id, open: true } }));
    expect(invoke).toHaveBeenCalledWith('artifacts.create', expect.objectContaining({ title: 'Shop backlog', kind: 'board', projectId: PROJECT.id }));
  });

  it('Approved: with boards but no queue column, says so', async () => {
    boards = [{ ...BOARD, id: 'b-unreadable' }];
    const get = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, input) => (command === 'artifacts.get' ? null : get(command, input)));
    show('approved');
    expect(await within(part()).findByText(/No board of shop has a queue column/)).toBeTruthy();
    expect(within(part()).queryByRole('button', { name: 'Create a board…' })).toBeNull();
    invoke.mockImplementation(get);
  });

  it('Checks: lists the declared checks read-only, and Accept asks main', async () => {
    checks = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: false, hash: 'h1', exists: true, errors: [] };
    show('checks');
    const list = await within(part()).findByRole('list', { name: 'Checks of shop' });
    expect(list.textContent).toContain('pnpm test');
    expect(within(part()).queryByRole('textbox')).toBeNull();
    await act(async () => {
      fireEvent.click(within(part()).getByRole('button', { name: 'Accept' }));
    });
    expect(invoke).toHaveBeenCalledWith('checks.accept', { projectId: PROJECT.id, hash: 'h1' });
    expect(within(part()).getByRole('combobox', { name: 'Check submitted work together' })).toBeTruthy();
    fireEvent.click(within(part()).getByRole('button', { name: 'Edit checks…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'checks', projectId: PROJECT.id } });
  });

  it.each([
    ['Cancel in main: no error', '[declined] The checks were not accepted.', []],
    ['an untrusted project: the error says so', '[forbidden] Trust the project first.', ["Couldn't accept the checks: Trust the project first."]],
  ])('Checks: not accepted, Accept can be pressed again and nothing is counted. %s', async (_name, refusal, errors) => {
    useUi.setState({ toasts: [] });
    checks = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: false, hash: 'h1', exists: true, errors: [] };
    const answer = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, input) => {
      if (command === 'checks.accept') throw new Error(refusal);
      return answer(command, input);
    });
    show('checks');
    const accept = (await within(part()).findByRole('button', { name: 'Accept' })) as HTMLButtonElement;
    fireEvent.click(accept);
    expect(accept.disabled).toBe(true);
    await waitFor(() => expect(accept.disabled).toBe(false));
    expect(invoke).toHaveBeenCalledWith('checks.accept', { projectId: PROJECT.id, hash: 'h1' });
    expect(useUi.getState().toasts.map((t) => [t.level, t.message])).toEqual(errors.map((e) => ['error', e]));
    expect(tracked().filter((e) => (e as { name?: string }).name === 'autopilot_line_setting_changed')).toEqual([]);
    invoke.mockImplementation(answer);
  });

  it('Setup: the setup line in the words of the readiness panel', async () => {
    checks = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: false, hash: 'h1', exists: true, errors: [], setup: { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install' } };
    show('setup');
    expect((await within(part()).findByTestId('setup-line')).textContent).toContain('Worktrees install with `pnpm install` (from pnpm-lock.yaml)');
    expect(within(part()).getByRole('combobox', { name: 'Keep up to N ready worktrees' })).toBeTruthy();
    fireEvent.click(within(part()).getByRole('button', { name: 'Set a setup command…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'setup', projectId: PROJECT.id } });
  });

  it('Build: a preset saves for this project, and telemetry gets the stage and the setting only', async () => {
    show('build');
    await act(async () => {
      fireEvent.change(within(part()).getByRole('combobox', { name: 'Claude Code: preset or model' }), { target: { value: 'preset:cheap' } });
    });
    expect(updates()).toEqual([{ agents: { autopilot: { models: { [PROJECT.id]: { presetId: 'cheap' } } } } }]);
    const events = tracked().filter((e) => (e as { name?: string }).name === 'autopilot_line_setting_changed');
    expect(events).toEqual([{ type: 'event', name: 'autopilot_line_setting_changed', props: { node: 'build', setting: 'builder_models' } }]);
  });

  it('Build: the extensions save for this project, and telemetry gets the stage and the setting, never an id', async () => {
    current = Settings.parse(merge(current, { agents: { autopilot: { extensions: { [PROJECT.id]: ['secret-ext', 'other-ext'] } } } }));
    useSettings.setState({ settings: current });
    show('build');
    const remove = await within(part()).findByRole('button', { name: 'Remove secret-ext' });
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(updates()).toEqual([{ agents: { autopilot: { extensions: { [PROJECT.id]: ['other-ext'] } } } }]);
    const events = tracked().filter((e) => (e as { name?: string }).name === 'autopilot_line_setting_changed');
    expect(events).toEqual([{ type: 'event', name: 'autopilot_line_setting_changed', props: { node: 'build', setting: 'builder_extensions' } }]);
  });

  it('with All projects, Build asks to pick a project', () => {
    show('build', 'all');
    expect(within(part()).getByText('Pick a project to change this')).toBeTruthy();
    expect(part().querySelector('[data-setting]')).toBeNull();
  });

  it('with All projects, Landing asks to pick a project', () => {
    show('landing', 'all');
    expect(within(part()).getByText('Pick a project to change this')).toBeTruthy();
    expect(within(part()).queryByRole('radio')).toBeNull();
    fireEvent.change(within(part()).getByRole('combobox', { name: 'Pick a project' }), { target: { value: PROJECT.id } });
    expect(useScope.getState().scope).toBe(PROJECT.id);
  });

  it.each<LineNode>(['approved', 'build', 'checks', 'landing'])('an untrusted project: %s shows Trust this project… and nothing to switch on', (node) => {
    useProjects.setState({ list: [{ ...PROJECT, trusted: false }], loaded: true });
    show(node);
    expect(within(part()).getByRole('button', { name: 'Trust this project…' })).toBeTruthy();
    expect(within(part()).queryByRole('switch')).toBeNull();
    expect(within(part()).queryByRole('radio')).toBeNull();
    expect(within(part()).queryByRole('combobox')).toBeNull();
    fireEvent.click(within(part()).getByRole('button', { name: 'Trust this project…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project', projectId: PROJECT.id } });
  });
});
