// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PHONE_QUERY, TOUCH_QUERY } from '@oide/ui';
import { ExtensionManifest, InstalledExtension, type ExtensionStatus } from '@oide/protocol';
import { connectExtensions, useExtensions } from '../../../extensions/store';
import { statusKey, useExtensionStatuses } from '../../../extensions/statuses';
import { useProjects } from '../../../stores/projects';
import { useUi } from '../../../stores/ui';
import { useRouter } from '../../../stores/router';
import { setupMockApp } from '../../SourceControl/testing';
import { LINE_MARKS, MARK_PHRASE, lineMarkOf } from '../../../lib/line';
import { lineAgents } from '../../../lib/mock/wall';
import { useAgents } from '../../../stores/agents';
import { useScope } from '../../../stores/scope';
import WallScreen from '../index';
import { useWall, type LiveView } from '../wallState';
import { tileDomId } from './AgentTile';
import { ProjectSidebar } from './ProjectSidebar';

afterEach(cleanup);

describe('Projects sidebar Pull button', () => {
  it('offers Pull on a project behind its upstream (after the background fetch) and pulls from the sidebar', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);

    // Mock data: oide's main is 2 behind origin/main; billing-api is up to date.
    const oide = await screen.findByRole('group', { name: 'oide' });
    const pull = await within(oide).findByRole('button', { name: 'Pull 2 new commits into oide' });
    expect(pull.title).toMatch(/main is 2 behind origin\/main/);
    expect(within(screen.getByRole('group', { name: 'billing-api' })).queryByRole('button', { name: /^Pull/ })).toBeNull();

    await act(async () => {
      fireEvent.click(pull);
    });
    expect(invoke).toHaveBeenCalledWith('git.pull', { projectId: 'oide', from: 'sidebar' });
    await waitFor(() => expect(within(oide).queryByRole('button', { name: /^Pull/ })).toBeNull());
  });

  it('shows Pull once a background fetch reports new commits (git.changed)', async () => {
    const { bridge, real } = await setupMockApp();
    render(<ProjectSidebar />);
    const billing = await screen.findByRole('group', { name: 'billing-api' });
    await waitFor(() => expect(within(billing).queryByRole('button', { name: /^Pull/ })).toBeNull());

    vi.mocked(bridge.invoke).mockImplementation(((cmd: string, input: unknown) =>
      cmd === 'git.sync' && (input as { projectId: string }).projectId === 'billing-api'
        ? Promise.resolve({ branch: 'main', upstream: 'origin/main', ahead: 0, behind: 1, dirtyFiles: [] })
        : real(cmd as never, input as never)) as never);
    await act(async () => {
      bridge.emit('git.changed', { projectId: 'billing-api' });
    });
    expect(await within(billing).findByRole('button', { name: 'Pull 1 new commit into billing-api' })).toBeTruthy();
  });
});

describe('Projects sidebar legend', () => {
  const legend = () => screen.getByText('Legend').parentElement!;
  const marks = () => [...legend().querySelectorAll<HTMLElement>('[data-mark]')].map((m) => [m.dataset.mark, m.parentElement!.textContent]);
  const seed = (agents: ReturnType<typeof lineAgents>) => act(() => useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, a])), order: agents.map((a) => a.id) }));
  afterEach(() => act(() => useWall.setState({ view: 'line', query: '' })));

  it('on the Line: a phrase for each mark that a row has, and no other mark', async () => {
    await setupMockApp();
    const sample = lineAgents();
    seed(sample);
    render(<ProjectSidebar />);
    expect(marks()).toEqual(LINE_MARKS.filter((m) => m !== 'landed').map((m) => [m, MARK_PHRASE[m]]));
    seed(sample.filter((a) => ['checks', 'review'].includes(lineMarkOf(a)!.mark)));
    expect(marks()).toEqual([['checks', 'In checks'], ['review', 'In review']]);
    seed([]);
    expect(screen.queryByText('Legend')).toBeNull();
  });

  it('Tiles and Archived keep their own legend', async () => {
    await setupMockApp();
    for (const view of ['active', 'archived'] as const) {
      useWall.setState({ view });
      render(<ProjectSidebar />);
      expect([...legend().children].map((c) => c.textContent)).toEqual(['Legend', 'Running', 'Waiting on you', 'Ready for review', 'SSubagent, letter = model']);
      expect(marks()).toEqual([]);
      cleanup();
    }
  });
});

