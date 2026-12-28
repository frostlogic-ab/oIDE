// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, ExtensionManifest, InstalledExtension, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { stubMedia } from '../../lib/mediaTestHelper';
import { useExtensions } from '../../extensions/store';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useArtifactFeedback } from '../../screens/Artifacts/feedbackStore';
import { useCli } from '../../stores/cli';
import { useVault } from '../../stores/vault';
import { PhoneNav } from './PhoneNav';
import { Rail } from './Rail';

const now = Date.now();
const agent = (id: string, status: AgentSummary['status'], extra: Partial<AgentSummary> = {}) =>
  AgentSummary.parse({ id, projectId: 'oide', title: `Agent ${id}`, status, mode: 'default', model: 'sonnet', createdAt: now, updatedAt: now, ...extra });
const set = (list: AgentSummary[]) => useAgents.setState({ byId: Object.fromEntries(list.map((a) => [a.id, a])), order: list.map((a) => a.id), loaded: true });

const vault = (state: 'off' | 'locked') => useVault.setState({ status: { state, runningSince: now } });

beforeEach(() => {
  installFallbackBridge({ invoke: (async () => ({})) as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  useArtifactFeedback.setState({ panelOpen: true });
  vault('locked');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as { oide?: unknown }).oide;
});

const nav = () => screen.getByRole('navigation', { name: 'Primary' });

describe('Rail: the Artifacts item while an artifact agent needs you (ADR 0017, amendment 2026-12-07)', () => {
  it('no mark when none waits: a click goes to the Artifacts grid', () => {
    set([agent('a-run', 'running', { artifactId: 'art-site', workIn: 'artifact-folder' }), agent('a-work', 'needs-permission')]);
    render(<Rail active="agents" />);
    const item = within(nav()).getByRole('button', { name: 'Artifacts' });
    expect(within(item).queryByTestId('rail-artifacts-needs')).toBeNull();
    fireEvent.click(item);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: {} });
  });

  it('counts artifact agents that wait for a permission or an answer; a click opens the artifact with the prompt in its panel', () => {
    useArtifactFeedback.setState({ panelOpen: false });
    set([
      agent('a-perm', 'needs-permission', { artifactId: 'art-site', workIn: 'artifact-folder' }),
      agent('a-ask', 'has-question', { artifactId: 'art-docs', workIn: 'artifact-folder' }),
      // A worktree agent (also one an artifact agent started) is the Wall's, not counted here.
      agent('a-started', 'needs-permission', { startedBy: 'a-perm' }),
    ]);
    render(<Rail active="agents" />);
    const item = within(nav()).getByRole('button', { name: 'Artifacts: 2 artifact agents need you' });
    expect(within(item).getByTestId('rail-artifacts-needs').textContent).toBe('2');
    fireEvent.click(item);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-site', open: true } });
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);

    // Answered: the mark goes.
    act(() => set([agent('a-perm', 'running', { artifactId: 'art-site', workIn: 'artifact-folder' })]));
    expect(within(nav()).getByRole('button', { name: 'Artifacts' })).toBeTruthy();
    expect(screen.queryByTestId('rail-artifacts-needs')).toBeNull();
  });
});

describe('Rail: the Vault', () => {
  const names = () => within(nav()).getAllByRole('button').map((b) => b.getAttribute('aria-label'));

  it('sits between Source control and Autopilot; a click opens it', () => {
    const { rerender } = render(<Rail active="agents" />);
    const at = names().indexOf('Source control');
    expect(names().slice(at, at + 3)).toEqual(['Source control', 'Vault', 'Autopilot']);
    fireEvent.click(within(nav()).getByRole('button', { name: 'Vault' }));
    expect(useRouter.getState().route).toEqual({ screen: 'vault', params: {} });
    rerender(<Rail active="vault" />);
    expect(within(nav()).getByRole('button', { name: 'Vault' }).getAttribute('aria-current')).toBe('page');
  });

  it('is not there while it is off, nor before main has answered', () => {
    vault('off');
    render(<Rail active="agents" />);
    expect(names()).not.toContain('Vault');
    act(() => useVault.setState({ status: null }));
    expect(names()).not.toContain('Vault');
    act(() => vault('locked'));
    expect(names()).toContain('Vault');
  });
});

describe('Rail: Autopilot', () => {
  it('sits after Source control and the Vault; a click opens it and Back returns to the screen before', () => {
    const { rerender } = render(<Rail active="agents" />);
    const names = within(nav())
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(names.indexOf('Autopilot')).toBe(names.indexOf('Source control') + 2);
    fireEvent.click(within(nav()).getByRole('button', { name: 'Autopilot' }));
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: {} });
    rerender(<Rail active="autopilot" />);
    expect(within(nav()).getByRole('button', { name: 'Autopilot' }).getAttribute('aria-current')).toBe('page');
    act(() => useRouter.getState().goBack());
    expect(useRouter.getState().route.screen).toBe('wall');
  });
});

