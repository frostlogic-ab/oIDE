// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { WorktreeRecreatedNote, worktreeRecreatedLine } from './WorktreeRecreatedNote';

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
});