describe('Projects sidebar agent rows: the agent menu', () => {
  const agentRow = async (title: string) => within(await screen.findByRole('group', { name: 'oide' })).getByRole('button', { name: title });

  it('a right-click opens the agent menu for that agent, and Stop stops it', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    fireEvent.contextMenu(await agentRow('Build the window shell layout'));
    const menu = screen.getByRole('menu', { name: 'Actions for Build the window shell layout' });
    const labels = within(menu).getAllByRole('menuitem').map((b) => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Open in Focus', 'Rename…', 'Pause', 'Stop', 'Compact…']));
    // A running agent cannot be archived, and the project's own actions are not here.
    expect(labels).not.toContain('Archive');
    expect(labels).not.toContain('New agent…');
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.stop', { agentId: 'a-shell' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens from the keyboard (Menu key) and Compact… asks first through the Wall', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    fireEvent.keyDown(await agentRow('Draft the extension manifest schema'), { key: 'ContextMenu' });
    const menu = screen.getByRole('menu', { name: 'Actions for Draft the extension manifest schema' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Compact…' }));
    expect(useWall.getState().compactFor).toBe('a-manifest');
  });
});

describe('Projects sidebar agent rows: a click in Archived', () => {
  const initial = { view: 'line', lastLive: 'line', filter: 'all', query: '', focusedId: null } as const;
  afterEach(() => {
    cleanup();
    useWall.setState(initial);
    useScope.setState({ scope: 'all' });
    useAgents.setState({ byId: {}, order: [] });
  });

  /** The Agents screen on Archived, with `lastLive` as the live view before it. */
  async function openArchived(lastLive: LiveView, state: Partial<ReturnType<typeof useWall.getState>> = {}, scope = 'all') {
    const app = await setupMockApp();
    useWall.setState({ ...initial, view: 'archived', lastLive, ...state });
    useScope.setState({ scope });
    render(<WallScreen />);
    await act(async () => {});
    return app;
  }
  const click = (title: string) => fireEvent.click(within(screen.getByRole('complementary', { name: 'Projects' })).getByRole('button', { name: title }));
  const selected = async (id: string) => {
    await waitFor(() => expect(document.activeElement?.id).toBe(tileDomId(id)));
    expect(useWall.getState().focusedId).toBe(id);
  };

  it.each(['line', 'active'] as const)('goes to the live view used last (%s) and selects the agent there; the scope it is in and a search it matches stay', async (lastLive) => {
    const { invoke } = await openArchived(lastLive, { query: 'shell' }, 'oide');
    click('Build the window shell layout');
    await selected('a-shell');
    expect(useWall.getState()).toMatchObject({ view: lastLive, query: 'shell' });
    expect(useScope.getState().scope).toBe('oide');
    expect(invoke).not.toHaveBeenCalledWith('scope.set', expect.anything());
  });

  it.each(['line', 'active'] as const)('an agent outside the scope: All projects (%s), and a search it matches stays', async (lastLive) => {
    await openArchived(lastLive, { query: 'stripe' }, 'oide');
    click('Retry failed Stripe webhooks');
    await selected('a-webhook');
    expect(useScope.getState().scope).toBe('all');
    expect(useWall.getState()).toMatchObject({ view: lastLive, query: 'stripe' });
  });

  it('clears a search or a chip that hides the agent, and nothing else', async () => {
    await openArchived('active', { query: 'zzz', filter: 'running' }, 'oide');
    click('Build the window shell layout'); // running
    await selected('a-shell');
    expect(useWall.getState()).toMatchObject({ query: '', filter: 'running' });
    act(() => useWall.setState({ view: 'archived', query: 'shell', filter: 'review' }));
    click('Build the window shell layout');
    await selected('a-shell');
    expect(useWall.getState()).toMatchObject({ query: 'shell', filter: 'all' });
    expect(useScope.getState().scope).toBe('oide');
  });

  it('on the Line the chip picked in Tiles hides nothing, so it stays', async () => {
    await openArchived('line', { filter: 'review' });
    click('Build the window shell layout');
    await selected('a-shell');
    expect(useWall.getState().filter).toBe('review');
  });

  it.each([['line', 'a-shell'], ['active', 'reviewer']] as const)("a reviewer (%s): its builder's row on the Line, its own tile on Tiles", async (lastLive, id) => {
    await openArchived(lastLive);
    const { byId, order } = useAgents.getState();
    act(() => useAgents.setState({ byId: { ...byId, reviewer: { ...byId['a-shell']!, id: 'reviewer', title: 'Review: shell', reviewOf: 'a-shell' } }, order: [...order, 'reviewer'] }));
    click('Review: shell');
    await selected(id);
    expect(useWall.getState().view).toBe(lastLive);
  });
});

describe('Projects sidebar right-click menu', () => {
  const openMenu = async (name: string) => {
    const group = await screen.findByRole('group', { name });
    fireEvent.contextMenu(within(group).getByRole('button', { name: new RegExp(`^${name}`) }));
    return screen.getByRole('menu', { name: `Actions for ${name}` });
  };
  const item = (menu: HTMLElement, name: string | RegExp) => within(menu).getByRole('menuitem', { name });

  it('offers git, folder and remove actions; Fetch and Push run on the main checkout', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    await screen.findByRole('button', { name: 'Pull 2 new commits into oide' }); // sync state loaded
    let menu = await openMenu('oide');
    const labels = within(menu).getAllByRole('menuitem').map((b) => b.textContent);
    expect(labels).toEqual([
      'New agent…',
      'Fetch',
      'Pull2',
      'Commit…1',
      'Push',
      'Open in Source control',
      'Open terminal',
      expect.stringMatching(/^(Reveal in|Open containing)/),
      'Copy path',
      'Remove from oIDE…',
      'Remove & delete folder…',
    ]);
    await act(async () => {
      fireEvent.click(item(menu, 'Fetch'));
    });
    expect(invoke).toHaveBeenCalledWith('git.fetch', { projectId: 'oide' });
    expect(screen.queryByRole('menu')).toBeNull();

    menu = await openMenu('oide');
    await act(async () => {
      fireEvent.click(item(menu, 'Push'));
    });
    // Diverged-or-not decides between git.push and the dialog; oide is only behind, so it pushes.
    expect(invoke).toHaveBeenCalledWith('git.push', { projectId: 'oide' });
  });

  it('opens the Commit dialog with the uncommitted files, and Commit is off when there are none', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    await screen.findByRole('button', { name: 'Pull 2 new commits into oide' });
    expect((item(await openMenu('billing-api'), /^Commit/) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.click(item(await openMenu('oide'), /^Commit/));
    const dialog = await screen.findByRole('dialog', { name: 'Commit to main' });
    expect(within(dialog).getByText('CLAUDE.md')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Commit message'), { target: { value: 'Update notes' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Commit' }));
    });
    expect(invoke).toHaveBeenCalledWith('git.commit', { projectId: 'oide', message: 'Update notes', files: undefined });
  });

  it('lists a project menu command of an extension on for the project under a separator, runs it and toasts its result', async () => {
    const { bridge, real, invoke } = await setupMockApp();
    const manifest = ExtensionManifest.parse({
      name: '@acme/spanner',
      version: '1.0.0',
      oide: {
        engine: '^1.0.0',
        displayName: 'Spanner',
        contributes: { commands: [{ id: 'spanner.setup', title: 'Set up spanner' }], menus: [{ command: 'spanner.setup', context: 'project' }] },
      },
    });
    const spanner = InstalledExtension.parse({ id: 'spanner', name: '@acme/spanner', version: '1.0.0', displayName: 'Spanner', source: 'folder', path: '/x', enabledProjects: ['oide'], manifest });
    vi.mocked(bridge.invoke).mockImplementation(((cmd: string, input: unknown) =>
      cmd === 'extensions.runProjectCommand'
        ? Promise.resolve({ message: 'Spanner is set up', url: 'https://example.dev/s' })
        : cmd === 'extensions.installed'
          ? Promise.resolve([spanner])
          : real(cmd as never, input as never)) as never);
    useExtensions.setState({ installed: [spanner], loaded: true });
    render(<ProjectSidebar />);

    // Off for billing-api: its menu has no extension items.
    expect(within(await openMenu('billing-api')).queryByRole('menuitem', { name: 'Set up spanner' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    const menu = await openMenu('oide');
    const labels = within(menu).getAllByRole('menuitem').map((b) => b.textContent);
    expect(labels.slice(-3)).toEqual(['Set up spanner', 'Remove from oIDE…', 'Remove & delete folder…']);
    expect(within(menu).getAllByRole('separator').length).toBe(4);
    await act(async () => {
      fireEvent.click(item(menu, 'Set up spanner'));
    });
    expect(invoke).toHaveBeenCalledWith('extensions.runProjectCommand', { commandId: 'spanner.setup', projectId: 'oide' });
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.message === 'Spanner is set up' && t.action?.label === 'Open')).toBe(true));

    // A command can answer that its place is Settings › Extensions: no toast then.
    const toasts = useUi.getState().toasts.length;
    vi.mocked(bridge.invoke).mockImplementation(((cmd: string, input: unknown) => (cmd === 'extensions.runProjectCommand' ? Promise.resolve({ openSettings: true }) : real(cmd as never, input as never))) as never);
    const again = await openMenu('oide');
    await act(async () => {
      fireEvent.click(item(again, 'Set up spanner'));
    });
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'ext', extension: '@acme/spanner' } });
    expect(useUi.getState().toasts).toHaveLength(toasts);
    useExtensions.setState({ installed: [] });
  });

  it('shows the extension items for the project\'s state, and changes with a state event without a reload', async () => {
    const { bridge, real } = await setupMockApp();
    const manifest = ExtensionManifest.parse({
      name: '@acme/spanner',
      version: '1.0.0',
      oide: {
        engine: '^1.1.0',
        displayName: 'Spanner',
        contributes: {
          commands: [
            { id: 'spanner.setup', title: 'Set up spanner' },
            { id: 'spanner.sync', title: 'Sync spanner' },
            { id: 'spanner.remove', title: 'Remove spanner' },
          ],
          menus: [
            { command: 'spanner.setup', context: 'project', when: ['none'] },
            { command: 'spanner.sync', context: 'project', when: ['ready'] },
            { command: 'spanner.remove', context: 'project', when: ['ready'], danger: true },
          ],
        },
      },
    });
    const spanner = InstalledExtension.parse({ id: 'spanner', name: '@acme/spanner', version: '1.0.0', displayName: 'Spanner', source: 'folder', path: '/x', enabledGlobally: true, manifest });
    // billing-api was set up in an earlier run: main has its state before any host code starts.
    vi.mocked(bridge.invoke).mockImplementation(((cmd: string, input: unknown) =>
      cmd === 'extensions.installed'
        ? Promise.resolve([spanner])
        : cmd === 'extensions.projectStates'
          ? Promise.resolve([{ extension: '@acme/spanner', projectId: 'billing-api', state: 'ready' }])
          : real(cmd as never, input as never)) as never);
    const disconnect = connectExtensions();
    try {
      render(<ProjectSidebar />);
      await waitFor(() => expect(useExtensions.getState().projectStates['billing-api']).toEqual({ '@acme/spanner': 'ready' }));
      const items = async (project: string) => {
        const labels = within(await openMenu(project)).getAllByRole('menuitem').map((b) => b.textContent ?? '');
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
        return labels.filter((l) => l.includes('spanner'));
      };
      expect(await items('oide')).toEqual(['Set up spanner']);
      expect(await items('billing-api')).toEqual(['Sync spanner', 'Remove spanner']);

      act(() => bridge.emit('extensions.projectStateChanged', { extension: '@acme/spanner', projectId: 'oide', state: 'ready' }));
      expect(await items('oide')).toEqual(['Sync spanner', 'Remove spanner']);
      const menu = await openMenu('oide');
      const look = (name: string) => item(menu, name).className;
      expect(look('Remove spanner')).toBe(look('Remove & delete folder…'));
      expect(look('Sync spanner')).toBe(look('Copy path'));
    } finally {
      disconnect();
      useExtensions.setState({ installed: [], projectStates: {} });
    }
  });

  it('New agent opens Spawn on the project', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    fireEvent.click(item(await openMenu('billing-api'), 'New agent…'));
    expect(useRouter.getState().route).toEqual({ screen: 'spawn', params: { projectId: 'billing-api' } });
  });

  it('opens from the keyboard (Shift+F10)', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    const group = await screen.findByRole('group', { name: 'oide' });
    fireEvent.keyDown(within(group).getByRole('button', { name: /^oide/ }), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu', { name: 'Actions for oide' })).toBeTruthy();
  });

  it('Remove from oIDE asks first when the project has agents, then removes it only from oIDE', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    fireEvent.click(item(await openMenu('oide'), 'Remove from oIDE…'));
    const dialog = await screen.findByRole('dialog', { name: 'Remove oide from oIDE?' });
    expect(within(dialog).getByText(/worktree folders and branches stay on disk/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    });
    expect(invoke).toHaveBeenCalledWith('projects.remove', { projectId: 'oide' });
    expect(invoke).not.toHaveBeenCalledWith('projects.delete', expect.anything());
    await waitFor(() => expect(screen.queryByRole('group', { name: 'oide' })).toBeNull());
    expect(useProjects.getState().list.some((p) => p.id === 'oide')).toBe(false);
  });

  it('Remove & delete needs the project name typed before it deletes', async () => {
    const { invoke } = await setupMockApp();
    render(<ProjectSidebar />);
    await screen.findByRole('button', { name: 'Pull 2 new commits into oide' });
    fireEvent.click(item(await openMenu('oide'), 'Remove & delete folder…'));
    const dialog = await screen.findByRole('dialog', { name: 'Delete oide?' });
    expect(within(dialog).getByText('1 uncommitted file.')).toBeTruthy();
    const confirm = within(dialog).getByRole('button', { name: 'Delete folder' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    const field = within(dialog).getByLabelText('Type oide to confirm');
    fireEvent.change(field, { target: { value: 'oid' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'oide' } });
    expect(confirm.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(invoke).toHaveBeenCalledWith('projects.delete', { projectId: 'oide', confirmName: 'oide' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('group', { name: 'oide' })).toBeNull();
  });
});

describe('Projects sidebar on a phone', () => {
  const matches = (...queries: string[]) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: queries.includes(q), addEventListener: () => undefined, removeEventListener: () => undefined }));
  const initial = { view: 'line', lastLive: 'line', filter: 'all', query: '', focusedId: null } as const;
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useWall.setState(initial);
    useScope.setState({ scope: 'all' });
    useAgents.setState({ byId: {}, order: [] });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  });

  /** The Agents screen on a phone, with the sheet open. */
  async function openSheet(scope = 'all') {
    const app = await setupMockApp();
    matches(PHONE_QUERY, TOUCH_QUERY);
    useWall.setState({ ...initial, view: 'active' });
    useScope.setState({ scope });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    render(<WallScreen />);
    await act(async () => {});
    expect(sheet()).toBeNull();
    fireEvent.click(projectsButton());
    expect(sheet()).toBeTruthy();
    return app;
  }
  const projectsButton = () => screen.getByRole('button', { name: /^Projects: / });
  const sheet = () => screen.queryByRole('dialog', { name: 'Projects' });
  const inSheet = () => within(sheet()!);

  it('is a sheet the Projects button opens; a project chosen there closes it, and choosing it again keeps it', async () => {
    await openSheet();
    expect(projectsButton().textContent).toBe('All projects');
    for (let i = 0; i < 2; i++) {
      fireEvent.click(within(inSheet().getByRole('group', { name: 'oide' })).getByRole('button', { name: /^oide/ }));
      expect(sheet()).toBeNull();
      expect(useScope.getState().scope).toBe('oide');
      expect(projectsButton().textContent).toBe('oide');
      fireEvent.click(projectsButton());
    }
    fireEvent.click(inSheet().getByRole('button', { name: /^All projects/ }));
    expect(sheet()).toBeNull();
    expect(useScope.getState().scope).toBe('all');
  });

  it('an agent chosen there closes it and has the focus, also one that a chip or the scope hides', async () => {
    await openSheet('billing-api');
    act(() => useWall.setState({ filter: 'review' }));
    fireEvent.click(inSheet().getByRole('button', { name: 'Build the window shell layout' }));
    expect(sheet()).toBeNull();
    await waitFor(() => expect(document.activeElement?.id).toBe(tileDomId('a-shell')));
  });

  it('··· on a project opens the right-click menu; its dialogs stay when the sheet closes, and Spawn closes the sheet', async () => {
    await openSheet();
    const row = inSheet().getByRole('group', { name: 'oide' });
    const labels = () => within(screen.getByRole('menu', { name: 'Actions for oide' })).getAllByRole('menuitem').map((b) => b.textContent);
    fireEvent.contextMenu(within(row).getByRole('button', { name: /^oide/ }));
    const rightClick = labels();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    const more = within(row).getByRole('button', { name: 'Actions for oide' });
    fireEvent.click(more);
    expect(labels()).toEqual(rightClick);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove & delete folder…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete oide?' });
    expect(sheet()!.contains(confirm)).toBe(false);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(more);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New agent…' }));
    expect(useRouter.getState().route.screen).toBe('spawn');
    expect(sheet()).toBeNull();
  });

  it('with a mouse in a wide window there is no Projects button, no ··· and no sheet', async () => {
    await setupMockApp();
    render(<WallScreen />);
    await act(async () => {});
    expect(screen.getByRole('complementary', { name: 'Projects' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Projects: / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for oide' })).toBeNull();
  });
});

describe('Projects sidebar extension status', () => {
  const show = (...list: Array<Pick<ExtensionStatus, 'state' | 'text'> & { extension?: string }>) =>
    act(() =>
      useExtensionStatuses.setState({
        byKey: Object.fromEntries(list.map((s) => [statusKey(s.extension ?? 'spanner', 'oide'), { extension: 'spanner', projectId: 'oide', actions: [], ...s }])),
      }),
    );
  afterEach(() => useExtensionStatuses.setState({ byKey: {} }));

  it('shows an icon named after the text for error, attention and working, on that project only, and nothing for ok', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    const oide = await screen.findByRole('group', { name: 'oide' });
    const icon = () => within(oide).queryByRole('button', { name: /^spanner: / });
    expect(icon()).toBeNull();

    show({ state: 'error', text: 'Indexing failed' });
    expect(icon()?.getAttribute('aria-label')).toBe('spanner: Indexing failed');
    expect(icon()?.title).toBe('spanner: Indexing failed');
    expect(icon()?.querySelector('svg')?.getAttribute('class')).toContain('text-bad');
    expect(within(screen.getByRole('group', { name: 'billing-api' })).queryByRole('button', { name: /^spanner: / })).toBeNull();
    fireEvent.click(icon()!);
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'ext' } });

    show({ state: 'attention', text: 'Sign in' });
    expect(icon()?.querySelector('svg')?.getAttribute('class')).toContain('text-warn');
    show({ state: 'working', text: 'Indexing' });
    expect(icon()?.title).toBe('spanner: Indexing');
    show({ state: 'ok', text: 'Indexed' });
    expect(icon()).toBeNull();
  });

  it('one icon for several extensions: the look of the most urgent, the text of each', async () => {
    await setupMockApp();
    render(<ProjectSidebar />);
    const oide = await screen.findByRole('group', { name: 'oide' });
    show({ state: 'working', text: 'Indexing' }, { extension: 'deploys', state: 'error', text: 'Failed' });
    const icon = within(oide).getByRole('button', { name: /Indexing/ });
    expect(icon.title).toBe('deploys: Failed\nspanner: Indexing');
    expect(icon.querySelector('svg')?.getAttribute('class')).toContain('text-bad');
  });
});
