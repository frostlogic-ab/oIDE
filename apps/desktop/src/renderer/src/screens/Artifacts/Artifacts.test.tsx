// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { AgentSummary, ArtifactMeta, ArtifactUse, Project, applyBoardOps, defaultBoard, serializeBoard, type ArtifactVersion, type DesignCardLink, type DesignPlanned, type OideBridge } from '@oide/protocol';
import tokensCss from '@oide/ui/tokens.css?raw';
import { ACCENT_OPTIONS, Icon, PHONE_QUERY, TOUCH_QUERY, type IconName } from '@oide/ui';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useUi } from '../../stores/ui';
import { draftIdsKey, useArtifactDrafts } from './draftStore';
import { useArtifactFeedback } from './feedbackStore';
import { ARTIFACTS_VIEW_KEY, readArtifactsView, useArtifactsView } from './viewStore';
import { openNewBoard, useNewArtifact } from './newArtifactStore';
import ArtifactsScreen from './index';
import { connectArtifactOpenRequests } from './openArtifactAgent';
import { DesignCardsStrip } from './DesignCards';
import { PLAN_BUILD_SAVE_FIRST, planMissingGoal, usePlanBuild } from './PlanBuild';

// Whiteboards: the Excalidraw editor and its PNG export are stubs (Excalidraw does not run in jsdom).
vi.mock('./WhiteboardEditor', () => ({
  default: (p: { content: string; onChange: (json: string, initial: boolean) => void }) => (
    <div data-testid="whiteboard">
      <button type="button" onClick={() => p.onChange(p.content, true)}>
        stub: loaded
      </button>
      <button type="button" onClick={() => p.onChange('{"elements":[{"id":"new"}]}', false)}>
        stub: draw
      </button>
    </div>
  ),
}));
const whiteboardPng = vi.hoisted(() => vi.fn(async (_json: string) => ({ kind: 'image' as const, mediaType: 'image/png' as const, dataBase64: 'iVBORw0KGgo=', name: 'whiteboard.png' })));
vi.mock('./whiteboardPng', () => ({ whiteboardPng }));

const now = Date.now();
const meta = (id: string, title: string, kind: ArtifactMeta['kind'], projectId: string | undefined, extra: Partial<ArtifactMeta> = {}) =>
  ArtifactMeta.parse({ id, slug: id, title, kind, projectId, location: 'repo', version: 1, entry: 'x', createdAt: now, updatedAt: now, ...extra });

// Last edited first (the grid's default Sort): the design, then the doc, then the whiteboard.
const list = [
  meta('a-design', 'Main window v2', 'design', 'oide', { importedFrom: 'https://claude.ai/public/artifacts/abc', version: 2 }),
  meta('a-doc', 'Webhook retry design', 'doc', 'billing-api', { updatedAt: now - 1000, createdAt: now - 3000 }),
  meta('a-board', 'Session lifecycle', 'whiteboard', 'oide', { updatedAt: now - 2000, createdAt: now - 1000 }),
];

/** What `artifacts.designCards` answers (the design's "On cards"); empty unless a test sets it. */
let designCards: DesignCardLink[] = [];
/** Counts past the cards listed (main lists at most 50), or null for the list's own. */
let designCounts: { total: number; done: number } | null = null;
/** `artifacts.designCards` fails (not a missing command: a real error). */
let designCardsFail = false;
const linkCard = (cardId: string, cardTitle: string, column: string, done: boolean, boardId = 'b-new', boardTitle = 'Sprint board'): DesignCardLink => ({ boardId, boardTitle, cardId, cardTitle, column, done });
/** A kanban board's content (the default board when unset). */
let boardContent: string | null = null;
/** Boards whose read waits for a test to answer it, with the content the read then returns. */
const heldBoards = new Map<string, Promise<string>>();
/** Plan the build's Changes since: the design's current version and kept versions, and its last plan (per test). */
let designHistory: { version: number; versions: ArtifactVersion[] } | null = null;
let designPlanned: DesignPlanned | null = null;

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'artifacts.designCards':
      if (designCardsFail) throw new Error('[internal] a board did not read');
      return { cards: designCards, total: designCounts?.total ?? designCards.length, done: designCounts?.done ?? designCards.filter((c) => c.done).length };
    case 'artifacts.list':
      return list;
    case 'artifacts.uses':
      return { 'a-design': [ArtifactUse.parse({ artifactId: 'a-design', agentId: 'ag1', op: 'read', ts: now }), ArtifactUse.parse({ artifactId: 'a-design', agentId: 'ag2', op: 'read', ts: now })] };
    case 'artifacts.get': {
      const m = list.find((a) => a.id === (input as { id: string }).id)!;
      if (m.id === 'a-design' && designHistory) return { meta: { ...m, version: designHistory.version }, content: '<p>hi</p>', uses: [], versions: designHistory.versions };
      const held = heldBoards.get(m.id);
      if (held) return { meta: m, content: await held, uses: [], versions: [{ version: 1, ts: now, author: 'user' }] };
      const content = m.kind === 'doc' ? '# Retry\n\n<script>alert(1)</script>Backoff' : m.kind === 'whiteboard' ? '{"elements":[]}' : m.kind === 'board' ? (boardContent ?? serializeBoard(defaultBoard())) : '<p>hi</p>';
      return { meta: m, content, uses: [], versions: [{ version: 1, ts: now, author: 'user' }] };
    }
    case 'scope.set':
      return (input as { scope: string }).scope;
    case 'artifacts.create': {
      // New board (Plan the build…): the board is in the library from then on.
      const i = input as { title: string; kind: ArtifactMeta['kind']; projectId?: string };
      const m = meta('b-created', i.title, i.kind, i.projectId, { entry: 'board.json' });
      list.push(m);
      return m;
    }
    case 'artifacts.designPlanned':
      return designPlanned;
    case 'artifacts.designChanges': {
      const { from, to } = input as { from: number; to: number };
      return { from, to, versions: to - from, files: from === 3 ? 4 : 2, added: 10, removed: 2, text: '', cut: false };
    }
    case 'artifacts.planBoard':
      return agent('planner', 'running', { title: 'Plan: Build the design', artifactId: (input as { id: string }).id, boardPlan: true, workIn: 'artifact-folder' });
    case 'shell.openExternal':
      return { ok: true };
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});

let listeners: Map<string, Set<(p: unknown) => void>>;
const bridge: OideBridge = {
  invoke: invoke as unknown as OideBridge['invoke'],
  on: ((event: string, fn: (p: unknown) => void) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event)!.add(fn);
    return () => listeners.get(event)?.delete(fn);
  }) as OideBridge['on'],
  platform: 'win32',
};
const emit = (event: string, payload: unknown) =>
  act(() => {
    for (const fn of listeners.get(event) ?? []) fn(payload);
  });

const agent = (id: string, status: AgentSummary['status'], extra: Partial<AgentSummary> = {}) =>
  AgentSummary.parse({ id, projectId: 'oide', title: 'Retrieve Pricing calculator from claude.ai', status, mode: 'default', model: 'sonnet', createdAt: now, updatedAt: now, ...extra });

beforeEach(() => {
  listeners = new Map();
  installFallbackBridge(bridge);
  invoke.mockClear();
  useProjects.setState({
    list: ['oide', 'billing-api'].map((id) => Project.parse({ id, name: id, path: `/code/${id}`, trusted: true, createdAt: now })),
    loaded: true,
  });
  useScope.setState({ scope: 'all' });
  useRouter.setState({ route: { screen: 'artifacts', params: {} }, back: [], forward: [] });
  useAgents.setState({ byId: {}, order: [], loaded: true });
  useUi.setState({ toasts: [] });
  useArtifactDrafts.getState().reset();
  useArtifactsView.getState().reset();
  // The header's actions slot (the search field renders there).
  const slot = document.createElement('div');
  document.body.appendChild(slot);
  useUi.getState().setHeaderSlot('actions', slot);
});

afterEach(() => {
  cleanup();
  useUi.getState().setHeaderSlot('actions', null);
  document.body.innerHTML = '';
  delete (window as { oide?: unknown }).oide;
});

const grid = () => screen.getByRole('tabpanel', { name: 'Artifacts' });
const cardTitles = () => within(grid()).getAllByRole('button').map((b) => b.querySelector('span')?.textContent);
const cardOf = async (title: RegExp) => (await screen.findAllByRole('button', { name: title })).find((b) => grid().contains(b))!;
const dropOn = (target: Element, files: File[]) => fireEvent.drop(target, { dataTransfer: { types: ['Files'], files } });
// Start planning stays off while the dialog reads the design's versions (and its cards): wait for it, or a
// slower runner clicks a disabled button and nothing is sent.
const startPlanning = async (dialog: HTMLElement) => {
  const start = within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement;
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.click(start);
};

describe('Artifacts screen', () => {
  it('filters the grid by kind, project scope and search', async () => {
    render(<ArtifactsScreen />);
    await waitFor(() => expect(cardTitles()).toEqual(['Main window v2', 'Webhook retry design', 'Session lifecycle']));
    expect(screen.getByText('Read by 2 agents')).toBeTruthy();

    // Each kind tab counts its matches here.
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['All 3', 'Designs 1', 'Docs 1', 'Research 0', 'Whiteboards 1', 'Boards 0']);
    fireEvent.click(screen.getByRole('tab', { name: 'Docs 1' }));
    expect(cardTitles()).toEqual(['Webhook retry design']);

    fireEvent.click(screen.getByRole('tab', { name: /^All/ }));
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'oide' } });
    await waitFor(() => expect(cardTitles()).toEqual(['Main window v2', 'Session lifecycle']));
    expect(invoke).toHaveBeenCalledWith('scope.set', { scope: 'oide' });

    // The shared scope set elsewhere (Wall, Files) filters here too.
    act(() => useScope.setState({ scope: 'billing-api' }));
    expect(cardTitles()).toEqual(['Webhook retry design']);

    act(() => useScope.setState({ scope: 'all' }));
    fireEvent.change(screen.getByLabelText('Search artifacts'), { target: { value: 'lifecycle' } });
    expect(cardTitles()).toEqual(['Session lifecycle']);
  });

  it('Open artifact (route with open) opens the Viewer and keeps it in the route; closing goes to the grid', async () => {
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-doc', open: true } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    const viewer = await screen.findByRole('region', { name: /Webhook retry design \(open\)/ });
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', open: true } });
    fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull());
    expect(screen.getByRole('heading', { name: 'Webhook retry design', level: 2 })).toBeTruthy();
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc' } });
  });

  it('New board… opens New artifact on Board for the current project, over an open Viewer too; + New artifact stays on Doc', async () => {
    const kindOf = (d: HTMLElement) => within(d).getAllByRole('radio').find((r) => r.getAttribute('aria-checked') === 'true')?.textContent;
    useScope.setState({ scope: 'oide' });
    render(<ArtifactsScreen />);
    await waitFor(() => expect(cardTitles()).toEqual(['Main window v2', 'Session lifecycle']));
    act(() => openNewBoard('command_bar'));
    let dialog = await screen.findByRole('dialog', { name: 'New artifact' });
    expect(kindOf(dialog)).toBe('Board');
    expect((within(dialog).getByLabelText('Project') as HTMLSelectElement).value).toBe('oide');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New artifact' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: '+ New artifact' }));
    dialog = await screen.findByRole('dialog', { name: 'New artifact' });
    expect(kindOf(dialog)).toBe('Doc');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    act(() => useRouter.getState().navigate('artifacts', { artifactId: 'a-doc', open: true }));
    await screen.findByRole('region', { name: /\(open\)/ });
    act(() => openNewBoard('command_bar'));
    expect(kindOf(await screen.findByRole('dialog', { name: 'New artifact' }))).toBe('Board');
    act(() => useNewArtifact.getState().close());
  });

  it('New board… from a project\'s setup list has a title, which the next New artifact does not', async () => {
    const titleIn = (d: HTMLElement) => (within(d).getByLabelText('Title') as HTMLInputElement).value;
    render(<ArtifactsScreen />);
    act(() => openNewBoard('project_setup', 'oide'));
    let dialog = await screen.findByRole('dialog', { name: 'New artifact' });
    expect(titleIn(dialog)).toBe('oide board');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New artifact' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '+ New artifact' }));
    dialog = await screen.findByRole('dialog', { name: 'New artifact' });
    expect(titleIn(dialog)).toBe('');
  });

  it('a board made with New board… opens once the list has it', async () => {
    const board = ArtifactMeta.parse({ id: 'b-new', slug: 'backlog', title: 'Backlog', kind: 'board', projectId: 'oide', location: 'app-data', version: 1, entry: 'board.json', createdAt: 1, updatedAt: 1 });
    const real = invoke.getMockImplementation()!;
    let made = false;
    invoke.mockImplementation(async (command: string, input: unknown) => {
      if (command === 'artifacts.create') {
        made = true;
        return board;
      }
      if (command === 'artifacts.get' && (input as { id: string }).id === board.id) return { meta: board, content: serializeBoard(defaultBoard()), uses: [], versions: [] };
      const out = await real(command, input);
      return command === 'artifacts.list' && made ? [...(out as ArtifactMeta[]), board] : out;
    });
    onTestFinished(() => {
      invoke.mockImplementation(real);
    });
    render(<ArtifactsScreen />);
    await waitFor(() => expect(cardTitles()).toHaveLength(3));
    act(() => openNewBoard('command_bar', 'oide'));
    const dialog = await screen.findByRole('dialog', { name: 'New artifact' });
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Backlog' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b-new', open: true } }));
    expect(invoke).toHaveBeenCalledWith('artifacts.create', expect.objectContaining({ kind: 'board', projectId: 'oide' }));
  });

  it('a route with only an artifact selects its card without opening it', async () => {
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-doc' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    expect(await screen.findByRole('heading', { name: 'Webhook retry design', level: 2 })).toBeTruthy();
    expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull();
  });

  it('keeps the newest artifacts.get reply when an older one comes back last', async () => {
    // An artifact written twice in a row (created, then a file added): the load started before the
    // second write can resolve after the load the second write's artifacts.changed started. The open
    // Viewer would then stay on the first version (its Assets read for it: no blocks of the new page).
    const replies: Array<(v: unknown) => void> = [];
    const real = invoke.getMockImplementation()!;
    invoke.mockImplementation((command: string, input: unknown) =>
      command === 'artifacts.get' && (input as { id: string }).id === 'a-doc' ? new Promise((resolve) => replies.push(resolve)) : real(command, input),
    );
    onTestFinished(() => {
      invoke.mockImplementation(real);
    });
    const at = (version: number, title: string) => ({ meta: { ...list[1]!, version, title }, content: '# Retry', uses: [], versions: [{ version, ts: now, author: 'user' }] });
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-doc' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    await waitFor(() => expect(replies).toHaveLength(1));
    emit('artifacts.changed', { id: 'a-doc', change: 'saved', version: 2 });
    await waitFor(() => expect(replies).toHaveLength(2));
    await act(async () => replies[1]!(at(2, 'Webhook retry design v2')));
    expect(await screen.findByRole('heading', { name: 'Webhook retry design v2', level: 2 })).toBeTruthy();
    // The stale v1 reply lands last: ignored.
    await act(async () => replies[0]!(at(1, 'Webhook retry design v1')));
    expect(screen.getByRole('heading', { name: 'Webhook retry design v2', level: 2 })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Webhook retry design v1', level: 2 })).toBeNull();
  });

  it('has one way to create an artifact in the toolbar', async () => {
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    expect(screen.queryByRole('button', { name: 'Import from claude.ai' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '+ New artifact' }));
    expect(await screen.findByRole('dialog', { name: 'New artifact' })).toBeTruthy();
  });

  it('Give to an agent opens Spawn with the artifact as a context chip', async () => {
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    fireEvent.click(screen.getByRole('link', { name: 'Give to an agent' }));
    expect(useRouter.getState().route).toEqual({
      screen: 'spawn',
      params: { projectId: 'oide', context: [{ kind: 'artifact', id: 'a-design', title: 'Main window v2' }] },
    });
  });

  it('shows Open in claude.ai only for claude.ai imports and sanitises rendered docs', async () => {
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Open in claude.ai' }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: 'https://claude.ai/public/artifacts/abc' });

    fireEvent.click(screen.getByRole('button', { name: /Webhook retry design/ }));
    await screen.findByRole('heading', { name: 'Webhook retry design', level: 2 });
    expect(screen.queryByRole('button', { name: 'Open in claude.ai' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Update from claude.ai' })).toBeNull();
    await waitFor(() => expect(document.querySelector('.oide-md h1')?.textContent).toBe('Retry'));
    expect(document.querySelector('.oide-md script')).toBeNull();
  });

  it('shows Open in Figma and Update for a design imported from a Figma frame (ADR 0047)', async () => {
    list.push(meta('a-figma', 'Pricing hero', 'design', 'oide', { importedFrom: 'https://www.figma.com/design/AbCdEf0123456789xyz/Site?node-id=12-345', version: 1 }));
    onTestFinished(() => void list.pop());
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Pricing hero/ }));
    await screen.findByRole('heading', { name: 'Pricing hero', level: 2 });
    expect(screen.queryByRole('button', { name: 'Open in claude.ai' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Update from Figma' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Figma' }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: 'https://www.figma.com/design/AbCdEf0123456789xyz/Site?node-id=12-345' });
  });
});

