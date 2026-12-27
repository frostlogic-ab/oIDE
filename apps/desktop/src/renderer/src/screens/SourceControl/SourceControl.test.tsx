// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import SourceControlScreen from './index';
import { ProjectCard } from './ProjectCard';
import { SyncState } from '@oide/protocol';
import { DivergedDialog, openDiverged } from './DivergedDialog';
import { useGit } from './gitStore';
import { baseLabel, commitAuthor, divergedCopy, isDiverged, isDivergedPullError, isPushRejectedError, prView, statusView, syncView } from './model';
import { setupMockApp, stubPhone } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Source control screen', () => {
  it('shows one card per project, and scope switching filters them', async () => {
    const { invoke } = await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);

    expect(await screen.findByRole('region', { name: 'oide' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'billing-api' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'docs-site' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'All projects' })).toBeTruthy();
    // canvas data: sync state with the matching action, worktree rows, the heads-up
    const oide = screen.getByRole('region', { name: 'oide' });
    expect(await within(oide).findByText('2 behind origin')).toBeTruthy();
    expect(within(oide).getByRole('button', { name: 'Pull oide' })).toBeTruthy();
    expect(within(oide).getByText('Build the window shell layout')).toBeTruthy();
    expect(screen.getByText('Two worktrees change the same file')).toBeTruthy();
    expect(screen.getByText('docs-site has 1 unpushed commit')).toBeTruthy();

    await act(async () => {
      await useScope.getState().setScope('billing-api');
    });
    expect(screen.queryByRole('region', { name: 'oide' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'docs-site' })).toBeNull();
    expect(screen.getByRole('region', { name: 'billing-api' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'billing-api' })).toBeTruthy();
    expect(screen.getByText(/1 project · 2 agent worktrees/)).toBeTruthy();
    // the heads-up about oide is out of scope now
    expect(screen.queryByText('Two worktrees change the same file')).toBeNull();
    expect(invoke).toHaveBeenCalledWith('scope.set', { scope: 'billing-api' });
  });

  it('a diverged main opens the rebase-or-merge dialog instead of a failing pull, then rebases and pushes', async () => {
    const { invoke } = await setupMockApp({ screen: 'source-control', params: {} });
    render(<><SourceControlScreen /><DivergedDialog /></>);
    const docs = await screen.findByRole('region', { name: 'docs-site' });
    await within(docs).findByText('1 to push');
    // origin moved on while main has an unpushed commit
    act(() => useGit.getState().patch('docs-site', { sync: SyncState.parse({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2 }) }));
    invoke.mockClear();
    fireEvent.click(await within(docs).findByRole('button', { name: 'Rebase or merge main in docs-site' }));
    const dialog = await screen.findByRole('dialog', { name: 'main and origin/main have diverged' });
    expect(invoke).not.toHaveBeenCalledWith('git.pull', expect.anything());
    expect(within(dialog).getByRole('radio', { name: /Rebase my commits on top/ })).toHaveProperty('checked', true);
    expect(within(dialog).getByRole('checkbox', { name: 'Push to origin/main when done' })).toHaveProperty('checked', true);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Rebase and push' }));
    });
    expect(invoke).toHaveBeenCalledWith('git.pullDiverged', { projectId: 'docs-site', strategy: 'rebase', push: true, from: 'source-control' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a diverged main still offers Push, which opens the rebase-or-merge dialog with push ticked', async () => {
    const { invoke } = await setupMockApp({ screen: 'source-control', params: {} });
    render(<><SourceControlScreen /><DivergedDialog /></>);
    const docs = await screen.findByRole('region', { name: 'docs-site' });
    await within(docs).findByText('1 to push');
    act(() => useGit.getState().patch('docs-site', { sync: SyncState.parse({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 3 }) }));
    invoke.mockClear();
    const push = await within(docs).findByRole('button', { name: 'Push main in docs-site' });
    expect(push.textContent).toBe('Push…');
    expect(within(docs).getByRole('button', { name: 'Rebase or merge main in docs-site' })).toBeTruthy();
    fireEvent.click(push);
    const dialog = await screen.findByRole('dialog', { name: 'main and origin/main have diverged' });
    expect(invoke).not.toHaveBeenCalledWith('git.push', expect.anything());
    expect(within(dialog).getByRole('checkbox', { name: 'Push to origin/main when done' })).toHaveProperty('checked', true);
  });

  it('a conflicting rebase changes nothing and offers to hand the files to an agent', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'source-control', params: {} });
    invoke.mockImplementation(async (name: string, input: unknown) => {
      if (name === 'git.pullDiverged') return { sync: SyncState.parse({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2 }), conflicts: ['src/app.ts'], pushed: false };
      return (real as (n: string, i: unknown) => Promise<unknown>)(name, input);
    });
    useGit.getState().patch('docs-site', { sync: SyncState.parse({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2 }) });
    render(<DivergedDialog />);
    act(() => openDiverged('docs-site', 'sidebar'));
    const dialog = await screen.findByRole('dialog', { name: 'main and origin/main have diverged' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Merge/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Push to origin/main when done' }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
    });
    const conflict = await screen.findByRole('dialog', { name: 'Merging conflicts in 1 file' });
    expect(within(conflict).getByText('src/app.ts')).toBeTruthy();
    expect(within(conflict).getByText(/Nothing was changed/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(conflict).getByRole('button', { name: 'Ask an agent to resolve' }));
    });
    expect(invoke).toHaveBeenCalledWith('git.resolveDiverged', { projectId: 'docs-site', conflicts: ['src/app.ts'] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('reverts the uncommitted main-checkout files after a confirmation', async () => {
    const { invoke } = await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);
    const oide = await screen.findByRole('region', { name: 'oide' });
    expect(await within(oide).findByText('· 1 uncommitted file (CLAUDE.md)')).toBeTruthy();

    fireEvent.click(within(oide).getByRole('button', { name: 'Revert changes on main in oide' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revert changes on main?' });
    expect(within(dialog).getByText(/This can't be undone/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
    // Unpicking the only file disables the action.
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'CLAUDE.md' }));
    expect((within(dialog).getByRole('button', { name: 'Revert 0 of 1' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'CLAUDE.md' }));

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Revert file' }));
    });
    expect(invoke).toHaveBeenCalledWith('git.discard', { projectId: 'oide', files: undefined });
    await waitFor(() => expect(within(oide).queryByText(/uncommitted file/)).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'Revert changes on main?' })).toBeNull();
  });
});

