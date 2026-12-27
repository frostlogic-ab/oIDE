// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentVerification, ChecksRun, MergePrediction } from '@oide/protocol';
import { useAgents } from '../../stores/agents';
import { fileList, freshnessText, useMergePredictions } from '../../stores/mergePrediction';
import { setupMockApp } from '../SourceControl/testing';
import { useRouter } from '../../stores/router';
import ReviewScreen from './index';
import { MergeDialog } from './MergeDialog';

/**
 * "Merge into main?" states: predicted clean, predicted conflicts (Ask agent to resolve primary,
 * Merge anyway secondary), a merge that stopped anyway, prediction unavailable (old git), and an
 * agent that cannot be asked (worktree gone). Against the dev mock bridge.
 */

afterEach(cleanup);
beforeEach(() => useMergePredictions.setState({ byAgent: {} }));

const prediction = (p: Partial<MergePrediction>): MergePrediction => ({
  agentId: 'a-webhook',
  status: 'clean',
  target: { branch: 'main', sha: 'c0ffee1234567890' },
  branchSha: 'beef',
  files: [],
  binary: [],
  submodules: [],
  behind: 0,
  ahead: 1,
  canAsk: true,
  computedAt: 1,
  ...p,
});

const verification = (v: Partial<AgentVerification>): AgentVerification => ({ state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', startedAt: 1, ...v });

/** The gate's word on an agent of the mock (its project declares checks). */
function setVerification(agentId: string, v: AgentVerification | undefined) {
  const { [agentId]: a } = useAgents.getState().byId;
  useAgents.getState().applySummary({ ...a!, verification: v });
}

async function openDialog(agentId: string, v: AgentVerification | undefined = verification({})) {
  const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId } });
  setVerification(agentId, v);
  render(<ReviewScreen />);
  fireEvent.click(await screen.findByRole('button', { name: /^Merge into / }));
  return { invoke, real, dialog: await screen.findByRole('dialog') };
}