describe('Back and Forward step through an open artifact', () => {
  /** The app's screen switch, reduced to Artifacts and a stand-in for any other screen. */
  function Routed() {
    const id = useRouter((s) => s.route.screen);
    return id === 'artifacts' ? <ArtifactsScreen /> : <div data-testid={`screen-${id}`} />;
  }
  const router = () => useRouter.getState();
  const back = () => act(() => router().goBack());
  const forward = () => act(() => router().goForward());
  const viewerOf = (title: string) => screen.findByRole('region', { name: new RegExp(`${title} \\(open\\)`) });
  const noViewer = () => waitFor(() => expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull());
  const selected = async (title: RegExp) => expect((await cardOf(title)).getAttribute('aria-pressed')).toBe('true');

  it('grid → open A → Back shows the grid with A selected, Forward reopens A; clicking cards adds no history', async () => {
    render(<Routed />);
    // Selecting cards replaces the route: no history entries.
    fireEvent.click(await cardOf(/Session lifecycle/));
    fireEvent.click(await cardOf(/Webhook retry design/));
    expect(router().back).toEqual([]);
    await screen.findByRole('heading', { name: 'Webhook retry design', level: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await viewerOf('Webhook retry design');
    expect(router().back).toEqual([{ screen: 'artifacts', params: { artifactId: 'a-doc' } }]);

    back();
    await noViewer();
    await selected(/Webhook retry design/);
    expect(screen.getByRole('heading', { name: 'Webhook retry design', level: 2 })).toBeTruthy();

    forward();
    await viewerOf('Webhook retry design');
  });

  it('a double-click on a card opens it as a step too', async () => {
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-design' } }, back: [], forward: [] });
    render(<Routed />);
    const card = await cardOf(/Session lifecycle/);
    fireEvent.click(card);
    fireEvent.doubleClick(card);
    await viewerOf('Session lifecycle');
    back();
    await noViewer();
    await selected(/Session lifecycle/);
    expect(router().back).toEqual([]);
  });

  it('Wall → Open artifact → Back shows the grid, a second Back the Wall', async () => {
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    render(<Routed />);
    // A Wall tile's Open artifact (ReviewActions, openArtifactAgent).
    act(() => router().navigate('artifacts', { artifactId: 'a-doc', open: true }));
    await viewerOf('Webhook retry design');
    back();
    await noViewer();
    await selected(/Webhook retry design/);
    back();
    expect(await screen.findByTestId('screen-wall')).toBeTruthy();
    // And Forward the other way: the grid, then the open artifact.
    forward();
    await selected(/Webhook retry design/);
    forward();
    await viewerOf('Webhook retry design');
  });

  it("open A → an agent from its Agent panel (Focus) → Back shows A's Viewer open, not the grid", async () => {
    useRouter.setState({ route: { screen: 'artifacts', params: {} }, back: [], forward: [] });
    render(<Routed />);
    const card = await cardOf(/Webhook retry design/);
    fireEvent.click(card);
    fireEvent.doubleClick(card);
    await viewerOf('Webhook retry design');
    act(() => router().navigate('focus', { agentId: 'ag-1' }));
    expect(await screen.findByTestId('screen-focus')).toBeTruthy();

    back();
    await viewerOf('Webhook retry design');
    // Back again: the grid; Forward twice: the Viewer, then Focus.
    back();
    await noViewer();
    await selected(/Webhook retry design/);
    forward();
    await viewerOf('Webhook retry design');
    forward();
    expect(await screen.findByTestId('screen-focus')).toBeTruthy();
  });

  it('a board opened on a card ("On cards") → another screen → Back reopens the board on that card', async () => {
    const board = applyBoardOps(defaultBoard(), [{ op: 'add_card', title: 'Fix login', column: 'Approved' }], { author: 'user' }).board;
    boardContent = serializeBoard(board);
    list.push(meta('k-board', 'Product backlog', 'board', 'oide', { entry: 'board.json' }));
    onTestFinished(() => {
      list.pop();
      boardContent = null;
    });
    const cardId = board.cards[0]!.id;
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-design', open: true } }, back: [], forward: [] });
    render(<Routed />);
    // The design's On cards link (DesignCards.tsx).
    act(() => router().navigate('artifacts', { artifactId: 'k-board', open: true, cardId }));
    expect(await screen.findByRole('button', { name: 'Delete Fix login' })).toBeTruthy();
    act(() => router().navigate('settings', {}));
    await screen.findByTestId('screen-settings');

    back();
    expect(await screen.findByRole('button', { name: 'Delete Fix login' })).toBeTruthy();
    expect(router().route).toEqual({ screen: 'artifacts', params: { artifactId: 'k-board', open: true, cardId } });
    // Back from the board: its grid, then the design it was opened from.
    back();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Fix login' })).toBeNull());
    await selected(/Product backlog/);
    back();
    await viewerOf('Main window v2');
  });

  it('a deleted artifact in history: Back lands on the grid without an error', async () => {
    list.push(meta('a-gone', 'Old notes', 'doc', 'oide'));
    render(<Routed />);
    act(() => router().navigate('artifacts', { artifactId: 'a-gone', open: true }));
    await viewerOf('Old notes');
    act(() => router().navigate('wall'));
    await screen.findByTestId('screen-wall');
    list.pop();
    invoke.mockClear();

    back();
    await screen.findByRole('tabpanel', { name: 'Artifacts' });
    await waitFor(() => expect(router().route).toEqual({ screen: 'artifacts', params: {} }));
    expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull();
    expect(useUi.getState().toasts.filter((t) => t.level === 'error')).toEqual([]);
    expect(invoke).not.toHaveBeenCalledWith('artifacts.get', { id: 'a-gone' });
  });
});

describe('Plan the build… (screen-artifacts.md › Plan the build)', () => {
  const boards = [
    meta('b-old', 'Old backlog', 'board', 'oide', { updatedAt: now - 60_000, entry: 'board.json' }),
    meta('b-new', 'Sprint board', 'board', 'oide', { entry: 'board.json' }),
    // Another project's board is never offered.
    meta('b-other', 'Billing backlog', 'board', 'billing-api', { entry: 'board.json' }),
  ];
  const goal = 'Build the design Main window v2 in this project: split it into cards a builder can finish, each linking the design.';
  afterEach(() => {
    list.splice(3);
    designHistory = null;
    designPlanned = null;
    boardContent = null;
    heldBoards.clear();
    designCards = [];
    designCounts = null;
    designCardsFail = false;
    useArtifactDrafts.getState().reset();
  });
  const hour = 3_600_000;
  /** v1..v9, v<n> saved (10 - n) hours ago; v3 and v7 with a note. */
  const nine = () => ({
    version: 9,
    versions: Array.from({ length: 9 }, (_, i) => ({ version: i + 1, ts: now - (9 - i) * hour, author: 'user', ...(i + 1 === 3 ? { note: 'Header and sidebar' } : i + 1 === 7 ? { note: 'Dark footer' } : {}) })).reverse(),
  });
  const update = (from: number) => `Update the build of the design Main window v2 to its v9: plan every change since v${from} into cards, each linking the design.`;
  async function openPlan() {
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const plan = await screen.findByRole('button', { name: 'Plan the build…' });
    await waitFor(() => expect((plan as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(plan);
    const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
    const since = (await within(dialog).findByLabelText('Changes since')) as HTMLSelectElement;
    const goalOf = () => (within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value;
    return { dialog, since, goalOf };
  }

  it('Changes since starts at the version the design was last planned from, with the counts; another version updates both and Start sends it', async () => {
    list.push(boards[1]!);
    designHistory = nine();
    designPlanned = { version: 3, boardId: 'b-new', at: now - 7 * hour };
    const { dialog, since, goalOf } = await openPlan();
    await waitFor(() => expect(since.value).toBe('3'));
    // Nothing, then every earlier version newest first; the default says why.
    const labels = [...since.options].map((o) => o.textContent);
    expect(labels).toHaveLength(9);
    expect(labels[0]).toBe('Nothing: plan the whole design');
    expect(labels[1]).toMatch(/^v8 · /);
    expect(labels[2]).toMatch(/^v7 · Dark footer · /);
    expect(labels[7]).toMatch(/^v2 · /);
    expect(since.selectedOptions[0]!.textContent).toMatch(/^v3 · Header and sidebar · .+ \(last planned .+\)$/);
    expect(await within(dialog).findByText('6 versions, 4 files changed')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('artifacts.designChanges', { id: 'a-design', from: 3, to: 9 });
    expect(goalOf()).toBe(update(3));

    fireEvent.change(since, { target: { value: '7' } });
    expect(await within(dialog).findByText('2 versions, 2 files changed')).toBeTruthy();
    expect(goalOf()).toBe(update(7));
    fireEvent.change(since, { target: { value: 'nothing' } });
    expect(within(dialog).getByText('The planner gets the whole design (v9).')).toBeTruthy();
    expect(goalOf()).toBe(goal);
    fireEvent.change(since, { target: { value: '5' } });
    await within(dialog).findByText('4 versions, 2 files changed');
    expect(goalOf()).toBe(update(5));

    await startPlanning(dialog);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', {
        id: 'b-new',
        goal: update(5),
        context: [{ kind: 'artifact', id: 'a-design', title: 'Main window v2' }],
        source: 'design',
        designSince: [{ id: 'a-design', version: 5 }],
        designSinceChoice: 'picked_version',
      }),
    );
  });

  it("leaves a goal the person edited alone, and sends no designSince for Nothing", async () => {
    list.push(boards[1]!);
    designHistory = nine();
    designPlanned = { version: 3, boardId: 'b-new', at: now - 7 * hour };
    const { dialog, since, goalOf } = await openPlan();
    await waitFor(() => expect(goalOf()).toBe(update(3)));
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Only the footer.' } });
    fireEvent.change(since, { target: { value: 'nothing' } });
    expect(goalOf()).toBe('Only the footer.');
    await startPlanning(dialog);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', {
        id: 'b-new',
        goal: 'Only the footer.',
        context: [{ kind: 'artifact', id: 'a-design', title: 'Main window v2' }],
        source: 'design',
        designSinceChoice: 'picked_whole',
      }),
    );
  });

  it("without a recorded plan, starts at the design's version when the board's newest card linking it was made", async () => {
    list.push(boards[1]!);
    designHistory = nine();
    const added = applyBoardOps(
      defaultBoard(),
      [
        { op: 'add_card', title: 'Header', designs: ['a-design'] },
        { op: 'add_card', title: 'Footer', designs: ['a-design'] },
        { op: 'add_card', title: 'Unrelated' },
      ],
      { author: 'user' },
    ).board;
    // Header made 8.5 hours ago (v1 current), Footer 5.5 hours ago (v4 current), Unrelated just now.
    const at = [now - 8.5 * hour, now - 5.5 * hour, now];
    boardContent = serializeBoard({ ...added, cards: added.cards.map((c, i) => ({ ...c, createdAt: at[i]! })) });
    const { dialog, since, goalOf } = await openPlan();
    await waitFor(() => expect(since.value).toBe('4'));
    expect(since.selectedOptions[0]!.textContent).toMatch(/^v4 · .+ \(when the cards were planned\)$/);
    expect(await within(dialog).findByText('5 versions, 2 files changed')).toBeTruthy();
    expect(goalOf()).toBe(update(4));
    await startPlanning(dialog);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', expect.objectContaining({ designSince: [{ id: 'a-design', version: 4 }], designSinceChoice: 'cards' })),
    );
  });

  it('with Changes since and Already on cards both: the goal plans the changes, and Start sends designSince and covered', async () => {
    list.push(boards[1]!);
    designHistory = nine();
    designPlanned = { version: 3, boardId: 'b-new', at: now - 7 * hour };
    designCards = [linkCard('c1', 'Build the header', 'Shipped', true)];
    const { dialog, since, goalOf } = await openPlan();
    await waitFor(() => expect(since.value).toBe('3'));
    expect(within(dialog).getByRole('group', { name: /Already on one card/ })).toBeTruthy();
    expect(goalOf()).toBe(update(3));
    // Nothing (the whole design) with the cards already there: only what they don't cover.
    fireEvent.change(since, { target: { value: 'nothing' } });
    expect(goalOf()).toBe(planMissingGoal('Main window v2', 1));
    fireEvent.change(since, { target: { value: '3' } });
    await startPlanning(dialog);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', expect.objectContaining({ goal: update(3), designSince: [{ id: 'a-design', version: 3 }], covered: 'missing' })),
    );
  });

  it('says No changes since the version last planned when the design is unchanged, and Start stays available', async () => {
    list.push(boards[1]!);
    designHistory = nine();
    designPlanned = { version: 9, boardId: 'b-new', at: now - hour };
    const { dialog, since, goalOf } = await openPlan();
    await waitFor(() => expect(since.value).toBe('9'));
    // The line under the select is set by an effect one render after the value: wait for it.
    expect(await within(dialog).findByText('No changes since v9')).toBeTruthy();
    expect(goalOf()).toBe(goal);
    expect((within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement).disabled).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith('artifacts.designChanges', expect.anything());
  });

  /** Opens the dialog and waits for Start: it is off until the design's versions and last plan are read, and a click before that is lost. */
  const openPlanBuild = async () => {
    const plan = await screen.findByRole('button', { name: 'Plan the build…' });
    await waitFor(() => expect((plan as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(plan);
    const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
    await waitFor(() => expect((within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement).disabled).toBe(false));
    return dialog;
  };

  it("a design already on cards says so and plans only what's not covered by default", async () => {
    list.push(...boards);
    designCards = [linkCard('c1', 'Build the header', 'Shipped', true), linkCard('c2', 'Build the sidebar', 'Proposed', false), linkCard('c3', 'Old card', 'In progress', false, 'b-old', 'Old backlog')];
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const dialog = await openPlanBuild();
    const notice = within(dialog).getByRole('group', { name: /Already on 3 cards/ });
    expect(notice.textContent).toContain('1 of 3 done, on Sprint board');
    expect((within(notice).getByRole('radio', { name: /Plan only what's not covered/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe(planMissingGoal('Main window v2', 3));

    await startPlanning(dialog);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        'artifacts.planBoard',
        expect.objectContaining({
          id: 'b-new',
          goal: planMissingGoal('Main window v2', 3),
          context: [{ kind: 'artifact', id: 'a-design', title: 'Main window v2' }],
          source: 'design',
          covered: 'missing',
        }),
      ),
    );
  });

  it('Plan the whole design again restores the full goal; Open the board opens the board most of its cards are on', async () => {
    list.push(...boards);
    designCards = [linkCard('c1', 'Build the header', 'Shipped', true)];
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    let dialog = await openPlanBuild();
    expect(within(dialog).getByRole('group', { name: /Already on one card/ })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('radio', { name: /Plan the whole design again/ }));
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe(goal);
    await startPlanning(dialog);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', expect.objectContaining({ goal, covered: 'all' })));

    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-design' } }, back: [], forward: [] });
    dialog = await openPlanBuild();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open the board' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'artifacts', params: { artifactId: 'b-new' } });
    expect(screen.queryByRole('dialog', { name: 'Plan with an agent' })).toBeNull();
  });

  it('counts every card past the 50 main lists: Already on 60 cards, 10 of 60 done', async () => {
    list.push(...boards);
    designCards = [linkCard('c1', 'Build the header', 'Shipped', true)];
    designCounts = { total: 60, done: 10 };
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const dialog = await openPlanBuild();
    expect(within(dialog).getByRole('group', { name: /Already on 60 cards/ }).textContent).toContain('10 of 60 done');
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe(planMissingGoal('Main window v2', 60));
  });

  it("removing the design chip with Plan only what's not covered turns Start off and says why", async () => {
    list.push(...boards);
    designCards = [linkCard('c1', 'Build the header', 'Shipped', true)];
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const dialog = await openPlanBuild();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Main window v2' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('Main window v2 is no longer in the context');
    expect((within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement).disabled).toBe(true);
    // Planning all of it again needs no list: Start is back, and no covered goes with it (no design to cover).
    fireEvent.click(within(dialog).getByRole('radio', { name: /Plan the whole design again/ }));
    await startPlanning(dialog);
    await waitFor(() => expect(invoke.mock.calls.some((c) => c[0] === 'artifacts.planBoard')).toBe(true));
    const sent = invoke.mock.calls.find((c) => c[0] === 'artifacts.planBoard')![1];
    expect(sent).toEqual({ id: 'b-new', goal, context: [], source: 'design' });
  });

  it('still opens when the design\'s cards fail to read (as a design on no card)', async () => {
    list.push(...boards);
    designCardsFail = true;
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const dialog = await openPlanBuild();
    expect(within(dialog).queryByRole('group', { name: /Already on/ })).toBeNull();
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe(goal);
  });

  it('New board waits for unsaved edits too: off in the details pane with the reason', async () => {
    list.push(boards[2]!);
    useArtifactDrafts.getState().set('a-design', { baseVersion: 2, baseContent: '<p>hi</p>', baseline: '<p>hi</p>', entry: 'x', draft: '<p>edited</p>' });
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    expect(await screen.findByText('oide has no kanban board to plan on. Create one with New board.')).toBeTruthy();
    const reason = `${PLAN_BUILD_SAVE_FIRST} Open it to save or discard your edits.`;
    expect(screen.getByText(reason)).toBeTruthy();
    const newBoard = screen.getByRole('button', { name: 'New board' }) as HTMLButtonElement;
    expect(newBoard.disabled).toBe(true);
    expect(newBoard.title).toBe(reason);
    fireEvent.click(newBoard);
    expect(invoke).not.toHaveBeenCalledWith('artifacts.create', expect.anything());
  });

  it('New board in the open view saves first, then creates the board and opens the plan; a failed save creates nothing', async () => {
    list.push(boards[2]!);
    const design = list[0]!;
    let unsaved = true;
    const save = vi.fn(async () => {
      unsaved = false;
    });
    const { result } = renderHook(() => usePlanBuild(design, { unsaved, canSave: true, save }));
    await waitFor(() => expect(result.current.canCreateBoard).toBe(true));
    expect(result.current.createBlocked).toBeUndefined();
    expect(result.current.createHint).toContain(PLAN_BUILD_SAVE_FIRST);
    act(() => result.current.createBoard());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.create', { title: 'Backlog', kind: 'board', projectId: 'oide', location: 'repo' }));
    expect(invoke.mock.invocationCallOrder[invoke.mock.calls.findIndex((c) => c[0] === 'artifacts.create')]!).toBeGreaterThan(save.mock.invocationCallOrder[0]!);
    await waitFor(() => expect(result.current.dialog).not.toBeNull());

    list.splice(3);
    list.push(boards[2]!);
    invoke.mockClear();
    const failed = renderHook(() => usePlanBuild(design, { unsaved: true, canSave: true, save: async () => undefined }));
    await waitFor(() => expect(failed.result.current.canCreateBoard).toBe(true));
    act(() => failed.result.current.createBoard());
    await act(async () => {
      await Promise.resolve();
    });
    expect(invoke).not.toHaveBeenCalledWith('artifacts.create', expect.anything());
    expect(failed.result.current.dialog).toBeNull();
    // A newer version to settle first: New board is off too.
    const conflict = renderHook(() => usePlanBuild(design, { unsaved: true, canSave: false, save }));
    await waitFor(() => expect(conflict.result.current.createBlocked).toContain(PLAN_BUILD_SAVE_FIRST));
  });

  it('a design on no card plans it all, with no notice and no covered', async () => {
    list.push(...boards);
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const dialog = await openPlanBuild();
    expect(within(dialog).queryByRole('group', { name: /Already on/ })).toBeNull();
    await startPlanning(dialog);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', expect.not.objectContaining({ covered: expect.anything() })));
  });

  it('the details pane turns it off while the design has unsaved edits: the planner reads the saved version', async () => {
    list.push(...boards);
    useArtifactDrafts.getState().set('a-design', { baseVersion: 2, baseContent: '<p>hi</p>', baseline: '<p>hi</p>', entry: 'x', draft: '<p>edited</p>' });
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const reason = `${PLAN_BUILD_SAVE_FIRST} Open it to save or discard your edits.`;
    expect(await screen.findByText(reason)).toBeTruthy();
    const plan = screen.getByRole('button', { name: 'Plan the build…' }) as HTMLButtonElement;
    expect(plan.disabled).toBe(true);
    expect(plan.title).toBe(reason);
  });

  it('the open view makes it Save and plan…: it saves, then opens the plan; a failed save opens nothing', async () => {
    list.push(...boards);
    const design = list[0]!;
    let unsaved = true;
    const save = vi.fn(async () => {
      unsaved = false;
    });
    const { result, rerender } = renderHook(() => usePlanBuild(design, { unsaved, canSave: true, save }));
    await waitFor(() => expect(result.current.blocked).toBeUndefined());
    expect(result.current.label).toBe('Save and plan…');
    expect(result.current.hint).toContain(PLAN_BUILD_SAVE_FIRST);
    act(() => result.current.open());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    rerender();
    await waitFor(() => expect(result.current.dialog).not.toBeNull());
    expect(result.current.label).toBe('Plan the build…');

    // The save failed (still unsaved): no dialog.
    const failed = renderHook(() => usePlanBuild(design, { unsaved: true, canSave: true, save: async () => undefined }));
    await waitFor(() => expect(failed.result.current.blocked).toBeUndefined());
    act(() => failed.result.current.open());
    await act(async () => {
      await Promise.resolve();
    });
    expect(failed.result.current.dialog).toBeNull();
    // A newer version to settle first: off, with the reason.
    const conflict = renderHook(() => usePlanBuild(design, { unsaved: true, canSave: false, save }));
    await waitFor(() => expect(conflict.result.current.blocked).toContain(PLAN_BUILD_SAVE_FIRST));
  });

  it("opens the board's Plan with an agent dialog with the design chip and the goal, then the board with the planner", async () => {
    list.push(...boards);
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const dialog = await openPlanBuild();
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe(goal);
    expect(within(dialog).getByRole('group', { name: 'Context for the agent' }).textContent).toContain('Main window v2');
    expect(within(dialog).getByRole('button', { name: 'Remove Main window v2' })).toBeTruthy();
    // Several boards of the design's project: a select, the most recently changed first; not another project's.
    const select = within(dialog).getByLabelText('Board') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Sprint board', 'Old backlog']);
    fireEvent.change(select, { target: { value: 'b-old' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.get', { id: 'b-old' }));
    // Never planned and no card links it: a first build, the whole design.
    const since = within(dialog).getByLabelText('Changes since') as HTMLSelectElement;
    expect(since.value).toBe('nothing');
    expect([...since.options].map((o) => o.textContent)).toEqual(['Nothing: plan the whole design', expect.stringMatching(/^v1 · /)]);
    expect(within(dialog).getByText('The planner gets the whole design (v2).')).toBeTruthy();
    // The goal stays editable.
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: `${goal} Start with the header.` } });

    await startPlanning(dialog);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', {
        id: 'b-old',
        goal: `${goal} Start with the header.`,
        context: [{ kind: 'artifact', id: 'a-design', title: 'Main window v2' }],
        source: 'design',
        designSinceChoice: 'first_build',
      }),
    );
    // The board opens with its Agent panel on the planning agent.
    await waitFor(() => expect(useArtifactFeedback.getState().conversation['b-old']).toBe('planner'));
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
    expect(useAgents.getState().byId.planner).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Plan with an agent' })).toBeNull();
  });

  it('Start waits until the board just picked is read, keeping the goal, and then plans on that board', async () => {
    list.push(...boards);
    designHistory = nine();
    let answer!: (content: string) => void;
    heldBoards.set('b-old', new Promise((resolve) => (answer = resolve)));
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const dialog = await openPlanBuild();
    const start = within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement;
    const select = within(dialog).getByLabelText('Board') as HTMLSelectElement;
    const since = within(dialog).getByLabelText('Changes since') as HTMLSelectElement;
    const goalField = within(dialog).getByLabelText('Goal') as HTMLTextAreaElement;

    // Picked, not read yet: Start, its shortcut and the version guessed from the previous board wait.
    fireEvent.change(select, { target: { value: 'b-old' } });
    expect(select.value).toBe('b-old');
    expect(within(dialog).getByText('Reading the board…')).toBeTruthy();
    expect(start.disabled).toBe(true);
    expect(since.disabled).toBe(true);
    fireEvent.change(goalField, { target: { value: 'Start with the header.' } });
    fireEvent.click(start);
    fireEvent.keyDown(goalField, { key: 'Enter', ctrlKey: true });
    expect(invoke.mock.calls.some((c) => c[0] === 'artifacts.planBoard')).toBe(false);

    // Back on the board already read: nothing to wait for. Then the slow one again.
    fireEvent.change(select, { target: { value: 'b-new' } });
    expect(start.disabled).toBe(false);
    fireEvent.change(select, { target: { value: 'b-old' } });
    expect(start.disabled).toBe(true);

    // Read: a card there was planned from v4, so Changes since follows that board.
    const { board } = applyBoardOps(defaultBoard(), [{ op: 'add_card', title: 'Header', designs: ['a-design'] }], { author: 'user' });
    await act(async () => answer(serializeBoard({ ...board, cards: board.cards.map((c) => ({ ...c, createdAt: now - 5.5 * hour })) })));
    await waitFor(() => expect(start.disabled).toBe(false));
    expect(within(dialog).getByText('The board the cards go to.')).toBeTruthy();
    expect(since.disabled).toBe(false);
    expect(since.value).toBe('4');
    expect(goalField.value).toBe('Start with the header.');
    expect(within(dialog).getByRole('button', { name: 'Remove Main window v2' })).toBeTruthy();
    fireEvent.click(start);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        'artifacts.planBoard',
        expect.objectContaining({ id: 'b-old', goal: 'Start with the header.', designSince: [{ id: 'a-design', version: 4 }], designSinceChoice: 'cards' }),
      ),
    );
    expect(invoke.mock.calls.filter((c) => c[0] === 'artifacts.planBoard')).toHaveLength(1);
    await waitFor(() => expect(useArtifactFeedback.getState().conversation['b-old']).toBe('planner'));
  });

  it('a board picked that cannot be read keeps the dialog open on the board already read, with the goal typed', async () => {
    list.push(...boards);
    let fail!: (err: Error) => void;
    heldBoards.set('b-old', new Promise((_, reject) => (fail = reject)));
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const dialog = await openPlanBuild();
    const start = within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement;
    const select = within(dialog).getByLabelText('Board') as HTMLSelectElement;
    const goalField = within(dialog).getByLabelText('Goal') as HTMLTextAreaElement;
    fireEvent.change(goalField, { target: { value: 'Start with the header.' } });

    fireEvent.change(select, { target: { value: 'b-old' } });
    expect(start.disabled).toBe(true);
    await act(async () => fail(new Error('[not_found] no such artifact')));

    // Still open, back on the board already read, with what was typed and the reason under Board.
    expect(screen.getByRole('dialog', { name: 'Plan with an agent' })).toBe(dialog);
    expect(select.value).toBe('b-new');
    expect(goalField.value).toBe('Start with the header.');
    expect(within(dialog).getByRole('alert').textContent).toMatch(/^Can't read Old backlog: .+\. The cards go to Sprint board\.$/);
    expect(useUi.getState().toasts.filter((t) => t.level === 'error')).toEqual([]);
    expect(start.disabled).toBe(false);
    // Going back did not read the board again.
    expect(invoke.mock.calls.filter((c) => c[0] === 'artifacts.get' && (c[1] as { id: string }).id === 'b-new')).toHaveLength(1);

    // Start plans on the board read.
    fireEvent.click(start);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', expect.objectContaining({ id: 'b-new', goal: 'Start with the header.' })),
    );
  });

  it('is disabled with the reason when the project has no board, and New board creates one and opens the dialog on it', async () => {
    list.push(boards[2]!);
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    expect(await screen.findByText('oide has no kanban board to plan on. Create one with New board.')).toBeTruthy();
    const plan = screen.getByRole('button', { name: 'Plan the build…' }) as HTMLButtonElement;
    expect(plan.disabled).toBe(true);
    expect(plan.title).toBe('oide has no kanban board to plan on. Create one with New board.');

    fireEvent.click(screen.getByRole('button', { name: 'New board' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.create', { title: 'Backlog', kind: 'board', projectId: 'oide', location: 'repo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe(goal);
    // One board: named, no select.
    expect(within(dialog).queryByLabelText('Board')).toBeNull();
    expect(within(dialog).getByText('Backlog')).toBeTruthy();
  });

  it('is not offered on docs or whiteboards', async () => {
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-doc' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Webhook retry design', level: 2 });
    expect(screen.queryByRole('button', { name: 'Plan the build…' })).toBeNull();
  });
});

