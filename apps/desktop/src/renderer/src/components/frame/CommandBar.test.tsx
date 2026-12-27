// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubMedia } from '../../lib/mediaTestHelper';
import { commands, filterCommands } from '../../lib/commands';
import { registerCoreCommands } from '../../lib/coreCommands';
import { NewArtifactDialogHost } from '../../screens/Artifacts/NewArtifactDialogHost';
import { useFiles } from '../../screens/Files/filesStore';
import { useAgents } from '../../stores/agents';
import { setupMockApp } from '../../screens/SourceControl/testing';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { afterCommandBarCloses, useUi } from '../../stores/ui';
import { CommandBar } from './CommandBar';

afterEach(cleanup);
// jsdom has no layout: the bar scrolls the active option into view.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
let unregister: () => void = () => {};
beforeEach(() => {
  useFiles.setState({ checkout: {}, recent: [], pending: undefined, tabs: [], active: undefined });
  unregister = commands.register([
    { id: 't.market', title: 'Go to Marketplace', group: 'Go to', run: () => {} },
    { id: 't.spawn', title: 'Spawn an agent', group: 'Agents', run: () => {} },
  ]);
  return () => unregister();
});

const bar = () => screen.getByRole('dialog', { name: 'Command bar' });
const input = () => within(bar()).getByRole('combobox', { name: 'Search files and commands' });

