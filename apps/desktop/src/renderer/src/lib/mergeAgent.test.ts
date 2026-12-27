// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, LandingMode, MergePrediction, OideBridge } from '@oide/protocol';
import { useGit } from '../screens/SourceControl/gitStore';
import { useAgents } from '../stores/agents';
import { useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import { installFallbackBridge } from './bridge';
import { BLOCKED, canMergeFromLine, landsItself, LINE_MERGE_BLOCKS, lineMergeBlock, mergeAgent, mergeFromLine, PR_OPENS_WITHIN_MS, prOverdueAt, useLineMerges, type LineMergeBlock, type LineMergeFacts, type OwnLandingFacts } from './mergeAgent';
import { settings } from './mock/fixtures';
import { lineAgents } from './mock/wall';

const verified = lineAgents().find((a) => a.verification?.state === 'verified')!;
const agent = (id: string, patch: Partial<AgentSummary> = {}): AgentSummary => ({ ...verified, id, title: id, branch: `oide/${id}`, projectId: 'oide', ...patch });
const clean = (patch: Partial<MergePrediction> = {}): MergePrediction => ({
  agentId: 'a', status: 'clean', target: { branch: 'main', sha: 'c0ffee1' }, branchSha: 'beef', files: [], binary: [], submodules: [], behind: 0, ahead: 1, canAsk: true, computedAt: 1, ...patch,
});
const facts = (patch: Partial<LineMergeFacts> = {}): LineMergeFacts => ({ landing: 'manual', prediction: clean(), configFiles: false, ...patch });

describe('canMergeFromLine', () => {
  it('says yes to verified work on its own branch that merges cleanly in a project that merges by hand', () => {
    expect(canMergeFromLine(agent('A'), facts())).toBe(true);
    expect(canMergeFromLine(agent('A', { pr: { number: 1, url: 'https://example.com/1', state: 'closed' } }), facts())).toBe(true);
  });

  const guarded = { count: 1, sample: [], submittedAt: 1 };
  const pr = (state: 'open' | 'draft') => ({ pr: { number: 1, url: 'https://example.com/1', state } });
  const NO: Array<[string, LineMergeBlock, Partial<AgentSummary>, Partial<LineMergeFacts>?]> = [
    ['no gate result', 'not-verified', { verification: undefined }],
    ['a gate still checking', 'not-verified', { verification: { ...verified.verification!, state: 'checking' } }],
    ['an agent at work again', 'not-verified', { status: 'running' }],
    ['guarded paths', 'guarded-files', { needsPerson: guarded }],
    ['an action Auto mode blocked', 'needs-person', { autoBlocked: { count: 1, last: { toolUseId: 't', tool: 'Bash', summary: 'x', at: 1 } } }],
    ['a gate that ends with a person', 'needs-person', { verification: { ...verified.verification!, state: 'needs-person' } }],
    ['the project folder', 'project-folder', { workIn: 'project-folder' }],
    ['no branch', 'project-folder', { branch: undefined }],
    ['work pushed elsewhere', 'pushed-elsewhere', { pushedTo: { remote: 'origin', branch: 'fix', at: 1 } }],
    ['an open pull request', 'open-pr', pr('open')],
    ['a draft pull request', 'open-pr', pr('draft')],
    ['a pull request only Source control saw', 'open-pr', {}, { openPr: true }],
    ['landing as pull requests', 'lands-another-way', {}, { landing: 'pull_request' }],
    ['the merge queue', 'lands-another-way', {}, { landing: 'merge_main' }],
    ['predicted conflicts', 'conflicts', {}, { prediction: clean({ status: 'conflicts', files: ['a.ts'] }) }],
    ['no prediction yet', 'no-prediction', {}, { prediction: undefined }],
    ['a git that cannot predict', 'no-prediction', {}, { prediction: clean({ status: 'unknown' }) }],
    ['nothing to merge into', 'no-prediction', {}, { prediction: clean({ status: 'unavailable' }) }],
    ['a detached main checkout', 'no-target', {}, { prediction: clean({ target: { sha: 'c0ffee1' } }) }],
    ['no commits of its own', 'nothing-committed', {}, { prediction: clean({ ahead: 0 }) }],
    ['files that configure agents, git or MCP', 'config-files', {}, { configFiles: true }],
    ['files not read', 'files-unread', {}, { configFiles: undefined }],
  ];
  it('a mark other than ready does not change the reason: what blocks finished work is not that it is unverified', () => {
    const failing = { pr: { number: 1, url: 'https://example.com/1', state: 'open' as const, checks: { state: 'failure' as const, total: 1, completed: 1, failed: 1 } } };
    const baseConflict = { target: 'main', targetSha: 'c0ffee1', files: ['a.ts'], binary: [], submodules: [], at: 1 };
    expect(lineMergeBlock(agent('A', failing), facts())).toBe('open-pr');
    expect(lineMergeBlock(agent('A', { baseConflict }), facts())).toBe('conflicts');
    expect(lineMergeBlock(agent('A', { ...failing, verification: undefined }), facts())).toBe('not-verified');
  });

  it.each(NO)('says no to %s', (_, block, patch, more) => {
    expect(lineMergeBlock(agent('A', patch), facts(more))).toBe(block);
    expect(canMergeFromLine(agent('A', patch), facts(more))).toBe(false);
  });

  it('every reason has a text of its own, and a case above', () => {
    for (const block of LINE_MERGE_BLOCKS) expect(BLOCKED[block], block).toMatch(/^\S.*[^.\s]$/);
    expect(new Set(Object.values(BLOCKED)).size).toBe(LINE_MERGE_BLOCKS.length);
    expect(new Set(NO.map(([, block]) => block))).toEqual(new Set(LINE_MERGE_BLOCKS));
  });
});

describe('landsItself', () => {
  const queue = (patch: Partial<NonNullable<OwnLandingFacts['queue']>> = {}) => ({ projectId: 'oide', push: true, queued: ['A'], ...patch });
  const lands = (patch: Partial<AgentSummary>, facts: Partial<OwnLandingFacts>) => landsItself(agent('A', patch), { landing: 'merge_main', trusted: true, prOverdue: false, ...facts });
  const pull = (patch: Partial<NonNullable<AgentSummary['pr']>> = {}) => ({ pr: { number: 1, url: 'https://example.com/1', state: 'open' as const, ...patch } });

  it.each<[LandingMode, boolean]>([
    ['manual', false],
    ['pull_request', true],
    ['merge_main', true],
  ])('verified work in a %s project: %s', (landing, expected) => {
    expect(lands({}, { landing })).toBe(expected);
    expect(lands(pull(), { landing })).toBe(expected);
  });

  const guarded = { count: 1, sample: [], submittedAt: 1 };
  it.each<[string, Partial<AgentSummary>]>([
    ['paths that need a person', { needsPerson: guarded }],
    ['a gate that ends with a person', { verification: { ...verified.verification!, state: 'needs-person' } }],
    ['no gate result', { verification: undefined }],
    ['the project folder', { workIn: 'project-folder' }],
    ['work pushed elsewhere', { pushedTo: { remote: 'origin', branch: 'fix', at: 1 } }],
    ['conflicts with main', { baseConflict: { target: 'main', targetSha: 'c0ffee1', files: ['a.ts'], binary: [], submodules: [], at: 1 } }],
  ])('never %s', (_, patch) => {
    for (const landing of ['manual', 'pull_request', 'merge_main'] as const) expect(lands(patch, { landing })).toBe(false);
  });

  it('not in a project that is not trusted', () => {
    expect(lands({}, { trusted: false })).toBe(false);
  });

  it('merge queue: only what is in it, and not while it holds', () => {
    expect(lands({}, { queue: queue() })).toBe(true);
    expect(lands({}, { queue: queue({ queued: [], current: { agentId: 'A', step: 'merging' } }) })).toBe(true);
    expect(lands({}, { queue: queue({ queued: [], batch: ['B', 'A'] }) })).toBe(true);
    expect(lands({}, { queue: queue({ queued: ['B'] }) })).toBe(false);
    for (const holding of ['paused', 'no_checks', 'push_refused'] as const) expect(lands({}, { queue: queue({ holding }) })).toBe(false);
  });

  it('pull requests: not when none can be opened, a person closed it, or it is a draft', () => {
    expect(lands({}, { landing: 'pull_request', prAvailable: true })).toBe(true);
    expect(lands({}, { landing: 'pull_request', prAvailable: false })).toBe(false);
    for (const state of ['closed', 'merged', 'draft'] as const) expect(lands(pull({ state }), { landing: 'pull_request' })).toBe(false);
  });

  it('pull requests: Verified work without one only for as long as opening it takes', () => {
    const finishedAt = 1_000_000;
    expect(prOverdueAt(agent('A', { verification: { ...verified.verification!, finishedAt } }))).toBe(finishedAt + PR_OPENS_WITHIN_MS);
    expect(prOverdueAt(agent('A', { verification: { ...verified.verification!, finishedAt: undefined } }))).toBeLessThan(finishedAt);
    // The mode was switched on later, opening it failed, or gh came back later: nothing opens it any more.
    expect(lands({}, { landing: 'pull_request', prAvailable: true, prOverdue: true })).toBe(false);
    expect(lands(pull(), { landing: 'pull_request', prOverdue: true })).toBe(true);
    // The merge queue is asked for as long as it takes.
    expect(lands({}, { prOverdue: true, queue: queue() })).toBe(true);
  });

  it('pull requests: not an open one that is stuck, unless its agent is fixing it', () => {
    const checks = (state: 'pending' | 'success' | 'failure') => ({ state, total: 2, completed: 2, failed: state === 'failure' ? 1 : 0 });
    const prFix = { kind: 'ci' as const, pr: 1, headSha: 'c0ffee1', sentAt: 1, attempt: 1, submitted: true };
    const byPr = (patch: Partial<AgentSummary>, facts: Partial<OwnLandingFacts> = {}) => lands(patch, { landing: 'pull_request', prOverdue: true, ...facts });
    for (const state of ['pending', 'success'] as const) expect(byPr(pull({ checks: checks(state), mergeable: 'mergeable' }))).toBe(true);
    expect(byPr(pull({ mergeable: 'unknown' }))).toBe(true);
    for (const stuck of [pull({ checks: checks('failure') }), pull({ mergeable: 'conflicting' })]) {
      expect(byPr(stuck)).toBe(false);
      expect(byPr({ ...stuck, prFix })).toBe(true);
    }
    // One failed while others still run.
    expect(byPr(pull({ checks: { state: 'pending', total: 2, completed: 1, failed: 1 } }))).toBe(false);
    // The push of the Verified work failed.
    expect(byPr(pull(), { unpushed: true })).toBe(false);
    expect(byPr(pull(), { unpushed: true, prOverdue: false })).toBe(true);
  });
});

/** What git says about an agent, by command and id; the rest is clean. */
let git: Record<string, unknown> = {};
const calls: string[] = [];
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  const { agentId } = input as { agentId?: string };
  calls.push(agentId ? `${command} ${agentId}` : command);
  const said = git[`${command} ${agentId}`] ?? git[command];
  if (said instanceof Error) throw said;
  if (typeof said === 'function') return said();
  if (said) return said;
  if (command === 'git.predictMerge') return clean({ agentId: agentId! });
  if (command === 'git.diff') return [];
  if (command === 'git.mergeLocal') {
    useAgents.getState().remove(agentId!);
    return { ok: true, conflicts: [] };
  }
  if (command === 'git.sync') return { branch: 'main', upstream: 'origin/main', ahead: 3, behind: 0, dirtyFiles: [] };
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const landing = (mode: LandingMode) => useSettings.setState({ settings: { ...settings, agents: { ...settings.agents, landing: { ...settings.agents.landing, mode: { oide: mode } } } } });
const merge = (...ids: string[]) => mergeFromLine({ projectId: 'oide', target: 'main' }, ids.map((id) => agent(id)));
const toasts = () => useUi.getState().toasts;
const merges = () => calls.filter((c) => c.startsWith('git.mergeLocal'));

beforeEach(() => {
  git = {};
  calls.length = 0;
  landing('manual');
  useUi.setState({ toasts: [] });
  useGit.setState({ byProject: {} });
  useAgents.setState({ byId: Object.fromEntries(['A', 'B', 'C'].map((id) => [id, agent(id)])), order: ['A', 'B', 'C'], loaded: true });
});

describe('mergeAgent', () => {
  it('gives conflicts and errors as results', async () => {
    git = { 'git.mergeLocal A': { ok: false, conflicts: ['a.ts'] }, 'git.mergeLocal B': new Error('[git_failed] index.lock exists') };
    expect(await mergeAgent('A')).toEqual({ status: 'conflicts', files: ['a.ts'] });
    expect(await mergeAgent('B')).toEqual({ status: 'failed', why: 'index.lock exists' });
    expect(await mergeAgent('C')).toEqual({ status: 'merged' });
    expect(toasts()).toEqual([]);
  });
});

describe('mergeFromLine', () => {
  it('merges one after another, each after a new prediction; a conflict in the second leaves the first and third merged', async () => {
    let atWork = 0;
    const slowly = (id: string) => async () => {
      expect(++atWork).toBe(1);
      await new Promise((r) => setTimeout(r, 5));
      atWork--;
      return id === 'B' ? { ok: false, conflicts: ['src/total.ts'] } : { ok: true, conflicts: [] };
    };
    git = Object.fromEntries(['A', 'B', 'C'].map((id) => [`git.mergeLocal ${id}`, slowly(id)]));
    await merge('A', 'B', 'C');
    expect(calls.filter((c) => !c.startsWith('git.diff'))).toEqual(['git.predictMerge A', 'git.mergeLocal A', 'git.predictMerge B', 'git.mergeLocal B', 'git.predictMerge C', 'git.mergeLocal C', 'git.sync']);
    expect(invoke).toHaveBeenCalledWith('git.mergeLocal', { agentId: 'A', unread: true });
    expect(invoke).toHaveBeenCalledWith('git.predictMerge', { agentId: 'B', refresh: true, withMainStatus: false });
    expect(toasts()).toMatchObject([{ message: '2 branches merged into main. B: It conflicts in src/total.ts.', level: 'warning', action: { label: 'Push main' } }]);
  });

  it('does not try a branch that the merge before it made conflict', async () => {
    git = { 'git.predictMerge B': clean({ status: 'conflicts', files: ['src/total.ts'] }) };
    await merge('A', 'B', 'C');
    expect(merges()).toEqual(['git.mergeLocal A', 'git.mergeLocal C']);
    expect(toasts()).toMatchObject([{ message: '2 branches merged into main. B: would conflict in src/total.ts.', level: 'warning' }]);
  });

  it('goes on after an error, and says why', async () => {
    git = { 'git.mergeLocal A': new Error('[git_failed] index.lock exists'), 'git.predictMerge B': new Error('[internal] git is gone') };
    await merge('A', 'B', 'C');
    expect(toasts()).toMatchObject([{ message: '1 branch merged into main. A: index.lock exists. B: git is gone.', level: 'error' }]);
  });

  it('asks everything again before each merge', async () => {
    git = {
      // While A merges, B goes back to work; C turns out to change a file that Review must show.
      'git.mergeLocal A': () => {
        useAgents.getState().applySummary(agent('B', { status: 'running' }));
        return { ok: true, conflicts: [] };
      },
      'git.diff C': [{ path: '.mcp.json', sensitive: 'configures MCP servers' }],
    };
    await merge('A', 'B', 'C', 'Gone');
    expect(merges()).toEqual(['git.mergeLocal A']);
    expect(toasts()[0]!.message).toBe('1 branch merged into main. B: not verified by oIDE. C: changes in files that configure agents, git or MCP. Gone: It is not there any more.');
  });

  it('merges nothing when the project folder is on another branch than the person confirmed, or lands another way now', async () => {
    git = { 'git.predictMerge': clean({ target: { branch: 'release', sha: 'c0ffee1' } }) };
    await merge('A');
    expect(toasts()).toMatchObject([{ message: 'No branch merged into main. A: The project folder is on release now.', level: 'warning' }]);
    git = {};
    landing('merge_main');
    await merge('A');
    expect(merges()).toEqual([]);
  });

  it('says what happened to uncommitted files, once, and offers Push only with an upstream', async () => {
    const autoStash = { files: ['a.ts'], restored: false, note: 'Your changes to a.ts are in the stash.' };
    git = { 'git.mergeLocal': { ok: true, conflicts: [], autoStash }, 'git.sync': { branch: 'main', ahead: 2, behind: 0, dirtyFiles: [] } };
    await merge('A', 'B');
    expect(toasts()).toMatchObject([{ message: '2 branches merged into main. Your changes to a.ts are in the stash.', level: 'warning' }]);
    expect(toasts()[0]!.action).toBeUndefined();
  });

  it('runs once per project at a time', async () => {
    const first = merge('A');
    expect(useLineMerges.getState().running).toEqual({ oide: true });
    await merge('A', 'B');
    await first;
    expect(merges()).toEqual(['git.mergeLocal A']);
    expect(useLineMerges.getState().running).toEqual({});
  });
});