describe('On cards: how much of the design is built (kanban-boards.md › Designs)', () => {
  afterEach(() => {
    designCards = [];
    designCounts = null;
  });

  it('the details pane shows the done count and each card with its column', async () => {
    designCards = [linkCard('c1', 'Build the header', 'Shipped', true), linkCard('c2', 'Build the sidebar', 'In progress', false)];
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const heading = await screen.findByRole('heading', { name: /On cards/ });
    expect(heading.textContent).toContain('1 of 2 done');
    const items = within(heading.closest('section')!).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['Build the header (Sprint board)Shipped (done)', 'Build the sidebar (Sprint board)In progress']);
  });

  it('past the 50 main lists, the counts are of every card and the list says it shows the first ones', async () => {
    designCards = Array.from({ length: 4 }, (_, i) => linkCard(`c${i}`, `Card ${i}`, 'Approved', false));
    designCounts = { total: 60, done: 12 };
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    const heading = await screen.findByRole('heading', { name: /On cards/ });
    expect(heading.textContent).toContain('12 of 60 done');
    expect(screen.getByText('Showing the first 4 of 60.')).toBeTruthy();
    cleanup();
    render(<DesignCardsStrip meta={{ id: 'a-design', kind: 'design' }} />);
    const strip = await screen.findByRole('group', { name: 'On cards' });
    fireEvent.click(await within(strip).findByRole('button', { name: 'and 57 more' }));
    expect((await screen.findByRole('dialog', { name: 'On cards' })).textContent).toContain('60 cards link this design: 12 of 60 done. Showing the first 4.');
  });

  it("the open view's strip shows three, and and N more opens every linked card", async () => {
    designCards = Array.from({ length: 5 }, (_, i) => linkCard(`c${i}`, `Card ${i}`, i < 2 ? 'Shipped' : 'Approved', i < 2));
    render(<DesignCardsStrip meta={{ id: 'a-design', kind: 'design' }} />);
    const strip = await screen.findByRole('group', { name: 'On cards' });
    await waitFor(() => expect(strip.textContent).toContain('2 of 5 done'));
    expect(within(strip).getAllByRole('link')).toHaveLength(3);
    fireEvent.click(within(strip).getByRole('button', { name: 'and 2 more' }));
    const dialog = await screen.findByRole('dialog', { name: 'On cards' });
    expect(within(dialog).getAllByRole('link').map((a) => a.textContent)).toEqual(designCards.map((c) => `${c.cardTitle} (Sprint board)`));
    fireEvent.click(within(dialog).getByRole('link', { name: /Card 4/ }));
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b-new', open: true, cardId: 'c4' } });
    expect(screen.queryByRole('dialog', { name: 'On cards' })).toBeNull();
  });

  it.each([1, 5])('on a phone the strip is one control that opens every linked card (%i linked)', async (n) => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === PHONE_QUERY, addEventListener: () => undefined, removeEventListener: () => undefined }));
    onTestFinished(() => void vi.unstubAllGlobals());
    designCards = Array.from({ length: n }, (_, i) => linkCard(`c${i}`, `Card ${i}`, i < 1 ? 'Shipped' : 'Approved', i < 1));
    render(<DesignCardsStrip meta={{ id: 'a-design', kind: 'design' }} />);
    const strip = await screen.findByRole('group', { name: 'On cards' });
    const control = within(strip).getByRole('button', { name: `On cards: 1 of ${n} done` });
    expect(strip.querySelectorAll('a, button')).toHaveLength(1);
    // 44px (jsdom has no layout; phone-walkthrough.spec.ts measures it).
    expect(control.className).toContain('min-h-11');
    fireEvent.click(control);
    const dialog = await screen.findByRole('dialog', { name: 'On cards' });
    expect(within(dialog).getAllByRole('link').map((a) => a.textContent)).toEqual(designCards.map((c) => `${c.cardTitle} (Sprint board)`));
  });
});

describe('Artifact agents live in their artifact (ADR 0017, amendment 2026-12-07)', () => {
  const art = (id: string, artifactId: string, status: AgentSummary['status'], extra: Partial<AgentSummary> = {}) =>
    agent(id, status, { title: `Edit ${artifactId}`, artifactId, workIn: 'artifact-folder', ...extra });

  it('marks the cards whose agent works or needs you, with the reason as text', async () => {
    const agents = [
      art('ag-wait', 'a-design', 'needs-permission'),
      art('ag-run', 'a-doc', 'running'),
      // Idle (its turn ended) or archived: no mark.
      art('ag-idle', 'a-board', 'ready-for-review'),
      art('ag-old', 'a-board', 'needs-permission', { archived: { at: now, reason: 'archived-by-user', worktreeRemoved: false } }),
      // A worktree agent (also one an artifact agent started) marks nothing here.
      agent('ag-work', 'needs-permission', { startedBy: 'ag-run' }),
    ];
    useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, a])), order: agents.map((a) => a.id), loaded: true });
    render(<ArtifactsScreen />);
    const design = await cardOf(/Main window v2/);
    const mark = within(design).getByRole('img', { name: 'Agent needs you' });
    expect(mark.getAttribute('title')).toBe('Agent needs you');
    expect(within(await cardOf(/Webhook retry design/)).getByRole('img', { name: 'Agent working' })).toBeTruthy();
    expect(within(await cardOf(/Session lifecycle/)).queryByRole('img', { name: /^Agent / })).toBeNull();

    // It finishes its turn: the mark goes.
    act(() => useAgents.setState((s) => ({ byId: { ...s.byId, 'ag-run': { ...s.byId['ag-run']!, status: 'ready-for-review' } } })));
    expect(within(await cardOf(/Webhook retry design/)).queryByRole('img', { name: /^Agent / })).toBeNull();
  });

  it('a desktop notification about an artifact agent opens that artifact with its Agent panel showing', async () => {
    useArtifactFeedback.setState({ panelOpen: false });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    const off = connectArtifactOpenRequests();
    emit('artifacts.openRequested', { id: 'a-doc', agentId: 'ag-wait' });
    off();
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', open: true } });
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
    render(<ArtifactsScreen />);
    expect(await screen.findByRole('region', { name: /Webhook retry design \(open\)/ })).toBeTruthy();
  });
});