describe('merge dialog', () => {
  it('a successful local merge leaves the review for Source control once main archived the agent', async () => {
    const { dialog, invoke, real } = await openDialog('a-webhook');
    // Main archives a fully merged agent before it answers (the agents.archived event removes it).
    invoke.mockImplementation(async (command, input) => {
      const res = await real(command, input as never);
      if (command === 'git.mergeLocal') act(() => useAgents.getState().remove('a-webhook'));
      return res;
    });
    await waitFor(() => expect(dialog.textContent).toMatch(/merges cleanly/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.mergeLocal', { agentId: 'a-webhook' }));
    await waitFor(() => expect(useRouter.getState().route.screen).toBe('source-control'));
  });

  it('stays on the review when the merge left the agent live (not fully merged)', async () => {
    const { dialog, invoke } = await openDialog('a-webhook');
    await waitFor(() => expect(dialog.textContent).toMatch(/merges cleanly/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.mergeLocal', { agentId: 'a-webhook' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(useRouter.getState().route).toMatchObject({ screen: 'review', params: { agentId: 'a-webhook' } });
  });

  it('predicted clean: says so in plain words, with the git command and target commit as a detail; Merge is the action', async () => {
    const { dialog } = await openDialog('a-webhook');
    await waitFor(() => expect(dialog.textContent).toContain('Puts this work into main on this computer. It merges cleanly.'));
    expect(dialog.textContent).toMatch(/Runs git merge --no-ff \S+ in the main checkout, on main @ c0ffee1\./);
    expect(within(dialog).getByRole('button', { name: 'Merge' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /to resolve/ })).toBeNull();
    // The panel shows how the branch stands.
    expect(screen.getByRole('status', { name: /Merge status: Up to date with main/ })).toBeTruthy();
  });

  it('predicted conflicts: files up front, "Ask agent to resolve" first, "Merge anyway" second; asking sends and closes', async () => {
    const { dialog, invoke } = await openDialog('a-bridge');
    await waitFor(() => expect(dialog.textContent).toMatch(/Merging will conflict in 1 file: package\.json\./));
    const buttons = within(dialog).getAllByRole('button').map((b) => b.textContent);
    expect(buttons.slice(-3)).toEqual(['Cancel', 'Merge anyway', 'Ask agent to resolve']);
    // The agent's title stays out of the button (long titles pushed it out of the dialog); the note names it.
    expect(within(dialog).getByRole('button', { name: 'Ask agent to resolve' }).title).toBe('Send the conflicts to Wire the Claude Code CLI br…');
    expect(dialog.textContent).toMatch(/oIDE sends Wire the Claude Code CLI br… the conflicts as a message/);
    expect(within(dialog).getByRole('list', { name: 'Conflicted files' }).textContent).toContain('package.json');
    expect(dialog.textContent).toMatch(/to resolve in its own worktree\. Merge again once it submits for review/);
    fireEvent.click(within(dialog).getByRole('button', { name: /Ask .* to resolve/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.askToResolve', { agentId: 'a-bridge', source: 'prediction' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(invoke).not.toHaveBeenCalledWith('git.mergeLocal', expect.anything());
  });

  it('while the agent resolves, Review says so instead of the prediction', async () => {
    await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.getState().applySummary({ ...a, mergeConflict: { target: 'main', targetSha: 'c0ffee1', files: ['a.ts', 'b.ts'], sentAt: Date.now() - 120_000 } });
    render(<ReviewScreen />);
    expect(await screen.findByText('Resolving merge conflicts')).toBeTruthy();
    expect(screen.getByText(/Sent 2 conflicted files with main 2m ago/)).toBeTruthy();
  });

  it('Merge anyway stops on conflicts and offers the same action in the result', async () => {
    const { dialog, invoke } = await openDialog('a-bridge');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Merge anyway' })).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge anyway' }));
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toMatch(/The merge stopped on conflicts/));
    const result = screen.getByRole('dialog');
    expect(result.textContent).toMatch(/Nothing changed in main: oIDE aborted the merge/);
    fireEvent.click(within(result).getByRole('button', { name: /Ask .* to resolve/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.askToResolve', { agentId: 'a-bridge', source: 'merge' }));
  });

  it('when git cannot predict, it says why and Merge stays the action; uncommitted main files are listed', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    setVerification('a-webhook', verification({}));
    invoke.mockImplementation(((command: string, input: unknown) =>
      command === 'git.predictMerge'
        ? Promise.resolve(prediction({ status: 'unknown', reason: 'oIDE could not predict conflicts: unknown option (git 2.38 or newer is needed).', mainDirty: ['README.md'] }))
        : real(command as never, input as never)) as never);
    render(<ReviewScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /^Merge into / }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.textContent).toMatch(/git 2\.38 or newer is needed/));
    expect(dialog.textContent).toMatch(/If it conflicts, the merge stops and main stays as it was/);
    expect(within(dialog).getByRole('note', { name: 'Uncommitted changes in the main checkout' }).textContent).toMatch(/1 file \(README\.md\).*set aside \(stashed\) for the merge and put back/);
    expect(within(dialog).getByRole('button', { name: 'Merge' })).toBeTruthy();
  });

  it('an agent whose worktree is gone cannot be asked: the reason is shown and Merge anyway is the primary', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    const blocked = "Its worktree was deleted, so the agent can't resolve conflicts there. Resolve them by hand, or hand them to a new agent.";
    invoke.mockImplementation(((command: string, input: unknown) =>
      command === 'git.predictMerge'
        ? Promise.resolve(prediction({ status: 'conflicts', files: ['a.ts', 'logo.png'], binary: ['logo.png'], behind: 3, canAsk: false, askBlocked: blocked }))
        : real(command as never, input as never)) as never);
    render(<ReviewScreen />);
    expect(await screen.findByRole('status', { name: 'Merge status: Behind main by 3 commits, would conflict in 2 files' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /^Merge into / }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.textContent).toContain(blocked));
    expect(within(dialog).queryByRole('button', { name: /to resolve/ })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Merge anyway' }).className).toMatch(/primary|accent/);
    expect(within(dialog).getByText('binary')).toBeTruthy();
  });
});

describe('merge freshness text', () => {
  it('reads as the brief asks', () => {
    expect(freshnessText(prediction({}))).toBe('Up to date with main');
    expect(freshnessText(prediction({ behind: 2 }))).toBe('Behind main by 2 commits, merges cleanly');
    expect(freshnessText(prediction({ behind: 1, status: 'conflicts', files: ['a'] }))).toBe('Behind main by 1 commit, would conflict in 1 file');
    expect(freshnessText(prediction({ behind: 2, status: 'conflicts', files: ['a'] }), { short: true })).toBe('Behind main by 2 · would conflict');
    expect(freshnessText(prediction({ status: 'conflicts', files: ['a', 'b'] }))).toBe('Would conflict with main in 2 files');
    expect(freshnessText(prediction({ behind: 4, status: 'unknown' }))).toBe('Behind main by 4 commits');
    expect(freshnessText(prediction({ target: { sha: 'abcdef123456' } }))).toBe('Up to date with abcdef1');
    expect(freshnessText(prediction({ status: 'unavailable' }))).toBeUndefined();
    expect(fileList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c and 2 more');
  });
});

describe('merge confirmation: paths that always need a person (ADR 0035)', () => {
  const base = { agentTitle: 'Rerun failing tests', branch: 'oide/rerun', target: 'main', predicting: false, resolving: false, sensitiveFiles: [], gate: {}, onClose() {}, onMerge() {}, onAsk() {}, onHandOff() {} };
  it('names the guarded paths whatever the gate said', () => {
    const needsPerson = { count: 2, sample: [{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' as const }], submittedAt: 1 };
    render(<MergeDialog {...base} state={{ step: 'confirm', conflicts: [] }} needsPerson={needsPerson} />);
    const note = screen.getByTestId('merge-needs-person');
    expect(note.textContent).toBe('Needs a person: this work touches 2 paths that always need one: .oide/checks.json and 1 more. Read them before you merge.');
  });

  it('says nothing when the work touches none', () => {
    render(<MergeDialog {...base} state={{ step: 'confirm', conflicts: [] }} />);
    expect(screen.queryByTestId('merge-needs-person')).toBeNull();
  });
});

describe('merge confirmation: work that is not Verified', () => {
  const base = { agentTitle: 'Rerun failing tests', branch: 'oide/rerun', target: 'main', predicting: false, resolving: false, sensitiveFiles: [], prediction: prediction({}), onClose() {}, onMerge() {}, onAsk() {}, onHandOff() {} };
  const confirm = { step: 'confirm' as const, conflicts: [] };
  const run = (state: ChecksRun['state'], ...statuses: Array<ChecksRun['checks'][number]['status']>) => ({ state, checks: statuses.map((status, i) => ({ id: `c${i}`, name: `Check ${i}`, status })) });
  const warning = () => screen.queryByRole('note', { name: 'Not verified' });
  const mergeButton = () => screen.getByRole('button', { name: /^Merge/ }).textContent;

  it.each<[string, Partial<AgentVerification>, string]>([
    ['checks failed', { state: 'failed', checks: 'failed' }, 'Its checks failed'],
    ['the line has a problem', { state: 'failed', checks: 'failed', line: { id: 'l', agents: 2, files: [] } }, 'Its checks failed'],
    ['only the review failed', { state: 'failed', checks: 'passed', reviewer: 'fail' }, 'Gate failed'],
    ['checking', { state: 'checking', checks: 'running' }, 'Its checks are still running'],
    ['checks retry later', { state: 'checking', checks: 'pending', retry: { attempt: 1, at: 1 } }, 'Checks retry later'],
    ['checks missing', { state: 'checks-missing', checks: 'skipped', missing: 'not-run' }, 'Its checks did not run'],
    ['in review', { state: 'reviewing', reviewer: 'running' }, 'In review'],
    ['fixing', { state: 'fixing', checks: 'failed', fixing: 'checks' }, 'Fixing checks'],
    ['needs a person', { state: 'needs-person' }, 'Checked, needs a person'],
    ['main fails too', { state: 'base-failing', checks: 'base-failing' }, 'Main fails this check too'],
  ])('%s: warns with the state, and the button reads Merge anyway', (_, v, text) => {
    render(<MergeDialog {...base} state={confirm} gate={{ verification: verification(v), projectChecks: 'declared' }} />);
    expect(warning()?.textContent).toBe(`${text}. You can still merge it, but it may break main.`);
    expect(mergeButton()).toBe('Merge anyway');
  });

  it.each([
    ['nothing ran', undefined, 'Its checks did not run'],
    ['a cancelled run', run('cancelled', 'passed', 'cancelled'), 'Its checks did not run'],
    ['a run under way', run('running', 'passed', 'running'), 'Its checks are still running'],
    ['a failed run', run('done', 'passed', 'timed-out'), 'Its checks failed'],
    ['a passed run', run('done', 'passed', 'flaky'), 'Its checks passed, but it is not Verified'],
  ])('the gate never looked at it, %s: warns from the run of its checks', (_, checksRun, text) => {
    render(<MergeDialog {...base} state={confirm} gate={{ checksRun, projectChecks: 'declared' }} />);
    expect(warning()?.textContent).toContain(`${text}.`);
    expect(mergeButton()).toBe('Merge anyway');
  });

  it('Verified: no warning, and the button reads Merge', () => {
    render(<MergeDialog {...base} state={confirm} gate={{ verification: verification({}), projectChecks: 'declared' }} />);
    expect(warning()).toBeNull();
    expect(screen.queryByRole('note', { name: 'Checks' })).toBeNull();
    expect(mergeButton()).toBe('Merge');
  });

  it('changed since it was Verified: warns, it no longer is', () => {
    render(<MergeDialog {...base} state={confirm} gate={{ verification: verification({}), projectChecks: 'declared', changedSinceVerified: true }} />);
    expect(warning()?.textContent).toContain('It changed after it was verified.');
    expect(mergeButton()).toBe('Merge anyway');
  });

  it.each([
    ['none', 'This project has no checks.'],
    ['untrusted', 'oIDE runs no checks here: this project is not trusted.'],
  ] as const)('project checks %s: a neutral note, not a warning, and the button reads Merge', (projectChecks, text) => {
    render(<MergeDialog {...base} state={confirm} gate={{ projectChecks }} />);
    expect(screen.getByRole('note', { name: 'Checks' }).textContent).toBe(text);
    expect(warning()).toBeNull();
    expect(mergeButton()).toBe('Merge');
  });

  it('claims nothing while neither is known', () => {
    render(<MergeDialog {...base} state={confirm} gate={{}} />);
    expect(screen.queryByRole('note')).toBeNull();
    expect(mergeButton()).toBe('Merge');
  });

  it('leaves the conflict flow as it is: predicted conflicts and a stopped merge show no such warning', () => {
    const gate = { verification: verification({ state: 'failed', checks: 'failed' }), projectChecks: 'declared' as const };
    const { rerender } = render(<MergeDialog {...base} state={confirm} prediction={prediction({ status: 'conflicts', files: ['a.ts'] })} gate={gate} />);
    expect(warning()).toBeNull();
    expect(screen.getAllByRole('button').map((b) => b.textContent).slice(-3)).toEqual(['Cancel', 'Merge anyway', 'Ask agent to resolve']);
    rerender(<MergeDialog {...base} state={{ step: 'conflicts', conflicts: ['a.ts'], from: 'merge' }} gate={gate} />);
    expect(warning()).toBeNull();
    expect(screen.getByRole('dialog').textContent).not.toMatch(/git merge --no-ff/);
  });

  it('Review hands it the gate, the project and the merge still goes through', async () => {
    const { dialog, invoke } = await openDialog('a-webhook', verification({ state: 'failed', checks: 'failed' }));
    await waitFor(() => expect(dialog.textContent).toMatch(/merges cleanly/));
    expect(within(dialog).getByRole('note', { name: 'Not verified' }).textContent).toContain('Its checks failed.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge anyway' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.mergeLocal', { agentId: 'a-webhook' }));
  });

  it('Review reads whether the project has checks, and whether the work changed since Verified', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    setVerification('a-webhook', verification({}));
    let declared = true;
    invoke.mockImplementation((async (command: string, input: unknown) => {
      if (command === 'verification.changed') return { changed: true };
      const out = await real(command as never, input as never);
      return command === 'checks.forProject' && !declared ? { ...(out as object), checks: [], declared: false } : out;
    }) as never);
    const open = async () => {
      render(<ReviewScreen />);
      fireEvent.click(await screen.findByRole('button', { name: /^Merge into / }));
      return screen.findByRole('dialog');
    };
    const changed = await open();
    await waitFor(() => expect(within(changed).getByRole('note', { name: 'Not verified' }).textContent).toContain('It changed after it was verified.'));
    cleanup();
    declared = false;
    const none = await open();
    await waitFor(() => expect(within(none).getByRole('note', { name: 'Checks' }).textContent).toBe('This project has no checks.'));
  });
});

describe('merge dialog on a phone', () => {
  it('conflicted files wrap instead of being cut off, in a list that scrolls inside itself', () => {
    const files = ['apps/desktop/src/renderer/src/screens/Review/a-file-with-a-very-long-name.test.tsx'];
    render(
      <MergeDialog
        state={{ step: 'confirm', conflicts: [] }}
        agentTitle="Retry"
        branch="oide/retry"
        target="main"
        prediction={prediction({ status: 'conflicts', files })}
        predicting={false}
        resolving={false}
        sensitiveFiles={[]}
        gate={{ verification: verification({}), checksRun: undefined, projectChecks: 'declared', changedSinceVerified: false }}
        onClose={() => {}}
        onMerge={() => {}}
        onAsk={() => {}}
        onHandOff={() => {}}
      />,
    );
    const list = screen.getByRole('list', { name: 'Conflicted files' });
    expect(list.className).toContain('overflow-auto');
    expect(within(list).getByText(files[0]!).className).toContain('phone:whitespace-normal');
    // The actions are the dialog's footer, which never scrolls away.
    const body = list.closest('.overflow-y-auto')!;
    for (const name of ['Cancel', 'Merge anyway', 'Ask agent to resolve']) expect(body.contains(screen.getByRole('button', { name }))).toBe(false);
  });
});
