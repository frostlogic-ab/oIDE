// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ScheduleView, type OideBridge } from '@oide/protocol';
import { ScheduleDialog } from '../../components/ScheduleDialog';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { useSchedules } from '../../stores/schedules';
import { SchedulesBlock } from './SchedulesBlock';

/** Settings › Agents › Schedules and the schedule dialog (ADR 0039, Schedules). */

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
const sched = (over: Partial<ScheduleView> = {}): ScheduleView =>
  ScheduleView.parse({
    id: 'sch-1',
    spec: { projectId: 'p1', title: 'Bump deps', autoTitle: true, goal: 'Bump the dependencies\nThen open a PR', mode: 'auto', strategy },
    rule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '02:00' },
    enabled: true,
    anchorAt: 1,
    nextRunAt: new Date(2030, 0, 7, 2, 0).getTime(),
    createdAt: 1,
    updatedAt: 1,
    ...over,
  });

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command === 'schedules.setEnabled') {
    const { enabled } = input as { enabled: boolean };
    const { nextRunAt: _n, ...rest } = sched();
    return enabled ? sched() : { ...rest, enabled: false };
  }
  if (command === 'schedules.runNow') return { agentId: 'agt-9' };
  if (command === 'schedules.delete') return { ok: true };
  if (command === 'schedules.save') return sched({ ...(input as { rule: ScheduleView['rule'] }) });
  throw new Error(`[not_implemented] ${command}`);
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  useProjects.setState({ list: [{ id: 'p1', name: 'oide', path: '/code/oide', trusted: true } as never] });
  useSchedules.setState({ list: [], loaded: true });
});
afterEach(() => cleanup());

describe('Settings › Agents › Schedules', () => {
  it('says how schedules run, and how to make one when there is none', () => {
    render(<SchedulesBlock />);
    expect(screen.getByText(/run only while oIDE is open/)).toBeTruthy();
    expect(screen.getByText(/web mode on a server/)).toBeTruthy();
    expect(screen.getByText(/choose Save as schedule/)).toBeTruthy();
  });

  it('lists each schedule with its project, goal, rule in words, next and last run, and a link to its agent', () => {
    useAgents.setState({ byId: { 'agt-1': { id: 'agt-1' } as never } });
    useSchedules.setState({ list: [sched({ lastRun: { at: new Date(2030, 0, 6, 2, 0).getTime(), outcome: 'started', agentId: 'agt-1' } }), sched({ id: 'sch-2', lastRun: { at: 5, outcome: 'missed' }, holding: 'rate_limited' })] });
    render(<SchedulesBlock />);
    const items = within(screen.getByRole('list', { name: 'Schedules' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText('Bump the dependencies')).toBeTruthy();
    expect(within(items[0]!).getByText(/Weekdays at 02:00/)).toBeTruthy();
    expect(within(items[0]!).getByText('oide')).toBeTruthy();
    expect(within(items[0]!).getByRole('link', { name: 'Open its agent' })).toBeTruthy();
    expect(within(items[1]!).getByText(/Missed/)).toBeTruthy();
    expect(within(items[1]!).getByText(/rate-limited/)).toBeTruthy();
  });

  it('switches off, runs now and deletes through main', async () => {
    useSchedules.setState({ list: [sched()] });
    render(<SchedulesBlock />);
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: /Switch off the schedule/ }));
    });
    expect(invoke).toHaveBeenCalledWith('schedules.setEnabled', { id: 'sch-1', enabled: false });
    expect(screen.getByText(/Next: off/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    });
    expect(invoke).toHaveBeenCalledWith('schedules.runNow', { id: 'sch-1' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete this schedule?' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    });
    expect(invoke).toHaveBeenCalledWith('schedules.delete', { id: 'sch-1' });
    expect(useSchedules.getState().list).toEqual([]);
  });

  it('Edit changes the rule, the goal and the mode (never Bypass)', async () => {
    useSchedules.setState({ list: [sched()] });
    render(<SchedulesBlock />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit schedule' });
    const mode = within(dialog).getByLabelText('Mode') as HTMLSelectElement;
    expect([...mode.options].map((o) => o.value)).not.toContain('bypassPermissions');
    fireEvent.change(mode, { target: { value: 'acceptEdits' } });
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Run the wiki lint' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Daily' }));
    fireEvent.change(within(dialog).getByLabelText('At'), { target: { value: '03:15' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save schedule' }));
    });
    expect(invoke).toHaveBeenCalledWith('schedules.save', expect.objectContaining({ id: 'sch-1', rule: { kind: 'daily', time: '03:15' }, spec: expect.objectContaining({ goal: 'Run the wiki lint', mode: 'acceptEdits', title: 'Run the wiki lint' }) }));
  });
});

describe('ScheduleDialog', () => {
  it('builds a weekday rule, previews it in words, and refuses no days or zero hours', async () => {
    const onSave = vi.fn(async () => {});
    render(<ScheduleDialog open onClose={() => {}} title="Save as schedule" onSave={onSave} />);
    // Weekdays at 02:00 by default.
    expect(screen.getByText(/Weekdays at 02:00 · next/)).toBeTruthy();
    for (const d of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) fireEvent.click(screen.getByRole('button', { name: d }));
    expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/· next/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Saturday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sunday' }));
    expect(screen.getByText(/Weekends at 02:00/)).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Every N hours' }));
    fireEvent.change(screen.getByLabelText('Every'), { target: { value: '0' } });
    expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Every'), { target: { value: '6' } });
    expect(screen.getByText(/Every 6 hours · next/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
    });
    expect(onSave).toHaveBeenCalledWith({ kind: 'hours', every: 6 }, undefined);
  });

  it("shows main's refusal and stays open", async () => {
    const onClose = vi.fn();
    render(<ScheduleDialog open onClose={onClose} title="Save as schedule" onSave={() => Promise.reject(new Error('[forbidden] Schedules run only in trusted projects. Trust the project first.'))} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
    });
    expect(screen.getByRole('alert').textContent).toMatch(/trusted projects/);
    expect(onClose).not.toHaveBeenCalled();
  });
});