describe('Source control on a phone', () => {
  const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('has what needs you before the projects, without a button that opens it; a wide window has it after', async () => {
    stubPhone();
    await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);
    await screen.findByText('Two worktrees change the same file');
    const side = screen.getByRole('complementary', { name: 'Needs you' });
    expect(follows(side, screen.getByRole('main'))).toBe(true);
    expect(within(side).getAllByRole('heading')[0]!.textContent).toBe('Ready to review');
    expect(screen.queryByRole('button', { name: 'Needs you' })).toBeNull();

    cleanup();
    vi.unstubAllGlobals();
    render(<SourceControlScreen />);
    expect(follows(screen.getByRole('main'), screen.getByRole('complementary', { name: 'Needs you' }))).toBe(true);
  });

  it('opens Review from "Ready to review" and from a worktree', async () => {
    stubPhone();
    await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);
    const side = screen.getByRole('complementary', { name: 'Needs you' });
    const ready = within(side).getAllByRole('link').find((l) => l.getAttribute('href')!.startsWith('#review/'))!;
    fireEvent.click(ready);
    const agentId = ready.getAttribute('href')!.replace('#review/', '');
    expect(useRouter.getState().route).toMatchObject({ screen: 'review', params: { agentId } });

    act(() => useRouter.setState({ route: { screen: 'source-control', params: {} } }));
    const inRow = (await within(screen.getByRole('main')).findAllByRole('link', { name: /^Review / }))[0]!;
    fireEvent.click(inRow);
    expect(useRouter.getState().route).toMatchObject({ screen: 'review', params: { agentId: inRow.getAttribute('href')!.replace('#review/', '') } });
  });
});

