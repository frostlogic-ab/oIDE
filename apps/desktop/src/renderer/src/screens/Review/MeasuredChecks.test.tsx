// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '@oide/protocol';
import { setupMockApp } from '../SourceControl/testing';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useUi } from '../../stores/ui';
import { SummaryPanel } from './SummaryPanel';

afterEach(() => {
  cleanup();
  useUi.setState({ toasts: [] });
});

const agentWith = (patch: Partial<AgentSummary> = {}): AgentSummary => ({ ...useAgents.getState().byId['a-webhook']!, ...patch });
const panel = (agent: AgentSummary) => render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);

describe('Review › Checks oIDE ran', () => {
  it('lists each check with its result and duration, and Run again runs them', async () => {
    const { invoke } = await setupMockApp();
    panel(agentWith());
    const list = await screen.findByRole('list', { name: 'Checks oIDE ran' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Typecheck· 8.4 sView output', 'TestsFlaky· Failed, then passed on a rerun · 23.4 sView output']);
    expect(within(rows[0]!).getByRole('img', { name: 'Passed' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('checks.run', { agentId: 'a-webhook' }));
  });

  it('shows failures with their exit code, Cancel while running, and no Run while the agent works', async () => {
    const { invoke } = await setupMockApp();
    const failed = agentWith({
      checksRun: {
        state: 'done',
        trigger: 'manual',
        startedAt: 1,
        finishedAt: 2,
        checks: [
          { id: 'tests', name: 'Tests', status: 'failed', exitCode: 2, durationMs: 1_250 },
          { id: 'lint', name: 'Lint', status: 'timed-out', durationMs: 900_000 },
        ],
      },
    });
    const first = panel(failed);
    const rows = within(await screen.findByRole('list', { name: 'Checks oIDE ran' })).getAllByRole('listitem');
    expect(rows[0]!.textContent).toContain('exit code 2 · 1.3 s');
    expect(within(rows[0]!).getByRole('img', { name: 'Failed' })).toBeTruthy();
    expect(rows[1]!.textContent).toContain('timed out · 15 min 00 s');
    first.unmount();

    const second = panel(agentWith({ checksRun: { state: 'running', trigger: 'submit', startedAt: 1, checks: [{ id: 'tests', name: 'Tests', status: 'running' }] } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('checks.cancel', { agentId: 'a-webhook' }));
    expect(screen.queryByRole('button', { name: /View output/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
    second.unmount();

    panel(agentWith({ status: 'running', checksRun: undefined }));
    const run = (await screen.findByRole('button', { name: 'Run checks' })) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(screen.getByText(/is still working\. Run the checks once it stops/)).toBeTruthy();
  });

  it('a gate batch: the other members as links, the stacked commit, and whose failure it was (ADR 0050)', async () => {
    await setupMockApp();
    const me = useAgents.getState().byId['a-webhook']!;
    const other = Object.values(useAgents.getState().byId).find((x) => x.id !== me.id)!;
    const check = (status: 'passed' | 'failed' | 'running') => [{ id: 'tests', name: 'Tests', status }];
    const done = { state: 'done' as const, trigger: 'submit' as const, startedAt: 1, finishedAt: 2 };
    const group = () => within(screen.getByRole('group', { name: 'Checked together' }));

    const passed = panel(agentWith({ checksRun: { ...done, checks: check('passed'), pre: [{ id: 'lint', name: 'Lint', status: 'passed' }], batch: { id: 'b1', size: 3, members: [me.id, other.id, 'gone'], sha: '0123456789ab' } } }));
    expect(await screen.findByText('Passed together with 2 others')).toBeTruthy();
    expect(within(group().getByRole('list', { name: 'Checked with' })).getAllByRole('listitem').map((r) => r.textContent)).toEqual([other.title, 'An agent no longer on the Agents screen']);
    expect(group().getByText('0123456')).toBeTruthy();
    expect(group().getByText(/^Lint passed on this agent's work alone first\./)).toBeTruthy();
    fireEvent.click(group().getByRole('link', { name: other.title }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: other.id } });
    passed.unmount();

    // Pinned on this agent: the run below had only its work.
    const failedBatch = { id: 'b1', members: [me.id, other.id], sha: 'fedcba987654', culprits: [me.id], failure: 'own' as const };
    const pinned = panel(agentWith({ checksRun: { ...done, checks: check('failed'), failedBatch } }));
    expect(await screen.findByText('Failed when checked on its own')).toBeTruthy();
    expect(group().getByText(/^The run of .+ below had only this agent's work on it, and main does not fail the same way, so the failure is its own\.$/)).toBeTruthy();
    expect(group().getByRole('link', { name: other.title })).toBeTruthy();
    expect(group().getByText('fedcba9')).toBeTruthy();
    pinned.unmount();

    // Main fails the same checks: said so, never called this agent's own.
    const main = panel(agentWith({ checksRun: { ...done, checks: check('failed'), failedBatch: { ...failedBatch, culprits: [], failure: 'main' } } }));
    expect((await screen.findByText('Failed when checked on its own, and main fails too')).className).not.toContain('text-bad');
    expect(group().getByText(/so the failure is main's, not this agent's\.$/)).toBeTruthy();
    expect(screen.queryByText(/the failure is its own/)).toBeNull();
    main.unmount();
    const { failure: _f, ...undecided } = failedBatch;
    const pending = panel(agentWith({ checksRun: { ...done, checks: check('failed'), failedBatch: { ...undecided, culprits: [] } } }));
    expect(await screen.findByText(/oIDE is finding out whether main fails the same checks/)).toBeTruthy();
    expect(screen.queryByText(/the failure is its own/)).toBeNull();
    pending.unmount();

    // Cleared by the bisection: with whom, and whose failure it was.
    const cleared = panel(agentWith({ checksRun: { ...done, checks: check('passed'), batch: { id: 'b2', size: 2, members: [me.id, 'gone'], sha: '1111111111' }, failedBatch: { ...failedBatch, culprits: [other.id] } } }));
    expect(await screen.findByText(`Passed with 1 other; the failure was ${other.title}'s`)).toBeTruthy();
    cleared.unmount();

    const waiting = panel(agentWith({ checksRun: { state: 'queued', trigger: 'submit', startedAt: 1, waiting: 'batch', waitingUntil: Date.now() + 90_000, checks: [{ id: 'tests', name: 'Tests', status: 'pending' }] } }));
    expect(await screen.findByText(/^Waiting up to 2 min for more submissions, so oIDE can check them together/)).toBeTruthy();
    expect(screen.queryByText(/Waiting for a free slot/)).toBeNull();
    waiting.unmount();

    // Waiting for the person to accept a changed list wins over the search for the culprit.
    const accept = panel(agentWith({ checksRun: { state: 'queued', trigger: 'submit', startedAt: 1, waiting: 'accept', failedBatch: { ...undecided, culprits: [] }, checks: [{ id: 'tests', name: 'Tests', status: 'pending' }] } }));
    expect(await screen.findByText(/^The project's checks changed: accept them above/)).toBeTruthy();
    accept.unmount();
    const firstAccept = panel(agentWith({ checksRun: { state: 'queued', trigger: 'submit', startedAt: 1, waiting: 'accept', firstAccept: true, checks: [{ id: 'tests', name: 'Tests', status: 'pending' }] } }));
    expect(await screen.findByText(/^The project's checks are not accepted yet: accept them above/)).toBeTruthy();
    expect(firstAccept.container.textContent).not.toMatch(/changed/i);
    firstAccept.unmount();

    // Stopped by its fast checks alone: why the others have no row.
    const fast = panel(agentWith({ checksRun: { ...done, fastOnly: true, checks: check('failed') } }));
    expect(await screen.findByText(/^Only the fast checks ran, on this agent's work alone\./)).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Checked together' })).toBeNull();
    fast.unmount();

    // A run that was in no batch says nothing about one.
    panel(agentWith({ checksRun: { ...done, checks: check('failed') } }));
    await screen.findByRole('list', { name: 'Checks oIDE ran' });
    expect(screen.queryByRole('group', { name: 'Checked together' })).toBeNull();
  });

  it('says when a run waits for the machine, and when its failures look like the machine', async () => {
    await setupMockApp();
    const waiting = panel(agentWith({ checksRun: { state: 'queued', trigger: 'submit', startedAt: 1, waiting: 'machine', checks: [{ id: 'tests', name: 'Tests', status: 'pending' }] } }));
    expect(await screen.findByText(/^Checks waiting for the machine/)).toBeTruthy();
    expect(screen.queryByText(/Waiting for a free slot/)).toBeNull();
    waiting.unmount();
    panel(agentWith({ checksRun: { state: 'done', trigger: 'submit', startedAt: 1, finishedAt: 2, environment: 'slow', checks: [{ id: 'tests', name: 'Tests', status: 'failed', exitCode: 1 }] } }));
    expect(await screen.findByText(/look like an overloaded machine, not the code \(it took more than twice its usual time\)/)).toBeTruthy();
  });

  it('shows the setup oIDE ran before the checks (lockfile changed) with its output, and a failed one as the machine', async () => {
    const { invoke } = await setupMockApp();
    const running = panel(agentWith({ checksRun: { state: 'running', trigger: 'submit', startedAt: 1, setup: { why: 'lockfile', status: 'running' }, checks: [{ id: 'tests', name: 'Tests', status: 'pending' }] } }));
    expect(await screen.findByText('Updating dependencies (lockfile changed)')).toBeTruthy();
    running.unmount();
    const setup = { why: 'lockfile' as const, status: 'failed' as const, exitCode: 1, durationMs: 4200 };
    panel(agentWith({ checksRun: { state: 'done', trigger: 'submit', startedAt: 1, finishedAt: 2, environment: 'setup', setup, checks: [{ id: 'tests', name: 'Tests', status: 'cancelled' }] } }));
    expect(await screen.findByText(/could not install this worktree's dependencies again before the checks, so none ran/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View output of Updating dependencies (lockfile changed)' }));
    expect((await screen.findByLabelText('Output of Updating dependencies (lockfile changed)')).textContent).toContain('pnpm install --frozen-lockfile');
    expect(invoke).toHaveBeenCalledWith('checks.setupOutput', { agentId: 'a-webhook' });
  });

  it('a list that changes while the run waits: the open panel asks to accept it', async () => {
    const { invoke, real } = await setupMockApp();
    let accepted = true;
    invoke.mockImplementation(async (command, input) => {
      const out = await real(command, input);
      return (command === 'checks.forProject' ? { ...(out as object), accepted } : out) as never;
    });
    const queued = (waiting: 'machine' | 'accept') => agentWith({ checksRun: { state: 'queued', trigger: 'submit', startedAt: 1, waiting, checks: [{ id: 'tests', name: 'Tests', status: 'pending' }] } });
    const view = panel(queued('machine'));
    expect(await screen.findByText(/^Checks waiting for the machine/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Checks to accept' })).toBeNull();
    accepted = false;
    view.rerender(<SummaryPanel agent={queued('accept')} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);
    expect(await screen.findByRole('region', { name: 'Checks to accept' })).toBeTruthy();
    expect(screen.getByText(/accept them above\. This run then starts on its own/)).toBeTruthy();
  });

  it('shows the output as plain text, never as HTML', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(
      async (command, input) => (command === 'checks.output' ? { text: '<b>x</b>\n<img src=x onerror=alert(1)>', truncated: true } : real(command, input)) as never,
    );
    const { container } = panel(agentWith());
    fireEvent.click(await screen.findByRole('button', { name: 'View output of Tests' }));
    const pre = await screen.findByLabelText('Output of Tests');
    expect(pre.tagName).toBe('PRE');
    expect(pre.textContent).toBe('<b>x</b>\n<img src=x onerror=alert(1)>');
    expect(pre.querySelector('b, img')).toBeNull();
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(screen.getByText('Showing the last 64 KB')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('checks.output', { agentId: 'a-webhook', checkId: 'tests' });
  });

  it('marks a check that passed only on the rerun Flaky and shows both outputs', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(
      async (command, input) =>
        (command === 'checks.output' ? { text: 'all 120 passed', truncated: false, first: { text: 'Timeout of 5000ms exceeded', truncated: false } } : real(command, input)) as never,
    );
    panel(
      agentWith({
        checksRun: {
          state: 'done',
          trigger: 'submit',
          startedAt: 1,
          finishedAt: 2,
          checks: [
            { id: 'types', name: 'Typecheck', status: 'passed', exitCode: 0, durationMs: 8_400 },
            { id: 'tests', name: 'Tests', status: 'flaky', exitCode: 0, durationMs: 23_400, firstTry: { status: 'failed', exitCode: 1, durationMs: 21_000 } },
          ],
        },
      }),
    );
    const rows = within(await screen.findByRole('list', { name: 'Checks oIDE ran' })).getAllByRole('listitem');
    expect(rows[1]!.textContent).toContain('Flaky');
    expect(rows[1]!.textContent).toContain('Failed, then passed on a rerun · 23.4 s');
    expect(within(rows[1]!).getByRole('img', { name: 'Flaky' })).toBeTruthy();
    expect(rows[0]!.textContent).not.toContain('Flaky');
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'View output of Tests' }));
    expect((await screen.findByLabelText('Output of Tests, first try (failed)')).textContent).toBe('Timeout of 5000ms exceeded');
    expect(screen.getByLabelText('Output of Tests, rerun (passed)').textContent).toBe('all 120 passed');
  });

  it('says a check a fix round did not run again passed in an earlier round, beside its duration', async () => {
    await setupMockApp();
    panel(
      agentWith({
        checksRun: {
          state: 'done',
          trigger: 'submit',
          startedAt: 1,
          finishedAt: 2,
          checks: [
            { id: 'lint', name: 'Lint', status: 'passed', durationMs: 4_000, carried: { round: 1, at: 1 } },
            { id: 'tests', name: 'Tests', status: 'passed', exitCode: 0, durationMs: 23_400 },
          ],
        },
      }),
    );
    const rows = within(await screen.findByRole('list', { name: 'Checks oIDE ran' })).getAllByRole('listitem');
    expect(rows[0]!.textContent).toContain('Passed in round 1, not run again · 4.0 s');
    expect(rows[1]!.textContent).not.toContain('not run again');
  });

  it('says what a delta round carried and what it ran on the changed files only', async () => {
    await setupMockApp();
    panel(
      agentWith({
        checksRun: {
          state: 'done',
          trigger: 'submit',
          startedAt: 1,
          finishedAt: 2,
          checks: [
            { id: 'typecheck', name: 'Typecheck', status: 'passed', durationMs: 8_000, carried: { round: 1, at: 1, unaffected: true, on: '1a2b3c4d' } },
            { id: 'test', name: 'Test', status: 'passed', exitCode: 0, durationMs: 12_000, related: { files: 3, why: 'delta' } },
          ],
        },
      }),
    );
    const rows = within(await screen.findByRole('list', { name: 'Checks oIDE ran' })).getAllByRole('listitem');
    expect(rows[0]!.textContent).toContain('Passed on 1a2b3c4, not affected by this change · 8.0 s');
    expect(rows[1]!.textContent).toContain('Ran only on the 3 files changed since the checks last passed');
  });

  it('says a check that ran only its related tests after main was merged in how many files it ran them for', async () => {
    await setupMockApp();
    panel(
      agentWith({
        checksRun: {
          state: 'done',
          trigger: 'submit',
          startedAt: 1,
          finishedAt: 2,
          checks: [
            { id: 'lint', name: 'Lint', status: 'passed', durationMs: 4_000 },
            { id: 'test', name: 'Test', status: 'passed', exitCode: 0, durationMs: 23_400, related: { files: 14, why: 'merged-in' } },
          ],
        },
      }),
    );
    const rows = within(await screen.findByRole('list', { name: 'Checks oIDE ran' })).getAllByRole('listitem');
    expect(rows[1]!.textContent).toContain('14 related files (main merged in) · 23.4 s');
    expect(rows[0]!.textContent).not.toContain('related');
  });

  it('shows which failing files the gate ran again on their own', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(
      async (command, input) =>
        (command === 'checks.output' ? { text: '[oIDE] Running failing file 1 of 3 again on its own: a.test.ts', truncated: false, first: { text: '3 failed', truncated: false } } : real(command, input)) as never,
    );
    const files = ['packages/a/src/a.test.ts', 'packages/b/test/b.test.ts', 'apps/desktop/src/c.test.tsx'];
    const view = panel(
      agentWith({
        checksRun: {
          state: 'done',
          trigger: 'submit',
          startedAt: 1,
          finishedAt: 2,
          checks: [{ id: 'tests', name: 'Tests', status: 'flaky', exitCode: 0, durationMs: 9_000, firstTry: { status: 'failed', exitCode: 1, durationMs: 360_000 }, rerunFiles: files }],
        },
      }),
    );
    const list = await screen.findByRole('list', { name: 'Checks oIDE ran' });
    expect(list.textContent).toContain('Failed, then its 3 failing files passed on their own · 9.0 s');
    const rerun = screen.getByRole('list', { name: 'Files Tests ran again' });
    expect(within(rerun).getAllByRole('listitem').map((li) => li.textContent)).toEqual(files);
    fireEvent.click(screen.getByRole('button', { name: 'View output of Tests' }));
    expect((await screen.findByLabelText('Output of Tests, rerun of the failing files (passed)')).textContent).toContain('1 of 3');
    view.unmount();

    // Failed again: still names the files; a whole-check rerun names none.
    panel(
      agentWith({
        checksRun: {
          state: 'done',
          trigger: 'submit',
          startedAt: 1,
          finishedAt: 2,
          checks: [{ id: 'tests', name: 'Tests', status: 'failed', exitCode: 1, durationMs: 4_000, firstTry: { status: 'failed', exitCode: 1 }, rerunFiles: files.slice(0, 1) }],
        },
      }),
    );
    expect((await screen.findByRole('list', { name: 'Checks oIDE ran' })).textContent).toContain('failed again when its 1 failing file ran on its own');
    expect(screen.getByRole('list', { name: 'Files Tests ran again' })).toBeTruthy();
  });

  it('notes when the worktree changed since the checks ran', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(async (command, input) => (command === 'checks.changed' ? { changed: true } : real(command, input)) as never);
    panel(agentWith());
    expect(await screen.findByText(/Changed since these checks ran/)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('checks.changed', { agentId: 'a-webhook' });
  });

  it('asks to accept a changed list, then accepts it with its hash', async () => {
    const { invoke, real } = await setupMockApp();
    let accepted = false;
    let hash = '';
    invoke.mockImplementation(async (command, input) => {
      const out = await real(command, input);
      if (command === 'checks.forProject') {
        hash = (out as { hash: string }).hash;
        return { ...(out as object), accepted } as never;
      }
      if (command === 'checks.accept') accepted = true;
      return out as never;
    });
    panel(agentWith({ checksRun: undefined }));
    const banner = await screen.findByRole('region', { name: 'Checks to accept' });
    expect(within(banner).getByText("This project's checks changed")).toBeTruthy();
    expect(within(banner).getByText('pnpm run typecheck')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run checks' })).toBeNull();
    fireEvent.click(within(banner).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('checks.accept', { projectId: 'billing-api', hash }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Checks to accept' })).toBeNull());
    expect(await screen.findByRole('button', { name: 'Run checks' })).toBeTruthy();
  });

  it('asks to accept checks nobody accepted before without saying they changed, with the same accept', async () => {
    const { invoke, real } = await setupMockApp();
    let hash = '';
    invoke.mockImplementation(async (command, input) => {
      const out = await real(command, input);
      if (command !== 'checks.forProject') return out as never;
      hash = (out as { hash: string }).hash;
      return { ...(out as object), accepted: false, acceptedBefore: false } as never;
    });
    const { container } = panel(agentWith({ checksRun: undefined }));
    const banner = await screen.findByRole('region', { name: 'Checks to accept' });
    expect(within(banner).getByText("This project has checks. oIDE runs them on agents' work once you accept them.")).toBeTruthy();
    expect(within(banner).getByText('pnpm run typecheck')).toBeTruthy();
    expect(container.textContent).not.toMatch(/changed/i);
    fireEvent.click(within(banner).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('checks.accept', { projectId: 'billing-api', hash }));
  });

  it.each([
    ['Cancel in main: no error', '[declined] The checks were not accepted.', []],
    ['an untrusted project: the error says so', '[forbidden] Checks run only in trusted projects. Trust the project first.', ["Couldn't accept the checks: Checks run only in trusted projects. Trust the project first."]],
    ['a list that changed meanwhile: the error says so', "[conflict] The project's checks changed again.", ["Couldn't accept the checks: The project's checks changed again."]],
  ])('not accepted keeps the banner, and Accept can be pressed again. %s', async (_name, refusal, errors) => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(async (command, input) => {
      if (command === 'checks.accept') throw new Error(refusal);
      const out = await real(command, input);
      return (command === 'checks.forProject' ? { ...(out as object), accepted: false } : out) as never;
    });
    panel(agentWith({ checksRun: undefined }));
    const accept = () => within(screen.getByRole('region', { name: 'Checks to accept' })).getByRole('button', { name: 'Accept' }) as HTMLButtonElement;
    await screen.findByRole('region', { name: 'Checks to accept' });
    fireEvent.click(accept());
    expect(accept().disabled).toBe(true);
    await waitFor(() => expect(accept().disabled).toBe(false));
    expect(invoke).toHaveBeenCalledWith('checks.accept', expect.anything());
    expect(useUi.getState().toasts.map((t) => [t.level, t.message])).toEqual(errors.map((e) => ['error', e]));
  });

  it('says so for an untrusted project and for a project without checks', async () => {
    const { invoke, real } = await setupMockApp();
    let reply: object = { checks: [], trusted: false, accepted: false, hash: '', exists: false, errors: [] };
    invoke.mockImplementation(async (command, input) => (command === 'checks.forProject' ? reply : real(command, input)) as never);
    const first = panel(agentWith({ checksRun: undefined }));
    expect(await screen.findByText(/Checks never run in untrusted projects/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Settings › Projects' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project', projectId: 'billing-api' } });
    first.unmount();
    reply = { checks: [], trusted: true, accepted: true, hash: '', exists: false, errors: [] };
    panel(agentWith({ checksRun: undefined }));
    expect(await screen.findByText('Declare your check commands and oIDE runs them on every submit.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Declare checks…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'checks', projectId: 'billing-api' } });
  });

  it('offers no Run for an agent in the project folder', async () => {
    await setupMockApp();
    panel(agentWith({ workIn: 'project-folder', branch: undefined, checksRun: undefined }));
    expect(await screen.findByText(/in agent worktrees only/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run checks' })).toBeNull();
  });
});

describe('Checks oIDE ran on a phone', () => {
  it('a long result wraps under its name, and the output scrolls inside itself, no higher than part of the window', async () => {
    await setupMockApp();
    panel(agentWith());
    const list = await screen.findByRole('list', { name: 'Checks oIDE ran' });
    const detail = within(list).getByText(/Failed, then passed on a rerun/);
    expect(detail.className).toContain('phone:whitespace-normal');
    expect(detail.parentElement!.className).toContain('phone:flex-wrap');
    const view = within(list).getByRole('button', { name: 'View output of Typecheck' });
    expect(view.className).toContain('touch:min-h-11');
    fireEvent.click(view);
    const output = await within(list).findByLabelText('Output of Typecheck');
    expect(output.className).toMatch(/(^| )overflow-auto( |$)/);
    expect(output.className).toContain('phone:max-h-[calc(var(--app-height)*0.4)]');
  });
});
