// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Settings } from '@oide/protocol';
import { setupMockApp } from '../SourceControl/testing';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import { ProjectReadyWorktrees } from './ProjectReadyWorktrees';
import { summary } from './leftoversModel';

afterEach(cleanup);

const withAgents = (s: Settings, extra: Partial<Settings['agents']>): Settings => ({ ...s, agents: { ...s.agents, ...extra } });

describe('Settings › Projects › Keep up to N ready worktrees', () => {
  it('is 2 unless chosen, 0 to 8, saved for this project only, and says when a merged worktree is ready', async () => {
    const { invoke } = await setupMockApp();
    await useSettings.getState().load();
    const p = useProjects.getState().list[0]!;
    const s = withAgents(useSettings.getState().settings!, { cleanup: 'after-7-days', worktrees: { pool: {} } });
    const view = render(<ProjectReadyWorktrees project={p} settings={s} />);
    const select = screen.getByRole('combobox', { name: 'Keep up to N ready worktrees' }) as HTMLSelectElement;
    expect(select.value).toBe('2');
    expect([...select.options].map((o) => o.value)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
    expect(screen.getByText(/on After 7 days, a merged agent’s worktree is ready only then/)).toBeTruthy();
    fireEvent.change(select, { target: { value: '0' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { worktrees: { pool: { [p.id]: 0 } } } } }));
    view.rerender(<ProjectReadyWorktrees project={p} settings={withAgents(s, { worktrees: { pool: { [p.id]: 0 } } })} />);
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('0');
    expect(screen.queryByText(/Clean up worktrees/)).toBeNull();
  });

  it('the branches and worktrees summary counts the ready ones apart', () => {
    const data = { base: 'main', prs: 'checked' as const, roots: [], rows: [] };
    expect(summary(data)).toBe('0 branches · 0 folders · 0 merged');
    expect(summary({ ...data, ready: 2 })).toBe('0 branches · 0 folders · 0 merged · 2 ready for the next agents');
  });
});