describe('Source control worktree row menu', () => {
  it('right-clicking a row opens Review, Focus, copy, folder and git actions; Copy branch name copies it', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);
    const oide = await screen.findByRole('region', { name: 'oide' });
    const row = within(oide).getByText('Build the window shell layout').closest('li')!;
    fireEvent.contextMenu(row, { clientX: 40, clientY: 60 });

    const menu = screen.getByRole('menu', { name: 'Actions for Build the window shell layout' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Review',
      'Open in Focus',
      'Copy branch name',
      'Copy worktree path',
      'Open in Files',
      'Open folder',
      expect.stringMatching(/^Reconcile/),
      'Remove worktree…',
    ]);
    expect(within(menu).getAllByRole('separator')).toHaveLength(2);
    expect(row.className).toContain('bg-selected');

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Copy branch name' }));
    const branch = within(row).getByText(/ · /, { selector: 'span.font-mono' }).textContent!.split(' · ')[0];
    expect(writeText).toHaveBeenCalledWith(branch);
    expect(screen.queryByRole('menu', { name: /^Actions for/ })).toBeNull();

    // the ··· menu lists the same actions, in the same order
    fireEvent.click(within(row).getByRole('button', { name: 'More actions for Build the window shell layout' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Review',
      'Open in Focus',
      'Copy branch name',
      'Copy worktree path',
      'Open in Files',
      'Open folder',
      expect.stringMatching(/^Reconcile/),
      'Remove worktree…',
    ]);
  });

  it('Open in Files opens the worktree, and Remove still asks first', async () => {
    await setupMockApp({ screen: 'source-control', params: {} });
    render(<SourceControlScreen />);
    const oide = await screen.findByRole('region', { name: 'oide' });
    const row = within(oide).getByText('Build the window shell layout').closest('li')!;
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove worktree…' }));
    expect(screen.getByRole('dialog', { name: 'Remove this worktree?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Files' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'files', params: { root: expect.any(String) } });
  });

  it('an orphaned worktree has no agent items and its folder items are disabled', () => {
    const project = { id: 'p1', name: 'oide', path: '/r/oide', trusted: true, createdAt: 0 };
    const wt = { projectId: 'p1', path: '/w/oide/gone', branch: 'oide/gone', baseRef: 'main', ahead: 0, behind: 0, changedFiles: [], orphaned: true };
    render(
      <ProjectCard project={project} agents={{}} open onToggle={() => {}} logOpen={false} onToggleLog={() => {}} git={{ worktrees: [wt], log: [], overlaps: [], loading: false, loadedAt: 1 }} />,
    );
    fireEvent.contextMenu(screen.getByText('oide/gone', { selector: 'span.truncate' }).closest('li')!);
    const menu = screen.getByRole('menu', { name: 'Actions for oide/gone' });
    expect(within(menu).queryByRole('menuitem', { name: 'Review' })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: 'Open in Files' }).hasAttribute('disabled')).toBe(true);
    expect(within(menu).getByRole('menuitem', { name: 'Open folder' }).hasAttribute('disabled')).toBe(true);
    expect(within(menu).getByRole('menuitem', { name: 'Copy worktree path' }).hasAttribute('disabled')).toBe(false);
  });
});

describe('Source control while git state loads (m2)', () => {
  it('says it is loading instead of "0 agent worktrees" and "No commits yet"', () => {
    const project = { id: 'p1', name: 'oide', path: '/r/oide', trusted: true, createdAt: 0 };
    const props = { project, agents: {}, open: true, onToggle: () => {}, logOpen: true, onToggleLog: () => {} };
    const { rerender } = render(<ProjectCard {...props} git={{ worktrees: [], log: [], overlaps: [], loading: true }} />);
    expect(screen.getByText('Loading agent worktrees…')).toBeTruthy();
    expect(screen.getByText('Loading commits…')).toBeTruthy();
    expect(screen.queryByText('No commits yet.')).toBeNull();
    expect(screen.queryByText(/Agent worktrees · 0/)).toBeNull();
    rerender(<ProjectCard {...props} git={{ worktrees: [], log: [], overlaps: [], loading: false, loadedAt: 1 }} />);
    expect(screen.getByText('No commits yet.')).toBeTruthy();
    expect(screen.getByText('Agent worktrees · 0')).toBeTruthy();
    expect(screen.queryByText('Loading agent worktrees…')).toBeNull();
  });

  it('shows "0 files" without a dangling separator when a worktree has no changes', () => {
    const project = { id: 'p1', name: 'oide', path: '/r/oide', trusted: true, createdAt: 0 };
    const wt = (branch: string, diff: { files: number; additions: number; deletions: number }) => ({
      projectId: 'p1', path: `/w/${branch}`, branch, baseRef: 'main', ahead: 0, behind: 0, diff, changedFiles: [], orphaned: false,
    });
    render(
      <ProjectCard
        project={project}
        agents={{}}
        open
        onToggle={() => {}}
        logOpen={false}
        onToggleLog={() => {}}
        git={{ worktrees: [wt('oide/empty', { files: 0, additions: 0, deletions: 0 }), wt('oide/one', { files: 1, additions: 2, deletions: 0 })], log: [], overlaps: [], loading: false, loadedAt: 1 }}
      />,
    );
    const counts = screen.getAllByText(/\bfiles?\b/, { selector: 'span.font-mono' }).map((e) => e.textContent?.replace(/\s+/g, ' ').trim());
    expect(counts).toEqual(['0 files', '1 file · +2']);
  });
});

