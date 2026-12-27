import { describe, expect, it } from 'vitest';
import { clock, ev, make, pr, summary, useObserverClock } from './testing.js';

useObserverClock();

describe('source control', () => {
  it('merge conflicts: predicted once per pair of commits, sent to the agent, resolved with a duration; never file names', () => {
    const { o, events } = make();
    const prediction = { agentId: 'a1', status: 'conflicts', files: ['src/acme-secret.ts', 'logo.png', 'c.ts'], binary: ['logo.png'], submodules: [], target: { branch: 'acme-main', sha: 'aaa' }, branchSha: 'bbb' };
    o.command('git.predictMerge', { agentId: 'a1' }, prediction);
    o.command('git.predictMerge', { agentId: 'a1' }, prediction); // the dialog opened again
    o.command('git.predictMerge', { agentId: 'a1' }, { ...prediction, status: 'clean', files: [] });
    o.command('git.askToResolve', { agentId: 'a1', source: 'merge' }, { status: 'queued', files: 3, unarchived: false, resumed: true });
    clock.now += 4 * 60_000;
    o.agentEvent(ev({ type: 'review-submitted', review: { agentId: 'a1', summary: 'Merged acme-main', checks: [], submittedAt: clock.now } }));
    o.agentEvent(ev({ type: 'review-submitted', review: { agentId: 'a1', summary: 'again', checks: [], submittedAt: clock.now } }));
    expect(events).toEqual([
      { name: 'merge_conflict_predicted', props: { files: '2-5', binary: true, submodules: false } },
      { name: 'merge_conflict_sent_to_agent', props: { source: 'merge', files: '2-5', agent: 'resumed' } },
      { name: 'merge_conflict_resolved', props: { duration: '1-5m' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/acme|logo|src/);
  });

  it('merge, discard, PR and compact', () => {
    const { o, events } = make();
    o.command('git.mergeLocal', { agentId: 'a1' }, { ok: false, conflicts: ['src/x.ts'] });
    o.command('git.mergeLocal', { agentId: 'a1' }, { ok: true, conflicts: [], autoStash: { files: ['README.md'], restored: false, note: 'kept' } }, 1234.6);
    o.command('agents.remove', { agentId: 'a1', deleteWorktree: true }, { ok: true });
    o.command(
      'git.openPr',
      { agentId: 'a1', title: 'Secret', body: '' },
      { url: 'https://github.com/acme/x/pull/1' },
    );
    o.command('agents.compact', { agentId: 'a1' }, { ok: true });
    expect(events).toEqual([
      { name: 'agent_merged', props: { result: 'conflicts', local_changes: 'none' } },
      { name: 'agent_merged', props: { result: 'merged', local_changes: 'stashed_kept', duration_ms: 1235 } },
      { name: 'agent_discarded', props: { worktree_deleted: true } },
      { name: 'pr_opened', props: { existing: false } },
      { name: 'compact_requested', props: {} },
    ]);
  });

  it('agent_merged says what the gate last said about the work, once main reported the agent', () => {
    const { o, events } = make();
    const merge = () => o.command('git.mergeLocal', { agentId: 'a1' }, { ok: true, conflicts: [] });
    const v = { round: 0, maxRounds: 3, checks: 'failed' as const, reviewer: 'off' as const, startedAt: 1 };
    merge();
    o.emitted('agents.summary', summary({ id: 'a1' }));
    merge();
    o.emitted('agents.summary', summary({ id: 'a1', verification: { ...v, state: 'failed' } }));
    merge();
    o.emitted('agents.summary', summary({ id: 'a1', verification: { ...v, state: 'verified', checks: 'passed' } }));
    merge();
    expect(events.filter((e) => e.name === 'agent_merged').map((e) => (e.props as { gate?: string }).gate)).toEqual([undefined, 'none', 'not_verified', 'verified']);
  });

  it('pr_opened says whether the PR already existed; View PR is counted without its URL', () => {
    const { o, events } = make();
    o.command(
      'git.openPr',
      { agentId: 'a1', title: 't', body: '' },
      { url: 'https://github.com/acme/private/pull/12', number: 12, state: 'open', existing: true },
    );
    o.emitted('agents.summary', summary({ pr: pr('open') }));
    o.command('shell.openExternal', { url: 'https://github.com/acme/private/pull/12' }, { ok: true });
    o.command('shell.openExternal', { url: 'https://example.com/docs' }, { ok: true });
    expect(events).toEqual([
      { name: 'pr_opened', props: { existing: true } },
      { name: 'pr_view_opened', props: {} },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/acme|github/);
  });

  it('pr_opened says where a new PR title and body came from', () => {
    const { o, events } = make();
    o.command('git.openPr', { agentId: 'a1' }, { url: 'https://github.com/acme/private/pull/13', number: 13, state: 'open', existing: false, draft: 'template' });
    expect(events).toEqual([{ name: 'pr_opened', props: { existing: false, draft: 'template' } }]);
  });

  it('leftovers_cleaned counts what was removed and says whether unmerged commits were confirmed, never branch names or paths', () => {
    const { o, events } = make();
    o.command(
      'git.leftoverRemove',
      { projectId: 'p1', action: 'row', items: [{ branch: 'oide/secret-plan', confirmSha: 'a'.repeat(40), discardUncommitted: true }] },
      { results: [{ branch: 'oide/secret-plan', path: '/w/secret-plan', ok: true, removedFolder: true, deletedBranch: true }] },
    );
    o.command(
      'git.leftoverRemove',
      { projectId: 'p1', action: 'merged', items: [{ branch: 'oide/a' }, { branch: 'oide/b' }, { branch: 'oide/c' }] },
      {
        results: [
          { branch: 'oide/a', ok: true, removedFolder: false, deletedBranch: true },
          { branch: 'oide/b', ok: true, removedFolder: false, deletedBranch: true },
          { branch: 'oide/c', ok: false, removedFolder: false, deletedBranch: false, error: 'The branch has an open pull request.' },
        ],
      },
    );
    expect(events).toEqual([
      { name: 'leftovers_cleaned', props: { action: 'row', branches: '1', folders: '1', failed: '0', unmerged: true } },
      { name: 'leftovers_cleaned', props: { action: 'merged', branches: '2-5', folders: '0', failed: '1', unmerged: false } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|oide\/|p1/);
  });

  it('changes_reverted buckets the reverted files and says whether all were picked, never the paths', () => {
    const { o, events } = make();
    o.command('git.discard', { projectId: 'p1' }, { reverted: 1 });
    o.command('git.discard', { projectId: 'p1', files: ['secret/plan.md', 'b.ts', 'c.ts'] }, { reverted: 3 });
    expect(events).toEqual([
      { name: 'changes_reverted', props: { files: '1', all: true } },
      { name: 'changes_reverted', props: { files: '2-5', all: false } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|plan|p1/);
  });

  it('branch_switched says local, remote or new and whether changes came along, never the branch name', () => {
    const { o, events } = make();
    o.command('git.switchBranch', { projectId: 'p1', branch: 'secret-feature', source: 'local' }, { branch: 'secret-feature', ahead: 0, behind: 0, dirtyFiles: [] });
    o.command('git.switchBranch', { projectId: 'p1', branch: 'origin/secret-x', source: 'remote' }, { branch: 'secret-x', ahead: 0, behind: 0, dirtyFiles: ['plan.md'] });
    o.command('git.switchBranch', { projectId: 'p1', branch: 'secret/new', source: 'new' }, { branch: 'secret/new', ahead: 0, behind: 0, dirtyFiles: [] });
    expect(events).toEqual([
      { name: 'branch_switched', props: { source: 'local', carried: false } },
      { name: 'branch_switched', props: { source: 'remote', carried: true } },
      { name: 'branch_switched', props: { source: 'new', carried: false } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|plan|p1/);
  });

  it('project_pulled says whether Pull was clicked in the Projects sidebar or Source control, never the project', () => {
    const { o, events } = make();
    o.command('git.pull', { projectId: 'p1', from: 'sidebar' }, {});
    o.command('git.pull', { projectId: 'p1' }, {});
    expect(events).toEqual([
      { name: 'project_pulled', props: { from: 'sidebar' } },
      { name: 'project_pulled', props: { from: 'source_control' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/p1/);
  });

  it('diverged_pulled reports strategy, outcome and push; diverged_sent_to_agent buckets the files; never paths or names', () => {
    const { o, events } = make();
    o.command('git.pullDiverged', { projectId: 'p1', strategy: 'rebase', push: true, from: 'sidebar' }, { sync: {}, conflicts: [], pushed: true });
    o.command('git.pullDiverged', { projectId: 'p1', strategy: 'merge', push: false }, { sync: {}, conflicts: ['src/secret.ts'], pushed: false });
    o.command('git.resolveDiverged', { projectId: 'p1', conflicts: ['src/secret.ts', 'b.ts'] }, []);
    expect(events).toEqual([
      { name: 'diverged_pulled', props: { strategy: 'rebase', outcome: 'ok', pushed: true, from: 'sidebar' } },
      { name: 'diverged_pulled', props: { strategy: 'merge', outcome: 'conflict', pushed: false, from: 'source_control' } },
      { name: 'diverged_sent_to_agent', props: { files: '2-5' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/p1|secret/);
  });

  it('pr_pushed buckets the commits sent to an open PR and says whether oIDE committed files first, never the URL', () => {
    const { o, events } = make();
    o.command('git.pushToPr', { agentId: 'a1' }, { url: 'https://github.com/acme/private/pull/13', number: 13, state: 'open', committed: true, pushed: 3 });
    o.command('git.pushToPr', { agentId: 'a1' }, { url: 'https://github.com/acme/private/pull/13', number: 13, state: 'open', committed: false, pushed: 0 });
    expect(events).toEqual([
      { name: 'pr_pushed', props: { commits: '2-5', committed: true } },
      { name: 'pr_pushed', props: { commits: '0', committed: false } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/acme|github/);
  });

  it('pr_checks_finished once per CI run, never on first sight; pr_checks_opened from the CI indicator', () => {
    const { o, events } = make();
    const checks = (state: string) => ({ ...pr('open'), checks: { state, total: 3, completed: state === 'pending' ? 1 : 3, failed: state === 'failure' ? 1 : 0 } });
    o.emitted('agents.summary', summary({ pr: checks('success') })); // first sight: not a transition
    o.emitted('agents.summary', summary({ pr: checks('pending') }));
    o.emitted('agents.summary', summary({ pr: checks('pending') }));
    o.emitted('agents.summary', summary({ pr: checks('failure') }));
    o.emitted('agents.summary', summary({ pr: checks('failure') }));
    o.emitted('agents.summary', summary({ pr: pr('open') })); // pushed: old checks dropped
    o.emitted('agents.summary', summary({ pr: checks('pending') }));
    o.emitted('agents.summary', summary({ pr: checks('success') }));
    o.command('shell.openExternal', { url: 'https://github.com/acme/private/pull/12/checks' }, { ok: true });
    o.command('shell.openExternal', { url: 'https://github.com/acme/other/pull/1/checks' }, { ok: true });
    expect(events).toEqual([
      { name: 'pr_checks_finished', props: { result: 'failure' } },
      { name: 'pr_checks_finished', props: { result: 'success' } },
      { name: 'pr_checks_opened', props: {} },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/acme|github/);
  });

  it('pr_merged_detected when a known PR turns merged, once', () => {
    const { o, events } = make();
    o.emitted('agents.summary', summary({ pr: pr('merged') })); // first sight: not a transition
    o.emitted('agents.summary', { ...summary({ pr: pr('open') }), id: 'a2' });
    o.emitted('agents.summary', { ...summary({ pr: pr('merged') }), id: 'a2' });
    o.emitted('agents.archived', {
      ...summary({ pr: pr('merged'), archived: { at: 1, reason: 'merged', worktreeRemoved: false } }),
      id: 'a2',
    });
    expect(events).toEqual([
      { name: 'pr_merged_detected', props: {} },
      { name: 'agent_archived', props: { reason: 'merged' } },
    ]);
  });
});
