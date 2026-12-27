// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBoard, type Settings } from '@oide/protocol';
import { openSettingsFor } from '../Artifacts/Board/ReadinessPanel';
import { readinessStations, type ReadinessInput, type StationId } from '../Artifacts/Board/readiness';
import { setupMockApp } from '../SourceControl/testing';
import { useLanding } from '../../stores/landing';
import { useProjects } from '../../stores/projects';
import { useSettings } from '../../stores/settings';
import SettingsScreen from './index';
import { CHECKS_NOT_ACCEPTED_FOR_MERGE_MAIN, NO_CHECKS_FOR_MERGE_MAIN, ProjectLanding } from './ProjectLanding';

afterEach(() => {
  cleanup();
  useLanding.setState({ status: { paused: false, projects: [] } });
});

const withMode = (s: Settings, projectId: string, mode: 'manual' | 'pull_request' | 'merge_main', extra: Partial<Settings['agents']['landing']> = {}): Settings => ({
  ...s,
  agents: { ...s.agents, landing: { ...s.agents.landing, ...extra, mode: { [projectId]: mode } } },
});

async function app() {
  const mock = await setupMockApp();
  await useSettings.getState().load();
  const p = useProjects.getState().list.find((x) => x.id === 'oide') ?? useProjects.getState().list[0]!;
  return { ...mock, p };
}

