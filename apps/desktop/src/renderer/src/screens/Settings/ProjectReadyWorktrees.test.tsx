// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { EventName, ReadyWorktrees, Settings } from '@oide/protocol';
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
    expect(screen.getByText(/ready only when oIDE starts 7 days or more after the merge/)).toBeTruthy();
    fireEvent.change(select, { target: { value: '0' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { worktrees: { pool: { [p.id]: 0 } } } } }));
    view.rerender(<ProjectReadyWorktrees project={p} settings={withAgents(s, { worktrees: { pool: { [p.id]: 0 } } })} />);
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('0');
    expect(screen.queryByText(/Clean up worktrees/)).toBeNull();
  });

  it('says how many are ready, and follows main', async () => {
    const { bridge } = await setupMockApp();
    await useSettings.getState().load();
    const p = useProjects.getState().list[0]!;
    const listeners = new Set<(s: ReadyWorktrees) => void>();
    const on = bridge.on.bind(bridge);
    bridge.on = ((event: EventName, fn: (s: unknown) => void) => {
      if (event !== 'git.readyWorktreesChanged') return on(event, fn);
      listeners.add(fn);
      return () => listeners.delete(fn);
    }) as typeof bridge.on;
    render(<ProjectReadyWorktrees project={p} settings={useSettings.getState().settings!} />);
    const status = screen.getByRole('status');
    await waitFor(() => expect(status.textContent).toBe('2 worktrees ready'));
    const tell = (s: ReadyWorktrees) => act(() => listeners.forEach((fn) => fn(s)));
    tell({ projectId: 'another', ready: 0, preparing: true });
    expect(status.textContent).toBe('2 worktrees ready');
    tell({ projectId: p.id, ready: 0, preparing: true });
    expect(status.textContent).toBe('Preparing a worktree…');
  });

  it('the branches and worktrees summary counts the ready ones apart', () => {
    const data = { base: 'main', prs: 'checked' as const, roots: [], rows: [] };
    expect(summary(data)).toBe('0 branches · 0 folders · 0 merged');
    expect(summary({ ...data, ready: 2 })).toBe('0 branches · 0 folders · 0 merged · 2 ready for the next agents');
  });
});