describe('command bar: work that waits for it to close', () => {
  it('runs after the bar has closed and given focus back, never before', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const seen: Array<{ open: boolean; focus: Element | null }> = [];
    const off = commands.register([{ id: 't.later', title: 'Do it later', group: 'Agents', run: () => afterCommandBarCloses(() => seen.push({ open: useUi.getState().commandBar.open, focus: document.activeElement })) }]);
    useUi.getState().openCommandBar('commands');
    render(<CommandBar />);
    fireEvent.change(input(), { target: { value: 'Do it later' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    return waitFor(() => expect(seen).toEqual([{ open: false, focus: opener }])).finally(() => {
      off();
      opener.remove();
    });
  });

  it('runs at once when the bar is not open', () => {
    let ran = false;
    afterCommandBarCloses(() => (ran = true));
    expect(ran).toBe(true);
  });
});

describe('command bar: a first board', () => {
  it.each(['board', 'kanban'])('"%s" finds New board… and Go to Artifacts', (query) => {
    const off = registerCoreCommands();
    useUi.getState().openCommandBar('commands');
    render(<CommandBar />);
    fireEvent.change(input(), { target: { value: `>${query}` } });
    const titles = within(bar()).getAllByRole('option').map((o) => o.textContent ?? '');
    // "board" is in "Keyboard shortcuts" too, so near the top rather than first.
    expect(titles.slice(0, 2).some((t) => t.includes('New board…'))).toBe(true);
    expect(titles.some((t) => t.includes('Go to Artifacts'))).toBe(true);
    off();
  });

  it.each(['tickets', 'cards', 'backlog'])('"%s" finds New board…', (query) => {
    const off = registerCoreCommands();
    expect(filterCommands(commands.list(), query).map((c) => c.id)).toContain('oide.newBoard');
    off();
  });

  it('New board… opens New artifact on Board and the current project, and the new board opens', async () => {
    const { invoke } = await setupMockApp({ screen: 'wall', params: {} });
    const off = registerCoreCommands();
    const project = useProjects.getState().list[1]!;
    useScope.setState({ scope: project.id });
    useUi.getState().openCommandBar('commands');
    render(
      <>
        <CommandBar />
        <NewArtifactDialogHost />
      </>,
    );
    fireEvent.change(input(), { target: { value: '>new board' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    const dialog = await screen.findByRole('dialog', { name: 'New artifact' });
    expect(within(dialog).getByRole('radio', { name: 'Board' }).getAttribute('aria-checked')).toBe('true');
    expect((within(dialog).getByLabelText('Project') as HTMLSelectElement).value).toBe(project.id);
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Backlog' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(useRouter.getState().route).toMatchObject({ screen: 'artifacts', params: { open: true } }));
    expect(invoke).toHaveBeenCalledWith('artifacts.create', expect.objectContaining({ title: 'Backlog', kind: 'board', projectId: project.id }));
    expect(screen.queryByRole('dialog', { name: 'New artifact' })).toBeNull();
    useScope.setState({ scope: 'all' });
    off();
  });
});

describe('command bar quick open', () => {
  it('finds files by name across the projects in scope, in a Files section, and opens one in Files', async () => {
    const { invoke } = await setupMockApp({ screen: 'wall', params: {} });
    useUi.getState().openCommandBar('commands');
    render(<CommandBar />);
    fireEvent.change(input(), { target: { value: 'retry' } });
    const option = await within(bar()).findByRole('option', { name: /retry\.ts/ });
    expect(within(bar()).getByText('Files')).toBeTruthy();
    expect(option.textContent).toContain('billing-api');
    expect(invoke).toHaveBeenCalledWith('files.findByName', expect.objectContaining({ query: 'retry', roots: expect.arrayContaining(['/Users/you/code/oide', '/Users/you/code/billing-api']) }));

    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() => expect(useRouter.getState().route.screen).toBe('files'));
    expect(useFiles.getState().pending).toMatchObject({ root: '/Users/you/code/billing-api', path: 'src/webhooks/retry.ts' });
    expect(useUi.getState().commandBar.open).toBe(false);
  });

  it('opens "name:line" at that line', async () => {
    await setupMockApp({ screen: 'wall', params: {} });
    useUi.getState().openCommandBar('commands');
    render(<CommandBar />);
    fireEvent.change(input(), { target: { value: 'StatusBar.tsx:6' } });
    const option = await within(bar()).findByRole('option', { name: /StatusBar\.tsx.*line 6/ });
    fireEvent.click(option);
    expect(useFiles.getState().pending).toMatchObject({ path: 'src/shell/StatusBar.tsx', line: 6 });
  });

  it('shows "Searching files…" and keeps a row highlighted when ArrowDown is pressed before results arrive', async () => {
    await setupMockApp({ screen: 'wall', params: {} });
    useUi.getState().openCommandBar('commands');
    render(<CommandBar />);
    // A name that matches no command or session: until file results arrive the list is empty.
    fireEvent.change(input(), { target: { value: 'StatusBar' } });
    expect(within(bar()).getByText('Searching files…')).toBeTruthy();
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    const option = await within(bar()).findByRole('option', { name: /StatusBar\.tsx/ });
    expect(within(bar()).queryByText('Searching files…')).toBeNull();
    expect(option.getAttribute('aria-selected')).toBe('true');
    expect(input().getAttribute('aria-activedescendant')).toBe(option.id);
    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() => expect(useFiles.getState().pending).toMatchObject({ path: 'src/shell/StatusBar.tsx' }));
  });

  it('with ">" lists commands only', async () => {
    await setupMockApp({ screen: 'wall', params: {} });
    useUi.getState().openCommandBar('commands');
    render(<CommandBar />);
    fireEvent.change(input(), { target: { value: '>market' } });
    await waitFor(() => expect(within(bar()).getAllByRole('option')[0]!.textContent).toContain('Go to Marketplace'));
    // give a file search a chance to (wrongly) answer
    await new Promise((r) => setTimeout(r, 80));
    expect(within(bar()).queryByText('Files')).toBeNull();
    expect(within(bar()).getAllByRole('option').every((o) => !/\.(ts|md|json)\b/.test(o.textContent ?? ''))).toBe(true);
  });
});

describe('command bar: usability details', () => {
  it('sessions mode with no agents says how to get one; with agents, a query that matches nothing says "No matches"', async () => {
    await setupMockApp({ screen: 'wall', params: {} });
    const loaded = useAgents.getState();
    useAgents.setState({ byId: {}, order: [] });
    useUi.getState().openCommandBar('sessions');
    const view = render(<CommandBar />);
    expect(within(bar()).getByText('No sessions yet. Spawn an agent to start one.')).toBeTruthy();
    expect(within(bar()).queryByText('No matches')).toBeNull();
    view.unmount();

    useAgents.setState({ byId: loaded.byId, order: loaded.order });
    useUi.getState().openCommandBar('sessions', 'zzzqqq');
    render(<CommandBar />);
    expect(within(bar()).getByText('No matches')).toBeTruthy();
    expect(within(bar()).queryByText(/No sessions yet/)).toBeNull();
  });

  it('finds an artifact agent by title (it is not on the Wall) and opens its artifact, not Focus', async () => {
    await setupMockApp({ screen: 'wall', params: {} });
    const base = Object.values(useAgents.getState().byId)[0]!;
    const art = { ...base, id: 'a-art', title: 'Edit Site', artifactId: 'art-site', workIn: 'artifact-folder' as const, branch: undefined, worktreePath: undefined };
    useAgents.setState((s) => ({ byId: { ...s.byId, [art.id]: art }, order: [...s.order, art.id] }));
    useUi.getState().openCommandBar('sessions', 'Edit Site');
    render(<CommandBar />);
    expect(within(bar()).getByRole('option', { name: /Edit Site/ })).toBeTruthy();
    fireEvent.keyDown(within(bar()).getByRole('combobox'), { key: 'Enter' });
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-site', open: true } });
  });

  it('gives a command row and a file row a tooltip with the full title and path', async () => {
    await setupMockApp({ screen: 'wall', params: {} });
    useUi.getState().openCommandBar('commands');
    render(<CommandBar />);
    fireEvent.change(input(), { target: { value: '>market' } });
    const command = await within(bar()).findByRole('option', { name: /Go to Marketplace/ });
    expect(command.getAttribute('title')).toBe('Go to Marketplace');

    fireEvent.change(input(), { target: { value: 'retry' } });
    const file = await within(bar()).findByRole('option', { name: /retry\.ts/ });
    expect(file.getAttribute('title')).toBe('src/webhooks/retry.ts');
  });
});

describe('command bar on a phone', () => {
  // The browser-history entry of a closed sheet is settled in a task of its own (lib/backStep.ts): let it run while there is a window.
  afterAll(() => new Promise<void>((done) => setTimeout(done, 0)));
  afterEach(() => vi.unstubAllGlobals());

  it('shows no key hints, and Close closes it', () => {
    const off = commands.register([{ id: 't.hint', title: 'Hinted command', group: 'Agents', hint: 'Ctrl+J', run: () => {} }]);
    useUi.getState().openCommandBar('commands');
    const { unmount } = render(<CommandBar />);
    fireEvent.change(input(), { target: { value: '>hinted' } });
    expect(bar().querySelectorAll('kbd').length).toBeGreaterThan(1);
    expect(within(bar()).queryByRole('button', { name: 'Close' })).toBeNull();
    unmount();

    stubMedia({ phone: true, touch: true });
    render(<CommandBar />);
    fireEvent.change(input(), { target: { value: '>hinted' } });
    expect(within(bar()).getByRole('option', { name: /Hinted command/ }).querySelector('kbd')).toBeNull();
    expect(within(bar()).queryByText('Esc')).toBeNull();
    fireEvent.click(within(bar()).getByRole('button', { name: 'Close' }));
    expect(useUi.getState().commandBar.open).toBe(false);
    off();
  });
});