describe('Research records (screen-artifacts.md › Research records, ADR 0056)', () => {
  const question = `Should we add SSO for teams? ${'Weigh SAML against OIDC for each customer tier. '.repeat(10)}`.trim();
  const record = (from = 'a-board') =>
    meta('a-research', 'Research: Should we add SSO for teams?', 'doc', 'oide', { version: 3, updatedAt: now + 1000, research: { question, from } });
  const conv = (status: AgentSummary['status']) => agent('ag-res', status, { title: 'Research: Should we add SSO?', artifactId: 'a-research', workIn: 'artifact-folder', purpose: 'research' });
  const setConv = (status: AgentSummary['status'] | null) =>
    act(() => useAgents.setState(status ? { byId: { 'ag-res': conv(status) }, order: ['ag-res'], loaded: true } : { byId: {}, order: [], loaded: true }));
  const strip = () => screen.queryByTestId('artifact-header-strip');
  /** The cards' titles alone (the title row also holds the badge). */
  const titles = () => within(grid()).getAllByRole('button').map((b) => b.querySelector('span[title]')?.textContent);
  /** WCAG contrast of two #rrggbb colours. */
  const contrast = (a: string, b: string) => {
    const lum = (hex: string) => {
      const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
    };
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  /** A colour from the kit's own tokens.css: a type badge's text on a card or a selected card; the strip's text on the panel. */
  const token = (name: string) => {
    const hex = new RegExp(`--color-${name}: (#[0-9a-f]{6});`).exec(tokensCss)?.[1];
    if (!hex) throw new Error(`no colour token ${name}`);
    return hex;
  };
  /** One card of each type: its title, then its badge's label, icon and text colour. */
  const TYPES: Array<{ title: RegExp; label: string; icon: IconName; color: string }> = [
    { title: /Main window v2/, label: 'Design', icon: 'frame', color: 'pink' },
    { title: /Webhook retry design/, label: 'Doc', icon: 'file', color: 'ink-3' },
    { title: /Research: Should we add SSO/, label: 'Research', icon: 'research', color: 'accent' },
    { title: /Session lifecycle/, label: 'Whiteboard', icon: 'whiteboard', color: 'violet' },
    { title: /Release board/, label: 'Board', icon: 'board', color: 'brown' },
  ];
  const withEveryType = () => {
    list.push(record(), meta('a-kanban', 'Release board', 'board', 'oide', { updatedAt: now - 3000, entry: 'board.json' }));
    onTestFinished(() => void list.splice(-2));
  };
  /** The text colour utility of a badge (`text-[11px]` is its size). */
  const textColor = (badge: HTMLElement) => badge.className.split(' ').filter((c) => /^text-[a-z]/.test(c));

  it('every type has its own badge, alike but for the icon, label and colour, before the unchanged location text', async () => {
    withEveryType();
    render(<ArtifactsScreen />);
    const shapes = new Set<string>();
    for (const t of TYPES) {
      const card = await cardOf(t.title);
      const badge = within(card).getByText(t.label, { exact: true });
      const icon = badge.querySelector('svg')!;
      const drawn = render(<Icon name={t.icon} size={12} />);
      expect(icon.outerHTML, t.label).toBe(drawn.container.innerHTML);
      drawn.unmount();
      expect(textColor(badge), t.label).toEqual([`text-${t.color}`]);
      // Never a status tone.
      expect(badge.className).not.toMatch(/-(ok|warn|bad|review)\b/);
      // Height, padding, radius, text size: every class but the tone's.
      shapes.add(badge.className.split(' ').filter((c) => c !== `text-${t.color}` && !/^border-/.test(c)).join(' '));
      // On the second line, not in the title's row.
      const line = badge.parentElement!;
      expect(line.querySelector('span[title]')).toBeNull();
      expect(line.textContent).toBe(`${t.label} · ${t.label === 'Doc' ? 'billing-api' : 'oide'} · in the repo`);
    }
    expect(shapes.size).toBe(1);
  });

  it('Research filters the records, Docs leaves them out, and the card carries a Research badge', async () => {
    list.push(record());
    onTestFinished(() => void list.pop());
    render(<ArtifactsScreen />);
    const card = await cardOf(/Research: Should we add SSO/);
    expect(within(card).getByText('Research')).toBeTruthy();
    // An inline stroke icon, no emoji.
    expect(card.querySelector('svg')).toBeTruthy();
    expect(within(await cardOf(/Webhook retry design/)).queryByText('Research')).toBeNull();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['All 4', 'Designs 1', 'Docs 1', 'Research 1', 'Whiteboards 1', 'Boards 0']);
    fireEvent.click(screen.getByRole('tab', { name: 'Research 1' }));
    expect(titles()).toEqual(['Research: Should we add SSO for teams?']);
    fireEvent.click(screen.getByRole('tab', { name: 'Docs 1' }));
    expect(titles()).toEqual(['Webhook retry design']);
    fireEvent.click(screen.getByRole('tab', { name: /^All/ }));
    expect(titles()).toContain('Research: Should we add SSO for teams?');
    expect(titles()).toContain('Webhook retry design');
  });

  it('the details pane shows the question (cut at 300, the whole in its title) and Started from, which opens that artifact', async () => {
    list.push(record());
    onTestFinished(() => void list.pop());
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-research' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    // The pane is keyed by the selection: find it once the record's heading is in.
    await screen.findByRole('heading', { name: 'Research: Should we add SSO for teams?', level: 2 });
    const details = screen.getByRole('complementary', { name: 'Artifact details' });
    expect(within(details).getByText(/^Research record · oide/)).toBeTruthy();
    const q = within(details).getByText(/^Should we add SSO for teams\?/);
    expect(question.length).toBeGreaterThan(300);
    expect(q.textContent).toHaveLength(300);
    expect(q.textContent!.endsWith('…')).toBe(true);
    expect(q.getAttribute('title')).toBe(question);
    expect(within(details).getByText(/Started from/)).toBeTruthy();
    fireEvent.click(within(details).getByRole('button', { name: 'Session lifecycle' }));
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-board', open: true } }));
    expect(await screen.findByRole('region', { name: /Session lifecycle \(open\)/ })).toBeTruthy();
  });

  it('no Started from when that artifact is gone', async () => {
    list.push(record('a-deleted'));
    onTestFinished(() => void list.pop());
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-research' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    // The pane is keyed by the selection: find it once the record's heading is in.
    await screen.findByRole('heading', { name: 'Research: Should we add SSO for teams?', level: 2 });
    const details = screen.getByRole('complementary', { name: 'Artifact details' });
    expect(within(details).getByText(/^Should we add SSO/)).toBeTruthy();
    expect(within(details).queryByText(/Started from/)).toBeNull();
  });

  it("the open view: Research record · v3, and the strip follows the research agent; Answer goes to its question in the Agent panel", async () => {
    list.push(record());
    onTestFinished(() => void list.pop());
    useArtifactFeedback.setState({ panelOpen: false });
    onTestFinished(() => useArtifactFeedback.setState({ panelOpen: true }));
    setConv('running');
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-research', open: true } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    const viewer = await screen.findByRole('region', { name: /Research: Should we add SSO for teams\? \(open\)/ });
    expect(within(viewer).getByText('Research record · v3')).toBeTruthy();
    const row = within(viewer).getByTestId('artifact-header-row');

    // On a turn: Researching…
    expect(within(strip()!).getByText('Researching… the record updates as the agent writes')).toBeTruthy();
    expect(within(strip()!).queryByRole('button', { name: 'Answer' })).toBeNull();
    // The strip sits under the first row, whose height is fixed (h-14): it never changes it.
    expect(row.contains(strip())).toBe(false);
    expect(row.className).toMatch(/(^| )h-14( |$)/);

    // Waits for an answer: the question line and Answer.
    setConv('has-question');
    expect(within(strip()!).getByText('The research agent has a question for you')).toBeTruthy();
    expect(row.className).toMatch(/(^| )h-14( |$)/);
    fireEvent.click(within(strip()!).getByRole('button', { name: 'Answer' }));
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
    expect(useArtifactFeedback.getState().conversation['a-research']).toBe('ag-res');
    const panel = await screen.findByRole('complementary', { name: 'Agent' });
    const composer = within(panel).getByLabelText('Message this agent');
    expect(document.activeElement).toBe(composer);

    // The panel already open on that conversation: Answer still goes there.
    act(() => composer.blur());
    expect(document.activeElement).not.toBe(composer);
    fireEvent.click(within(strip()!).getByRole('button', { name: 'Answer' }));
    expect(document.activeElement).toBe(composer);

    // Idle, or none: no strip.
    setConv('ready-for-review');
    expect(strip()).toBeNull();
    setConv(null);
    expect(strip()).toBeNull();
  });

  it('a plain doc reads as before, with no research strip', async () => {
    setConv(null);
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-doc', open: true } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    const viewer = await screen.findByRole('region', { name: /Webhook retry design \(open\)/ });
    expect(within(viewer).getByText(/^Doc · .* · v1$/)).toBeTruthy();
    expect(strip()).toBeNull();
  });

  it('the badge and strip text meet 4.5:1 contrast', async () => {
    withEveryType();
    render(<ArtifactsScreen />);
    for (const t of TYPES) {
      const [color] = textColor(within(await cardOf(t.title)).getByText(t.label, { exact: true }));
      for (const ground of ['card', 'selected']) expect(contrast(token(color!.replace('text-', '')), token(ground)), `${t.label} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
    // Research follows the accent the person picks.
    for (const accent of ACCENT_OPTIONS) for (const ground of ['card', 'selected']) expect(contrast(accent.value, token(ground)), `${accent.id} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    // The strip: Researching… in ink-2, the question in warn, both on the panel.
    expect(contrast(token('ink-2'), token('panel'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('warn'), token('panel'))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('New artifact dialog', () => {
  const projects = ['oide', 'billing-api'].map((id) => Project.parse({ id, name: id, path: `/code/${id}`, trusted: true, createdAt: now }));
  const url = 'https://claude.ai/artifact/MyEmjmATV3mpUv6SZmFj4T';
  const linked = meta('a-link', 'claude.ai artifact', 'design', 'oide', { version: 0, importedFrom: url, location: 'app-data', retrieval: { status: 'retrieving', trigger: 'import', startedAt: now } });
  const fromFiles = meta('a-files', 'site', 'design', 'oide', { fileCount: 3 });
  const blank = meta('a-blank', 'Checkout flow', 'whiteboard', 'oide');
  const picked = ['C:\\Downloads\\site\\index.html', 'C:\\Downloads\\site\\pricing.html', 'C:\\Downloads\\site\\site.css'];
  const base = invoke.getMockImplementation()!;
  afterEach(() => invoke.mockImplementation(base));

  const repo = () => screen.getByRole('radio', { name: /In the project's repo/ }) as HTMLInputElement;
  const personal = () => screen.getByRole('radio', { name: /Personal/ }) as HTMLInputElement;
  /** Import is the secondary path: a quiet button under the create form, then a radio between sources. */
  const importFrom = (name: 'A claude.ai or Figma link' | 'Files') => fireEvent.click(screen.queryByRole('button', { name }) ?? screen.getByRole('radio', { name }));
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const linkField = () => screen.getByRole('textbox', { name: 'Link' }) as HTMLInputElement;
  /** The primary button is disabled with its reason as its description. */
  const expectReason = (name: string, reason: string) => {
    expect(button(name).disabled).toBe(true);
    expect(button(name).getAttribute('aria-describedby')).toBe(screen.getByText(reason).id);
  };

  async function open(props: { defaultProjectId?: string; projects?: Project[] } = { defaultProjectId: 'oide' }) {
    const { NewArtifactDialog } = await import('./Dialogs');
    const onCreated = vi.fn();
    invoke.mockImplementation(async (command: string, input: unknown) => {
      switch (command) {
        case 'artifacts.importLink':
          return linked;
        case 'artifacts.figmaConnector':
          return { state: 'connected', server: 'claude.ai Figma' };
        case 'artifacts.importFiles':
          return fromFiles;
        case 'artifacts.writeFiles':
          return { ...fromFiles, version: 2, fileCount: 4 };
        case 'artifacts.create':
          return blank;
        case 'dialog.pickArtifactFiles':
          return (input as { folder: boolean }).folder ? ['C:\\Downloads\\site'] : picked;
        default:
          throw new Error(`[not_implemented] ${command}`);
      }
    });
    const utils = render(<NewArtifactDialog open onClose={() => {}} projects={props.projects ?? projects} defaultProjectId={props.defaultProjectId} onCreated={onCreated} />);
    return { onCreated, ...utils };
  }

  it('opens on creating a new artifact, with importing as a secondary choice', async () => {
    await open();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Title' })));
    expect(screen.queryByRole('radiogroup', { name: 'Import from' })).toBeNull();
    expect(screen.getByText('Already have one? Import it from')).toBeTruthy();
    expect(button('Create')).toBeTruthy();

    fireEvent.click(button('A claude.ai or Figma link'));
    await waitFor(() => expect(document.activeElement).toBe(linkField()));
    const group = screen.getByRole('radiogroup', { name: 'Import from' });
    expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['A claude.ai or Figma link', 'Files']);
    expect(within(group).getByRole('radio', { name: 'A claude.ai or Figma link' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(within(group).getByRole('radio', { name: 'Files' }).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(within(group).getByRole('radio', { name: 'Files' }));
    expect(button('Choose files…')).toBeTruthy();

    fireEvent.click(button('Create a new one instead'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Title' })));
    expect(screen.queryByRole('radiogroup', { name: 'Import from' })).toBeNull();
  });

  it('A link: checks the link live and starts an agent in the project, with no paste box or steps', async () => {
    const { onCreated } = await open();
    importFrom('A claude.ai or Figma link');
    await waitFor(() => expect(document.activeElement).toBe(linkField()));
    expectReason('Retrieve', 'Paste a claude.ai or Figma link first.');
    expect(screen.getByText(/An agent opens the link with your Claude Code CLI and copies its files here/)).toBeTruthy();
    expect(screen.getByText('The agent runs in this project.')).toBeTruthy();
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    expect(screen.queryByRole('textbox', { name: /content|code/i })).toBeNull();

    fireEvent.change(linkField(), { target: { value: 'https://claude.ai/chat/0b6c3f2a-1111-4222-8333-444455556666' } });
    expect(screen.getByRole('alert').textContent).toMatch(/chat link, not an artifact link/);
    expect(linkField().getAttribute('aria-invalid')).toBe('true');
    expectReason('Retrieve', 'Fix the link first.');

    fireEvent.change(linkField(), { target: { value: `  ${url}  ` } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('Retrieve').disabled).toBe(false);
    fireEvent.click(button('Retrieve'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(linked));
    expect(invoke).toHaveBeenCalledWith('artifacts.importLink', { url, projectId: 'oide', location: 'app-data' });
    expect(useUi.getState().toasts.map((t) => t.message)).toContain('Retrieving claude.ai artifact with an agent. You can follow it on the Agents screen.');
  });

  it('A link: refuses other hosts, needs a project, and sends a chosen title and kind', async () => {
    const { onCreated } = await open({ defaultProjectId: undefined });
    importFrom('A claude.ai or Figma link');
    fireEvent.change(linkField(), { target: { value: 'https://example.com/a' } });
    expect(screen.getByRole('alert').textContent).toBe('Only https links on claude.ai or figma.com can be imported.');
    fireEvent.change(linkField(), { target: { value: url } });
    expectReason('Retrieve', 'Choose the project the agent runs in.');
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'billing-api' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Title (optional)' }), { target: { value: 'Pricing' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Kind' }), { target: { value: 'doc' } });
    fireEvent.click(repo());
    fireEvent.click(button('Retrieve'));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith('artifacts.importLink', { url, title: 'Pricing', kind: 'doc', projectId: 'billing-api', location: 'repo' });
  });

  it('A link: takes a Figma frame link as a design and refuses a whole Figma file with how to copy a frame (ADR 0047)', async () => {
    const { onCreated } = await open();
    importFrom('A claude.ai or Figma link');
    fireEvent.change(linkField(), { target: { value: 'https://www.figma.com/design/AbCdEf0123456789xyz/Site' } });
    expect(screen.getByRole('alert').textContent).toBe('Copy a link to a frame: right-click it › Copy link.');
    expectReason('Retrieve', 'Fix the link first.');
    const frame = 'https://www.figma.com/design/AbCdEf0123456789xyz/Site?node-id=12-345';
    fireEvent.change(linkField(), { target: { value: frame } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/reads the frame with the Figma connector of your Claude Code CLI/)).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Kind' }) as HTMLSelectElement).disabled).toBe(true);
    // Retrieve waits for the Figma connector check (the mock's CLI has one) before any agent starts.
    expectReason('Retrieve', 'Checking the Figma connector first…');
    expect(await screen.findByText(/Figma connector found/)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('artifacts.figmaConnector', { projectId: 'oide' });
    fireEvent.click(button('Retrieve'));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith('artifacts.importLink', { url: frame, kind: 'design', projectId: 'oide', location: 'app-data' });
  });

  it('A link: says to add a project when there is none', async () => {
    await open({ defaultProjectId: undefined, projects: [] });
    importFrom('A claude.ai or Figma link');
    fireEvent.change(linkField(), { target: { value: url } });
    expectReason('Retrieve', 'Add a project first: the agent runs in one.');
  });

  it('Files: picks files, lists them, asks which page it opens on, and imports them with the link', async () => {
    const { onCreated } = await open();
    importFrom('Files');
    expectReason('Import', 'Choose or drop files first.');
    fireEvent.click(button('Choose files…'));
    expect(await screen.findByText('3 files')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('dialog.pickArtifactFiles', { folder: false });
    const files = screen.getByRole('list', { name: '3 files' });
    expect(within(files).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['index.html', 'pricing.html', 'site.css']);
    expect((screen.getByRole('combobox', { name: 'Kind' }) as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('Detect (Design)');
    const opensOn = screen.getByRole('combobox', { name: 'Opens on' }) as HTMLSelectElement;
    expect(opensOn.value).toBe('index.html');
    fireEvent.change(opensOn, { target: { value: 'pricing.html' } });

    fireEvent.click(within(files).getByRole('button', { name: 'Remove site.css' }));
    expect(screen.getByText('2 files')).toBeTruthy();
    const cameFrom = screen.getByRole('textbox', { name: 'Came from (optional)' });
    fireEvent.change(cameFrom, { target: { value: 'https://claude.ai/chat/0b6c3f2a-1111-4222-8333-444455556666' } });
    expectReason('Import', 'Fix the link it came from, or clear it.');
    fireEvent.change(cameFrom, { target: { value: url } });
    fireEvent.click(button('Import'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(fromFiles));
    expect(invoke).toHaveBeenCalledWith('artifacts.importFiles', { filePaths: picked.slice(0, 2), entry: 'pricing.html', url, projectId: 'oide', location: 'app-data' });
  });

  it('Files: imports a whole folder', async () => {
    const { onCreated } = await open();
    importFrom('Files');
    fireEvent.click(button('Choose a folder…'));
    expect(await screen.findByText('A folder: every file in it, keeping its subfolders.')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Opens on' })).toBeNull();
    fireEvent.click(button('Import'));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith('artifacts.importFiles', { filePaths: [], folderPath: 'C:\\Downloads\\site', projectId: 'oide', location: 'app-data' });
  });

  it('Files: takes several dropped files and adds dropped images after the import', async () => {
    const attachDropped = vi.fn(async () => ({
      attachments: [
        { kind: 'file' as const, path: 'C:\\Downloads\\index.html', name: 'index.html', size: 120 },
        { kind: 'image' as const, mediaType: 'image/png' as const, dataBase64: 'iVBORw0K', name: 'hero.png' },
      ],
      rejected: [{ name: 'shots', reason: 'Folders cannot be attached. Attach the files inside it.' }],
    }));
    const { onCreated } = await open();
    (window as { oide?: unknown }).oide = { ...bridge, attachDropped };
    // A drop on the create form switches to the Files import.
    dropOn(screen.getByRole('textbox', { name: 'Title' }).closest('form')!, [new File(['x'], 'index.html'), new File(['y'], 'hero.png'), new File([''], 'shots')]);
    expect(await screen.findByText('2 files')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Files' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe("shots: folders can't be dropped. Use Choose a folder… instead.");
    fireEvent.click(button('Import'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ ...fromFiles, version: 2, fileCount: 4 }));
    expect(invoke).toHaveBeenCalledWith('artifacts.importFiles', { filePaths: ['C:\\Downloads\\index.html'], projectId: 'oide', location: 'app-data' });
    expect(invoke).toHaveBeenCalledWith('artifacts.writeFiles', { id: 'a-files', files: [{ path: 'hero.png', encoding: 'base64', data: 'iVBORw0K' }], baseVersion: 1, note: 'Added the dropped images' });
  });

  it('Files: dropped images alone start a design instead (Start from), and the dev build says to use Choose files', async () => {
    const attachDropped = vi.fn(async () => ({ attachments: [{ kind: 'image' as const, mediaType: 'image/png' as const, dataBase64: 'AAAA', name: 'a.png' }], rejected: [] }));
    await open();
    importFrom('Files');
    const zone = button('Choose files…').closest('form')!;
    dropOn(zone, [new File(['x'], 'a.png')]);
    expect((await screen.findByRole('alert')).textContent).toBe('Dropping files needs the desktop app. Use Choose files… instead.');
    (window as { oide?: unknown }).oide = { ...bridge, attachDropped };
    dropOn(zone, [new File(['x'], 'a.png')]);
    const startFrom = await screen.findByRole('group', { name: /Start from/ });
    expect(within(startFrom).getByRole('button', { name: 'Remove a.png' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Design' }).getAttribute('aria-checked')).toBe('true');
    expect(button('Create').disabled).toBe(false);
  });

  it('Blank: needs a title, takes a kind, and creates it in the repo by default', async () => {
    const { onCreated } = await open();
    expectReason('Create', 'Give it a title first.');
    expect(repo().checked).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Checkout flow' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Whiteboard' }));
    fireEvent.click(button('Create'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(blank));
    expect(invoke).toHaveBeenCalledWith('artifacts.create', { title: 'Checkout flow', kind: 'whiteboard', projectId: 'oide', location: 'repo' });
  });

  it('starts each use from the scope: a previous "Personal" choice does not carry over', async () => {
    const { NewArtifactDialog } = await import('./Dialogs');
    const props = { onClose: () => {}, projects, defaultProjectId: 'oide', onCreated: () => {} };
    const { rerender } = render(<NewArtifactDialog open {...props} />);
    expect(repo().checked).toBe(true);
    fireEvent.click(personal());
    expect(personal().checked).toBe(true);
    importFrom('Files');
    rerender(<NewArtifactDialog open={false} {...props} />);
    rerender(<NewArtifactDialog open {...props} />);
    // Each use opens on creating a new artifact, in the repo, whatever the last use picked.
    await waitFor(() => expect(repo().checked).toBe(true));
    expect(screen.queryByRole('radiogroup', { name: 'Import from' })).toBeNull();
    expect(button('Create')).toBeTruthy();
  });

  it('defaults to the repo when a project is picked after "No project"', async () => {
    const { NewArtifactDialog } = await import('./Dialogs');
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} onCreated={() => {}} />);
    expect(personal().checked).toBe(true);
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'billing-api' } });
    expect(repo().checked).toBe(true);
  });
});

describe('New artifact from files dropped on the grid', () => {
  const base = invoke.getMockImplementation()!;
  afterEach(() => invoke.mockImplementation(base));

  it('opens the dialog on the Files import with the dropped files chosen', async () => {
    const attachDropped = vi.fn(async () => ({
      attachments: [
        { kind: 'file' as const, path: '/Users/you/Downloads/pricing.html', name: 'pricing.html', size: 10 },
        { kind: 'file' as const, path: '/Users/you/Downloads/site.css', name: 'site.css', size: 10 },
      ],
      rejected: [],
    }));
    (window as { oide?: unknown }).oide = { ...bridge, attachDropped };
    const imported = meta('a-new', 'pricing', 'design', 'oide');
    invoke.mockImplementation(async (command: string, input: unknown) => (command === 'artifacts.importFiles' ? imported : base(command, input)));
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Main window v2', level: 2 });
    dropOn(screen.getByRole('main'), [new File(['x'], 'pricing.html'), new File(['y'], 'site.css')]);
    // The dialog is a lazy chunk and the dropped files arrive after the bridge answers: wait for both,
    // with room for a loaded machine running the whole suite.
    const slow = { timeout: 5000 };
    const dialog = await screen.findByRole('dialog', { name: 'New artifact' }, slow);
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'Files' }).getAttribute('aria-checked')).toBe('true'), slow);
    expect(await within(dialog).findByText('2 files', {}, slow)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.importFiles', expect.objectContaining({ filePaths: ['/Users/you/Downloads/pricing.html', '/Users/you/Downloads/site.css'] })), slow);
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-new' } }), slow);
  });
});

describe('Retrieval by an agent', () => {
  const link = 'https://claude.ai/artifact/NFaggV4JC9X6prTgKhobKm';
  const reason = 'This Claude Code CLI has no tool that can read claude.ai artifact links.';
  const retrieving = meta('a-pending', 'Pricing calculator', 'design', 'oide', { version: 0, importedFrom: link, retrieval: { status: 'retrieving', agentId: 'ag-r', trigger: 'import', startedAt: now } });
  const failed = meta('a-failed', 'Old calculator', 'design', 'oide', { version: 0, importedFrom: link, retrieval: { status: 'failed', agentId: 'ag-old', trigger: 'import', startedAt: now - 60_000, finishedAt: now - 30_000, error: reason } });
  const site = meta('a-site', 'oIDE site', 'design', undefined, {
    version: 2,
    location: 'app-data',
    importedFrom: 'https://claude.ai/design/p/oide-site',
    retrieval: { status: 'ready', agentId: 'ag-site', trigger: 'update', startedAt: now - 7_300_000, finishedAt: now - 7_200_000, retrievedAt: now - 7_200_000 },
  });
  const base = invoke.getMockImplementation()!;
  let arts: ArtifactMeta[];
  let refreshError: string | null;

  beforeEach(() => {
    arts = [retrieving, failed, site];
    refreshError = null;
    useAgents.setState({ byId: { 'ag-r': agent('ag-r', 'running', { activity: ['Reading the link with the claude.ai tools…'] }) }, order: ['ag-r'], loaded: true });
    invoke.mockImplementation(async (command: string, input: unknown) => {
      const i = input as { id: string; projectId?: string };
      const find = () => arts.find((a) => a.id === i.id)!;
      switch (command) {
        case 'artifacts.list':
          return arts;
        case 'artifacts.uses':
          return {};
        case 'artifacts.get': {
          const m = find();
          return { meta: m, content: m.version ? '<p>site</p>' : '', uses: [], versions: m.version ? [{ version: m.version, ts: now, author: 'agent:ag-site' }] : [] };
        }
        case 'artifacts.refresh': {
          if (refreshError) {
            const e = refreshError;
            refreshError = null;
            throw new Error(e);
          }
          const m = { ...find(), retrieval: { status: 'retrieving' as const, agentId: 'ag-new', trigger: 'update' as const, startedAt: now } };
          arts = arts.map((a) => (a.id === m.id ? m : a));
          return m;
        }
        case 'artifacts.cancelRetrieval': {
          const m = { ...find(), retrieval: { ...find().retrieval!, status: 'failed' as const, error: 'Cancelled.' } };
          arts = arts.map((a) => (a.id === m.id ? m : a));
          return m;
        }
        default:
          return base(command, input);
      }
    });
  });
  afterEach(() => invoke.mockImplementation(base));

  const show = (id: string) => useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: id } }, back: [], forward: [] });

  it('marks retrieving and failed cards with text, not colour alone', async () => {
    render(<ArtifactsScreen />);
    const pending = await cardOf(/Pricing calculator/);
    expect(within(pending).getByText('Retrieving with an agent')).toBeTruthy();
    const bad = await cardOf(/Old calculator/);
    expect(within(bad).getByText('Retrieval failed')).toBeTruthy();
    expect(within(bad).getByText('Retrieval failed').querySelector('svg')).toBeTruthy();
    // Version 0 cards show the kind thumbnail.
    expect(pending.querySelector('[aria-hidden="true"]')).toBeTruthy();
  });

  it('while retrieving: the agent live status, Open agent and Cancel', async () => {
    show('a-pending');
    render(<ArtifactsScreen />);
    expect(await screen.findByRole('heading', { name: 'Retrieving from claude.ai', level: 3 })).toBeTruthy();
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Retrieve Pricing calculator from claude.ai');
    expect(status.textContent).toContain('Running');
    expect(status.textContent).toContain('Reading the link with the claude.ai tools…');
    expect(screen.getByText(/The artifact fills in when it is done/)).toBeTruthy();
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByText('No versions yet.')).toBeTruthy();

    // The agent waits behind Max running.
    act(() => useAgents.setState({ byId: { 'ag-r': agent('ag-r', 'queued') } }));
    expect(screen.getByRole('status').textContent).toMatch(/Waiting for a free slot/);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.cancelRetrieval', { id: 'a-pending' }));
    expect(await screen.findByRole('heading', { name: 'Retrieval failed' })).toBeTruthy();
    expect(screen.getByText('Cancelled.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open agent' }));
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'ag-r' } });
  });

  it('after a failed retrieval: the reason, Retry, Open agent and Delete', async () => {
    show('a-failed');
    render(<ArtifactsScreen />);
    expect(await screen.findByRole('heading', { name: 'Retrieval failed', level: 3 })).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open agent' })).toBeTruthy();
    // No Update while the failed one waits for a Retry.
    expect(screen.queryByRole('button', { name: 'Update from claude.ai' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete Old calculator?' });
    expect(confirm.textContent).toMatch(/It has no files yet/);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.refresh', { id: 'a-failed' }));
    expect(await screen.findByRole('heading', { name: 'Retrieving from claude.ai' })).toBeTruthy();
  });

  it('Update on a linked artifact: retrieved time, and a project asked for inline when it has none', async () => {
    show('a-site');
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'oIDE site', level: 2 });
    expect(screen.getByText(/^Retrieved 2h ago\./)).toBeTruthy();
    refreshError = '[needs_project] Pick a project for the retrieval agent to run in.';
    const update = screen.getByRole('button', { name: 'Update from claude.ai' });
    expect(update.textContent).toBe('Update');
    fireEvent.click(update);
    const select = await screen.findByRole('combobox', { name: 'Run the agent in' });
    fireEvent.change(select, { target: { value: 'billing-api' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.refresh', { id: 'a-site', projectId: 'billing-api' }));
    // The current version stays on show while the new one is retrieved.
    expect(await screen.findByText(/You're seeing v2 until it's done/)).toBeTruthy();
    expect(document.querySelector('iframe')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Run the agent in' })).toBeNull();
  });

  it('says so when a retrieval is already running', async () => {
    show('a-site');
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'oIDE site', level: 2 });
    refreshError = '[busy] Retrieving already';
    fireEvent.click(screen.getByRole('button', { name: 'Update from claude.ai' }));
    expect((await screen.findByRole('alert')).textContent).toBe('An agent is already retrieving it.');
  });

  it('reloads on artifacts.changed with change "retrieval"', async () => {
    show('a-pending');
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Retrieving from claude.ai' });
    arts = arts.map((a) => (a.id === 'a-pending' ? { ...a, retrieval: { ...a.retrieval!, status: 'failed' as const, error: reason } } : a));
    emit('artifacts.changed', { id: 'a-pending', change: 'retrieval', version: 0 });
    expect(await screen.findByRole('heading', { name: 'Retrieval failed', level: 3 })).toBeTruthy();
    expect(within(await cardOf(/Pricing calculator/)).getByText('Retrieval failed')).toBeTruthy();
  });

  it('shows the retrieval status in place of the editors when opened with no files', async () => {
    show('a-pending');
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'Retrieving from claude.ai' });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    const viewer = await screen.findByRole('region', { name: 'Pricing calculator (open)' });
    expect(within(viewer).getByRole('heading', { name: 'Retrieving from claude.ai' })).toBeTruthy();
    expect(within(viewer).getByText(/no files yet/)).toBeTruthy();
    expect(within(viewer).queryByRole('radiogroup', { name: 'View' })).toBeNull();
    expect(within(viewer).queryByRole('complementary', { name: 'Agent' })).toBeNull();
    expect(within(viewer).queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('Broken imports', () => {
  const link = 'https://claude.ai/artifact/MyEmjmATV3mpUv6SZmFj4T';
  const broken = meta('a-broken', 'Pricing page', 'doc', 'oide', { importedFrom: link, brokenImport: true });
  const stub = `Imported from ${link}. oIDE cannot fetch claude.ai artifacts: open the link, copy the artifact's code and paste it here to keep a local copy.\n`;
  const base = invoke.getMockImplementation()!;
  let current = broken;

  beforeEach(() => {
    current = broken;
    invoke.mockImplementation(async (command: string, input: unknown) => {
      switch (command) {
        case 'artifacts.list':
          return [current, ...list];
        case 'artifacts.get':
          if ((input as { id: string }).id === 'a-broken') return { meta: current, content: stub, uses: [], versions: [{ version: 1, ts: now, author: 'user' }] };
          return base(command, input);
        case 'artifacts.refresh':
          current = { ...current, retrieval: { status: 'retrieving', agentId: 'ag-r', trigger: 'import', startedAt: now } };
          return current;
        case 'artifacts.importFiles':
          return meta('a-fixed', 'Pricing page', 'design', 'oide', { importedFrom: link });
        case 'artifacts.delete':
          return { ok: true };
        case 'dialog.pickArtifactFiles':
          return ['C:\\Downloads\\pricing.html', 'C:\\Downloads\\site.css'];
        default:
          return base(command, input);
      }
    });
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-broken' } }, back: [], forward: [] });
  });
  afterEach(() => invoke.mockImplementation(base));

  it('marks the card with a badge (text and icon) and offers an agent, files or Delete, no paste box', async () => {
    render(<ArtifactsScreen />);
    const card = await cardOf(/Pricing page/);
    expect(within(card).getByText('Import has no content')).toBeTruthy();
    expect(card.querySelector('svg')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'This import has no content', level: 3 })).toBeTruthy();
    expect(screen.getByText(/An older oIDE saved only the link/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retrieve with an agent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose files…' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Delete' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('textbox', { name: /Paste/ })).toBeNull();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('Retrieve with an agent starts a retrieval and shows it in place of the panel', async () => {
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'This import has no content' });
    fireEvent.click(screen.getByRole('button', { name: 'Retrieve with an agent' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.refresh', { id: 'a-broken' }));
    expect(await screen.findByRole('heading', { name: 'Retrieving from claude.ai' })).toBeTruthy();
  });

  it('imports chosen files as a new artifact with the link, then deletes the empty one', async () => {
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'This import has no content' });
    fireEvent.click(screen.getByRole('button', { name: 'Choose files…' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.delete', { id: 'a-broken' }));
    expect(invoke).toHaveBeenCalledWith('dialog.pickArtifactFiles', { folder: false });
    expect(invoke).toHaveBeenCalledWith('artifacts.importFiles', { filePaths: ['C:\\Downloads\\pricing.html', 'C:\\Downloads\\site.css'], url: link, title: 'Pricing page', projectId: 'oide', location: 'repo' });
    const order = invoke.mock.calls.map((c) => c[0]);
    expect(order.indexOf('artifacts.importFiles')).toBeLessThan(order.indexOf('artifacts.delete'));
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-fixed' } }));
  });

  it('keeps the empty import when it changed while the files were being imported (an agent wrote it)', async () => {
    const real = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command: string, input: unknown) => {
      if (command === 'artifacts.importFiles') {
        current = meta('a-broken', 'Pricing page', 'doc', 'oide', { importedFrom: link, version: 2 });
        return meta('a-fixed', 'Pricing page', 'design', 'oide', { importedFrom: link });
      }
      if (command === 'artifacts.get' && (input as { id: string }).id === 'a-broken') return { meta: current, content: '# Real', uses: [], versions: [] };
      return real(command, input);
    });
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'This import has no content' });
    fireEvent.click(screen.getByRole('button', { name: 'Choose files…' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.importFiles', expect.objectContaining({ title: 'Pricing page' })));
    await waitFor(() => expect(invoke.mock.calls.filter((c) => c[0] === 'artifacts.get' && (c[1] as { id: string }).id === 'a-broken').length).toBeGreaterThan(1));
    expect(invoke).not.toHaveBeenCalledWith('artifacts.delete', expect.anything());
  });

  it('an old chat link is neither retrieved nor carried over to the replacement', async () => {
    const chat = 'https://claude.ai/chat/0f8fad5b-d9cb-469f-a165-70867728950e';
    current = meta('a-broken', 'Pricing page', 'doc', 'oide', { importedFrom: chat, brokenImport: true });
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'This import has no content' });
    expect(screen.queryByRole('button', { name: 'Retrieve with an agent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Choose files…' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.importFiles', { filePaths: ['C:\\Downloads\\pricing.html', 'C:\\Downloads\\site.css'], title: 'Pricing page', projectId: 'oide', location: 'repo' }));
  });

  it('opens the panel in the viewer with its first action focused', async () => {
    render(<ArtifactsScreen />);
    await screen.findByRole('heading', { name: 'This import has no content' });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Pricing page (open)' })).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retrieve with an agent' }));
    expect(screen.queryByRole('radio', { name: 'Preview' })).toBeNull();
  });
});

describe('React designs', () => {
  const base = invoke.getMockImplementation()!;
  const react = "import React from 'react';\nexport default function App() {\n  return <main>Hi</main>;\n}\n";
  const design = meta('a-react', 'Pricing app', 'design', 'oide', { entry: 'App.jsx', version: 2 });
  afterEach(() => invoke.mockImplementation(base));

  const historyMock = (pastUrl: boolean) => async (command: string, input: unknown) => {
    switch (command) {
      case 'artifacts.list':
        return [design];
      case 'artifacts.get':
        return { meta: design, content: react, uses: [], versions: [{ version: 2, ts: now, author: 'user' }, { version: 1, ts: now - 1000, author: 'user' }] };
      case 'artifacts.previewUrl': {
        const v = (input as { version?: number }).version;
        if (v === undefined) return { url: 'oide-artifact://a-react/index.html' };
        if (!pastUrl) throw Object.assign(new Error('no'), { code: 'invalid_input' });
        return { url: `oide-artifact://a-react/__oide/v/${v}/index.html` };
      }
      case 'artifacts.readVersion':
        return { content: `${react}// v1` };
      default:
        return base(command, input);
    }
  };

  it('previews a past version from History by its read-only URL (ADR 0048), so React versions render', async () => {
    invoke.mockImplementation(historyMock(true));
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-react' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    // The detail pane's preview (the grid card shows a snapshot image from artifacts.thumbnail, no frame).
    const pane = () => screen.getByRole('complementary', { name: 'Artifact details' });
    await waitFor(() => expect(pane().querySelector('iframe')?.getAttribute('src')).toBe('oide-artifact://a-react/index.html'));
    fireEvent.click(screen.getByRole('button', { name: /^v1 ·/ }));
    await waitFor(() => expect(pane().querySelector('iframe')?.getAttribute('src')).toBe('oide-artifact://a-react/__oide/v/1/index.html'));
    expect(invoke).toHaveBeenCalledWith('artifacts.previewUrl', { id: 'a-react', version: 1 });
    expect(pane().querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(document.querySelector('iframe[srcdoc]')).toBeNull();
    // Back to latest loads the current version's URL again.
    fireEvent.click(screen.getByRole('button', { name: 'Back to latest' }));
    await waitFor(() => expect(pane().querySelector('iframe')?.getAttribute('src')).toBe('oide-artifact://a-react/index.html'));
  });

  it('shows a notice instead of old React source when main serves no URL for the version', async () => {
    invoke.mockImplementation(historyMock(false));
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-react' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    const pane = () => screen.getByRole('complementary', { name: 'Artifact details' });
    await waitFor(() => expect(pane().querySelector('iframe')?.getAttribute('src')).toBe('oide-artifact://a-react/index.html'));
    fireEvent.click(screen.getByRole('button', { name: /^v1 ·/ }));
    expect(await screen.findByText("v1 of a React design can't be previewed here. Use Compare to see its code.")).toBeTruthy();
    // React source never goes into srcdoc.
    expect(document.querySelector('iframe[srcdoc]')).toBeNull();
    expect(pane().querySelector('iframe')).toBeNull();
  });
});

describe('draft store subscription', () => {
  it('a screen watching the draft ids does not re-render on each keystroke', () => {
    let renders = 0;
    renderHook(() => {
      renders++;
      return useArtifactDrafts(draftIdsKey);
    });
    const d = { baseVersion: 1, baseContent: 'a', baseline: 'a', entry: 'x', draft: 'a1' };
    act(() => useArtifactDrafts.getState().set('a-doc', d));
    const afterFirst = renders;
    act(() => useArtifactDrafts.getState().set('a-doc', { ...d, draft: 'a12' }));
    act(() => useArtifactDrafts.getState().set('a-doc', { ...d, draft: 'a123' }));
    expect(renders).toBe(afterFirst);
    act(() => useArtifactDrafts.getState().set('a-board', d));
    expect(renders).toBe(afterFirst + 1);
  });
});

describe('Whiteboard › Turn into a design…', () => {
  const base = invoke.getMockImplementation()!;
  afterEach(() => invoke.mockImplementation(base));
  const made = meta('a-made', 'Session lifecycle design', 'design', 'oide', { entry: 'index.html' });
  const started = agent('ag-made', 'running', { title: 'Make Session lifecycle design', artifactId: 'a-made', workIn: 'artifact-folder' });

  function answer() {
    let created = false;
    invoke.mockImplementation(async (command: string, input: unknown) => {
      if (command === 'artifacts.create') {
        created = true;
        return made;
      }
      if (command === 'artifacts.startAgent') return started;
      if (command === 'artifacts.list') return created ? [...list, made] : list;
      if (command === 'artifacts.get' && (input as { id: string }).id === 'a-made') return { meta: made, content: '<p>…</p>', uses: [], versions: [{ version: 1, ts: now, author: 'user' }] };
      return base(command, input);
    });
  }
  const calls = (name: string) => invoke.mock.calls.filter(([c]) => c === name).map(([, input]) => input as Record<string, unknown>);
  async function openBoard() {
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-board', open: true } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    const view = await screen.findByRole('region', { name: /Session lifecycle \(open\)/ });
    fireEvent.click(await within(view).findByRole('button', { name: 'stub: loaded' }));
    return view;
  }
  const item = (view: HTMLElement) => {
    fireEvent.click(within(view).getByRole('button', { name: 'More actions for Session lifecycle' }));
    return screen.getByRole('menuitem', { name: /Turn into a design/ });
  };

  it('creates a design in the same project and location and starts its agent with the whiteboard as an image and its id', async () => {
    answer();
    const view = await openBoard();
    fireEvent.click(item(view));

    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    expect(whiteboardPng).toHaveBeenCalledWith('{"elements":[]}');
    expect(calls('artifacts.create')).toEqual([{ title: 'Session lifecycle design', kind: 'design', projectId: 'oide', location: 'repo', from: 'whiteboard' }]);
    const start = calls('artifacts.startAgent')[0]!;
    expect(start).toMatchObject({ id: 'a-made', projectId: 'oide', attachments: [{ kind: 'image', mediaType: 'image/png', name: 'whiteboard.png' }] });
    expect(start.text).toContain('a-board');
    expect(start.text).toMatch(/wireframe/);

    // The new design opens on its Agent panel, with that conversation.
    expect(await screen.findByRole('region', { name: /Session lifecycle design \(open\)/ })).toBeTruthy();
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
  });

  it('waits for unsaved whiteboard edits to be saved: the agent reads the saved version', async () => {
    answer();
    const view = await openBoard();
    fireEvent.click(within(view).getByRole('button', { name: 'stub: draw' }));
    const turn = item(view);
    expect(turn.getAttribute('aria-disabled') === 'true' || (turn as HTMLButtonElement).disabled).toBe(true);
    expect(turn.getAttribute('title')).toMatch(/Save the whiteboard first/);
    fireEvent.click(turn);
    expect(calls('artifacts.create')).toEqual([]);
  });
});

describe('Move to repository… / Move to Personal… (screen-artifacts.md › Move between Personal and the repository)', () => {
  const mine = meta('a-mine', 'Checkout', 'design', 'oide', { location: 'app-data', version: 3, entry: 'index.html' });
  const team = meta('b-team', 'Team backlog', 'board', 'oide', { entry: 'board.json' });
  const pending = meta('a-pending', 'Pricing calculator', 'design', 'oide', {
    version: 0,
    importedFrom: 'https://claude.ai/artifact/NFaggV4JC9X6prTgKhobKm',
    retrieval: { status: 'retrieving', agentId: 'ag-r', trigger: 'import', startedAt: now },
  });
  const base = invoke.getMockImplementation()!;
  let arts: ArtifactMeta[];
  let refuse: string | null;
  beforeEach(() => {
    arts = [...list, mine, team, pending];
    refuse = null;
    invoke.mockImplementation(async (command: string, input: unknown) => {
      const i = input as { id: string; location?: 'repo' | 'app-data'; projectId?: string };
      const find = () => arts.find((a) => a.id === i.id)!;
      switch (command) {
        case 'artifacts.list':
          return arts;
        case 'artifacts.get': {
          const m = find();
          if (m.kind === 'board') return { meta: m, content: serializeBoard(defaultBoard()), uses: [], versions: [{ version: 1, ts: now, author: 'user' }] };
          return { meta: m, content: m.version ? '<p>hi</p>' : '', uses: [], versions: m.version ? [{ version: m.version, ts: now, author: 'user' }] : [] };
        }
        case 'artifacts.move': {
          if (refuse) throw new Error(refuse);
          const m = { ...find(), location: i.location!, ...(i.projectId ? { projectId: i.projectId } : {}) };
          arts = arts.map((a) => (a.id === m.id ? m : a));
          queueMicrotask(() => emit('artifacts.changed', { id: m.id, change: 'moved', version: m.version }));
          return m;
        }
        case 'artifacts.commit':
          return {
            commit: { sha: 'abc1234def', message: 'Add Checkout', author: 'me', ts: now },
            state: { committable: true, changes: 0, folder: '.oide/artifacts/a-mine', branch: 'main' },
          };
        default:
          return base(command, input);
      }
    });
  });
  afterEach(() => invoke.mockImplementation(base));

  const calls = (name: string) => invoke.mock.calls.filter(([c]) => c === name).map(([, input]) => input as Record<string, unknown>);
  async function open(id: string, title: RegExp) {
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: id, open: true } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    return screen.findByRole('region', { name: title });
  }
  const menuItems = (view: HTMLElement, title: string) => {
    fireEvent.click(within(view).getByRole('button', { name: `More actions for ${title}` }));
    return screen.getAllByRole('menuitem');
  };
  const toasts = () => useUi.getState().toasts;

  it('a Personal design offers Move to repository…; it moves, the header says in the repo, and the toast commits it', async () => {
    const view = await open('a-mine', /Checkout \(open\)/);
    expect(within(view).getByText('Design · oide · personal · v3')).toBeTruthy();
    const items = menuItems(view, 'Checkout').map((m) => m.textContent);
    expect(items).toContain('Move to repository…');
    expect(items).not.toContain('Move to Personal…');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to repository…' }));

    const dialog = await screen.findByRole('dialog', { name: 'Move Checkout to the repository?' });
    expect(within(dialog).getByText('.oide/artifacts/a-mine/')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('artifacts.move')).toEqual([{ id: 'a-mine', location: 'repo' }]);
    expect(await within(view).findByText('Design · oide · in the repo · v3')).toBeTruthy();

    const moved = toasts().find((t) => t.message.startsWith('Moved Checkout'))!;
    expect(moved.message).toBe('Moved Checkout to .oide/artifacts/a-mine/ in oide. Commit it to share it with your team.');
    expect(moved.action?.label).toBe('Commit');
    act(() => moved.action!.run());
    await waitFor(() => expect(calls('artifacts.commit')).toEqual([{ id: 'a-mine' }]));
    await waitFor(() => expect(toasts().map((t) => t.message)).toContain('Committed Checkout: abc1234 Add Checkout'));
    // The menu follows: the artifact is in the repository now.
    expect(menuItems(view, 'Checkout').map((m) => m.textContent)).toContain('Move to Personal…');
  });

  it('a repo doc offers Move to Personal…; it moves and the toast says the removal waits in Source Control', async () => {
    const view = await open('a-doc', /Webhook retry design \(open\)/);
    expect(within(view).getByText('Doc · billing-api · in the repo · v1')).toBeTruthy();
    const items = menuItems(view, 'Webhook retry design').map((m) => m.textContent);
    expect(items).toContain('Move to Personal…');
    expect(items).not.toContain('Move to repository…');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Personal…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move Webhook retry design to Personal?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));

    await waitFor(() => expect(calls('artifacts.move')).toEqual([{ id: 'a-doc', location: 'app-data' }]));
    expect(await within(view).findByText('Doc · billing-api · personal · v1')).toBeTruthy();
    expect(toasts().map((t) => t.message)).toContain('Moved Webhook retry design to Personal. The removal of .oide/artifacts/a-doc/ waits in Source Control until you commit it.');
  });

  it('is disabled, with why, while one of its agents works; a refusal from main shows in the dialog', async () => {
    useAgents.setState({ byId: { 'ag-w': agent('ag-w', 'running', { title: 'Polish Checkout', artifactId: 'a-mine', workIn: 'artifact-folder' }) }, order: ['ag-w'], loaded: true });
    const view = await open('a-mine', /Checkout \(open\)/);
    menuItems(view, 'Checkout');
    const item = screen.getByRole('menuitem', { name: 'Move to repository…' });
    expect(item.getAttribute('aria-disabled') === 'true' || (item as HTMLButtonElement).disabled).toBe(true);
    expect(item.getAttribute('title')).toBe('Polish Checkout is still working on this artifact. Move it once its turn ends.');
    fireEvent.click(item);
    expect(screen.queryByRole('dialog')).toBeNull();

    // Its turn ended: the item works; main still refuses (another window started one meanwhile).
    act(() => useAgents.setState({ byId: { 'ag-w': agent('ag-w', 'ready-for-review', { title: 'Polish Checkout', artifactId: 'a-mine', workIn: 'artifact-folder' }) } }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    menuItems(view, 'Checkout');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to repository…' }));
    refuse = '[busy] Polish Checkout is still working on this artifact. Move it once its turn ends.';
    const dialog = await screen.findByRole('dialog', { name: 'Move Checkout to the repository?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Polish Checkout is still working on this artifact. Move it once its turn ends.');
    expect(screen.getByRole('dialog', { name: 'Move Checkout to the repository?' })).toBeTruthy();
  });

  it('is not offered on a linked artifact with no files yet, still being retrieved', async () => {
    const view = await open('a-pending', /Pricing calculator \(open\)/);
    const items = menuItems(view, 'Pricing calculator').map((m) => m.textContent);
    expect(items).toContain('Rename');
    expect(items.some((t) => t?.startsWith('Move to'))).toBe(false);
  });

  it('a kanban board moves from its own More actions and keeps its cards', async () => {
    const view = await open('b-team', /Team backlog \(open\)/);
    const before = (await within(view).findAllByRole('heading', { level: 3 })).map((h) => h.textContent);
    menuItems(view, 'Team backlog');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Personal…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move Team backlog to Personal?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(calls('artifacts.move')).toEqual([{ id: 'b-team', location: 'app-data' }]));
    await waitFor(() => expect(within(view).getByText(/^Board · oide · personal · v1/)).toBeTruthy());
    expect(within(view).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(before);
  });
});

describe('Folders (screen-artifacts.md › Folders)', () => {
  // Clients › Acme, and Sprint 2 at the top. The doc is in Acme, the whiteboard in Clients, the design at the root.
  const folder = (id: string, name: string, parentId?: string) => ({ id, name, createdAt: now, ...(parentId ? { parentId } : {}) });
  let folders: Array<ReturnType<typeof folder>>;
  let placement: Record<string, string>;
  let placeFails = false;
  /** Artifacts deleted with a folder (main's list leaves them out); busy ones, as main reports them. */
  const removed = new Set<string>();
  let busyInside: Array<{ id: string; title: string; reason: string }> = [];
  const base = invoke.getMockImplementation()!;
  /** A folder and every folder below it. */
  const treeOf = (id: string): string[] => [id, ...folders.filter((f) => f.parentId === id).flatMap((f) => treeOf(f.id))];
  beforeEach(() => {
    placeFails = false;
    removed.clear();
    busyInside = [];
    // Other tests add boards to the library: this one starts from the three artifacts.
    list.splice(3);
    folders = [folder('f-clients', 'Clients'), folder('f-acme', 'Acme', 'f-clients'), folder('f-s2', 'Sprint 2')];
    placement = { 'a-doc': 'f-acme', 'a-board': 'f-clients' };
    invoke.mockImplementation(async (command: string, input: unknown) => {
      switch (command) {
        // A new array each time, as from main (the base answer is the one array other tests push to).
        case 'artifacts.list':
          return list.filter((a) => !removed.has(a.id));
        case 'artifacts.folders':
          return { folders: [...folders], placement: { ...placement } };
        case 'artifacts.folderCreate': {
          const i = input as { name: string; parentId?: string };
          const taken = (n: string) => folders.some((f) => (f.parentId ?? undefined) === i.parentId && f.name.toLowerCase() === n.toLowerCase());
          let name = i.name;
          for (let k = 2; taken(name); k++) name = `${i.name} ${k}`;
          const made = folder(`f-new-${folders.length}`, name, i.parentId);
          folders.push(made);
          return made;
        }
        case 'artifacts.folderRename': {
          const { id, name } = input as { id: string; name: string };
          const f = folders.find((x) => x.id === id)!;
          if (folders.some((x) => x.id !== id && x.parentId === f.parentId && x.name.toLowerCase() === name.toLowerCase())) throw new Error(`[conflict] There is already a folder named "${name}" here.`);
          f.name = name;
          return { ...f };
        }
        case 'artifacts.place': {
          const { ids, folderId } = input as { ids: string[]; folderId: string | null };
          if (placeFails) throw new Error('[internal] the database is locked');
          for (const id of ids) {
            if (folderId) placement[id] = folderId;
            else delete placement[id];
          }
          return { ok: true };
        }
        case 'artifacts.folderMove': {
          const { id, parentId } = input as { id: string; parentId: string | null };
          const i = folders.findIndex((f) => f.id === id);
          folders[i] = folder(id, folders[i]!.name, parentId ?? undefined);
          return { ...folders[i] };
        }
        case 'artifacts.folderContents': {
          // As main: the whole subtree, in every project.
          const tree = treeOf((input as { id: string }).id);
          const inside = list.filter((a) => !removed.has(a.id) && tree.includes(placement[a.id] ?? ''));
          return {
            artifacts: inside.length,
            folders: tree.length - 1,
            repoArtifacts: inside.filter((a) => a.location === 'repo').length,
            titles: inside.map((a) => a.title).slice(0, 10),
            busy: busyInside,
          };
        }
        case 'artifacts.folderDelete': {
          // As main: everything in it goes, its artifacts and its folders.
          const tree = treeOf((input as { id: string }).id);
          let n = 0;
          for (const [art, at] of Object.entries(placement))
            if (tree.includes(at)) {
              n++;
              removed.add(art);
              delete placement[art];
            }
          folders = folders.filter((x) => !tree.includes(x.id));
          return { deletedArtifacts: n, deletedFolders: tree.length, failed: [] };
        }
        default:
          return base(command, input);
      }
    });
  });
  afterEach(() => invoke.mockImplementation(base));

  const router = () => useRouter.getState();
  /** The grid's tiles and cards in order: a folder by its name, an artifact by its title. */
  const tiles = () =>
    within(grid())
      .getAllByRole('button')
      .map((b) => (b.dataset.folderId ? `folder:${b.querySelector('.font-semibold')?.textContent}` : b.querySelector('span')?.textContent));
  const tile = (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}, folder`) });
  const crumbs = () => within(screen.getByRole('navigation', { name: 'Folder' })).getAllByRole('button');

  it('shows the folder tiles before the artifacts, with counts that follow the project filter', async () => {
    render(<ArtifactsScreen />);
    await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
    expect(await tile('Clients')).toHaveProperty('textContent', 'Clients2 artifacts');
    expect((await tile('Sprint 2')).textContent).toContain('0 artifacts');
    // The root's breadcrumb is the root alone, and current.
    expect(crumbs().map((b) => [b.textContent, b.getAttribute('aria-current')])).toEqual([['Artifacts', 'page']]);

    // Another project scope: the folders stay, the counts change.
    act(() => useScope.setState({ scope: 'billing-api' }));
    await waitFor(() => expect((screen.getByRole('button', { name: /^Clients, folder/ }) as HTMLElement).textContent).toContain('1 artifact'));
    expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2']);
  });

  it('a double-click or Enter on a tile opens the folder; the breadcrumb goes back to a parent', async () => {
    render(<ArtifactsScreen />);
    fireEvent.doubleClick(await tile('Clients'));
    await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
    expect(router().route).toEqual({ screen: 'artifacts', params: { folderId: 'f-clients' } });

    fireEvent.keyDown(await tile('Acme'), { key: 'Enter' });
    await waitFor(() => expect(tiles()).toEqual(['Webhook retry design']));
    expect(crumbs().map((b) => b.textContent)).toEqual(['Artifacts', 'Clients', 'Acme']);
    expect(crumbs()[2]!.getAttribute('aria-current')).toBe('page');
    expect(crumbs()[1]!.getAttribute('aria-current')).toBeNull();

    fireEvent.click(crumbs()[1]!);
    await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
    fireEvent.click(crumbs()[0]!);
    await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
  });

  it('Back returns to the previous folder and Forward steps in again; a folder that is gone is the root', async () => {
    render(<ArtifactsScreen />);
    fireEvent.doubleClick(await tile('Clients'));
    fireEvent.doubleClick(await tile('Acme'));
    await waitFor(() => expect(tiles()).toEqual(['Webhook retry design']));
    act(() => router().goBack());
    await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
    act(() => router().goForward());
    await waitFor(() => expect(tiles()).toEqual(['Webhook retry design']));

    // Acme deleted elsewhere: the route falls back to the root, without an error.
    folders = folders.filter((f) => f.id !== 'f-acme');
    delete placement['a-doc'];
    emit('artifacts.changed', { change: 'folders' });
    await waitFor(() => expect(router().route).toEqual({ screen: 'artifacts', params: {} }));
    await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2', 'Webhook retry design']));
    expect(useUi.getState().toasts).toEqual([]);
  });

  it('opening an artifact keeps its folder: closing it returns there', async () => {
    useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-clients' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    fireEvent.doubleClick(await cardOf(/Session lifecycle/));
    expect(router().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-board', open: true, folderId: 'f-clients' } });
    act(() => router().goBack());
    await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
  });

  it('a search looks through every folder and shows where each match is', async () => {
    useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-s2' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    expect(await screen.findByText('This folder is empty.')).toBeTruthy();
    expect(screen.getByText('Drag artifacts here or create one.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search artifacts'), { target: { value: 'e' } });
    await waitFor(() => expect(tiles()).toEqual(['Main window v2', 'Webhook retry design', 'Session lifecycle']));
    expect(screen.getByRole('navigation', { name: 'Folder' }).textContent).toBe('Results in all folders');
    expect(within(await cardOf(/Webhook retry design/)).getByText('Clients › Acme')).toBeTruthy();
    expect(within(await cardOf(/Session lifecycle/)).getByText('Clients')).toBeTruthy();
    expect((await cardOf(/Main window v2/)).textContent).not.toContain('›');
  });

  it('New folder creates one in the current folder, in rename mode: Enter saves, Esc cancels, an empty name is refused', async () => {
    useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-clients' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    await tile('Acme');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    const field = (await screen.findByRole('textbox', { name: 'Folder name' })) as HTMLInputElement;
    expect(invoke).toHaveBeenCalledWith('artifacts.folderCreate', { name: 'New folder', parentId: 'f-clients' });
    expect(field.value).toBe('New folder');
    expect(document.activeElement).toBe(field);

    fireEvent.change(field, { target: { value: '  ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toBe('Give the folder a name.');
    // A name taken by a sibling: main refuses it, and the field says why.
    fireEvent.change(field, { target: { value: 'acme' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toBe('There is already a folder named "acme" here.');
    fireEvent.change(field, { target: { value: 'Contracts' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Folder name' })).toBeNull());
    expect(invoke).toHaveBeenCalledWith('artifacts.folderRename', { id: 'f-new-3', name: 'Contracts' });
    expect(tiles()).toEqual(['folder:Acme', 'folder:Contracts', 'Session lifecycle']);

    // A second one is "New folder" again here (main numbers a taken name); Esc keeps the name it was made with.
    invoke.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    const second = (await screen.findByRole('textbox', { name: 'Folder name' })) as HTMLInputElement;
    fireEvent.change(second, { target: { value: 'Drafts' } });
    fireEvent.keyDown(second, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Folder name' })).toBeNull());
    expect(invoke.mock.calls.filter(([c]) => c === 'artifacts.folderRename')).toEqual([]);
    expect(tiles()).toEqual(['folder:Acme', 'folder:Contracts', 'folder:New folder', 'Session lifecycle']);
    expect(document.activeElement).toBe(await tile('New folder'));
  });

  it('numbers a taken name: a second New folder at the root is New folder 2', async () => {
    folders.push(folder('f-nf', 'New folder'));
    render(<ArtifactsScreen />);
    await tile('Clients');
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    expect(((await screen.findByRole('textbox', { name: 'Folder name' })) as HTMLInputElement).value).toBe('New folder 2');
    expect(invoke).toHaveBeenCalledWith('artifacts.folderCreate', { name: 'New folder' });
  });

  describe('Sort and the folder shown last (screen-artifacts.md › Sort and the last folder)', () => {
    /** The app's screen switch, reduced to Artifacts and a stand-in for any other screen. */
    function Routed() {
      const id = useRouter((s) => s.route.screen);
      return id === 'artifacts' ? <ArtifactsScreen /> : <div data-testid={`screen-${id}`} />;
    }
    const sortSelect = () => screen.getByLabelText('Sort') as HTMLSelectElement;
    const stored = () => JSON.parse(localStorage.getItem(ARTIFACTS_VIEW_KEY) ?? 'null');

    it('changing the sort reorders the cards while folders stay first, by name', async () => {
      placement = {};
      render(<ArtifactsScreen />);
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2', 'Webhook retry design', 'Session lifecycle']));
      expect(sortSelect().value).toBe('edited');
      expect([...sortSelect().options].map((o) => o.textContent)).toEqual(['Last edited', 'Name', 'Kind', 'Created']);

      fireEvent.change(sortSelect(), { target: { value: 'name' } });
      expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2', 'Session lifecycle', 'Webhook retry design']);
      fireEvent.change(sortSelect(), { target: { value: 'kind' } });
      expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2', 'Webhook retry design', 'Session lifecycle']);
      fireEvent.change(sortSelect(), { target: { value: 'created' } });
      expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2', 'Session lifecycle', 'Webhook retry design']);
      expect(stored()).toEqual({ sort: 'created', folderId: null });

      // Search results follow the sort too.
      fireEvent.change(sortSelect(), { target: { value: 'name' } });
      fireEvent.change(screen.getByLabelText('Search artifacts'), { target: { value: 'e' } });
      expect(tiles()).toEqual(['Main window v2', 'Session lifecycle', 'Webhook retry design']);
    });

    it('remounting the screen (the rail, Ctrl+K, a restart) restores the last folder and sort', async () => {
      const { unmount } = render(<Routed />);
      fireEvent.doubleClick(await tile('Clients'));
      await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
      fireEvent.change(sortSelect(), { target: { value: 'name' } });
      await waitFor(() => expect(stored()).toEqual({ sort: 'name', folderId: 'f-clients' }));

      // Away to the Wall, and back from the rail: a route naming no folder.
      act(() => router().navigate('wall'));
      expect(screen.getByTestId('screen-wall')).toBeTruthy();
      act(() => router().navigate('artifacts', {}));
      await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
      expect(router().route).toEqual({ screen: 'artifacts', params: { folderId: 'f-clients' } });
      expect(sortSelect().value).toBe('name');

      // After a restart the view comes from storage.
      unmount();
      const saved = localStorage.getItem(ARTIFACTS_VIEW_KEY)!;
      useArtifactsView.getState().reset();
      localStorage.setItem(ARTIFACTS_VIEW_KEY, saved);
      useArtifactsView.setState(readArtifactsView());
      useRouter.setState({ route: { screen: 'artifacts', params: {} }, back: [], forward: [] });
      render(<Routed />);
      await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
      expect(sortSelect().value).toBe('name');
    });

    it('Back to the root grid stays at the root', async () => {
      render(<Routed />);
      fireEvent.doubleClick(await tile('Clients'));
      await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
      act(() => router().goBack());
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
      act(() => router().navigate('wall'));
      act(() => router().goBack());
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
      expect(router().route).toEqual({ screen: 'artifacts', params: {} });
    });

    it('a remembered folder deleted since falls back to the root', async () => {
      useArtifactsView.getState().setFolder('f-gone');
      render(<ArtifactsScreen />);
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
      await waitFor(() => expect(router().route).toEqual({ screen: 'artifacts', params: {} }));
      await waitFor(() => expect(useArtifactsView.getState().folderId).toBeNull());
      expect(useUi.getState().toasts).toEqual([]);
    });

    it("a route naming an artifact opens that artifact's folder, not the remembered one", async () => {
      useArtifactsView.getState().setFolder('f-s2');
      useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-doc' } }, back: [], forward: [] });
      render(<ArtifactsScreen />);
      await waitFor(() => expect(tiles()).toEqual(['Webhook retry design']));
      expect(crumbs().map((b) => b.textContent)).toEqual(['Artifacts', 'Clients', 'Acme']);
      expect((await cardOf(/Webhook retry design/)).getAttribute('aria-pressed')).toBe('true');
      await waitFor(() => expect(useArtifactsView.getState().folderId).toBe('f-acme'));
    });

    it('kind tabs count the matches in the current folder', async () => {
      useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-clients' } }, back: [], forward: [] });
      render(<ArtifactsScreen />);
      await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
      expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['All 1', 'Designs 0', 'Docs 0', 'Research 0', 'Whiteboards 1', 'Boards 0']);
    });
  });

  it('a new artifact made inside a folder lands in it', async () => {
    useScope.setState({ scope: 'oide' });
    useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-s2' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    await screen.findByText('This folder is empty.');
    fireEvent.click(screen.getByRole('button', { name: '+ New artifact' }));
    const dialog = await screen.findByRole('dialog', { name: 'New artifact' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Title' }), { target: { value: 'Sprint notes' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.place', { ids: ['b-created'], folderId: 'f-s2' }));
    emit('artifacts.changed', { id: 'b-created', change: 'created' });
    await waitFor(() => expect(tiles()).toEqual(['Sprint notes']));
    expect(router().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b-created', folderId: 'f-s2' } });
  });

  it("Research… next to New artifact opens Research with an agent in the current folder and the scope's project, then opens the record on its research conversation", async () => {
    const base = invoke.getMockImplementation()!;
    const record = meta('r-sso', 'Research: Should we add SSO?', 'doc', 'oide', { research: { question: 'Should we add SSO?' } });
    invoke.mockImplementation(async (command: string, input: unknown) => {
      if (command === 'settings.forProject') return { defaultMode: 'auto', presetId: 'preset-none', techniques: [] };
      if (command === 'artifacts.startResearch') {
        list.push(record);
        placement['r-sso'] = (input as { folderId: string }).folderId;
        return { meta: record, agent: agent('ag-research', 'running', { title: record.title, artifactId: 'r-sso', purpose: 'research', workIn: 'artifact-folder' }) };
      }
      return base(command, input);
    });
    useScope.setState({ scope: 'oide' });
    useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-s2' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    await screen.findByText('This folder is empty.');
    fireEvent.click(screen.getByRole('button', { name: 'Research…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Research with an agent' });
    // The scope's project: no Project field; the line says which project it reads.
    expect(within(dialog).queryByLabelText('Project')).toBeNull();
    expect(within(dialog).getByTestId('research-reach').textContent).toMatch(/^It reads oide read-only/);
    fireEvent.change(within(dialog).getByLabelText('Question'), { target: { value: 'Should we add SSO?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start research' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('artifacts.startResearch', expect.objectContaining({ projectId: 'oide', question: 'Should we add SSO?', folderId: 'f-s2', source: 'artifacts' })),
    );
    await waitFor(() => expect(router().route).toMatchObject({ screen: 'artifacts', params: { artifactId: 'r-sso', open: true } }));
    expect(useArtifactFeedback.getState().conversation['r-sso']).toBe('ag-research');
    expect(screen.queryByRole('dialog', { name: 'Research with an agent' })).toBeNull();
  });

  describe('Right-click menus (screen-artifacts.md › Folders › Context menus)', () => {
    const menu = () => screen.getByRole('menu');
    const items = () => within(menu()).getAllByRole('menuitem').map((m) => m.textContent);
    const item = (name: string) => within(menu()).getByRole('menuitem', { name: new RegExp(`^${name.replace(/[…?]/g, '.')}`) });
    const rightClick = async (title: RegExp) => {
      fireEvent.contextMenu(await cardOf(title), { clientX: 40, clientY: 40 });
      return menu();
    };
    const placeCalls = () => invoke.mock.calls.filter(([c]) => c === 'artifacts.place').map(([, i]) => i);
    let writeText: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    });

    it("a card's menu lists its actions, selects the card, and each item opens its dialog or runs its command", async () => {
      useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-acme' } }, back: [], forward: [] });
      render(<ArtifactsScreen />);
      await rightClick(/Webhook retry design/);
      expect(menu().getAttribute('aria-label')).toBe('Actions for Webhook retry design');
      expect(items()).toEqual(['Open', 'Give to an agent…', 'Rename…F2', 'Move to folder…', 'Move to parent folder', 'Move to Personal…', 'Copy artifact id', 'Delete…Del']);
      expect(router().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', folderId: 'f-acme' } });

      fireEvent.click(item('Rename…'));
      expect(await screen.findByRole('dialog', { name: 'Rename Webhook retry design' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

      await rightClick(/Webhook retry design/);
      fireEvent.click(item('Move to Personal…'));
      expect(await screen.findByRole('dialog', { name: 'Move Webhook retry design to Personal?' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

      await rightClick(/Webhook retry design/);
      fireEvent.click(item('Move to folder…'));
      expect(await screen.findByRole('dialog', { name: 'Move Webhook retry design to a folder' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

      await rightClick(/Webhook retry design/);
      fireEvent.click(item('Delete…'));
      expect(await screen.findByRole('dialog', { name: 'Delete Webhook retry design?' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

      await rightClick(/Webhook retry design/);
      fireEvent.click(item('Copy artifact id'));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('a-doc'));

      // Move to parent folder: from Acme up to Clients, through the menu.
      await rightClick(/Webhook retry design/);
      fireEvent.click(item('Move to parent folder'));
      await waitFor(() => expect(placeCalls()).toEqual([{ ids: ['a-doc'], folderId: 'f-clients', via: 'menu' }]));
      expect(await screen.findByText('This folder is empty.')).toBeTruthy();
      expect(router().route).toEqual({ screen: 'artifacts', params: { folderId: 'f-acme' } });

      // Open, in the folder it went to.
      act(() => router().replace('artifacts', { folderId: 'f-clients' }));
      await rightClick(/Webhook retry design/);
      fireEvent.click(item('Open'));
      expect(router().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', open: true, folderId: 'f-clients' } });
    });

    it('Give to an agent… opens Spawn with the artifact attached', async () => {
      render(<ArtifactsScreen />);
      await rightClick(/Main window v2/);
      fireEvent.click(item('Give to an agent…'));
      expect(router().route).toEqual({ screen: 'spawn', params: { projectId: 'oide', context: [{ kind: 'artifact', id: 'a-design', title: 'Main window v2' }] } });
    });

    it('Move to parent folder is absent at the root; Show in folder is only in search results and opens its folder with the card selected', async () => {
      render(<ArtifactsScreen />);
      await rightClick(/Main window v2/);
      expect(items()).not.toContain('Move to parent folder');
      expect(items()).not.toContain('Show in folder');
      fireEvent.keyDown(item('Open'), { key: 'Escape' });

      fireEvent.change(screen.getByLabelText('Search artifacts'), { target: { value: 'webhook' } });
      await rightClick(/Webhook retry design/);
      fireEvent.click(item('Show in folder'));
      expect(router().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', folderId: 'f-acme' } });
      expect((screen.getByLabelText('Search artifacts') as HTMLInputElement).value).toBe('');
      await waitFor(() => expect(tiles()).toEqual(['Webhook retry design']));
      expect((await cardOf(/Webhook retry design/)).getAttribute('aria-pressed')).toBe('true');
    });

    it('Move to folder… files the artifact where it is picked', async () => {
      render(<ArtifactsScreen />);
      await rightClick(/Main window v2/);
      fireEvent.click(item('Move to folder…'));
      const dialog = await screen.findByRole('dialog', { name: 'Move Main window v2 to a folder' });
      // It is at the root: the root is disabled.
      expect(within(dialog).getByRole('option', { name: 'Artifacts (root)' }).getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(within(dialog).getByRole('option', { name: 'Sprint 2' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(placeCalls()).toEqual([{ ids: ['a-design'], folderId: 'f-s2', via: 'menu' }]);
      expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2']);
      expect(useUi.getState().toasts.map((t) => t.message)).toContain('Moved Main window v2 to Sprint 2');
    });

    it('Move to repository… / Move to Personal… is disabled, with why as its title, while an agent works on the artifact', async () => {
      useAgents.setState({ byId: { 'ag-w': agent('ag-w', 'running', { title: 'Polish the doc', artifactId: 'a-design', workIn: 'artifact-folder' }) }, order: ['ag-w'], loaded: true });
      render(<ArtifactsScreen />);
      await rightClick(/Main window v2/);
      const move = item('Move to Personal…') as HTMLButtonElement;
      expect(move.disabled).toBe(true);
      expect(move.getAttribute('title')).toBe('Polish the doc is still working on this artifact. Move it once its turn ends.');
    });

    it("a folder's menu: Open, New folder inside, Rename, Move to folder…, and Delete folder…", async () => {
      render(<ArtifactsScreen />);
      fireEvent.contextMenu(await tile('Clients'), { clientX: 10, clientY: 10 });
      expect(menu().getAttribute('aria-label')).toBe('Actions for the folder Clients');
      // A top-level folder has no parent folder to move to.
      expect(items()).toEqual(['Open', 'New folder inside', 'RenameF2', 'Move to folder…', 'Delete folder…Del']);
      fireEvent.keyDown(menu(), { key: 'Escape' });

      // Rename (inline) and New folder inside.
      fireEvent.contextMenu(await tile('Clients'));
      fireEvent.click(item('Rename'));
      expect(((await screen.findByRole('textbox', { name: 'Folder name' })) as HTMLInputElement).value).toBe('Clients');
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Folder name' }), { key: 'Escape' });
      fireEvent.contextMenu(await tile('Clients'));
      fireEvent.click(item('New folder inside'));
      await waitFor(() => expect(router().route).toEqual({ screen: 'artifacts', params: { folderId: 'f-clients' } }));
      expect(invoke).toHaveBeenCalledWith('artifacts.folderCreate', { name: 'New folder', parentId: 'f-clients' });
      expect(((await screen.findByRole('textbox', { name: 'Folder name' })) as HTMLInputElement).value).toBe('New folder');
    });

    it('Delete folder… deletes the folder with its artifacts and subfolders, saying how many, in every project', async () => {
      render(<ArtifactsScreen />);
      fireEvent.contextMenu(await tile('Clients'), { clientX: 10, clientY: 10 });
      fireEvent.click(item('Delete folder…'));
      const dialog = await screen.findByRole('dialog', { name: 'Delete Clients?' });
      await waitFor(() => expect(dialog.textContent).toContain('This deletes 2 artifacts and 1 folder in it, in every project. This cannot be undone.'));
      expect(dialog.textContent).toContain('2 are in a repository: their removal waits in Source Control until you commit it.');
      expect(within(within(dialog).getByRole('list', { name: 'To delete' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Webhook retry design', 'Session lifecycle']);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete folder and 2 artifacts' }));
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.folderDelete', { id: 'f-clients' }));
      await waitFor(() => expect(tiles()).toEqual(['folder:Sprint 2', 'Main window v2']));
      expect(useUi.getState().toasts.map((t) => t.message)).toContain('Deleted Clients and 2 artifacts');
    });

    it('deleting the folder you are in (from its breadcrumb) goes to its parent', async () => {
      act(() => router().replace('artifacts', { folderId: 'f-acme' }));
      render(<ArtifactsScreen />);
      await waitFor(() => expect(tiles()).toEqual(['Webhook retry design']));
      const crumb = within(screen.getByRole('navigation', { name: 'Folder' })).getByRole('button', { name: 'Acme' });
      fireEvent.contextMenu(crumb, { clientX: 10, clientY: 10 });
      expect(menu().getAttribute('aria-label')).toBe('Actions for the folder Acme');
      fireEvent.click(item('Delete folder…'));
      const dialog = await screen.findByRole('dialog', { name: 'Delete Acme?' });
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Delete folder and 1 artifact' }));
      await waitFor(() => expect(router().route).toEqual({ screen: 'artifacts', params: { folderId: 'f-clients' } }));
      await waitFor(() => expect(tiles()).toEqual(['Session lifecycle']));
      expect(useUi.getState().toasts.map((t) => t.message)).toContain('Deleted Acme and 1 artifact');
    });

    it("a deleted artifact's Viewer is forgotten: its draft and design edits are cleared and the route no longer names it", async () => {
      act(() => router().replace('artifacts', { folderId: 'f-clients' }));
      render(<ArtifactsScreen />);
      await waitFor(() => expect(tiles()).toEqual(['folder:Acme', 'Session lifecycle']));
      // The doc (in Acme) is the artifact shown, its Viewer was last open with unsaved edits (it would reopen on them).
      act(() => {
        const drafts = useArtifactDrafts.getState();
        drafts.set('a-doc', { baseVersion: 1, baseContent: '# Retry', baseline: '# Retry', entry: 'x', draft: '# Retry, edited' });
        drafts.setDesign('a-doc', { baseVersion: 1, steps: [], redo: [] } as unknown as Parameters<typeof drafts.setDesign>[1]);
        drafts.setLastOpen('a-doc');
        router().replace('artifacts', { artifactId: 'a-doc', folderId: 'f-clients' });
      });
      fireEvent.contextMenu(await tile('Acme'), { clientX: 10, clientY: 10 });
      fireEvent.click(item('Delete folder…'));
      const dialog = await screen.findByRole('dialog', { name: 'Delete Acme?' });
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Delete folder and 1 artifact' }));
      await waitFor(() => expect(router().route).toEqual({ screen: 'artifacts', params: { folderId: 'f-clients' } }));
      const after = useArtifactDrafts.getState();
      expect(after.drafts['a-doc']).toBeUndefined();
      expect(after.design['a-doc']).toBeUndefined();
      expect(after.lastOpenId).toBeNull();
      await waitFor(() => expect(tiles()).toEqual(['Session lifecycle']));
    });

    it('a subfolder moves to its parent folder, or anywhere but inside itself', async () => {
      useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-clients' } }, back: [], forward: [] });
      render(<ArtifactsScreen />);
      fireEvent.contextMenu(await tile('Acme'));
      fireEvent.click(item('Move to folder…'));
      const dialog = await screen.findByRole('dialog', { name: 'Move Acme to a folder' });
      expect(within(dialog).getByRole('option', { name: 'Acme' }).getAttribute('aria-disabled')).toBe('true');
      expect(within(dialog).getByRole('option', { name: 'Clients' }).getAttribute('aria-disabled')).toBe('true');
      fireEvent.keyDown(dialog, { key: 'Escape' });
      fireEvent.contextMenu(await tile('Acme'));
      fireEvent.click(item('Move to parent folder'));
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.folderMove', { id: 'f-acme', parentId: null }));
      await waitFor(() => expect(tiles()).toEqual(['Session lifecycle']));
    });

    it('empty grid space has New artifact… and New folder', async () => {
      render(<ArtifactsScreen />);
      await tile('Clients');
      fireEvent.contextMenu(grid(), { clientX: 5, clientY: 5 });
      expect(menu().getAttribute('aria-label')).toBe('Artifacts');
      expect(items()).toEqual(['New artifact…', 'New folder']);
      fireEvent.click(item('New artifact…'));
      expect(await screen.findByRole('dialog', { name: 'New artifact' })).toBeTruthy();
    });

    it('Shift+F10 and the Menu key open the menu on the focused card', async () => {
      render(<ArtifactsScreen />);
      const card = await cardOf(/Main window v2/);
      card.focus();
      fireEvent.keyDown(card, { key: 'F10', shiftKey: true });
      expect(menu().getAttribute('aria-label')).toBe('Actions for Main window v2');
      await waitFor(() => expect(document.activeElement).toBe(item('Open')));
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.keyDown(await tile('Clients'), { key: 'ContextMenu' });
      expect(menu().getAttribute('aria-label')).toBe('Actions for the folder Clients');
    });

    it('F2 and Delete act on the focused card or tile, and not in the search box', async () => {
      render(<ArtifactsScreen />);
      const search = screen.getByLabelText('Search artifacts');
      fireEvent.keyDown(search, { key: 'F2' });
      fireEvent.keyDown(search, { key: 'Delete' });
      expect(screen.queryByRole('dialog')).toBeNull();

      fireEvent.keyDown(await cardOf(/Main window v2/), { key: 'F2' });
      expect(await screen.findByRole('dialog', { name: 'Rename Main window v2' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      fireEvent.keyDown(await cardOf(/Main window v2/), { key: 'Delete' });
      expect(await screen.findByRole('dialog', { name: 'Delete Main window v2?' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

      fireEvent.keyDown(await tile('Sprint 2'), { key: 'F2' });
      expect(await screen.findByRole('textbox', { name: 'Folder name' })).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Folder name' }), { key: 'Escape' });
      fireEvent.keyDown(await tile('Sprint 2'), { key: 'Delete' });
      const dialog = await screen.findByRole('dialog', { name: 'Delete Sprint 2?' });
      // An empty folder: the plain question, nothing listed.
      expect(await within(dialog).findByRole('button', { name: 'Delete folder' })).toBeTruthy();
      expect(within(dialog).queryByRole('list')).toBeNull();
    });
  });

  describe('drag and drop (screen-artifacts.md › Folders › Drag and drop)', () => {
    const MIME = 'application/x-oide-artifacts';
    /** A DataTransfer as far as the grid uses one (jsdom has none). */
    const transfer = () => {
      const data: Record<string, string> = {};
      return {
        data,
        get types() {
          return Object.keys(data);
        },
        setData: (t: string, v: string) => void (data[t] = v),
        getData: (t: string) => data[t] ?? '',
        setDragImage: vi.fn(),
        dropEffect: 'none',
        effectAllowed: 'all',
        files: [],
      };
    };
    type Transfer = ReturnType<typeof transfer>;
    const hover = (el: HTMLElement, dt: Transfer) => {
      fireEvent.dragEnter(el, { dataTransfer: dt });
      fireEvent.dragOver(el, { dataTransfer: dt });
    };
    const dragTo = (from: HTMLElement, to: HTMLElement) => {
      const dt = transfer();
      fireEvent.dragStart(from, { dataTransfer: dt });
      hover(to, dt);
      fireEvent.drop(to, { dataTransfer: dt });
      fireEvent.dragEnd(from, { dataTransfer: dt });
      return dt;
    };
    const crumb = (name: string) => crumbs().find((b) => b.textContent === name)!;
    const calls = (name: string) => invoke.mock.calls.filter(([c]) => c === name).map(([, input]) => input);
    const toasts = () => useUi.getState().toasts;

    it('dropping an artifact on a folder tile files it there (artifacts.place), with Undo putting it back', async () => {
      render(<ArtifactsScreen />);
      const card = await cardOf(/Main window v2/);
      const target = await tile('Sprint 2');
      const dt = transfer();
      fireEvent.dragStart(card, { dataTransfer: dt });
      // The drag carries the internal type with the ids, and a drag image with the title.
      expect(JSON.parse(dt.data[MIME]!)).toEqual({ artifacts: ['a-design'], folders: [] });
      expect(dt.setDragImage).toHaveBeenCalledTimes(1);
      expect((dt.setDragImage.mock.calls[0]![0] as HTMLElement).textContent).toBe('Main window v2');
      hover(target, dt);
      expect(target.dataset.dropOver).toBe('true');
      expect(dt.dropEffect).toBe('move');
      fireEvent.drop(target, { dataTransfer: dt });
      fireEvent.dragEnd(card, { dataTransfer: dt });

      await waitFor(() => expect(calls('artifacts.place')).toEqual([{ ids: ['a-design'], folderId: 'f-s2', via: 'drag' }]));
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2']));
      expect((await tile('Sprint 2')).textContent).toContain('1 artifact');
      const moved = toasts().find((t) => t.message === 'Moved Main window v2 to Sprint 2')!;
      expect(moved.level).toBe('success');
      expect(moved.action?.label).toBe('Undo');

      act(() => moved.action!.run());
      await waitFor(() => expect(calls('artifacts.place')).toHaveLength(2));
      expect(calls('artifacts.place')[1]).toEqual({ ids: ['a-design'], folderId: null });
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
    });

    it('dropping on a breadcrumb segment moves it up; Undo restores the folder it was in', async () => {
      useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-acme' } }, back: [], forward: [] });
      render(<ArtifactsScreen />);
      const card = await cardOf(/Webhook retry design/);
      // The current folder is no target: only its parents are.
      const dt = transfer();
      fireEvent.dragStart(card, { dataTransfer: dt });
      hover(crumb('Acme'), dt);
      expect(crumb('Acme').dataset.dropOver).toBeUndefined();
      // While dragging inside a folder, "Up to <parent>" shows above the grid.
      expect(screen.getByText('Up to Clients')).toBeTruthy();
      fireEvent.dragEnd(card, { dataTransfer: dt });
      await waitFor(() => expect(screen.queryByText('Up to Clients')).toBeNull());

      dragTo(card, crumb('Clients'));
      await waitFor(() => expect(calls('artifacts.place')).toEqual([{ ids: ['a-doc'], folderId: 'f-clients', via: 'drag' }]));
      await waitFor(() => expect(screen.getByText('This folder is empty.')).toBeTruthy());
      const moved = toasts().find((t) => t.message === 'Moved Webhook retry design to Clients')!;
      act(() => moved.action!.run());
      await waitFor(() => expect(calls('artifacts.place')[1]).toEqual({ ids: ['a-doc'], folderId: 'f-acme' }));
      await waitFor(() => expect(tiles()).toEqual(['Webhook retry design']));

      // The root's segment takes it all the way out.
      dragTo(await cardOf(/Webhook retry design/), crumb('Artifacts'));
      await waitFor(() => expect(calls('artifacts.place')[2]).toEqual({ ids: ['a-doc'], folderId: null, via: 'drag' }));
      expect(toasts().map((t) => t.message)).toContain('Moved Webhook retry design to Artifacts');
    });

    it('"Up to <parent>" takes a drop to the parent folder', async () => {
      useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-clients' } }, back: [], forward: [] });
      render(<ArtifactsScreen />);
      const card = await cardOf(/Session lifecycle/);
      const dt = transfer();
      fireEvent.dragStart(card, { dataTransfer: dt });
      const up = screen.getByText('Up to Artifacts');
      hover(up, dt);
      expect(up.dataset.dropOver).toBe('true');
      fireEvent.drop(up, { dataTransfer: dt });
      await waitFor(() => expect(calls('artifacts.place')).toEqual([{ ids: ['a-board'], folderId: null, via: 'drag' }]));
      expect(screen.queryByText('Up to Artifacts')).toBeNull();
    });

    it('a folder dropped on a folder moves it (artifacts.folderMove); Undo moves it back', async () => {
      render(<ArtifactsScreen />);
      dragTo(await tile('Sprint 2'), await tile('Clients'));
      await waitFor(() => expect(calls('artifacts.folderMove')).toEqual([{ id: 'f-s2', parentId: 'f-clients', via: 'drag' }]));
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'Main window v2']));
      const moved = toasts().find((t) => t.message === 'Moved Sprint 2 to Clients')!;
      act(() => moved.action!.run());
      await waitFor(() => expect(calls('artifacts.folderMove')[1]).toEqual({ id: 'f-s2', parentId: null }));
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
    });

    it('a folder dropped on itself or its own descendant is refused: no outline, not-allowed, no IPC call', async () => {
      render(<ArtifactsScreen />);
      const clients = await tile('Clients');
      const dt = transfer();
      fireEvent.dragStart(clients, { dataTransfer: dt });
      hover(clients, dt);
      expect(clients.dataset.dropOver).toBeUndefined();
      expect(dt.dropEffect).toBe('none');
      fireEvent.drop(clients, { dataTransfer: dt });

      // The drag reaches Clients' own subfolder (Back and Forward still work while dragging).
      fireEvent.dragStart(clients, { dataTransfer: dt });
      act(() => router().navigate('artifacts', { folderId: 'f-clients' }));
      const acme = await tile('Acme');
      dt.dropEffect = 'move';
      hover(acme, dt);
      expect(acme.dataset.dropOver).toBeUndefined();
      expect(dt.dropEffect).toBe('none');
      fireEvent.drop(acme, { dataTransfer: dt });
      // Nor the folder shown (Clients itself).
      hover(grid(), dt);
      expect(dt.dropEffect).toBe('none');
      expect(calls('artifacts.folderMove')).toEqual([]);
      expect(calls('artifacts.place')).toEqual([]);
      expect(toasts()).toEqual([]);
    });

    it('anything dropped on the folder it is already in is refused', async () => {
      useRouter.setState({ route: { screen: 'artifacts', params: { folderId: 'f-clients' } }, back: [], forward: [] });
      render(<ArtifactsScreen />);
      const card = await cardOf(/Session lifecycle/);
      const dt = transfer();
      fireEvent.dragStart(card, { dataTransfer: dt });
      const main = screen.getByRole('main');
      hover(main, dt);
      expect(main.dataset.dropOver).toBeUndefined();
      expect(dt.dropEffect).toBe('none');
      fireEvent.drop(main, { dataTransfer: dt });
      expect(calls('artifacts.place')).toEqual([]);
    });

    it('an internal drag never shows the file-drop overlay, even if it says Files', async () => {
      render(<ArtifactsScreen />);
      const card = await cardOf(/Main window v2/);
      const dt = transfer();
      fireEvent.dragStart(card, { dataTransfer: dt });
      dt.data['Files'] = '';
      const main = screen.getByRole('main');
      hover(main, dt);
      hover(await tile('Clients'), dt);
      expect(screen.queryByText(/Drop files to make an artifact/)).toBeNull();
      fireEvent.drop(main, { dataTransfer: dt });
      expect(screen.queryByRole('dialog', { name: 'New artifact' })).toBeNull();
    });

    it('hovering a folder tile for a moment while dragging opens it', async () => {
      render(<ArtifactsScreen />);
      const card = await cardOf(/Main window v2/);
      const dt = transfer();
      fireEvent.dragStart(card, { dataTransfer: dt });
      hover(await tile('Clients'), dt);
      await waitFor(() => expect(router().route).toEqual({ screen: 'artifacts', params: { folderId: 'f-clients' } }), { timeout: 2000 });
      // Then on into Acme, and the drop lands there.
      const acme = await tile('Acme');
      hover(acme, dt);
      fireEvent.drop(acme, { dataTransfer: dt });
      await waitFor(() => expect(calls('artifacts.place')).toEqual([{ ids: ['a-design'], folderId: 'f-acme', via: 'drag' }]));
    });

    it('a refused move shows an error toast and puts the grid back', async () => {
      placeFails = true;
      render(<ArtifactsScreen />);
      dragTo(await cardOf(/Main window v2/), await tile('Sprint 2'));
      await waitFor(() => expect(toasts().find((t) => t.level === 'error')?.message).toBe("Couldn't move Main window v2 to Sprint 2: the database is locked"));
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
    });
  });

  describe('On a phone (screen-artifacts.md › On a phone)', () => {
    /** The window is narrow, the pointer a finger. */
    let phone = true;
    let finger = true;
    const calls = (name: string) => invoke.mock.calls.filter(([c]) => c === name).map(([, input]) => input);
    const params = () => useRouter.getState().route;
    const more = (name: string) => screen.findByRole('button', { name: `Actions for ${name}` });
    const menuItem = (name: RegExp) => within(screen.getByRole('menu')).getByRole('menuitem', { name });
    const bar = () => screen.getByRole('group', { name: 'Selection' });
    /** Picks from the "…" beside the search field. */
    const fromMore = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      fireEvent.click(within(screen.getByRole('menu', { name: 'More actions' })).getByRole('menuitem', { name }));
    };
    beforeEach(() => {
      phone = finger = true;
      placement = {};
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === PHONE_QUERY ? phone : query === TOUCH_QUERY && finger, addEventListener: () => {}, removeEventListener: () => {} }));
    });
    afterEach(() => {
      cleanup();
      vi.unstubAllGlobals();
    });

    it('a tap opens an artifact and a folder', async () => {
      render(<ArtifactsScreen />);
      const doc = await cardOf(/^Webhook retry design/);
      // No card looks selected: a phone shows no details beside the grid.
      expect(within(grid()).getAllByRole('button').some((b) => b.getAttribute('aria-pressed') === 'true')).toBe(false);
      fireEvent.click(await tile('Clients'));
      expect(params()).toEqual({ screen: 'artifacts', params: { folderId: 'f-clients' } });
      act(() => useRouter.getState().goBack());
      expect(doc.isConnected).toBe(false);
      fireEvent.click(await cardOf(/^Webhook retry design/));
      expect(params()).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', open: true } });
      expect(await screen.findByRole('region', { name: /Webhook retry design \(open\)/ })).toBeTruthy();
    });

    it('"…" has the right-click menu and Details, which opens the details as a sheet', async () => {
      render(<ArtifactsScreen />);
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(await more('Webhook retry design'));
      const names = within(screen.getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent);
      // No keys beside them: a phone has none.
      expect(names).toEqual(['Open', 'Details', 'Give to an agent…', 'Rename…', 'Move to folder…', 'Move to Personal…', 'Copy artifact id', 'Delete…']);
      fireEvent.click(menuItem(/^Details/));
      const sheet = await screen.findByRole('dialog', { name: 'Details' });
      expect(await within(sheet).findByRole('heading', { name: 'Webhook retry design', level: 2 })).toBeTruthy();
      expect(within(sheet).getByRole('heading', { name: 'History' })).toBeTruthy();
      expect(within(sheet).getByRole('link', { name: 'Give to an agent' })).toBeTruthy();
      expect(params()).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc' } });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog')).toBeNull();

      fireEvent.click(await more('the folder Clients'));
      expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Open', 'New folder inside', 'Rename', 'Move to folder…', 'Delete folder…']);
      expect(params()).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc' } });
    });

    it('Select picks by tapping, and its bar moves them all in one call; Done ends it', async () => {
      render(<ArtifactsScreen />);
      await cardOf(/^Main window v2/);
      fromMore('Select');
      const move = () => within(bar()).getByRole('button', { name: 'Move to folder…' }) as HTMLButtonElement;
      expect(move().disabled).toBe(true);
      expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
      for (const t of [/^Session lifecycle/, /^Main window v2/, /^Webhook retry design/]) fireEvent.click(await cardOf(t));
      fireEvent.click(await tile('Clients'));
      expect(within(bar()).getByRole('status').textContent).toBe('3 artifacts, 1 folder selected');
      fireEvent.click(await tile('Clients'));
      expect(within(bar()).getByRole('status').textContent).toBe('3 artifacts selected');
      expect(useRouter.getState().route.params).not.toHaveProperty('open');
      // Neither a long press nor a tap beside the cards loses the selection.
      fireEvent.contextMenu(await cardOf(/^Main window v2/));
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.click(screen.getByRole('main'));
      fireEvent.click(move());
      const dialog = await screen.findByRole('dialog', { name: 'Move 3 items to a folder' });
      fireEvent.click(within(dialog).getByRole('option', { name: 'Sprint 2' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Selection' })).toBeNull());
      expect(calls('artifacts.place')).toEqual([{ ids: ['a-design', 'a-doc', 'a-board'], folderId: 'f-s2', via: 'menu' }]);

      fromMore('Select');
      fireEvent.click(await tile('Clients'));
      // Toasts keep clear of the bar while it is there.
      expect(document.documentElement.style.getPropertyValue('--toast-lift')).toMatch(/px$/);
      fireEvent.click(within(bar()).getByRole('button', { name: 'Done' }));
      expect(document.documentElement.style.getPropertyValue('--toast-lift')).toBe('');
      expect(screen.queryByRole('group', { name: 'Selection' })).toBeNull();
      expect((await tile('Clients')).getAttribute('aria-pressed')).toBe('false');
    });

    it('Select picks search results filed in different folders, from the root, and moves them', async () => {
      placement = { 'a-doc': 'f-acme', 'a-board': 'f-clients' };
      render(<ArtifactsScreen />);
      await tile('Clients');
      // Not the "…" of each card, which has no name in `tiles`.
      fireEvent.change(screen.getByLabelText('Search artifacts'), { target: { value: 'e' } });
      await waitFor(() => expect(tiles().filter(Boolean)).toEqual(['Main window v2', 'Webhook retry design', 'Session lifecycle']));
      fromMore('Select');
      for (const [i, t] of [/^Session lifecycle/, /^Webhook retry design/].entries()) {
        fireEvent.click(await cardOf(t));
        expect(within(bar()).getByRole('status').textContent).toBe(`${i + 1} artifact${i ? 's' : ''} selected`);
      }
      // Picking opens nothing and leaves the folder shown as it is.
      expect(params()).toEqual({ screen: 'artifacts', params: {} });
      fireEvent.click(within(bar()).getByRole('button', { name: 'Move to folder…' }));
      const dialog = await screen.findByRole('dialog', { name: 'Move 2 items to a folder' });
      fireEvent.click(within(dialog).getByRole('option', { name: 'Sprint 2' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Selection' })).toBeNull());
      expect(calls('artifacts.place')).toEqual([{ ids: ['a-doc', 'a-board'], folderId: 'f-s2', via: 'menu' }]);
      fireEvent.change(screen.getByLabelText('Search artifacts'), { target: { value: '' } });
      await waitFor(() => expect(tiles().filter(Boolean)).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2']));
    });

    it('what is picked stays picked when another card becomes the first', async () => {
      render(<ArtifactsScreen />);
      await cardOf(/^Main window v2/);
      fromMore('Select');
      fireEvent.click(await cardOf(/^Session lifecycle/));
      removed.add('a-design');
      emit('artifacts.changed', { id: 'a-design', change: 'deleted' });
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Webhook retry design', 'Session lifecycle']));
      expect(within(bar()).getByRole('status').textContent).toBe('1 artifact selected');
    });

    it('New folder, Research and Select are in "…", the project and the order behind Filter, which says when it leaves some out', async () => {
      render(<ArtifactsScreen />);
      await cardOf(/^Main window v2/);
      for (const name of ['Select', 'New folder', 'Research…']) expect(screen.queryByRole('button', { name })).toBeNull();
      expect(screen.getByRole('button', { name: '+ New artifact' })).toBeTruthy();
      fromMore('Research…');
      const research = await screen.findByRole('dialog', { name: /Research/ });
      fireEvent.click(within(research).getByRole('button', { name: 'Cancel' }));
      fromMore('New folder');
      expect(invoke).toHaveBeenCalledWith('artifacts.folderCreate', { name: 'New folder' });

      expect(screen.queryByLabelText('Project')).toBeNull();
      const filter = () => screen.getByRole('button', { name: /^Filter/ });
      fireEvent.click(filter());
      expect(filter().getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByLabelText('Sort')).toBeTruthy();
      fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'oide' } });
      fireEvent.click(filter());
      expect(screen.queryByLabelText('Project')).toBeNull();
      expect(filter().getAttribute('aria-label')).toBe('Filter, on: oide');
    });

    it('on a tablet the details beside the grid make way for the bar while selecting', async () => {
      phone = false;
      render(<ArtifactsScreen />);
      await cardOf(/^Main window v2/);
      expect(screen.getByRole('complementary', { name: 'Artifact details' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Select' }));
      fireEvent.click(await cardOf(/^Webhook retry design/));
      expect(screen.queryByRole('complementary')).toBeNull();
      fireEvent.click(within(bar()).getByRole('button', { name: 'Done' }));
      expect(screen.getByRole('complementary', { name: 'Artifact details' })).toBeTruthy();
    });

    it('with a mouse in a narrow window a click selects and a double click opens; "…" and Details are there', async () => {
      finger = false;
      render(<ArtifactsScreen />);
      const doc = await cardOf(/^Webhook retry design/);
      fireEvent.click(doc);
      expect(doc.getAttribute('aria-pressed')).toBe('true');
      expect(params()).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc' } });
      expect(await more('Webhook retry design')).toBeTruthy();
      fireEvent.doubleClick(doc);
      expect(params()).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', open: true } });
    });

    it('with a mouse in a wide window there is no "…", no Select and no Details in the menu', async () => {
      phone = finger = false;
      render(<ArtifactsScreen />);
      const doc = await cardOf(/^Webhook retry design/);
      expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();
      fireEvent.contextMenu(doc);
      expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: 'Details' })).toBeNull();
    });
  });

  describe('Selecting several (screen-artifacts.md › Folders › Selecting several)', () => {
    const calls = (name: string) => invoke.mock.calls.filter(([c]) => c === name).map(([, input]) => input);
    const picked = () =>
      within(grid())
        .getAllByRole('button')
        .filter((b) => b.getAttribute('aria-selected') === 'true')
        .map((b) => (b.dataset.folderId ? `folder:${b.querySelector('.font-semibold')?.textContent}` : b.querySelector('span')?.textContent));
    const pane = () => screen.getByRole('complementary', { name: 'Selection' });
    const deleted: string[] = [];
    beforeEach(() => {
      // Everything at the root: Clients and Sprint 2, then the three cards.
      placement = {};
      deleted.length = 0;
      const folderImpl = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command: string, input: unknown) => {
        if (command !== 'artifacts.delete') return folderImpl(command, input);
        deleted.push((input as { id: string }).id);
        return { ok: true };
      });
    });

    it('a Shift-click range then Move to folder… files them all with one artifacts.place', async () => {
      render(<ArtifactsScreen />);
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2', 'Webhook retry design', 'Session lifecycle']));
      expect(grid().getAttribute('aria-multiselectable')).toBe('true');
      fireEvent.click(await cardOf(/Main window v2/));
      fireEvent.click(await cardOf(/Session lifecycle/), { shiftKey: true });
      expect(picked()).toEqual(['Main window v2', 'Webhook retry design', 'Session lifecycle']);
      expect((await cardOf(/Webhook retry design/)).className).toContain('bg-selected');
      // The detail pane sums the selection up.
      expect(within(pane()).getByRole('heading').textContent).toBe('3 artifacts selected');
      expect(screen.queryByRole('complementary', { name: 'Artifact details' })).toBeNull();

      // A selected card's menu acts on them all, with only what fits several.
      fireEvent.contextMenu(await cardOf(/Webhook retry design/), { clientX: 40, clientY: 40 });
      expect(screen.getByRole('menu').getAttribute('aria-label')).toBe('Actions for 3 items');
      expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Move to folder…', 'Delete…Del']);
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /^Move to folder/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Move 3 items to a folder' });
      fireEvent.click(within(dialog).getByRole('option', { name: 'Sprint 2' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls('artifacts.place')).toEqual([{ ids: ['a-design', 'a-doc', 'a-board'], folderId: 'f-s2', via: 'menu' }]);
      expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2']);
      expect((await tile('Sprint 2')).textContent).toContain('3 artifacts');
      expect(useUi.getState().toasts.map((t) => t.message)).toContain('Moved 3 items to Sprint 2');
    });

    it('dragging one selected card carries the whole selection', async () => {
      render(<ArtifactsScreen />);
      fireEvent.click(await cardOf(/Main window v2/));
      fireEvent.click(await cardOf(/Session lifecycle/), { ctrlKey: true });
      fireEvent.click(await tile('Sprint 2'), { metaKey: true });
      expect(picked()).toEqual(['folder:Sprint 2', 'Main window v2', 'Session lifecycle']);
      expect(within(pane()).getByRole('heading').textContent).toBe('2 artifacts, 1 folder selected');

      const data: Record<string, string> = {};
      const dt = { types: [] as string[], setData: (t: string, v: string) => void ((data[t] = v), dt.types.push(t)), getData: (t: string) => data[t] ?? '', setDragImage: vi.fn(), dropEffect: 'none', effectAllowed: 'all', files: [] };
      const card = await cardOf(/Session lifecycle/);
      fireEvent.dragStart(card, { dataTransfer: dt });
      expect(JSON.parse(data['application/x-oide-artifacts']!)).toEqual({ artifacts: ['a-design', 'a-board'], folders: ['f-s2'] });
      expect((dt.setDragImage.mock.calls[0]![0] as HTMLElement).textContent).toBe('3 items');
      const clients = await tile('Clients');
      fireEvent.dragEnter(clients, { dataTransfer: dt });
      fireEvent.dragOver(clients, { dataTransfer: dt });
      fireEvent.drop(clients, { dataTransfer: dt });
      fireEvent.dragEnd(card, { dataTransfer: dt });
      await waitFor(() => expect(calls('artifacts.place')).toEqual([{ ids: ['a-design', 'a-board'], folderId: 'f-clients', via: 'drag' }]));
      await waitFor(() => expect(calls('artifacts.folderMove')).toEqual([{ id: 'f-s2', parentId: 'f-clients', via: 'drag' }]));
    });

    it('bulk Delete… lists them, skips an artifact an agent works on and names it; a folder goes with what is in it', async () => {
      useAgents.setState({ byId: { 'ag-w': agent('ag-w', 'running', { title: 'Polish the design', artifactId: 'a-design', workIn: 'artifact-folder' }) }, order: ['ag-w'], loaded: true });
      render(<ArtifactsScreen />);
      const card = await cardOf(/Main window v2/);
      fireEvent.keyDown(card, { key: 'a', ctrlKey: true });
      expect(picked()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2', 'Webhook retry design', 'Session lifecycle']);
      expect(within(pane()).getByRole('heading').textContent).toBe('3 artifacts, 2 folders selected');
      // Delete on a selected card asks about them all.
      fireEvent.keyDown(card, { key: 'Delete' });
      const dialog = await screen.findByRole('dialog', { name: 'Delete 5 items?' });
      const names = within(within(dialog).getByRole('list', { name: 'To delete' })).getAllByRole('listitem').map((li) => li.textContent);
      expect(names).toEqual(['Clients', 'Sprint 2', 'Main window v2skipped: an agent is working on it', 'Webhook retry design', 'Session lifecycle']);
      expect(dialog.textContent).not.toMatch(/moves? up|parent/);
      await waitFor(() => expect((within(dialog).getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(deleted).toEqual(['a-doc', 'a-board']);
      expect(calls('artifacts.folderDelete')).toEqual([{ id: 'f-clients' }, { id: 'f-s2' }]);
      const result = useUi.getState().toasts.find((t) => t.message.startsWith('Deleted'))!;
      expect(result.message).toBe('Deleted 4 items. Skipped Main window v2: an agent is working on it.');
      expect(result.level).toBe('warning');
    });

    it("bulk Delete… of a selected folder counts what is in it in the confirmation, and deletes it with the folder", async () => {
      placement['a-doc'] = 'f-acme';
      render(<ArtifactsScreen />);
      await waitFor(() => expect(tiles()).toEqual(['folder:Clients', 'folder:Sprint 2', 'Main window v2', 'Session lifecycle']));
      fireEvent.click(await tile('Clients'));
      fireEvent.click(await cardOf(/Main window v2/), { ctrlKey: true });
      expect(picked()).toEqual(['folder:Clients', 'Main window v2']);
      fireEvent.keyDown(await cardOf(/Main window v2/), { key: 'Delete' });
      const dialog = await screen.findByRole('dialog', { name: 'Delete 2 items?' });
      await waitFor(() =>
        expect(dialog.textContent).toContain('Artifacts are deleted with all their versions. This also deletes 1 artifact and 1 folder in the selected folders, in every project. This cannot be undone.'),
      );
      // The selected design and the doc inside Clients › Acme are both repo artifacts.
      expect(dialog.textContent).toContain('2 are in a repository: their removal waits in Source Control until you commit it.');
      expect(invoke).toHaveBeenCalledWith('artifacts.folderContents', { id: 'f-clients' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(deleted).toEqual(['a-design']);
      expect(calls('artifacts.folderDelete')).toEqual([{ id: 'f-clients' }]);
      // (This mock's artifacts.delete keeps the card in the list; the folder is gone.)
      await waitFor(() => expect(tiles()).not.toContain('folder:Clients'));
    });

    it('bulk Delete… skips a selected folder that holds a busy artifact, saying which', async () => {
      placement['a-doc'] = 'f-acme';
      busyInside = [{ id: 'a-doc', title: 'Webhook retry design', reason: 'being retrieved' }];
      render(<ArtifactsScreen />);
      fireEvent.click(await tile('Clients'));
      fireEvent.click(await tile('Sprint 2'), { ctrlKey: true });
      fireEvent.keyDown(await tile('Sprint 2'), { key: 'Delete' });
      const dialog = await screen.findByRole('dialog', { name: 'Delete 2 items?' });
      await waitFor(() => expect(within(dialog).getByRole('list', { name: 'To delete' }).textContent).toContain('Clientsskipped: Webhook retry design in it is busy'));
    });

    it('Esc or a click on empty space clears the selection; the route keeps its artifact', async () => {
      render(<ArtifactsScreen />);
      fireEvent.click(await cardOf(/Main window v2/));
      fireEvent.click(await cardOf(/Webhook retry design/), { ctrlKey: true });
      expect(picked()).toEqual(['Main window v2', 'Webhook retry design']);
      expect(useRouter.getState().route.params).toEqual({ artifactId: 'a-doc' });
      fireEvent.keyDown(await cardOf(/Webhook retry design/), { key: 'Escape' });
      expect(screen.queryByRole('complementary', { name: 'Selection' })).toBeNull();
      // The primary stays the one shown, in the detail pane.
      expect(picked()).toEqual(['Webhook retry design']);
      expect(screen.getByRole('complementary', { name: 'Artifact details' })).toBeTruthy();

      fireEvent.click(await cardOf(/Session lifecycle/), { shiftKey: true });
      expect(picked()).toEqual(['Webhook retry design', 'Session lifecycle']);
      fireEvent.click(grid());
      expect(picked()).toEqual(['Session lifecycle']);
      // Ctrl-click toggles one back out; another kind tab starts with nothing picked.
      fireEvent.click(await cardOf(/Main window v2/), { ctrlKey: true });
      fireEvent.click(await cardOf(/Main window v2/), { ctrlKey: true });
      expect(picked()).toEqual(['Session lifecycle']);
      fireEvent.click(await cardOf(/Main window v2/), { ctrlKey: true });
      expect(picked()).toHaveLength(2);
      fireEvent.click(screen.getByRole('tab', { name: /^Docs/ }));
      fireEvent.click(screen.getByRole('tab', { name: /^All/ }));
      expect(screen.queryByRole('complementary', { name: 'Selection' })).toBeNull();
    });
  });
});
