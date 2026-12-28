// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { TURNED_QUERY } from '@oide/ui';
import { files as mockFiles, mockHash } from '../../lib/mock/scm';
import { keymap } from '../../lib/keymap';
import { useAgents } from '../../stores/agents';
import { useScope } from '../../stores/scope';
import { useUi } from '../../stores/ui';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { setupMockApp } from '../SourceControl/testing';
import { ancestorDirs, setPendingSavesFlusher, setTabsSaver, tabId, useFiles, visibleRows } from './filesStore';
import FilesScreen from './index';
import { useSearch } from './searchStore';
import { useChanges } from './changesStore';
import type { EditorPaneProps } from './EditorPane';
import { placeSelectionBar } from './selectionBar';
import { useTerminals } from '../../stores/terminals';

/** What the file bar's buttons call. */
const pane = vi.hoisted(() => ({ nextProblem: vi.fn(), undo: vi.fn(), find: vi.fn(), save: vi.fn(async () => {}) }));

// Monaco does not run in jsdom: a stand-in pane that can "type" into the active tab.
vi.mock('./EditorPane', () => ({
  default: ({ active, onDirty, onStatus, mdView, onOpenFile, diff, onUpgradeDependency, onAsk, actionsRef, saveRef }: EditorPaneProps) => {
    if (saveRef) saveRef.current = pane.save;
    if (actionsRef) actionsRef.current = { ...pane, ask: () => onAsk({ path: active.path, startLine: 3, endLine: 3, text: '' }) };
    return (
    <>
      <button type="button" onClick={() => onStatus({ line: 3, column: 7, language: 'Markdown', dirty: true, saving: false, readOnly: false, canUndo: true })}>
        Report an edit
      </button>
      <button
        type="button"
        onClick={() => onUpgradeDependency?.({ path: active.path, name: 'eslint', lookup: 'eslint', section: 'devDependencies', spec: '^9.0.0', to: '10.15.0', bump: 'major' }, 'click')}
      >
        Click a newer version
      </button>
      <button type="button" onClick={() => onStatus({ line: 3, column: 7, language: 'Markdown', dirty: true, saving: false, readOnly: false })}>
        Report status
      </button>
      <button type="button" onClick={() => onStatus({ line: 3, column: 7, language: 'Markdown', dirty: true, saving: true, readOnly: false })}>
        Report saving
      </button>
      <button type="button" onClick={() => onStatus({ line: 3, column: 7, language: 'Markdown', dirty: true, saving: false, readOnly: false, autoSaveFailed: true })}>
        Report a failed auto save
      </button>
      <output aria-label="Changes shown">{diff?.layout ?? 'off'}</output>
      <button type="button" onClick={() => onDirty(active.id, true)}>
        Type in {active.path}
      </button>
      <output aria-label="Pane view">{mdView ?? 'source'}</output>
      <button type="button" onClick={() => onOpenFile?.('docs/guide.md')}>
        Follow a link
      </button>
    </>
    );
  },
}));

afterEach(cleanup);
beforeEach(() => {
  useFiles.setState({ openProjects: {}, checkout: {}, expanded: {}, nodes: {}, loading: {}, errors: {}, tabs: [], active: undefined, dirty: {}, mdView: {}, diffView: {}, diffLayout: 'unified', revealed: {}, pending: undefined, outside: [], revealTarget: undefined });
  useSearch.setState({ open: false, query: '', replacement: '', replaceOpen: false, isRegex: false, matchCase: false, wholeWord: false, include: '', exclude: '', filtersOpen: false, scope: 'all', status: 'idle', files: [], searchId: undefined, ran: undefined });
});

const OIDE = '/Users/you/code/oide';

/** Settings › Editor › Auto save, for this test only (the settings store outlives a test). */
function autoSave(on: boolean): void {
  const s = useSettings.getState().settings!;
  useSettings.setState({ settings: { ...s, editor: { ...s.editor, autoSave: on } } });
  onTestFinished(() => {
    const now = useSettings.getState().settings;
    if (now) useSettings.setState({ settings: { ...now, editor: { ...now.editor, autoSave: true } } });
  });
}

