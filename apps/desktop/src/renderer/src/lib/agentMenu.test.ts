import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContextMenuEntry, MenuItem } from '@oide/ui';
import { AgentSummary } from '@oide/protocol';
import { agents } from './mock/fixtures';
import { agentMenuItems, agentMenuLabel } from './agentMenu';
import { useRenameRequest } from '../screens/Focus/actions';
import { useWall } from '../screens/Wall/wallState';
import { useRouter } from '../stores/router';

const fixture = (id: string, patch: Partial<AgentSummary> = {}): AgentSummary => AgentSummary.parse({ ...structuredClone(agents.find((a) => a.id === id)!), ...patch });
const isItem = (e: ContextMenuEntry): e is MenuItem => !('separator' in e);
/** Item ids in order, separators as "|". */
const ids = (entries: ContextMenuEntry[]) => entries.map((e) => (isItem(e) ? e.id : '|'));
const item = (entries: ContextMenuEntry[], id: string) => entries.filter(isItem).find((e) => e.id === id);

afterEach(() => useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] }));

describe('agentMenuItems', () => {
  it('a running agent: Pause and Stop, no Resume, Run again or Archive', () => {
    const agent = fixture('a-shell');
    expect(ids(agentMenuItems(agent, { surface: 'wall_tile' }))).toEqual(['open', 'rename', 'pause', 'stop', 'compact', '|', 'transcript', 'branch', 'path', 'reveal', 'files']);
    expect(item(agentMenuItems(agent, { surface: 'wall_tile' }), 'stop')?.danger).toBe(true);
    expect(agentMenuLabel(agent)).toBe('Actions for Build the window shell layout');
  });

  it('a queued agent shows Pause disabled with the reason, like the Focus header', () => {
    const pause = item(agentMenuItems(fixture('a-shell', { status: 'queued' }), { surface: 'wall_tile' }), 'pause');
    expect(pause).toMatchObject({ disabled: true, title: 'Queued: nothing to pause until it starts' });
  });

  it('a stopped agent: Resume and Run again, then Archive after a separator', () => {
    const entries = agentMenuItems(fixture('a-shell', { status: 'stopped' }), { surface: 'wall_tile' });
    expect(ids(entries)).toEqual(['open', 'rename', 'resume', 'compact', 'run-again', '|', 'transcript', 'branch', 'path', 'reveal', 'files', '|', 'archive']);
    // Its worktree is gone: Resume says why and cannot be picked.
    const blocked = agentMenuItems(fixture('a-shell', { status: 'stopped', resumeBlocked: 'Its worktree was deleted' }), { surface: 'wall_tile' });
    expect(item(blocked, 'resume')).toMatchObject({ disabled: true, title: 'Its worktree was deleted' });
  });

  it('a ready-for-review agent: Review and Open pull request; a PR already open drops Open pull request', () => {
    const agent = fixture('a-webhook', { pr: undefined, pushedTo: undefined });
    expect(ids(agentMenuItems(agent, { surface: 'wall_tile' }))).toEqual(
      ['open', 'review', 'rename', 'compact', 'open-pr', '|', 'transcript', 'branch'].concat(agent.worktreePath ? ['path', 'reveal', 'files'] : [], ['|', 'archive']),
    );
    item(agentMenuItems(agent, { surface: 'wall_tile' }), 'review')!.onSelect();
    expect(useRouter.getState().route).toEqual({ screen: 'review', params: { agentId: 'a-webhook' } });
    const withPr = fixture('a-webhook', { pr: { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open' } });
    expect(ids(agentMenuItems(withPr, { surface: 'wall_tile' }))).not.toContain('open-pr');
  });

  it('an archived agent: Open, Unarchive, Run again, Rename, the copy items, then Delete permanently', () => {
    const agent = fixture('a-shell', { status: 'stopped', archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: true } });
    const entries = agentMenuItems(agent, { surface: 'wall_tile' });
    // The worktree folder is gone: no Reveal or Open in Files.
    expect(ids(entries)).toEqual(['open', 'unarchive', 'run-again', 'rename', '|', 'transcript', 'branch', 'path', '|', 'delete']);
    expect(item(entries, 'delete')).toMatchObject({ label: 'Delete permanently…', danger: true });
  });

  it('Archive uses the surface’s own archive when it has one', () => {
    const archive = vi.fn();
    item(agentMenuItems(fixture('a-shell', { status: 'stopped' }), { surface: 'wall_tile', archive }), 'archive')!.onSelect();
    expect(archive).toHaveBeenCalledOnce();
  });

  it('Rename… opens Focus and asks its header for the title input; Compact… asks first on the Wall', () => {
    const agent = fixture('a-shell');
    item(agentMenuItems(agent, { surface: 'wall_tile' }), 'rename')!.onSelect();
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'a-shell' } });
    expect(useRenameRequest.getState().agentId).toBe('a-shell');
    expect(useRenameRequest.getState().take('a-shell')).toBe(true);
    expect(useRenameRequest.getState().take('a-shell')).toBe(false);

    item(agentMenuItems(agent, { surface: 'wall_tile' }), 'compact')!.onSelect();
    expect(useWall.getState().compactFor).toBe('a-shell');
  });
});