describe('Settings › Projects › How work lands', () => {
  it('is Manual by default, with one line under each option; choosing saves only this project', async () => {
    const { invoke, p } = await app();
    render(<ProjectLanding project={p} settings={useSettings.getState().settings!} />);
    const manual = screen.getByRole('radio', { name: /^Manual/ }) as HTMLInputElement;
    expect(manual.checked).toBe(true);
    expect(screen.getByText('Nothing lands without a click: you open the pull request or merge from Review.')).toBeTruthy();
    expect(screen.getByText(/When work is Verified, oIDE opens its pull request/)).toBeTruthy();
    expect(screen.getByText(/No pull request\. When work is Verified, oIDE merges main into it/)).toBeTruthy();
    // No sub-settings under Manual.
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /^Pull request/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'pull_request' } } } } }));
  });

  it('"Merge into main" also turns on "and push"', async () => {
    const { invoke, p } = await app();
    render(<ProjectLanding project={p} settings={useSettings.getState().settings!} />);
    const merge = screen.getByRole('radio', { name: /^Merge into main/ }) as HTMLInputElement;
    await waitFor(() => expect(merge.disabled).toBe(false));
    fireEvent.click(merge);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { landing: { mode: { [p.id]: 'merge_main' }, localMerge: { [p.id]: { push: true } } } } } }),
    );
  });

  it('Pull request shows the forge switch under it; Merge into main shows "And push main" and why the queue holds', async () => {
    const { p } = await app();
    const s = useSettings.getState().settings!;
    const view = render(<ProjectLanding project={p} settings={withMode(s, p.id, 'pull_request')} />);
    expect(screen.getByRole('switch', { name: 'Ask the forge to merge verified pull requests' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'And push main' })).toBeNull();
    useLanding.setState({ status: { paused: false, projects: [{ projectId: p.id, push: true, queued: [], holding: 'push_refused' }] } });
    view.rerender(<ProjectLanding project={p} settings={withMode(s, p.id, 'merge_main', { localMerge: { [p.id]: { on: false, push: true } } })} />);
    expect(screen.queryByRole('switch', { name: 'Ask the forge to merge verified pull requests' })).toBeNull();
    expect(screen.getByRole('switch', { name: 'And push main' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(screen.getByText('The queue is holding: the remote refused the push: choose Pull request, or try again once it accepts pushes.')).toBeTruthy());
  });

  it('Merge into main: how many Verified changes are checked together, 4 unless chosen, saved for this project only', async () => {
    const { invoke, p } = await app();
    const s = withMode(useSettings.getState().settings!, p.id, 'merge_main');
    render(<ProjectLanding project={p} settings={s} />);
    const select = screen.getByRole('combobox', { name: 'Check up to N Verified changes together' }) as HTMLSelectElement;
    expect(select.value).toBe('4');
    expect([...select.options].map((o) => o.value)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    fireEvent.change(select, { target: { value: '1' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { agents: { landing: { batch: { [p.id]: 1 } } } } }));
  });

  it('a forge switch left on from before stays visible under Manual, so it can be turned off', async () => {
    const { p } = await app();
    const s = useSettings.getState().settings!;
    render(<ProjectLanding project={p} settings={withMode(s, p.id, 'manual', { autoMerge: { [p.id]: { on: true, method: 'squash', withoutRequiredChecks: false, holdWhileMainRed: true } } })} />);
    expect(screen.getByText(/Still on from before/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Ask the forge to merge verified pull requests' }).getAttribute('aria-checked')).toBe('true');
  });

  it('"Merge into main" is disabled without declared checks, and says why', async () => {
    const { invoke, real, p } = await app();
    invoke.mockImplementation(async (command, input) =>
      (command === 'checks.forProject' ? { checks: [], trusted: true, accepted: true, hash: 'h', exists: false, errors: [] } : real(command, input)) as never,
    );
    render(<ProjectLanding project={p} settings={useSettings.getState().settings!} />);
    const merge = screen.getByRole('radio', { name: /^Merge into main/ }) as HTMLInputElement;
    await waitFor(() => expect(merge.disabled).toBe(true));
    expect(screen.getByText(NO_CHECKS_FOR_MERGE_MAIN)).toBeTruthy();
    expect(merge.getAttribute('aria-describedby') && document.getElementById(merge.getAttribute('aria-describedby')!)?.textContent).toContain(NO_CHECKS_FOR_MERGE_MAIN);
  });

  describe('Merge into main while the checks are not accepted', () => {
    /** The declared checks, not accepted; `accept` answers `checks.accept` (main's native confirmation). */
    async function notAccepted(accept: () => void, mode: 'manual' | 'pull_request' | 'merge_main' = 'merge_main') {
      const { invoke, real, p } = await app();
      let accepted = false;
      invoke.mockImplementation(async (command, input) => {
        if (command === 'checks.forProject') return { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted, hash: 'h1', exists: true, errors: [] } as never;
        if (command === 'checks.accept') {
          accept();
          accepted = true;
          return { ok: true } as never;
        }
        return real(command, input) as never;
      });
      const onSaved = vi.fn();
      render(<ProjectLanding project={p} settings={withMode(useSettings.getState().settings!, p.id, mode)} onSaved={onSaved} />);
      const reads = () => invoke.mock.calls.filter(([c]) => c === 'checks.forProject').length;
      return { invoke, p, onSaved, reads };
    }

    it('says that nothing lands yet, and accepting removes it without a reload', async () => {
      const { invoke, p, onSaved } = await notAccepted(() => undefined);
      // The queue's own hold says the same: one message, and none left over once accepted.
      useLanding.setState({ status: { paused: false, projects: [{ projectId: p.id, push: true, queued: ['a1'], holding: 'no_checks' }] } });
      expect(await screen.findByText(CHECKS_NOT_ACCEPTED_FOR_MERGE_MAIN)).toBeTruthy();
      expect(screen.queryByText(/The queue is holding/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Review and accept' }));
      await waitFor(() => expect(screen.queryByText(CHECKS_NOT_ACCEPTED_FOR_MERGE_MAIN)).toBeNull());
      expect(invoke).toHaveBeenCalledWith('checks.accept', { projectId: p.id, hash: 'h1' });
      expect(screen.queryByRole('button', { name: 'Review and accept' })).toBeNull();
      expect(screen.queryByText(/The queue is holding/)).toBeNull();
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith('checks_accept'));
    });

    it('cancelling the confirmation leaves the message and accepts nothing', async () => {
      const { onSaved, reads } = await notAccepted(() => {
        throw new Error('[forbidden] The checks were not accepted.');
      });
      const button = await screen.findByRole('button', { name: 'Review and accept' });
      const before = reads();
      fireEvent.click(button);
      // Read again after the refusal, and still not accepted.
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
      await waitFor(() => expect((screen.getByRole('button', { name: 'Review and accept' }) as HTMLButtonElement).disabled).toBe(false));
      expect(screen.getByText(CHECKS_NOT_ACCEPTED_FOR_MERGE_MAIN)).toBeTruthy();
      expect(onSaved).not.toHaveBeenCalled();
    });

    it('is not said under Manual', async () => {
      const { reads } = await notAccepted(() => undefined, 'manual');
      await waitFor(() => expect(reads()).toBe(1));
      await waitFor(() => expect((screen.getByRole('radio', { name: /^Merge into main/ }) as HTMLInputElement).disabled).toBe(false));
      expect(screen.queryByText(CHECKS_NOT_ACCEPTED_FOR_MERGE_MAIN)).toBeNull();
    });
  });

  it('is not offered for an untrusted project', async () => {
    const { p } = await app();
    render(<ProjectLanding project={{ ...p, trusted: false }} settings={useSettings.getState().settings!} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText(/Trust this project to choose how its work lands/)).toBeTruthy();
  });
});

describe('Autopilot readiness: each action that opens Settings leads to a control drawn there', () => {
  const FORGE = 'Ask the forge to merge verified pull requests';

  /** Follows a station's action as the panel does, and returns the Settings block it lands on (focused). */
  async function follow(id: StationId, edit: (s: Settings) => Settings, over: Partial<ReadinessInput> = {}) {
    const { p } = await app();
    Element.prototype.scrollIntoView = () => undefined;
    const settings = edit(useSettings.getState().settings!);
    const trusted = over.project ? over.project.trusted : true;
    act(() => {
      useSettings.setState({ settings });
      useProjects.setState({ list: useProjects.getState().list.map((x) => (x.id === p.id ? { ...x, trusted } : x)) });
    });
    let n = 0;
    const stations = readinessStations({
      board: defaultBoard((k) => `${k}_${++n}`),
      project: { trusted },
      settings,
      projectId: p.id,
      checks: { checks: [], trusted, accepted: false, hash: 'h', exists: false, errors: [] },
      humanPaths: null,
      pr: { available: true },
      guard: null,
      mainCi: null,
      ...over,
    });
    const action = stations.find((s) => s.id === id)!.action!;
    expect(openSettingsFor('board', p.id, action.do.kind)).toBe(true);
    render(<SettingsScreen />);
    await waitFor(() => expect(document.activeElement?.id).toMatch(/^settings-/));
    return { action, block: document.activeElement as HTMLElement };
  }

  it('Merge under Manual: How work lands, with its choice; the auto-merge switch is not there', async () => {
    const { action, block } = await follow('merge', (s) => withMode(s, 'oide', 'manual', { autoMerge: {} }));
    expect(action.label).toBe('Choose how work lands…');
    const choice = within(block).getByRole('group', { name: 'How work lands' });
    expect((within(choice).getByRole('radio', { name: /^Pull request/ }) as HTMLInputElement).disabled).toBe(false);
    expect(within(block).queryByRole('switch', { name: FORGE })).toBeNull();
  });

  it('Merge under Pull request: the auto-merge switch', async () => {
    const { action, block } = await follow('merge', (s) => withMode(s, 'oide', 'pull_request', { autoMerge: {} }));
    expect(action.label).toBe('Open Ask the forge to merge');
    expect(within(block).getByRole('switch', { name: FORGE }).getAttribute('aria-checked')).toBe('false');
  });

  it('Merge into main: Merge has no action, and Landing opens the choice', async () => {
    const checks = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: true, hash: 'h', exists: true, errors: [] };
    const { block } = await follow('landing', (s) => withMode(s, 'oide', 'merge_main'), { checks });
    expect((within(block).getByRole('radio', { name: /^Merge into main/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(block).queryByRole('switch', { name: FORGE })).toBeNull();
  });

  it('Landing under Manual and Pull request: the choice', async () => {
    for (const mode of ['manual', 'pull_request'] as const) {
      const { block } = await follow('landing', (s) => withMode(s, 'oide', mode));
      expect(within(block).getByRole('group', { name: 'How work lands' })).toBeTruthy();
      cleanup();
    }
  });

  it('Project, untrusted: its Trusted box', async () => {
    const { block } = await follow('project', (s) => s, { project: { trusted: false } });
    expect((within(block).getByRole('checkbox', { name: 'Trusted' }) as HTMLInputElement).checked).toBe(false);
  });

  it('Checks: the checks editor', async () => {
    const { block } = await follow('checks', (s) => s);
    expect(within(block).getByRole('button', { name: /Add/ })).toBeTruthy();
  });

  // These blocks are headings: the controls are the rows below them.
  it.each([
    ['gate', 'Verify work before review', 'agents.verification.checks'],
    ['limits', 'Autopilot', 'agents.autopilot.usageCeiling'],
    ['human-paths', 'Paths that always need a person', 'permissions.humanPaths'],
  ] as const)('%s: its block, with its setting', async (id, heading, setting) => {
    const { block } = await follow(id, (s) => s);
    expect(block.textContent).toBe(heading);
    expect(document.querySelector(`[data-setting="${setting}"]`)).toBeTruthy();
  });
});