describe('Source control git state', () => {
  it('a change during a load is read by one more load: the state from before it does not stay', async () => {
    const { invoke, real } = await setupMockApp();
    const answers: Array<(dirtyFiles: string[]) => void> = [];
    invoke.mockImplementation((async (name: string, input: unknown) =>
      name === 'git.sync'
        ? new Promise((resolve) => answers.push((dirtyFiles) => resolve(SyncState.parse({ branch: 'main', ahead: 0, behind: 0, dirtyFiles }))))
        : (real as (n: string, i: unknown) => Promise<unknown>)(name, input)) as never);
    const before = useGit.getState().load('oide');
    // A commit ends while that load has read git already: it, and the change event after it, ask again.
    const after = Promise.all([useGit.getState().load('oide'), useGit.getState().load('oide')]);
    answers[0]!(['committed.txt']);
    await waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!([]);
    await Promise.all([before, after]);
    expect(useGit.getState().byProject.oide!.sync!.dirtyFiles).toEqual([]);
    expect(answers).toHaveLength(2);
  });
});

describe('Source control labels', () => {
  it('maps sync state to the label and action from the canvas', () => {
    expect(syncView({ branch: 'main', upstream: 'origin/main', ahead: 0, behind: 2, dirtyFiles: [] })).toMatchObject({ label: '2 behind origin', action: 'Pull' });
    expect(syncView({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2, dirtyFiles: [] })).toMatchObject({ label: '2 behind origin · 1 to push', action: 'Pull', diverged: true });
    expect(isDiverged({ upstream: 'origin/main', ahead: 1, behind: 1 })).toBe(true);
    expect(isDiverged({ upstream: undefined, ahead: 1, behind: 1 })).toBe(false);
    expect(isDivergedPullError('git pull failed: fatal: Not possible to fast-forward, aborting.')).toBe(true);
    expect(isDivergedPullError('fatal: Need to specify how to reconcile divergent branches.')).toBe(false);
    expect(isPushRejectedError('git push rejected: the remote branch has commits that are not in yours. Pull (or merge) them first, then push again.')).toBe(true);
    expect(isPushRejectedError(' ! [rejected]        main -> main (fetch first)')).toBe(true);
    expect(isPushRejectedError("fatal: 'origin' does not appear to be a git repository")).toBe(false);
    expect(isPushRejectedError('git push failed: ! [remote rejected] oide/fix-non-fast-forward -> oide/fix-non-fast-forward (protected branch hook declined)')).toBe(false);
    expect(divergedCopy('rebase', true)).toEqual({ action: 'Rebase and push', busy: 'Rebasing…' });
    expect(divergedCopy('merge', false)).toEqual({ action: 'Merge', busy: 'Merging…' });
    expect(syncView({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, dirtyFiles: [] })).toMatchObject({ label: '1 to push', action: 'Push' });
    expect(syncView({ branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, dirtyFiles: [] })).toMatchObject({ label: 'Up to date', action: 'Fetch' });
  });

  it('labels the status of a worktree: a turn that asked nothing is neutral, not "Needs you" or "Stopped"', () => {
    const neutral = statusView('paused').color;
    expect(statusView('turn-ended')).toEqual({ label: 'Turn ended', color: neutral });
    expect(statusView('has-question').label).toBe('Needs you');
    expect(statusView('has-question').color).not.toBe(neutral);
    expect(statusView('ready-for-review').label).toBe('Ready for review');
    expect(statusView('stopped').label).toBe('Stopped');
    expect(statusView('turn-ended', true).label).toBe('Folder missing');
    expect(statusView(undefined).label).toBe('No agent');
  });

  it('labels bases, PRs and commit authors', () => {
    expect(baseLabel({ baseRef: 'main', behind: 2 })).toBe('from main · 2 behind');
    expect(baseLabel({ baseRef: 'origin/main', behind: 0 })).toBe('from main · up to date');
    expect(prView(undefined, 'ready-for-review').label).toBe('Ready to open');
    expect(prView(undefined, 'running').label).toBe('No PR');
    expect(prView({ state: 'draft', number: 18 }, 'running').label).toBe('Draft PR #18');
    expect(commitAuthor({ message: 'Scaffold the desktop shell', agent: 'Scaffold' })).toBe('Scaffold agent');
    expect(commitAuthor({ message: 'Merge oide/status-bar: plan usage meters' })).toBe('You, from an agent');
    expect(commitAuthor({ message: 'Bump Stripe SDK' })).toBe('You');
  });
});
