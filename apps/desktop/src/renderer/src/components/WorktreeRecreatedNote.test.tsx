// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { WorktreeRecreatedNote, archivedResumeNote, worktreeRecreatedLine } from './WorktreeRecreatedNote';

afterEach(cleanup);

describe('WorktreeRecreatedNote', () => {
  it('says the worktree was recreated from its branch while its setup is still to run', () => {
    render(<WorktreeRecreatedNote agent={{ worktreeRecreated: { at: 1, branch: 'oide/retry-loop' } }} />);
    expect(screen.getByRole('note', { name: 'Worktree recreated' }).textContent).toBe(worktreeRecreatedLine('oide/retry-loop'));
    expect(worktreeRecreatedLine('oide/retry-loop')).toBe('Worktree recreated from oide/retry-loop; setup runs before the next turn');
  });

  it('shows nothing once the setup ran', () => {
    const { container } = render(<WorktreeRecreatedNote agent={{}} />);
    expect(container.textContent).toBe('');
  });

  it('the archived note promises a new worktree only where Unarchive may make one', () => {
    const removed = { at: 1, reason: 'archived-by-user' as const, worktreeRemoved: true };
    const a = { resumeBlocked: 'gone', archived: removed, worktreePath: '/wt/x', branch: 'oide/x', sessionId: 's1' };
    expect(archivedResumeNote(a, true)).toBe('Its worktree was deleted. Unarchive makes it again from oide/x when that branch is still there and its old folder is free.');
    // Untrusted project, a folder the pool handed on, no session: no promise.
    expect(archivedResumeNote(a, false)).toBe('Its worktree was deleted, so it cannot be resumed.');
    expect(archivedResumeNote({ ...a, worktreePath: undefined }, true)).toBe('Its worktree was deleted, so it cannot be resumed.');
    expect(archivedResumeNote({ ...a, sessionId: undefined }, true)).toBe('Its worktree was deleted, so it cannot be resumed.');
    // Blocked for another reason (it never started a session) with its worktree still there.
    expect(archivedResumeNote({ ...a, archived: { ...removed, worktreeRemoved: false }, sessionId: undefined }, true)).toBe('It cannot be resumed.');
    expect(archivedResumeNote({ archived: removed }, true)).toBe('Unarchive it to put it back on the Agents screen and resume it.');
  });

  it('the archived note promises a new worktree to an agent that never started, in the same cases', () => {
    const removed = { at: 1, reason: 'archived-by-user' as const, worktreeRemoved: true };
    const a = { resumeBlocked: 'gone', archived: removed, worktreePath: '/wt/x', branch: 'oide/x', started: false };
    expect(archivedResumeNote(a, true)).toBe('Its worktree was deleted. Unarchive makes it again from oide/x when that branch is still there and its old folder is free.');
    expect(archivedResumeNote(a, false)).toBe('Its worktree was deleted, so it cannot be resumed.');
    expect(archivedResumeNote({ ...a, worktreePath: undefined }, true)).toBe('Its worktree was deleted, so it cannot be resumed.');
    expect(archivedResumeNote({ ...a, branch: undefined }, true)).toBe('Its worktree was deleted, so it cannot be resumed.');
  });
});
