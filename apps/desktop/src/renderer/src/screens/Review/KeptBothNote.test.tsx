// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentKeptBoth } from '@oide/protocol';
import { KeptBothNote, keptBothLine } from './KeptBothNote';

afterEach(cleanup);

const kept: AgentKeptBoth = {
  target: 'origin/main',
  targetSha: 'c0ffee1234567890',
  sha: 'beefcafe12345678',
  files: [
    { path: 'docs/table.md', hunks: 1, shown: [{ base: ['| 3 | from main |'], branch: ['| 2 | from the branch |'] }] },
    { path: 'CHANGELOG.md', hunks: 3, shown: [{ base: ['- a'], branch: ['- b'], moreBranch: 4 }] },
  ],
  at: 1,
};

describe('KeptBothNote (Review)', () => {
  it('says what oIDE resolved, and lists each file with its hunks, main first', () => {
    expect(keptBothLine(kept)).toBe('Resolved by oIDE: kept both sides in 2 files');
    expect(keptBothLine({ files: [kept.files[0]!] })).toBe('Resolved by oIDE: kept both sides in 1 file');
    render(<KeptBothNote agent={{ keptBoth: kept }} />);
    const note = screen.getByTestId('kept-both-note');
    expect(note.textContent).toContain('Resolved by oIDE: kept both sides in 2 files');
    expect(within(note).getByRole('heading', { name: 'Merge of main' })).toBeTruthy();
    const table = within(note).getByText('docs/table.md').closest('details')!;
    expect(table.textContent).toMatch(/from main.*\| 3 \| from main \|.*from this branch.*\| 2 \| from the branch \|/s);
    const log = within(note).getByText('CHANGELOG.md').closest('details')!;
    expect(log.textContent).toContain('3 hunks');
    expect(log.textContent).toContain('and 4 more lines');
    expect(log.textContent).toContain('2 more not shown');
  });

  it('nothing without a resolution', () => {
    const { container } = render(<KeptBothNote agent={{}} />);
    expect(container.innerHTML).toBe('');
  });
});