describe('Files opened from outside the app', () => {
  it('opens a loose file alone (no history, agents or links) and a project file in its project', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().queueOutside([
      { root: '/Users/you/Downloads', path: 'notes.md', external: true },
      { root: OIDE, path: 'README.md', external: false },
    ]);
    render(<FilesScreen />);

    const readme = await screen.findByRole('tab', { name: /README\.md/ });
    expect(readme.getAttribute('aria-selected')).toBe('true');
    expect(useFiles.getState().outside).toEqual([]);
    const notes = screen.getByRole('tab', { name: /notes\.md/ });
    expect(notes.getAttribute('title')).toBe('/Users/you/Downloads/notes.md');
    expect(useFiles.getState().tabs.find((t) => t.path === 'notes.md')).toMatchObject({ projectId: '', external: true });

    fireEvent.click(notes);
    expect(await screen.findByText(/This file is in none of your projects/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Mentioned in' })).toBeNull();
    for (const cmd of ['files.history', 'files.mentionedIn', 'files.editingAgents', 'files.changes'])
      expect(invoke.mock.calls.some(([c, input]) => c === cmd && JSON.stringify(input).includes('Downloads'))).toBe(false);
    // A relative link in a loose Markdown file opens nothing: its neighbours are not readable.
    fireEvent.click(screen.getByRole('button', { name: 'Follow a link' }));
    expect(useFiles.getState().tabs).toHaveLength(2);
  });

  it('drops a project file whose checkout this window cannot find, once its projects and agents loaded', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    const keep = { root: OIDE, path: 'README.md', external: false };
    useFiles.getState().queueOutside([{ root: '/Users/you/code/not-a-project', path: 'src/a.ts', external: false }]);
    render(<FilesScreen />);
    await screen.findByRole('tree', { name: 'oide (main)' });
    await waitFor(() => expect(useFiles.getState().outside).toEqual([]));
    expect(useFiles.getState().tabs).toEqual([]);
    expect(useUi.getState().toasts.some((t) => /Couldn't open a\.ts: its checkout is not shown in this window/.test(t.message))).toBe(true);
    // Requests queued meanwhile are not lost when handled ones are removed.
    useFiles.getState().queueOutside([keep]);
    useFiles.getState().doneOutside([]);
    expect(await screen.findByRole('tab', { name: /README\.md/ })).toBeTruthy();
  });

  it('offers Open a file… when no file is open', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    render(<FilesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open a file…' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('files.openDialog', undefined));
  });
});

describe('Files tree', () => {
  it('lists one tree per project, expands folders lazily and marks files agents are changing', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    render(<FilesScreen />);

    const tree = await screen.findByRole('tree', { name: 'oide (main)' });
    // first project open, folders with agent changes revealed (compacted "main/cli" chain)
    expect(await within(tree).findByRole('treeitem', { name: /main\/cli/ })).toBeTruthy();
    expect(await within(tree).findByRole('treeitem', { name: /StatusBar\.tsx/ })).toBeTruthy();
    expect(within(tree).getAllByRole('img', { name: 'Being edited by Wire the Claude Code CLI bridge (waiting on you)' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('combobox', { name: 'Branch or worktree shown for billing-api' })).toBeTruthy();
    expect(screen.queryByRole('tree', { name: /billing-api/ })).toBeNull();

    // lazy expansion of a folder with no agent changes
    const ext = within(tree).getByRole('treeitem', { name: /extensions/ });
    expect(ext.getAttribute('aria-expanded')).toBe('false');
    expect(within(tree).queryByRole('treeitem', { name: 'loader.ts' })).toBeNull();
    fireEvent.click(ext);
    expect(await within(tree).findByRole('treeitem', { name: 'loader.ts' })).toBeTruthy();
    expect(within(tree).getByRole('treeitem', { name: /extensions/ }).getAttribute('aria-expanded')).toBe('true');
    expect(invoke).toHaveBeenCalledWith('files.tree', { root: '/Users/you/code/oide', dir: 'src/extensions' });

    // keyboard: Left collapses, Right expands again
    const row = within(tree).getByRole('treeitem', { name: /extensions/ });
    row.focus();
    fireEvent.keyDown(row, { key: 'ArrowLeft' });
    await waitFor(() => expect(within(tree).queryByRole('treeitem', { name: 'loader.ts' })).toBeNull());
    fireEvent.keyDown(within(tree).getByRole('treeitem', { name: /extensions/ }), { key: 'ArrowRight' });
    expect(await within(tree).findByRole('treeitem', { name: 'loader.ts' })).toBeTruthy();

    // opening another project's tree
    fireEvent.click(screen.getByRole('button', { name: /^billing-api/ }));
    expect(await screen.findByRole('tree', { name: 'billing-api (main)' })).toBeTruthy();
  });

  it('says an agent changed the open file, not that it is editing it, once its turn ended', async () => {
    const title = 'Wire the Claude Code CLI bridge';
    await setupMockApp({ screen: 'files', params: { root: OIDE, path: 'src/main/cli/parser.ts' } });
    render(<FilesScreen />);
    const banner = () => screen.getAllByRole('status').find((el) => el.textContent?.includes(title))?.textContent;
    await waitFor(() => expect(banner()).toContain(`${title} is changing this file in its worktree and is waiting on you.`));
    expect(screen.getByText(/^waiting on you · worktree/)).toBeTruthy();

    act(() => useAgents.setState((s) => ({ byId: { ...s.byId, 'a-bridge': { ...s.byId['a-bridge']!, status: 'turn-ended' } } })));
    expect(banner()).toContain(`${title} changed this file in its worktree and its turn ended. You're viewing main`);
    expect(screen.getByText(/^turn ended · worktree/)).toBeTruthy();
    expect(screen.queryByText(/^editing now/)).toBeNull();
    const tree = screen.getByRole('tree', { name: 'oide (main)' });
    expect(within(tree).getAllByRole('img', { name: `Changed by ${title} (turn ended)` }).length).toBeGreaterThan(0);
  });

  it('switches a project to an agent worktree with its menu', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    render(<FilesScreen />);
    const select = await screen.findByRole('combobox', { name: 'Branch or worktree shown for oide' });
    await waitFor(() => expect(within(select).getByRole('option', { name: 'shell-layout' })).toBeTruthy());
    fireEvent.change(select, { target: { value: (within(select).getByRole('option', { name: 'shell-layout' }) as HTMLOptionElement).value } });
    expect(await screen.findByRole('tree', { name: 'oide (shell-layout)' })).toBeTruthy();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('files.tree', { root: '/Users/you/.oide/worktrees/oide/shell-layout', dir: '' }));
  });
});

describe('Files tree expand and collapse', () => {
  it('collapses all, expands the loaded folders again and expands to a depth from the toolbar', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    render(<FilesScreen />);
    const tree = await screen.findByRole('tree', { name: 'oide (main)' });
    expect(await within(tree).findByRole('treeitem', { name: /StatusBar\.tsx/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse all folders' }));
    await waitFor(() => expect(within(tree).queryByRole('treeitem', { name: /StatusBar\.tsx/ })).toBeNull());
    expect(within(tree).getAllByRole('treeitem').every((r) => r.getAttribute('aria-level') === '1')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Expand loaded folders' }));
    expect(await within(tree).findByRole('treeitem', { name: /StatusBar\.tsx/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse all folders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand to depth' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Expand to depth 2' }));
    // depth 2: src/{extensions, main/cli, shell} open, their files listed
    expect(await within(tree).findByRole('treeitem', { name: 'loader.ts' })).toBeTruthy();
    expect(within(tree).getByRole('treeitem', { name: /extensions/ }).getAttribute('aria-expanded')).toBe('true');
  });

  it('per project folder menu with All projects, and * / - on the keyboard', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    render(<FilesScreen />);
    const tree = await screen.findByRole('tree', { name: 'oide (main)' });
    await within(tree).findByRole('treeitem', { name: /StatusBar\.tsx/ });

    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for oide' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Collapse all' }));
    await waitFor(() => expect(within(tree).queryByRole('treeitem', { name: /StatusBar\.tsx/ })).toBeNull());

    // * expands every sibling folder of the focused row
    const src = within(tree).getByRole('treeitem', { name: /src/ });
    fireEvent.keyDown(src, { key: 'ArrowRight' });
    const ext = await within(tree).findByRole('treeitem', { name: /extensions/ });
    fireEvent.keyDown(ext, { key: '*' });
    expect(await within(tree).findByRole('treeitem', { name: 'loader.ts' })).toBeTruthy();
    expect(await within(tree).findByRole('treeitem', { name: 'Rail.tsx' })).toBeTruthy();
    expect(within(tree).getByRole('treeitem', { name: /main\/cli/ }).getAttribute('aria-expanded')).toBe('true');

    // - on a file collapses its folder and moves to it; on an open folder collapses it
    fireEvent.keyDown(within(tree).getByRole('treeitem', { name: 'loader.ts' }), { key: '-' });
    await waitFor(() => expect(within(tree).queryByRole('treeitem', { name: 'loader.ts' })).toBeNull());
    fireEvent.keyDown(within(tree).getByRole('treeitem', { name: 'shell' }), { key: '-' });
    await waitFor(() => expect(within(tree).queryByRole('treeitem', { name: 'Rail.tsx' })).toBeNull());

    // Single project scope: no per-project menu
    cleanup();
    useScope.setState({ scope: 'billing-api' });
    render(<FilesScreen />);
    await screen.findByRole('tree', { name: 'billing-api (main)' });
    expect(screen.queryByRole('button', { name: /Folder actions/ })).toBeNull();
  });

  it('reveals the active file: opens its project, expands its folders and selects the row', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('billing-api', '/Users/you/code/billing-api', 'src/invoices/invoice.ts');
    render(<FilesScreen />);
    await screen.findByRole('tree', { name: 'oide (main)' });
    expect(screen.queryByRole('tree', { name: 'billing-api (main)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reveal active file' }));
    const tree = await screen.findByRole('tree', { name: 'billing-api (main)' });
    const row = await within(tree).findByRole('treeitem', { name: 'invoice.ts' });
    expect(row.getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(row.getAttribute('tabindex')).toBe('0'));
  });

  it('a quick-open request opens the file in its checkout and reveals it in the tree', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    render(<FilesScreen />);
    await screen.findByRole('tree', { name: 'oide (main)' });
    useFiles.getState().requestOpen({ root: '/Users/you/code/docs-site', path: 'content/docs/start/quickstart.mdx', line: 3 });
    const tree = await screen.findByRole('tree', { name: 'docs-site (main)' });
    expect(await within(tree).findByRole('treeitem', { name: /^quickstart\.mdx/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /quickstart\.mdx/ }).getAttribute('aria-selected')).toBe('true');
    expect(useFiles.getState().pending).toBeUndefined();
  });
});

