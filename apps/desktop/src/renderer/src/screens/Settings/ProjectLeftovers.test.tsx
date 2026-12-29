// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentLeftover } from '@oide/protocol';
import { setupMockApp, stubPhone } from '../SourceControl/testing';
import { useProjects } from '../../stores/projects';
import { AUTO_SWEEP_LINE, ProjectLeftovers } from './ProjectLeftovers';
import { branchItem, mergedBulk, needsConfirm, orphanBulk } from './leftoversModel';

afterEach(cleanup);

async function open() {
  const { invoke } = await setupMockApp();
  const p = useProjects.getState().list.find((x) => x.id === 'oide')!;
  render(<ProjectLeftovers project={p} />);
  // Nothing is read until the person opens the block.
  expect(invoke).not.toHaveBeenCalledWith('git.leftovers', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  await screen.findByRole('table');
  return { invoke, p };
}

const rowOf = (name: string) => screen.getByText(name).closest('tr')!;

describe('Settings › Projects › Agent branches and worktrees', () => {
  it('lists each branch and folder with its agent, last commit, merged state and size', async () => {
    await open();
    expect(within(rowOf('oide/fix-flaky-test')).getByText('Merged into main')).toBeTruthy();
    expect(within(rowOf('oide/fix-flaky-test')).getByText('No agent')).toBeTruthy();
    expect(within(rowOf('oide/fix-flaky-test')).getByText('6 days ago')).toBeTruthy();
    expect(within(rowOf('oide/telemetry-buckets')).getByText('3 commits not merged')).toBeTruthy();
    expect(within(rowOf('oide/telemetry-buckets')).getByText('No folder')).toBeTruthy();
    expect(within(rowOf('oide/docs-wiki-lint')).getByText('Merged (PR #141)')).toBeTruthy();
    expect(within(rowOf('oide/docs-wiki-lint')).getByText('Archived')).toBeTruthy();
    expect(within(rowOf('stray-notes')).getByText('Folder git no longer knows')).toBeTruthy();
    await waitFor(() => expect(within(rowOf('oide/fix-flaky-test')).getByText(/MB$/)).toBeTruthy());
  });

  it('says what oIDE removes on its own: orphaned folders, never a branch', async () => {
    await open();
    expect(screen.getByText(AUTO_SWEEP_LINE)).toBeTruthy();
    expect(AUTO_SWEEP_LINE).toMatch(/Their branches stay/);
  });

  it('offers no delete for a live agent or an open PR', async () => {
    await open();
    const live = rowOf('oide/shell-layout');
    expect(within(live).getByText('Agent on the Agents screen')).toBeTruthy();
    expect(within(live).queryByRole('button')).toBeNull();
    const pr = rowOf('oide/pr-preview');
    expect(within(pr).getByRole('link', { name: /PR #150 open/ })).toBeTruthy();
    expect(within(pr).queryByRole('button')).toBeNull();
  });

  it('asks before deleting an unmerged branch, naming the commits, and sends the tip it showed', async () => {
    const { invoke } = await open();
    fireEvent.click(within(rowOf('oide/telemetry-buckets')).getByRole('button', { name: 'Delete branch oide/telemetry-buckets' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete oide/telemetry-buckets?' });
    expect(within(dialog).getByText('Bucket the session lengths')).toBeTruthy();
    expect(within(dialog).getByText('Wire the opt-in switch')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('git.leftoverRemove', expect.anything());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete branch and 3 commits' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('git.leftoverRemove', { projectId: 'oide', action: 'row', items: [{ branch: 'oide/telemetry-buckets', confirmSha: 'b'.repeat(40) }] }),
    );
    await waitFor(() => expect(screen.queryByText('oide/telemetry-buckets')).toBeNull());
  });

  it('deletes a merged, clean branch on the click itself', async () => {
    const { invoke } = await open();
    fireEvent.click(within(rowOf('oide/fix-flaky-test')).getByRole('button', { name: 'Delete branch oide/fix-flaky-test' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.leftoverRemove', { projectId: 'oide', action: 'row', items: [{ branch: 'oide/fix-flaky-test' }] }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('bulk actions skip live agents, open PRs and folders with uncommitted files, and confirm first', async () => {
    const { invoke } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Delete merged branches (2)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete 2 merged branches?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete merged branches' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('git.leftoverRemove', { projectId: 'oide', action: 'merged', items: [{ branch: 'oide/fix-flaky-test' }, { branch: 'oide/docs-wiki-lint' }] }),
    );
    // The list is read again after the delete.
    await waitFor(() => expect(screen.queryByText('oide/fix-flaky-test')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Remove orphan folders (1)' }));
    const d2 = await screen.findByRole('dialog', { name: 'Remove 1 orphan folder?' });
    expect(within(d2).getByText(/left alone/)).toBeTruthy();
    fireEvent.click(within(d2).getByRole('button', { name: 'Remove folders' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.leftoverRemove', expect.objectContaining({ action: 'orphan-folders', items: [{ path: '/Users/you/.oide/worktrees/oide/stray-notes' }] })));
  });

  it('stops loading folder sizes once unmounted, so nothing sets state after the test ends', async () => {
    const { invoke, real } = await setupMockApp();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    invoke.mockImplementation(async (cmd, ...rest) => {
      if (cmd === 'git.leftoverSize') await held;
      return real(cmd, ...rest);
    });
    const p = useProjects.getState().list.find((x) => x.id === 'oide')!;
    const { unmount } = render(<ProjectLeftovers project={p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    await screen.findByRole('table');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.leftoverSize', expect.anything()));
    unmount();
    release();
    await new Promise((r) => setTimeout(r, 20));
    // The first size was in flight at unmount; the loop must not go on to the next folder.
    expect(invoke.mock.calls.filter(([c]) => c === 'git.leftoverSize')).toHaveLength(1);
  });
});

describe('Settings › Projects › Agent branches and worktrees on a phone', () => {
  beforeEach(stubPhone);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function openCards() {
    const { invoke } = await setupMockApp();
    const p = useProjects.getState().list.find((x) => x.id === 'oide')!;
    render(<ProjectLeftovers project={p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    await screen.findByRole('list', { name: `Agent branches and worktrees of ${p.name}` });
    return invoke;
  }
  const cardOf = (name: string) => screen.getByText(name).closest('li')!;

  it('is one card for each row, with its size and its deletes, and no table', async () => {
    await openCards();
    expect(screen.queryByRole('table')).toBeNull();
    const card = within(cardOf('oide/fix-flaky-test'));
    await waitFor(() => expect(card.getByText(/MB$/)).toBeTruthy());
    expect(card.getByText('Merged into main')).toBeTruthy();
    expect(card.getByText('Last commit 6 days ago')).toBeTruthy();
    expect(card.getByText('No agent')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Delete branch oide/fix-flaky-test' })).toBeTruthy();
    expect(within(cardOf('stray-notes')).getByRole('button', { name: 'Remove folder stray-notes' })).toBeTruthy();
  });

  it('says in words why a row cannot be deleted: a phone shows no tooltip', async () => {
    await openCards();
    const live = cardOf('oide/shell-layout');
    expect(live.textContent).toContain('Agent on the Agents screen: An agent on the Agents screen works here. Remove the agent from the Agents screen instead.');
    expect(within(live).queryByRole('button')).toBeNull();
    const pr = cardOf('oide/pr-preview');
    expect(within(pr).getByRole('link', { name: 'PR #150 open' })).toBeTruthy();
    expect(pr.textContent).toContain('The branch has an open pull request. Close or merge it first.');
  });

  it('still asks before it deletes an unmerged branch', async () => {
    const invoke = await openCards();
    fireEvent.click(screen.getByRole('button', { name: 'Delete branch oide/telemetry-buckets' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete oide/telemetry-buckets?' });
    expect(invoke).not.toHaveBeenCalledWith('git.leftoverRemove', expect.anything());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('oide/telemetry-buckets')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('git.leftoverRemove', expect.anything());
  });
});

describe('leftovers model', () => {
  const row = (r: Partial<AgentLeftover>) => AgentLeftover.parse({ key: 'k', ...r });
  it('needs a confirmation for unmerged commits, uncommitted files, archived agents and unknown folders', () => {
    expect(needsConfirm(row({ branch: 'oide/a', merged: true }), 'branch')).toBe(false);
    expect(needsConfirm(row({ branch: 'oide/a', merged: false }), 'branch')).toBe(true);
    expect(needsConfirm(row({ branch: 'oide/a', merged: true, path: '/w/a', folderExists: true, registered: true, uncommitted: 2 }), 'branch')).toBe(true);
    expect(needsConfirm(row({ branch: 'oide/a', merged: true, agent: { id: 'x', title: 'X', state: 'archived' } }), 'branch')).toBe(true);
    expect(needsConfirm(row({ path: '/w/a', folderExists: true, registered: false }), 'folder')).toBe(true);
    // A folder removal keeps the branch: unmerged commits are not lost.
    expect(needsConfirm(row({ branch: 'oide/a', merged: false, path: '/w/a', folderExists: true, registered: true, uncommitted: 0 }), 'folder')).toBe(false);
  });
  it('sends the tip and consent only when they are needed', () => {
    expect(branchItem(row({ branch: 'oide/a', merged: true, sha: 'a'.repeat(40) }))).toEqual({ branch: 'oide/a' });
    expect(branchItem(row({ branch: 'oide/a', merged: false, sha: 'a'.repeat(40), path: '/w', folderExists: true, uncommitted: 1 }))).toEqual({ branch: 'oide/a', confirmSha: 'a'.repeat(40), discardUncommitted: true });
  });
  it('bulk picks leave blocked and dirty rows alone', () => {
    const rows = [
      row({ key: '1', branch: 'oide/a', merged: true }),
      row({ key: '2', branch: 'oide/b', merged: true, blocked: 'open-pr' }),
      row({ key: '3', branch: 'oide/c', merged: true, path: '/w/c', folderExists: true, registered: true, uncommitted: 1 }),
      row({ key: '4', path: '/w/d', folderExists: true }),
      row({ key: '5', path: '/w/e', folderExists: true, registered: true, agent: { id: 'x', title: 'X', state: 'live' }, blocked: 'live-agent' }),
    ];
    expect(mergedBulk(rows)).toEqual({ rows: [rows[0]], skipped: 2 });
    expect(orphanBulk(rows).rows.map((r) => r.key)).toEqual(['4']);
    expect(orphanBulk(rows).skipped).toBe(1);
  });
});