describe('PhoneNav: the rail of a phone', () => {
  // The browser-history entry of a closed sheet is settled in a task of its own (lib/backStep.ts): let it run while there is a window.
  afterAll(() => new Promise<void>((done) => setTimeout(done, 0)));
  const board = InstalledExtension.parse({
    id: 'planner',
    name: 'planner',
    version: '1.0.0',
    displayName: 'Release planner',
    source: 'builtin',
    path: '/x/planner',
    enabledGlobally: true,
    manifest: ExtensionManifest.parse({
      name: 'planner',
      version: '1.0.0',
      oide: { engine: '^1.0.0', displayName: 'Release planner', contributes: { panels: [{ id: 'board', title: 'Releases', entry: 'dist/b.html', location: 'screen' }] } },
    }),
  });
  const claude = (signedIn: 'yes' | 'no') => useCli.setState({ detected: true, info: { found: true, inTestedRange: true, version: '2.1.281', signedIn, features: {} } });
  const tabs = () => within(nav()).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
  const openMore = () => {
    fireEvent.click(within(nav()).getByRole('button', { name: /^More/ }));
    return screen.getByRole('dialog', { name: 'More' });
  };

  beforeEach(() => {
    stubMedia({ phone: true, touch: true });
    set([]);
    claude('yes');
    useExtensions.setState({ installed: [board], loaded: true });
  });
  afterEach(() => {
    useExtensions.setState({ installed: [] });
    useCli.setState({ detected: false, info: null });
  });

  it('has the four main screens and More, and marks the current one', () => {
    render(<PhoneNav active="source-control" />);
    expect(tabs()).toEqual(['Agents', 'Artifacts', 'Source control', 'Autopilot', 'More']);
    expect(nav().querySelectorAll('[aria-current]')).toHaveLength(1);
    expect(within(nav()).getByRole('button', { name: 'Source control' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(nav()).getByRole('button', { name: 'Autopilot' }));
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: {} });
  });

  it('More lists the other screens by name, extension screens included; a tap opens one and closes the sheet', () => {
    render(<PhoneNav active="agents" />);
    const names = within(openMore()).getAllByRole('button').map((b) => b.textContent);
    expect(names.filter(Boolean)).toEqual(['Vault', 'Files', 'Marketplace', 'Settings', 'RReleasesRelease planner', 'StatusAgent CLIs, plan usage, Autopilot, notifications']);
    fireEvent.click(screen.getByRole('button', { name: /Releases/ }));
    expect(useRouter.getState().route).toEqual({ screen: 'extension', params: { extension: 'planner', panelId: 'board' } });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the Vault is the first row in More and not on the bar; while it is off it is in neither', () => {
    render(<PhoneNav active="agents" />);
    const rows = () => within(openMore()).getAllByRole('button').map((b) => b.textContent).filter(Boolean);
    expect(tabs()).not.toContain('Vault');
    expect(rows()[0]).toBe('Vault');
    fireEvent.click(screen.getByRole('button', { name: 'Vault' }));
    expect(useRouter.getState().route).toEqual({ screen: 'vault', params: {} });
    act(() => vault('off'));
    expect(tabs()).toEqual(['Agents', 'Artifacts', 'Source control', 'Autopilot', 'More']);
    expect(rows()[0]).toBe('Files');
  });

  it('a screen that is in More marks More on the bar and its own row in the sheet', () => {
    useRouter.setState({ route: { screen: 'extension', params: { extension: 'planner', panelId: 'board' } } });
    render(<PhoneNav active="extension" />);
    expect(within(nav()).getByRole('button', { name: 'More' }).getAttribute('aria-current')).toBe('true');
    const marked = openMore().querySelectorAll('[aria-current]');
    expect([...marked].map((m) => m.textContent)).toEqual([expect.stringContaining('Releases')]);
  });

  it('keeps the count of artifact agents that wait, and opens the first one', () => {
    set([agent('a-perm', 'needs-permission', { artifactId: 'art-site', workIn: 'artifact-folder' })]);
    render(<PhoneNav active="agents" />);
    const item = within(nav()).getByRole('button', { name: 'Artifacts: an artifact agent needs you' });
    expect(within(item).getByTestId('rail-artifacts-needs').textContent).toBe('1');
    fireEvent.click(item);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-site', open: true } });
  });

  it('a dot on More while something in Status needs the person; More says what, and Status opens from there', () => {
    render(<PhoneNav active="agents" />);
    expect(screen.queryByTestId('more-needs')).toBeNull();
    act(() => claude('no'));
    expect(screen.getByTestId('more-needs')).toBeTruthy();
    expect(within(nav()).getByRole('button', { name: 'More: something in Status needs you' })).toBeTruthy();
    fireEvent.click(within(openMore()).getByRole('button', { name: /^Status/ }));
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Status' }).textContent).toContain('Signed out');
  });
});