describe('Files editor tabs', () => {
  it('a preview tab is replaced by the next preview; editing, opening it again or Keep open keeps it', () => {
    const root = '/Users/you/code/billing-api';
    const s = useFiles.getState();
    const tabs = () => useFiles.getState().tabs.map((t) => `${t.path}${t.preview ? '*' : ''}`);
    s.openFile('billing-api', root, 'a.ts');
    s.openFile('billing-api', root, 'b.ts', { preview: true });
    s.openFile('billing-api', root, 'c.ts');
    expect(tabs()).toEqual(['a.ts', 'b.ts*', 'c.ts']);

    // The next preview takes the old one's place (and its per-tab state goes).
    s.setMdView(tabId(root, 'b.ts'), 'edit');
    s.openFile('billing-api', root, 'd.ts', { preview: true });
    expect(tabs()).toEqual(['a.ts', 'd.ts*', 'c.ts']);
    expect(useFiles.getState().active).toBe(tabId(root, 'd.ts'));
    expect(useFiles.getState().mdView).toEqual({});

    // A preview of a file already open just shows its tab, kept or not.
    s.openFile('billing-api', root, 'a.ts', { preview: true });
    expect(tabs()).toEqual(['a.ts', 'd.ts*', 'c.ts']);
    expect(useFiles.getState().active).toBe(tabId(root, 'a.ts'));

    // Opening the previewed file any other way keeps it.
    s.openFile('billing-api', root, 'd.ts');
    expect(tabs()).toEqual(['a.ts', 'd.ts', 'c.ts']);

    // Editing keeps a preview: the next preview is a new tab.
    s.openFile('billing-api', root, 'e.ts', { preview: true });
    s.setDirty(tabId(root, 'e.ts'), true);
    s.openFile('billing-api', root, 'f.ts', { preview: true });
    expect(tabs()).toEqual(['a.ts', 'd.ts', 'c.ts', 'e.ts', 'f.ts*']);

    s.pinTab(tabId(root, 'f.ts'));
    expect(tabs()).toEqual(['a.ts', 'd.ts', 'c.ts', 'e.ts', 'f.ts']);
  });

  it('a click in the tree previews a file (italic tab), a double click keeps it open', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    render(<FilesScreen />);
    const tree = await screen.findByRole('tree', { name: 'oide (main)' });
    fireEvent.click(await within(tree).findByRole('treeitem', { name: /extensions/ }));
    const registry = await within(tree).findByRole('treeitem', { name: 'registry.ts' });
    const tabs = () => useFiles.getState().tabs.map((t) => `${t.path}${t.preview ? '*' : ''}`);

    fireEvent.click(registry);
    const tab = await screen.findByRole('tab', { name: /registry\.ts, preview/ });
    expect(tab.querySelector('.italic')?.textContent).toBe('registry.ts');
    fireEvent.click(within(tree).getByRole('treeitem', { name: 'loader.ts' }));
    expect(tabs()).toEqual(['src/extensions/loader.ts*']);

    // Double click on the row keeps it; the next click opens a new preview beside it.
    const loader = within(tree).getByRole('treeitem', { name: 'loader.ts' });
    fireEvent.click(loader);
    fireEvent.click(loader);
    fireEvent.doubleClick(loader);
    expect(tabs()).toEqual(['src/extensions/loader.ts']);
    fireEvent.click(within(tree).getByRole('treeitem', { name: 'registry.ts' }));
    expect(tabs()).toEqual(['src/extensions/loader.ts', 'src/extensions/registry.ts*']);

    // Double click on the tab keeps it too.
    fireEvent.doubleClick(await screen.findByRole('tab', { name: /registry\.ts, preview/ }));
    expect(tabs()).toEqual(['src/extensions/loader.ts', 'src/extensions/registry.ts']);
    expect(screen.getByRole('tab', { name: /registry\.ts/ }).querySelector('.italic')).toBeNull();

    // Space previews a file, Enter keeps it open.
    useFiles.getState().closeTabs(useFiles.getState().tabs.map((t) => t.id));
    fireEvent.keyDown(within(tree).getByRole('treeitem', { name: 'registry.ts' }), { key: ' ' });
    expect(tabs()).toEqual(['src/extensions/registry.ts*']);
    fireEvent.keyDown(within(tree).getByRole('treeitem', { name: 'loader.ts' }), { key: 'Enter' });
    expect(tabs()).toEqual(['src/extensions/registry.ts*', 'src/extensions/loader.ts']);

    // Typing in a preview keeps it.
    fireEvent.click(within(tree).getByRole('treeitem', { name: 'registry.ts' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Type in src/extensions/registry.ts' }));
    expect(tabs()).toEqual(['src/extensions/registry.ts', 'src/extensions/loader.ts']);

    // Keep open in the tab menu.
    fireEvent.click(within(tree).getByRole('treeitem', { name: 'loader.ts' }));
    useFiles.getState().closeTab(tabId(OIDE, 'src/extensions/loader.ts'));
    fireEvent.click(within(tree).getByRole('treeitem', { name: 'loader.ts' }));
    fireEvent.contextMenu(await screen.findByRole('tab', { name: /loader\.ts, preview/ }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Keep open' }));
    expect(tabs()).toEqual(['src/extensions/registry.ts', 'src/extensions/loader.ts']);
  });
  it('keeps the unsaved marker and the close warning after leaving Files and coming back', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('billing-api', '/Users/you/code/billing-api', 'src/invoices/invoice.ts');
    const first = render(<FilesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Type in src/invoices/invoice.ts' }));
    expect(within(screen.getByRole('tab', { name: /invoice\.ts/ })).getByLabelText('unsaved changes')).toBeTruthy();

    // Leave the screen (AppFrame unmounts it) and come back.
    first.unmount();
    render(<FilesScreen />);
    const tab = await screen.findByRole('tab', { name: /invoice\.ts/ });
    expect(within(tab).getByLabelText('unsaved changes')).toBeTruthy();

    // Auto save is on, but nothing could write the edit (no editor here): it asks.
    fireEvent.click(screen.getByRole('button', { name: 'Close invoice.ts' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save changes before closing?' });
    expect(within(dialog).getByRole('list', { name: 'Unsaved files' }).textContent).toBe('src/invoices/invoice.ts');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useFiles.getState().tabs).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close invoice.ts' }));
    fireEvent.click(await screen.findByRole('button', { name: "Don't save" }));
    await waitFor(() => expect(useFiles.getState().tabs).toHaveLength(0));
    expect(useFiles.getState().dirty).toEqual({});
  });

  it('right-click on a tab offers Close, Close all to the right and Close all; middle click closes', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    const root = '/Users/you/code/billing-api';
    const s = useFiles.getState();
    for (const p of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']) s.openFile('billing-api', root, p);
    s.setActive(useFiles.getState().tabs[3]!.id); // d.ts
    render(<FilesScreen />);
    const names = () => useFiles.getState().tabs.map((t) => t.path);
    const activePath = () => useFiles.getState().tabs.find((t) => t.id === useFiles.getState().active)?.path;
    const menuFor = async (name: RegExp) => {
      fireEvent.contextMenu(await screen.findByRole('tab', { name }));
      return screen.getByRole('menu', { name: /^Actions for/ });
    };

    // Close all to the right of b.ts: the active d.ts goes, b.ts becomes active.
    fireEvent.click(within(await menuFor(/b\.ts/)).getByRole('menuitem', { name: 'Close all to the right' }));
    expect(names()).toEqual(['a.ts', 'b.ts']);
    expect(activePath()).toBe('b.ts');

    // Nothing to the right of the last tab.
    expect((within(await menuFor(/b\.ts/)).getByRole('menuitem', { name: 'Close all to the right' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Close' }));
    expect(names()).toEqual(['a.ts']);

    // Middle click closes a tab.
    s.openFile('billing-api', root, 'c.ts');
    fireEvent(await screen.findByRole('tab', { name: /c\.ts/ }), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(names()).toEqual(['a.ts']);

    // Close all asks once when files have unsaved changes.
    s.openFile('billing-api', root, 'c.ts');
    s.setDirty(useFiles.getState().tabs[0]!.id, true);
    s.setDirty(useFiles.getState().tabs[1]!.id, true);
    fireEvent.click(within(await menuFor(/a\.ts/)).getByRole('menuitem', { name: 'Close all' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save changes before closing?' });
    const listed = within(within(dialog).getByRole('list', { name: 'Unsaved files' })).getAllByRole('listitem');
    expect(listed.map((li) => li.textContent)).toEqual(['a.ts', 'c.ts']);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(names()).toEqual(['a.ts', 'c.ts']);
    fireEvent.click(within(await menuFor(/a\.ts/)).getByRole('menuitem', { name: 'Close all' }));
    fireEvent.click(await screen.findByRole('button', { name: "Don't save" }));
    await waitFor(() => expect(names()).toEqual([]));
    expect(useFiles.getState().dirty).toEqual({});
  });
});

describe('Files tab bar', () => {
  it('holds only the open files; views, position and Save sit in the file status bar', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    await useSettings.getState().load();
    autoSave(false);
    useFiles.getState().openFile('billing-api', '/Users/you/code/billing-api', 'README.md');
    render(<FilesScreen />);
    const tablist = await screen.findByRole('tablist', { name: 'Open files' });
    fireEvent.click(screen.getByRole('button', { name: 'Type in README.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Report status' }));

    // The tab bar row has the tab list (and its menu) only: no toggles, no Ln/Col, no Save.
    const bar = tablist.parentElement!;
    expect(within(bar).queryByRole('group')).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(bar.textContent).not.toMatch(/Ln \d|Markdown/);

    const status = screen.getByRole('contentinfo', { name: 'File status' });
    expect(within(status).getByRole('group', { name: 'Markdown view' })).toBeTruthy();
    expect(within(status).getByRole('button', { name: 'Save' })).toBeTruthy();
    fireEvent.click(within(status).getByRole('button', { name: 'Edit' }));
    expect(status.textContent).toContain('Ln 3, Col 7 · Markdown');
  });
});

describe('Files auto save', () => {
  it('shows no Save button while Auto save keeps the file written, "Saving…" while it writes, and Save again when it failed', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    await useSettings.getState().load();
    useFiles.getState().openFile('billing-api', '/Users/you/code/billing-api', 'README.md');
    render(<FilesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Type in README.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Report status' }));
    const status = screen.getByRole('contentinfo', { name: 'File status' });
    expect(within(screen.getByRole('tab', { name: /README\.md/ })).getByLabelText('unsaved changes')).toBeTruthy();
    expect(within(status).queryByRole('button', { name: 'Save' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Report saving' }));
    expect(within(status).getByRole('status').textContent).toBe('Saving…');
    fireEvent.click(screen.getByRole('button', { name: 'Report a failed auto save' }));
    expect(within(status).getByRole('button', { name: 'Save' })).toBeTruthy();

    // Settings › Editor › Auto save off: the Save button is back.
    fireEvent.click(screen.getByRole('button', { name: 'Report status' }));
    expect(within(status).queryByRole('button', { name: 'Save' })).toBeNull();
    autoSave(false);
    expect(await within(status).findByRole('button', { name: 'Save' })).toBeTruthy();
  });

  it('writes the pending saves of closing tabs first, so it does not ask', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    await useSettings.getState().load();
    const root = '/Users/you/code/billing-api';
    useFiles.getState().openFile('billing-api', root, 'a.ts');
    render(<FilesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Type in a.ts' }));
    const flushed: string[][] = [];
    setPendingSavesFlusher(async (ids) => {
      flushed.push([...ids]);
      for (const id of ids) useFiles.getState().setDirty(id, false);
    });
    onTestFinished(() => setPendingSavesFlusher(async () => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Close a.ts' }));
    await waitFor(() => expect(useFiles.getState().tabs).toEqual([]));
    expect(flushed).toEqual([[tabId(root, 'a.ts')]]);
    expect(screen.queryByRole('dialog')).toBeNull();

    // Auto save off: nothing is written for you, closing asks.
    autoSave(false);
    useFiles.getState().openFile('billing-api', root, 'a.ts');
    fireEvent.click(await screen.findByRole('button', { name: 'Type in a.ts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close a.ts' }));
    expect(await screen.findByRole('dialog', { name: 'Save changes before closing?' })).toBeTruthy();
    expect(flushed).toHaveLength(1);
    expect(useFiles.getState().tabs).toHaveLength(1);
  });
});

describe('Files unsaved changes dialog', () => {
  /** Stands in for the editor's Save: records what it was asked to write; `fail` names tabs that cannot be written. */
  function stubSave(fail: Record<string, string> = {}) {
    const saved: string[][] = [];
    setTabsSaver(async (ids) => {
      saved.push([...ids]);
      const failed = new Map(ids.filter((id) => fail[id]).map((id) => [id, fail[id]!]));
      for (const id of ids) if (!failed.has(id)) useFiles.getState().setDirty(id, false);
      return failed;
    });
    onTestFinished(() => setTabsSaver(async () => new Map()));
    return saved;
  }

  it('Auto save off: Save writes the file and closes its tab; focus is on Save and traps in the dialog', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    await useSettings.getState().load();
    autoSave(false);
    const root = '/Users/you/code/billing-api';
    useFiles.getState().openFile('billing-api', root, 'src/a.ts');
    render(<FilesScreen />);
    const saved = stubSave();
    fireEvent.click(await screen.findByRole('button', { name: 'Type in src/a.ts' }));
    const close = screen.getByRole('button', { name: 'Close a.ts' });
    close.focus();
    fireEvent.click(close);

    const dialog = await screen.findByRole('dialog', { name: 'Save changes before closing?' });
    expect(within(dialog).getByRole('list', { name: 'Unsaved files' }).textContent).toBe('src/a.ts');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    await waitFor(() => expect(document.activeElement).toBe(save));
    // Tab stays in the dialog (Dialog's focus trap; jsdom has no layout, so the cycle order is tested in @oide/ui).
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Cancel: focus goes back to the close button, nothing written.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(close);
    expect(saved).toEqual([]);
    expect(useFiles.getState().tabs).toHaveLength(1);

    fireEvent.click(close);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(useFiles.getState().tabs).toEqual([]));
    expect(saved).toEqual([[tabId(root, 'src/a.ts')]]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("Don't save closes without writing", async () => {
    await setupMockApp({ screen: 'files', params: {} });
    await useSettings.getState().load();
    autoSave(false);
    useFiles.getState().openFile('billing-api', '/Users/you/code/billing-api', 'a.ts');
    render(<FilesScreen />);
    const saved = stubSave();
    fireEvent.click(await screen.findByRole('button', { name: 'Type in a.ts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close a.ts' }));
    fireEvent.click(await screen.findByRole('button', { name: "Don't save" }));
    await waitFor(() => expect(useFiles.getState().tabs).toEqual([]));
    expect(saved).toEqual([]);
  });

  it('lists every unsaved file (eight, then "and N more"); a failed write keeps the tabs open and shows why', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    await useSettings.getState().load();
    autoSave(false);
    const root = '/Users/you/code/billing-api';
    const paths = Array.from({ length: 10 }, (_, i) => `src/f${i}.ts`);
    const s = useFiles.getState();
    for (const p of paths) s.openFile('billing-api', root, p, { preview: false });
    for (const t of useFiles.getState().tabs) s.setDirty(t.id, true);
    // One more, saved: it closes with the rest and is not listed.
    s.openFile('billing-api', root, 'clean.ts', { preview: false });
    render(<FilesScreen />);
    const saved = stubSave({ [tabId(root, 'src/f9.ts')]: 'disk full' });

    fireEvent.contextMenu(await screen.findByRole('tab', { name: /f0\.ts/ }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Close all' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save changes before closing?' });
    const items = () => within(within(dialog).getByRole('list', { name: 'Unsaved files' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(items()).toEqual([...paths.slice(0, 8), 'and 2 more']);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/A file could not be saved, so nothing was closed/);
    expect(saved).toEqual([paths.map((p) => tabId(root, p))]);
    // The failing file is named with its error, even past the first eight.
    expect(items()).toEqual([...paths.slice(0, 8), "src/f9.tsCouldn't save: disk full", 'and 1 more']);
    expect(useFiles.getState().tabs).toHaveLength(11);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(useFiles.getState().tabs).toHaveLength(11);
    expect(Object.keys(useFiles.getState().dirty)).toEqual([tabId(root, 'src/f9.ts')]);
  });
});

describe('Files package.json dependency versions', () => {
  it('a newer version hint opens Spawn with an upgrade goal for the package', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('billing-api', '/Users/you/code/billing-api', 'package.json');
    render(<FilesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Click a newer version' }));
    const route = useRouter.getState().route;
    expect(route.screen).toBe('spawn');
    const params = route.params as { projectId?: string; goal?: string; context?: unknown[] };
    expect(params.projectId).toBe('billing-api');
    expect(params.goal).toContain('Upgrade the npm package `eslint` in package.json (devDependencies) from `^9.0.0` to 10.15.0.');
    expect(params.goal).toMatch(/changelog/i);
    expect(params.context).toEqual([{ kind: 'file', path: 'package.json', title: 'package.json · eslint' }]);
  });
});

describe('Files Markdown preview', () => {
  const BILLING = '/Users/you/code/billing-api';
  const view = () => screen.getByRole('group', { name: 'Markdown view' });
  const pressed = (name: string) => within(view()).getByRole('button', { name }).getAttribute('aria-pressed');

  it('opens Markdown in the preview, switches to edit (button or Ctrl+Shift+V) and reopens in the preview', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('billing-api', BILLING, 'README.md');
    render(<FilesScreen />);
    expect((await screen.findByLabelText('Pane view')).textContent).toBe('preview');
    expect(pressed('Preview')).toBe('true');
    expect(pressed('Edit')).toBe('false');

    const detach = keymap.attach(window);
    onTestFinished(detach);
    fireEvent.click(within(view()).getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Pane view').textContent).toBe('edit');
    expect(pressed('Edit')).toBe('true');

    fireEvent.keyDown(window, { key: 'V', ctrlKey: true, shiftKey: true });
    expect(screen.getByLabelText('Pane view').textContent).toBe('preview');
    fireEvent.keyDown(window, { key: 'V', ctrlKey: true, shiftKey: true });
    expect(screen.getByLabelText('Pane view').textContent).toBe('edit');

    // Closing forgets the choice: the file opens on its rendered page again.
    fireEvent.click(screen.getByRole('button', { name: 'Close README.md' }));
    expect(useFiles.getState().mdView).toEqual({});
    useFiles.getState().openFile('billing-api', BILLING, 'README.md');
    await waitFor(() => expect(screen.getByLabelText('Pane view').textContent).toBe('preview'));
  });

  it('shows no Markdown toggle for other files, opens linked files and shows the source when jumping to a line', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('billing-api', BILLING, 'src/invoices/invoice.ts');
    render(<FilesScreen />);
    expect((await screen.findByLabelText('Pane view')).textContent).toBe('source');
    expect(screen.queryByRole('group', { name: 'Markdown view' })).toBeNull();

    // A relative link in the preview opens that file of the same checkout.
    fireEvent.click(screen.getByRole('button', { name: 'Follow a link' }));
    expect(useFiles.getState().active).toBe(tabId(BILLING, 'docs/guide.md'));

    // Quick open to a line of a Markdown file shows its source beside the preview.
    useFiles.getState().requestOpen({ root: BILLING, path: 'README.md', line: 2 });
    await waitFor(() => expect(useFiles.getState().active).toBe(tabId(BILLING, 'README.md')));
    await waitFor(() => expect(screen.getByLabelText('Pane view').textContent).toBe('edit'));
  });
});

describe('Files changes view', () => {
  const BILLING = '/Users/you/code/billing-api';
  const group = () => screen.getByRole('group', { name: 'Changes view' });
  const pressed = (name: string) => within(group()).getByRole('button', { name }).getAttribute('aria-pressed');
  const shown = () => screen.getByLabelText('Changes shown').textContent;
  let snapshot: Map<string, string>;
  beforeEach(() => {
    snapshot = new Map(mockFiles.get(BILLING));
    localStorage.removeItem('oide.files.diffLayout');
  });
  afterEach(() => {
    mockFiles.set(BILLING, snapshot);
  });

  it('opens a changed file on its changes, switches unified / split / file, and remembers the layout', async () => {
    const tree = mockFiles.get(BILLING)!;
    tree.set('src/invoices/invoice.ts', `${tree.get('src/invoices/invoice.ts')}// changed
`);
    tree.set('src/webhooks/handler.ts', `${tree.get('src/webhooks/handler.ts')}// changed
`);
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('billing-api', BILLING, 'src/invoices/invoice.ts');
    render(<FilesScreen />);

    await waitFor(() => expect(shown()).toBe('unified'));
    expect(pressed('Unified')).toBe('true');
    expect(pressed('Split')).toBe('false');
    expect(pressed('File')).toBe('false');

    fireEvent.click(within(group()).getByRole('button', { name: 'Split' }));
    expect(shown()).toBe('split');
    expect(localStorage.getItem('oide.files.diffLayout')).toBe('split');
    fireEvent.click(within(group()).getByRole('button', { name: 'File' }));
    expect(shown()).toBe('off');
    expect(pressed('File')).toBe('true');

    // The next changed file opens side by side (the last layout picked); this one keeps its choice.
    useFiles.getState().openFile('billing-api', BILLING, 'src/webhooks/handler.ts');
    await waitFor(() => expect(shown()).toBe('split'));
    useFiles.getState().setActive(tabId(BILLING, 'src/invoices/invoice.ts'));
    await waitFor(() => expect(shown()).toBe('off'));

    // A file without changes has no changes view.
    useFiles.getState().openFile('billing-api', BILLING, 'package.json');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Changes view' })).toBeNull());
    expect(shown()).toBe('off');
  });

  it('a file being edited stays in the editor when its save makes it changed (no jump to its diff)', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('billing-api', BILLING, 'package.json');
    render(<FilesScreen />);
    const id = tabId(BILLING, 'package.json');
    await waitFor(() => expect(useChanges.getState().byRoot[BILLING]).toBeTruthy());
    expect(shown()).toBe('off');
    fireEvent.click(screen.getByRole('button', { name: 'Type in package.json' }));
    await waitFor(() => expect(useFiles.getState().diffView[id]).toBe('off'));

    // Auto save wrote it: the checkout now reports it modified.
    const tree = mockFiles.get(BILLING)!;
    tree.set('package.json', `${tree.get('package.json')} `);
    await act(() => useChanges.getState().load(BILLING));
    expect(useChanges.getState().byRoot[BILLING]?.byPath.get('package.json')?.status).toBe('modified');
    expect(shown()).toBe('off');
    expect(pressed('File')).toBe('true');
  });

  it('a changed Markdown file opens on its changes; Preview and Edit leave them', async () => {
    const tree = mockFiles.get(BILLING)!;
    tree.set('README.md', `${tree.get('README.md')}
More.
`);
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('billing-api', BILLING, 'README.md');
    render(<FilesScreen />);

    await waitFor(() => expect(shown()).toBe('unified'));
    expect(within(group()).queryByRole('button', { name: 'File' })).toBeNull();
    const md = screen.getByRole('group', { name: 'Markdown view' });
    expect(within(md).getByRole('button', { name: 'Preview' }).getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(within(md).getByRole('button', { name: 'Preview' }));
    expect(shown()).toBe('off');
    expect(screen.getByLabelText('Pane view').textContent).toBe('preview');
    fireEvent.click(within(group()).getByRole('button', { name: 'Split' }));
    expect(shown()).toBe('split');
  });
});

describe('Files search and replace', () => {
  it('searches content across projects, groups by file with highlighted previews and opens a match', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    render(<FilesScreen />);
    await screen.findByRole('tree', { name: 'oide (main)' });
    fireEvent.click(screen.getByRole('button', { name: 'Search in files' }));
    const panel = screen.getByRole('complementary', { name: 'Search' });
    const field = () => within(panel).getByRole('textbox', { name: 'Search text' });
    fireEvent.change(field(), { target: { value: 'StatusBar' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(await within(panel).findByText(/results? in \d+ files?/)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('files.searchContent', expect.objectContaining({ query: 'StatusBar', roots: expect.arrayContaining([OIDE, '/Users/you/code/billing-api']) }));
    const matches = within(panel).getByRole('list', { name: 'Matches in src/shell/Layout.tsx' });
    expect(within(matches).getAllByRole('button', { name: /^Line/ }).map((b) => /^Line (\d+)/.exec(b.textContent ?? '')?.[1])).toEqual(['2', '2', '9']);
    expect(matches.querySelector('.bg-review-line')?.textContent).toBe('StatusBar');

    // regex errors show inline, without a search
    fireEvent.click(within(panel).getByRole('button', { name: 'Use regular expression' }));
    fireEvent.change(field(), { target: { value: 'Status(' } });
    expect(await within(panel).findByText(/Invalid regular expression/)).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Use regular expression' }));
    fireEvent.change(field(), { target: { value: 'StatusBar' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    const again = await within(panel).findByRole('list', { name: 'Matches in src/shell/Layout.tsx' });
    fireEvent.click(within(again).getAllByRole('button', { name: /^Line/ })[0]!);
    await waitFor(() => expect(screen.getByRole('tab', { name: /Layout\.tsx/ }).getAttribute('aria-selected')).toBe('true'));
    // A result opens in the preview tab; a double click keeps it open.
    expect(useFiles.getState().tabs.find((t) => t.path === 'src/shell/Layout.tsx')?.preview).toBe(true);
    fireEvent.doubleClick(within(again).getAllByRole('button', { name: /^Line/ })[0]!);
    expect(useFiles.getState().tabs.find((t) => t.path === 'src/shell/Layout.tsx')?.preview).toBeUndefined();
  });

  it('Enter searches once: the debounce from the last edit does not run the same search again', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    useScope.setState({ scope: 'oide' });
    render(<FilesScreen />);
    await screen.findByRole('tree', { name: 'oide (main)' });
    fireEvent.click(screen.getByRole('button', { name: 'Search in files' }));
    const panel = screen.getByRole('complementary', { name: 'Search' });
    const field = within(panel).getByRole('textbox', { name: 'Search text' });
    const searches = () => invoke.mock.calls.filter(([channel]) => channel === 'files.searchContent').length;
    fireEvent.change(field, { target: { value: 'Meter' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await within(panel).findByText('4 results in 1 file')).toBeTruthy();
    expect(searches()).toBe(1);
    // Well past the 250ms debounce: nothing else started.
    await new Promise((r) => setTimeout(r, 400));
    expect(searches()).toBe(1);
    expect(useSearch.getState().files).toHaveLength(1);
  });

  it('replaces one match after a preview and refuses a file that changed since the search', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    useScope.setState({ scope: 'oide' });
    render(<FilesScreen />);
    await screen.findByRole('tree', { name: 'oide (main)' });
    fireEvent.click(screen.getByRole('button', { name: 'Search in files' }));
    const panel = screen.getByRole('complementary', { name: 'Search' });
    const field = () => within(panel).getByRole('textbox', { name: 'Search text' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Toggle replace' }));
    fireEvent.change(field(), { target: { value: 'Meter' } });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Replace with' }), { target: { value: 'Gauge' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(await within(panel).findByText('4 results in 1 file')).toBeTruthy();

    fireEvent.click(within(panel).getByRole('button', { name: 'Replace match at line 2, column 10 of src/shell/StatusBar.tsx' }));
    const dialog = await screen.findByRole('dialog', { name: 'Replace 1 match?' });
    const changes = within(dialog).getByLabelText('Changes in src/shell/StatusBar.tsx');
    expect(changes.querySelector('[data-kind="del"]')!.textContent).toContain("import { Meter } from './Meter';");
    expect(changes.querySelector('[data-kind="add"]')!.textContent).toContain("import { Gauge } from './Meter';");
    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace 1 match' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const content = mockFiles.get(OIDE)!.get('src/shell/StatusBar.tsx')!;
    expect(content).toContain("import { Gauge } from './Meter';");
    expect(content).toContain('<Meter label="Session"');
    expect(invoke).toHaveBeenCalledWith(
      'files.replace',
      expect.objectContaining({ replacement: 'Gauge', files: [expect.objectContaining({ path: 'src/shell/StatusBar.tsx', matches: [expect.objectContaining({ line: 2, text: 'Meter' })] })] }),
    );
    expect(useUi.getState().toasts.some((t) => t.message === 'Replaced 1 match in 1 file')).toBe(true);

    // The search re-ran; change the file behind its back, then Replace all: refused as stale.
    expect(await within(panel).findByText('3 results in 1 file')).toBeTruthy();
    const tree = mockFiles.get(OIDE)!;
    tree.set('src/shell/StatusBar.tsx', `// edited by an agent\n${tree.get('src/shell/StatusBar.tsx')}`);
    expect(mockHash(tree.get('src/shell/StatusBar.tsx')!)).not.toBe(useSearch.getState().files[0]!.hash);
    fireEvent.click(within(panel).getByRole('button', { name: 'Replace all' }));
    const all = await screen.findByRole('dialog', { name: 'Replace 3 matches?' });
    fireEvent.click(within(all).getByRole('button', { name: 'Replace 3 matches' }));
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.level === 'warning' && /changed since the search/.test(t.message))).toBe(true));
    expect(tree.get('src/shell/StatusBar.tsx')).toContain('<Meter label="Session"');
  });
});

describe('tree model', () => {
  it('compacts single-folder chains and nests expanded folders', () => {
    const s = {
      nodes: {
        r: {
          '': [
            { name: 'src', path: 'src', kind: 'dir' as const },
            { name: 'a.md', path: 'a.md', kind: 'file' as const },
          ],
          src: [{ name: 'main', path: 'src/main', kind: 'dir' as const }],
          'src/main': [{ name: 'x.ts', path: 'src/main/x.ts', kind: 'file' as const }],
        },
      },
      expanded: { r: { src: true } },
      loading: {},
      errors: {},
    };
    expect(visibleRows('r', s).map((r) => [r.label, r.depth])).toEqual([
      ['src/main', 0],
      ['x.ts', 1],
      ['a.md', 0],
    ]);
    expect(ancestorDirs(['src/main/x.ts', 'docs/a.md'])).toEqual(['src', 'docs', 'src/main']);
  });
});

describe('visibleRows with git-ignored entries', () => {
  const dir = (path: string, ignored?: boolean) => ({ name: path.split('/').pop()!, path, kind: 'dir' as const, ...(ignored ? { ignored } : {}) });
  const file = (path: string, ignored?: boolean) => ({ name: path.split('/').pop()!, path, kind: 'file' as const, ...(ignored ? { ignored } : {}) });

  it('greys out ignored rows and everything under an ignored folder, and never compacts across the boundary', () => {
    const s = {
      nodes: {
        r: {
          '': [dir('dist', true), dir('src'), file('debug.log', true), file('README.md')],
          dist: [file('dist/a.js')],
          src: [dir('src/gen', true)],
          'src/gen': [file('src/gen/x.ts')],
        },
      },
      expanded: { r: { dist: true, src: true, 'src/gen': true } },
      loading: {},
      errors: {},
    };
    expect(visibleRows('r', s).map((r) => [r.label, !!r.ignored])).toEqual([
      ['dist', true],
      ['a.js', true],
      ['src', false],
      ['gen', true],
      ['x.ts', true],
      ['debug.log', true],
      ['README.md', false],
    ]);
  });
});

describe('Files tree legend', () => {
  it('closes with its × for good: the choice is saved in settings and the legend stays gone', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    await useSettings.getState().load();
    const { unmount } = render(<FilesScreen />);

    const legend = await screen.findByRole('note', { name: 'File tree legend' });
    expect(within(legend).getByText('An agent is changing this file')).toBeTruthy();
    fireEvent.click(within(legend).getByRole('button', { name: 'Close the legend' }));
    expect(screen.queryByRole('note', { name: 'File tree legend' })).toBeNull();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { ui: { filesLegendHidden: true } } }));
    expect(useSettings.getState().settings?.ui.filesLegendHidden).toBe(true);

    // Next time the screen opens (or after a restart) the legend does not come back.
    unmount();
    render(<FilesScreen />);
    await screen.findByRole('tree', { name: 'oide (main)' });
    expect(screen.queryByRole('note', { name: 'File tree legend' })).toBeNull();
  });
});

describe('Files images', () => {
  it('opens an SVG on its rendered image with Preview / Edit, and a raster image with no changes view', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    useFiles.getState().openFile('oide', OIDE, 'assets/logo.svg');
    render(<FilesScreen />);
    expect((await screen.findByLabelText('Pane view')).textContent).toBe('preview');
    const svg = screen.getByRole('group', { name: 'SVG view' });
    expect(within(svg).getByRole('button', { name: 'Preview' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(svg).getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Pane view').textContent).toBe('edit');

    useFiles.getState().openFile('oide', OIDE, 'assets/icon.png');
    await waitFor(() => expect(screen.getByLabelText('Pane view').textContent).toBe('source'));
    expect(screen.queryByRole('group', { name: /view$/ })).toBeNull();
    expect(screen.getByLabelText('Changes shown').textContent).toBe('off');
  });
});

describe('the selection toolbar', () => {
  const bar = { width: 200, height: 52 };
  const box = { width: 390, height: 600 };

  it('stands above the selection with a mouse, whole inside the editor also at its right edge', () => {
    expect(placeSelectionBar(bar, box, { start: { top: 200, left: 60 }, bottom: 220 }, false)).toEqual({ top: 160, left: 60 });
    expect(placeSelectionBar(bar, box, { start: { top: 10, left: 380 }, bottom: 30 }, false)).toEqual({ top: 4, left: 182 });
  });

  it('by touch it stands at the lower edge, or at the upper one when the selection ends down there', () => {
    expect(placeSelectionBar(bar, box, { start: { top: 200, left: 380 }, bottom: 220 }, true)).toEqual({ top: 540, left: 182 });
    expect(placeSelectionBar(bar, box, { start: { top: 540, left: 0 }, bottom: 560 }, true)).toEqual({ top: 8, left: 8 });
    // Everything is selected: neither end is in view.
    expect(placeSelectionBar(bar, box, {}, true)).toEqual({ top: 540, left: 8 });
  });
});

describe('Files on a phone', () => {
  beforeEach(() => void vi.stubGlobal('matchMedia', (q: string) => ({ matches: q !== TURNED_QUERY, addEventListener: () => {}, removeEventListener: () => {} })));
  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    // The browser's history follows in a task of its own (lib/backStep.ts).
    await new Promise((done) => setTimeout(done, 20));
  });

  const setup = async () => {
    const app = await setupMockApp({ screen: 'files', params: {} });
    useScope.setState({ scope: 'billing-api' });
    onTestFinished(() => useScope.setState({ scope: 'all' }));
    render(<FilesScreen />);
    return { ...app, tree: await screen.findByRole('tree', { name: 'billing-api (main)' }) };
  };
  const readme = (tree: HTMLElement) => within(tree).findByRole('treeitem', { name: /^README\.md/ });
  const ROOT = '/Users/you/code/billing-api';
  /** The file on disk differs from the last commit, for this test only. */
  const change = async (path: string) => {
    const tree = mockFiles.get(ROOT)!;
    const before = tree.get(path)!;
    onTestFinished(() => void tree.set(path, before));
    tree.set(path, `${before}\n`);
    await act(() => useChanges.getState().load(ROOT));
  };

  it('shows the tree first, the opened file with Back, and the same tree after it', async () => {
    const { tree } = await setup();
    expect(screen.queryByRole('tablist', { name: 'Open files' })).toBeNull();
    // The name has the row: New file and New folder are in the folder menu, also with one project in scope.
    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for billing-api' }));
    for (const name of ['New file…', 'New folder…']) expect(await screen.findByRole('menuitem', { name })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for billing-api' }));
    // It started open (an agent changes a file in it) and is left closed.
    fireEvent.click(await within(tree).findByRole('treeitem', { name: /^test/ }));
    fireEvent.click(await readme(tree));

    expect(await screen.findByRole('tab', { name: /README\.md/ })).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'File tree' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the file tree' }));
    expect(screen.getByRole('tree', { name: 'billing-api (main)' })).toBe(tree);
    expect(within(tree).getByRole('treeitem', { name: /^test/ }).getAttribute('aria-expanded')).toBe('false');
    // The file that is open already opens again.
    fireEvent.click(await readme(tree));
    expect(await screen.findByRole('button', { name: 'Back to the file tree' })).toBeTruthy();
  });

  it('opens the activity as a sheet, and closing the last tab shows the tree', async () => {
    const { tree } = await setup();
    fireEvent.click(await readme(tree));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /^File activity/ }));
    const sheet = await screen.findByRole('dialog', { name: 'File activity' });
    expect(within(sheet).getByRole('heading', { name: "This file's history" })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'File activity' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Tab actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Close all' }));
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'File tree' })).toBeTruthy());
    expect(useFiles.getState().tabs).toEqual([]);
  });

  it('Back from a search result leads to the results, and closing the search to the tree', async () => {
    const { tree } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Search in files' }));
    const panel = await screen.findByRole('complementary', { name: 'Search' });
    expect(screen.queryByRole('complementary', { name: 'File tree' })).toBeNull();
    fireEvent.change(within(panel).getByLabelText('Search text'), { target: { value: 'Stripe' } });
    const list = await within(panel).findByRole('list', { name: 'Matches in README.md' }, { timeout: 3000 });
    fireEvent.click(within(list).getAllByRole('button')[0]!);
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the search results' }));
    expect(screen.getByRole('complementary', { name: 'Search' })).toBe(panel);
    fireEvent.click(within(panel).getByRole('button', { name: 'Close search' }));
    expect(screen.getByRole('tree', { name: 'billing-api (main)' })).toBe(tree);
  });

  it('folds the globs of the search behind Options, which says when they are on', async () => {
    onTestFinished(() => useSearch.setState({ include: '', filtersOpen: false }));
    await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Search in files' }));
    const panel = await screen.findByRole('complementary', { name: 'Search' });
    expect(within(panel).queryByLabelText('Files to include')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Options' }));
    fireEvent.change(within(panel).getByLabelText('Files to include'), { target: { value: '*.md' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Options' }));
    expect(within(panel).getByRole('button', { name: /^Options\s*· on$/ })).toBeTruthy();
  });

  it('shows a diff in one column when Split is saved, and keeps Split for a wide window', async () => {
    // Its own matchMedia, to turn the phone into a wide window.
    let narrow = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({ get matches() { return narrow; }, addEventListener: (_: string, l: () => void) => void listeners.add(l), removeEventListener: (_: string, l: () => void) => void listeners.delete(l) }));
    localStorage.setItem('oide.files.diffLayout', 'split');
    onTestFinished(() => localStorage.removeItem('oide.files.diffLayout'));
    await setup();
    act(() => {
      useFiles.setState({ diffLayout: 'split' });
      useFiles.getState().openFile('billing-api', ROOT, 'src/invoices/invoice.ts');
    });
    await change('src/invoices/invoice.ts');
    const group = await screen.findByRole('group', { name: 'Changes view' });
    const shown = () => screen.getByLabelText('Changes shown').textContent;
    expect(shown()).toBe('unified');
    expect(within(group).queryByRole('button', { name: 'Split' })).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'File' }));
    expect(shown()).toBe('off');
    fireEvent.click(within(group).getByRole('button', { name: 'Unified' }));
    expect(shown()).toBe('unified');
    // An edit pins the view the tab shows, not the phone's one.
    fireEvent.click(screen.getByRole('button', { name: /^Type in/ }));
    expect(localStorage.getItem('oide.files.diffLayout')).toBe('split');

    act(() => {
      narrow = false;
      for (const l of [...listeners]) l();
    });
    expect(shown()).toBe('split');
    expect(within(group).getByRole('button', { name: 'Split' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('has Undo, Find, Save and, in a diff, Ask an agent in the file bar', async () => {
    const { tree } = await setup();
    fireEvent.click(await readme(tree));
    const bar = await screen.findByLabelText('File status');
    fireEvent.click(screen.getByRole('button', { name: 'Report status' }));
    // Nothing to edit in the rendered page.
    expect(within(bar).queryByRole('button', { name: 'Undo' })).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: 'Edit' }));
    expect(within(bar).getByRole('button', { name: 'Undo' })).toHaveProperty('disabled', true);
    expect(within(bar).getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    expect(within(bar).queryByRole('button', { name: 'Ask an agent about this' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Type in README.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Report an edit' }));
    for (const [name, fn] of [['Undo', pane.undo], ['Find in this file', pane.find], ['Save', pane.save]] as const) {
      const button = within(bar).getByRole('button', { name });
      // The press leaves the focus, and with it the keyboard, where it is.
      expect(fireEvent.mouseDown(button)).toBe(false);
      fireEvent.click(button);
      expect(fn).toHaveBeenCalledTimes(1);
    }

    await change('README.md');
    fireEvent.click(await within(bar).findByRole('button', { name: 'Unified' }));
    fireEvent.click(within(bar).getByRole('button', { name: 'Ask an agent about this' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'spawn' });
  });

  it('the terminal panel has a handle, full height and Hide', async () => {
    await setup();
    act(() => useTerminals.getState().openShell('files', OIDE));
    onTestFinished(() => useTerminals.setState({ groups: {}, sessions: {} }));
    const handle = await screen.findByRole('separator', { name: 'Resize the terminal panel' });
    fireEvent.pointerDown(handle, { clientY: 400, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(handle.getAttribute('aria-valuenow')).toBe('360');
    const full = () => screen.getByRole('button', { name: 'Full height' });
    fireEvent.click(full());
    expect(full().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(full());
    expect(screen.getByRole('separator', { name: 'Resize the terminal panel' }).getAttribute('aria-valuenow')).toBe('360');
    fireEvent.click(screen.getByRole('button', { name: 'Hide the terminal panel' }));
    expect(screen.queryByRole('separator', { name: 'Resize the terminal panel' })).toBeNull();
  });

  it('turned, the terminal has the whole height without a handle, with Hide beside its tabs', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    await setup();
    act(() => useTerminals.getState().openShell('files', OIDE));
    onTestFinished(() => useTerminals.setState({ groups: {}, sessions: {} }));
    const hide = await screen.findByRole('button', { name: 'Hide the terminal panel' });
    expect(screen.queryByRole('separator', { name: 'Resize the terminal panel' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Full height' })).toBeNull();
    fireEvent.click(hide);
    expect(screen.queryByRole('button', { name: 'Hide the terminal panel' })).toBeNull();
  });

  describe('turned while the terminal is open', () => {
    let turned = false;
    const listeners = new Set<() => void>();
    const turn = (on: boolean) => {
      turned = on;
      act(() => [...listeners].forEach((l) => l()));
    };
    /** An open file with the terminal under it, upright. */
    const both = async () => {
      turned = false;
      listeners.clear();
      vi.stubGlobal('matchMedia', (q: string) => ({ get matches() { return q !== TURNED_QUERY || turned; }, addEventListener: (_: string, l: () => void) => void listeners.add(l), removeEventListener: (_: string, l: () => void) => void listeners.delete(l), addListener: () => {}, removeListener: () => {} }));
      const header = document.body.appendChild(document.createElement('div'));
      useUi.getState().setHeaderSlot('actions', header);
      onTestFinished(() => {
        useUi.getState().setHeaderSlot('actions', null);
        header.remove();
      });
      const { tree } = await setup();
      fireEvent.click(await readme(tree));
      act(() => useTerminals.getState().openShell('files', OIDE));
      onTestFinished(() => useTerminals.setState({ groups: {}, sessions: {} }));
      await screen.findByRole('button', { name: 'Full height' });
      return tree;
    };
    // By role: what is hidden behind the other one is not found.
    const terminal = () => screen.queryByRole('tablist', { name: 'Terminals: open terminals' });
    const button = () => screen.getByRole('button', { name: 'Terminal' });

    it('a file opened from the tree stands in front of it, and the Terminal button brings it back', async () => {
      const tree = await both();
      turn(true);
      expect(terminal()).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Back to the file tree' }));
      fireEvent.click(await readme(tree));
      expect(terminal()).toBeNull();
      expect(button().getAttribute('aria-pressed')).toBe('false');
      expect(useTerminals.getState().groups.files?.open).toBe(true);
      fireEvent.click(button());
      expect(terminal()).toBeTruthy();
    });

    it('the one used last stays in view', async () => {
      await both();
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Report status' }));
      turn(true);
      expect(terminal()).toBeNull();
      turn(false);
      expect(terminal()).toBeTruthy();
      act(() => screen.getByRole('button', { name: 'Hide the terminal panel' }).focus());
      turn(true);
      expect(terminal()).toBeTruthy();
    });
  });
});
