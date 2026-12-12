import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSpec, validateTelemetryEvent, type AgentEvent } from '@oide/protocol';
import { TelemetryObservers, type TelemetrySink } from './observers.js';

function sink() {
  const events: Array<{ name: string; props: Record<string, unknown> }> = [];
  const errors: Array<{ e: unknown; opts: unknown }> = [];
  const s: TelemetrySink = {
    track: (name, props) => {
      // Everything an observer emits must pass the catalogue.
      expect(validateTelemetryEvent(name, props), `${name} ${JSON.stringify(props)}`).not.toBeNull();
      events.push({ name, props: props as Record<string, unknown> });
      return true;
    },
    error: (e, opts) => {
      errors.push({ e, opts });
      return true;
    },
  };
  return { s, events, errors };
}

let now = 0;
const ev = (e: Record<string, unknown>): AgentEvent =>
  ({ agentId: 'a1', seq: 1, ts: now, ...e }) as AgentEvent;

beforeEach(() => {
  now = 1_000_000;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const make = (official = true) => {
  const x = sink();
  return {
    ...x,
    o: new TelemetryObservers(x.s, { officialIndex: () => official, now: () => now, searchIdleMs: 1000 }),
  };
};

describe('commands', () => {
  it('agent_spawned carries only enum-like facts, never title, goal or paths', () => {
    const { o, events } = make();
    const spec = AgentSpec.parse({
      projectId: 'p1',
      title: 'Fix login for ACME',
      goal: 'Read C:\\Users\\jane\\acme\\secret.md and fix it',
      strategy: { kind: 'single', lead: { model: 'claude-opus-5-5', effort: 'high' } },
      mode: 'acceptEdits',
      attempts: 3,
      attachments: [{ kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=', name: 'shot.png' }],
      context: [{ kind: 'file', path: 'src/acme.ts' }],
    });
    o.command('agents.spawn', spec, []);
    expect(events).toEqual([
      {
        name: 'agent_spawned',
        props: {
          model: 'opus',
          effort: 'high',
          strategy: 'single',
          mode: 'acceptEdits',
          work_in: 'worktree-from-main',
          attempts: 3,
          has_attachments: true,
          has_context: true,
          techniques: 0,
          extensions: 0,
          auto_title: false,
          other_account: false,
          provider: 'claude',
        },
      },
      { name: 'attachments_sent', props: { where: 'spawn', images: 1, files: 0 } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|acme|secret|shot/);
  });

  it('agent_spawned reports an Antigravity agent as the gemini family and provider, never the agy slug', () => {
    const { o, events } = make();
    const spec = AgentSpec.parse({ provider: 'antigravity', projectId: 'p1', title: 't', goal: 'g', strategy: { kind: 'single', lead: { model: 'gemini-3.8-flash-low' } } });
    o.command('agents.spawn', spec, []);
    expect(events[0]).toMatchObject({ name: 'agent_spawned', props: { model: 'gemini', provider: 'antigravity', effort: 'default' } });
    expect(JSON.stringify(events)).not.toMatch(/flash-low/);
  });

  it('agent_titled: how long after the start the agent named its task, never the title', () => {
    const { o, events } = make();
    o.agentEvent(ev({ type: 'title-changed', title: 'ACME secret task' })); // no run seen: nothing to measure
    o.agentEvent(ev({ type: 'status', status: 'starting' }));
    now += 20_000;
    o.agentEvent(ev({ type: 'title-changed', title: 'ACME secret task', parentToolUseId: 'task-1' }));
    o.agentEvent(ev({ type: 'title-changed', title: 'ACME secret task' }));
    expect(events.filter((e) => e.name === 'agent_titled')).toHaveLength(1);
    expect(events.find((e) => e.name === 'agent_titled')!.props).toHaveProperty('after');
    expect(JSON.stringify(events)).not.toMatch(/ACME|secret/);
  });

  it('slash commands: built-in names only', () => {
    const { o, events } = make();
    o.command(
      'agents.send',
      { agentId: 'a1', message: { kind: 'command', command: '/context' } },
      { ok: true },
    );
    o.command(
      'agents.send',
      { agentId: 'a1', message: { kind: 'command', command: '/acme-deploy prod' } },
      { ok: true },
    );
    o.command('agents.send', { agentId: 'a1', message: { kind: 'text', text: 'hello' } }, { ok: true });
    expect(events.map((e) => e.props.command)).toEqual(['context', 'other']);
  });

  it('artifact messages: how many artifacts rode on it (bucketed), never ids', () => {
    const { o, events } = make();
    o.command('agents.send', { agentId: 'a1', message: { kind: 'artifact', artifactIds: ['art-secret-1', 'art-secret-2'], note: 'Use ACME' } }, { ok: true });
    o.command('agents.send', { agentId: 'a1', message: { kind: 'artifact', artifactIds: ['art-secret-1'] } }, { ok: true });
    o.command('agents.send', { agentId: 'a1', message: { kind: 'text', text: 'hello' } }, { ok: true });
    expect(events).toEqual([
      { name: 'artifacts_attached', props: { where: 'message', count: '2-5' } },
      { name: 'artifacts_attached', props: { where: 'message', count: '1' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|ACME/);
  });

  it('permission answers: decision, tool category and wait, matched by request id', () => {
    const { o, events } = make();
    o.agentEvent(
      ev({
        type: 'permission-request',
        request: {
          requestId: 'r1',
          agentId: 'a1',
          toolName: 'mcp__acme__deploy',
          input: { secret: 1 },
          summary: 'Deploy acme',
          createdAt: now,
        },
      }),
    );
    o.agentEvent(
      ev({
        type: 'permission-request',
        request: {
          requestId: 'r2',
          agentId: 'a1',
          toolName: 'Bash',
          input: {},
          summary: 'npm test',
          createdAt: now,
        },
      }),
    );
    now += 30_000;
    o.command(
      'agents.answerPermission',
      { agentId: 'a1', answer: { requestId: 'r1', behavior: 'allow', always: true } },
      { ok: true },
    );
    o.command(
      'agents.answerPermission',
      { agentId: 'a1', answer: { requestId: 'r2', behavior: 'deny', message: 'no' } },
      { ok: true },
    );
    expect(events.map((e) => e.props)).toEqual([
      { decision: 'always', tool: 'mcp', wait: '10s-1m' },
      { decision: 'deny', tool: 'Bash', wait: '10s-1m' },
    ]);
  });

  it('approving a plan reports the mode it is implemented in (never the plan text)', () => {
    const { o, events } = make();
    o.agentEvent(ev({ type: 'permission-request', request: { requestId: 'r3', agentId: 'a1', toolName: 'ExitPlanMode', input: { plan: 'acme secret plan' }, summary: 'Approve its plan', createdAt: now } }));
    o.command('agents.answerPermission', { agentId: 'a1', answer: { requestId: 'r3', behavior: 'allow', always: false, implementIn: 'acceptEdits' } }, { ok: true });
    expect(events.map((e) => e.props)).toEqual([{ decision: 'allow', tool: 'Plan', wait: expect.any(String), implement_in: 'acceptEdits' }]);
    expect(JSON.stringify(events)).not.toContain('acme');
  });

  it('merge conflicts: predicted once per pair of commits, sent to the agent, resolved with a duration; never file names', () => {
    const { o, events } = make();
    const prediction = { agentId: 'a1', status: 'conflicts', files: ['src/acme-secret.ts', 'logo.png', 'c.ts'], binary: ['logo.png'], submodules: [], target: { branch: 'acme-main', sha: 'aaa' }, branchSha: 'bbb' };
    o.command('git.predictMerge', { agentId: 'a1' }, prediction);
    o.command('git.predictMerge', { agentId: 'a1' }, prediction); // the dialog opened again
    o.command('git.predictMerge', { agentId: 'a1' }, { ...prediction, status: 'clean', files: [] });
    o.command('git.askToResolve', { agentId: 'a1', source: 'merge' }, { status: 'queued', files: 3, unarchived: false, resumed: true });
    now += 4 * 60_000;
    o.agentEvent(ev({ type: 'review-submitted', review: { agentId: 'a1', summary: 'Merged acme-main', checks: [], submittedAt: now } }));
    o.agentEvent(ev({ type: 'review-submitted', review: { agentId: 'a1', summary: 'again', checks: [], submittedAt: now } }));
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

  it('design rules: the kind of source and whether it is the project default, never the path', () => {
    const { o, events } = make();
    o.command('artifacts.setDesignRules', { id: 'd1', rules: { source: 'project_file', path: 'docs/secret-plan.md' } }, {});
    o.command('artifacts.setDesignRules', { id: 'd1', rules: { source: 'none' } }, {});
    // Back to the project default: not a choice of rules.
    o.command('artifacts.setDesignRules', { id: 'd1', rules: null }, {});
    o.command('settings.saveProjectDesignRules', { projectId: 'p1', rules: { source: 'artifact', artifactId: 'doc-1' } }, { ok: true });
    o.command('settings.saveProjectDesignRules', { projectId: 'p1', rules: null }, { ok: true });
    // Write them from the project…: the agent writes the project's default.
    o.command('artifacts.writeDesignRules', { projectId: 'p1', designId: 'd1' }, { doc: { id: 'doc-1' }, agent: { id: 'a1' } });
    expect(events).toEqual([
      { name: 'artifact_design_rules_set', props: { source: 'project_file', project_default: false } },
      { name: 'artifact_design_rules_set', props: { source: 'none', project_default: false } },
      { name: 'artifact_design_rules_set', props: { source: 'artifact', project_default: true } },
      { name: 'artifact_design_rules_set', props: { source: 'none', project_default: true } },
      { name: 'artifact_design_rules_set', props: { source: 'generated', project_default: true } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret-plan|doc-1|d1|p1|a1/);
  });

  it('quick open: one event per run of keystrokes, with the last result count bucketed', async () => {
    const { o, events } = make();
    for (const n of [120, 40, 3])
      o.command(
        'files.findByName',
        { roots: ['C:\\acme'], query: 'sec' },
        { results: Array.from({ length: n }, () => ({})), total: 900, stale: false },
      );
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toEqual([
      { name: 'file_search_used', props: { kind: 'name', results: '2-5', queries: 3 } },
    ]);
  });

  it('content search: counted when the final batch arrives; cancelled searches are not', async () => {
    const { o, events } = make();
    o.command(
      'files.searchContent',
      { searchId: 's1', roots: ['C:\\acme'], query: 'TODO', isRegex: true },
      { ok: true },
    );
    o.emitted('files.searchResults', { searchId: 's1', files: [], done: false, truncated: false });
    o.emitted('files.searchResults', {
      searchId: 's1',
      files: [],
      done: true,
      truncated: false,
      stats: { files: 4, matches: 17, ms: 30, engine: 'git-grep' },
    });
    o.command('files.searchContent', { searchId: 's2', roots: ['C:\\acme'], query: 'x' }, { ok: true });
    o.emitted('files.searchResults', {
      searchId: 's2',
      files: [],
      done: true,
      truncated: false,
      cancelled: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toEqual([
      {
        name: 'file_search_used',
        props: { kind: 'content', results: '6-20', queries: 1, regex: true, engine: 'git-grep' },
      },
    ]);
  });

  it('replace: files replaced, bucketed', () => {
    const { o, events } = make();
    o.command(
      'files.replace',
      { isRegex: false },
      { results: [{ status: 'replaced' }, { status: 'replaced' }, { status: 'stale' }] },
    );
    expect(events).toEqual([
      { name: 'file_search_used', props: { kind: 'replace', results: '2-5', queries: 1, regex: false } },
    ]);
  });

  it('file_managed: the action only, never a path or name', () => {
    const { o, events } = make();
    o.command('files.create', { root: '/p', path: 'src/secret-plan.ts', kind: 'file' }, { ok: true });
    o.command('files.create', { root: '/p', path: 'docs', kind: 'dir' }, { ok: true });
    o.command('files.rename', { root: '/p', from: 'a.ts', to: 'b.ts' }, { ok: true });
    o.command('files.copy', { fromRoot: '/p', from: 'a.ts', toRoot: '/p', toDir: '', move: false }, { path: 'a copy.ts' });
    o.command('files.copy', { fromRoot: '/p', from: 'a.ts', toRoot: '/wt', toDir: 'src', move: true }, { path: 'src/a.ts' });
    o.command('files.delete', { root: '/p', path: 'b.ts' }, { ok: true });
    expect(events).toEqual([
      { name: 'file_managed', props: { action: 'create_file' } },
      { name: 'file_managed', props: { action: 'create_folder' } },
      { name: 'file_managed', props: { action: 'rename' } },
      { name: 'file_managed', props: { action: 'copy', crossCheckout: false } },
      { name: 'file_managed', props: { action: 'move', crossCheckout: true } },
      { name: 'file_managed', props: { action: 'delete' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret-plan|a\.ts|src/);
  });

  it('extension_installed: official marketplace ids only, never folder, git or a custom index', () => {
    const ext = (source: string, name = 'oide-browser-preview') => ({
      id: 'x',
      name,
      version: '1.0.0',
      displayName: 'X',
      source,
      path: 'C:\\x',
      manifest: {},
    });
    const off = make(true);
    off.o.command('extensions.install', { name: 'oide-browser-preview' }, ext('marketplace'));
    off.o.command('extensions.install', { name: 'x' }, ext('folder', 'my-local-thing'));
    off.o.command('extensions.install', { name: 'x' }, ext('git', 'acme-internal'));
    expect(off.events).toEqual([
      { name: 'extension_installed', props: { extension: 'oide-browser-preview', source: 'marketplace' } },
    ]);
    const custom = make(false);
    custom.o.command('extensions.install', { name: 'oide-browser-preview' }, ext('marketplace'));
    expect(custom.events).toEqual([]);
  });

  it('setting_changed: allow-listed keys only, never values, rate limited per key', () => {
    const { o, events } = make();
    o.command(
      'settings.update',
      {
        patch: {
          agents: { maxRunning: 5 },
          claude: { cliPath: 'C:\\Users\\jane\\claude.exe' },
          models: { custom: [] },
        },
      },
      {},
    );
    o.command('settings.update', { patch: { agents: { maxRunning: 6 } } }, {});
    now += 11_000;
    o.command('settings.update', { patch: { agents: { maxRunning: 7 } } }, {});
    expect(events.map((e) => e.props.key)).toEqual([
      'agents.maxRunning',
      'claude.cliPath',
      'agents.maxRunning',
    ]);
    expect(JSON.stringify(events)).not.toMatch(/jane|claude\.exe|5|6|7/);
  });

  it('pool_saved: the strategy and a size bucket when the account pool is saved, never which accounts', () => {
    const { o, events } = make();
    const pool = [{ provider: 'claude', account: 'acc-work' }, { provider: 'claude', account: 'default' }, { provider: 'codex' }];
    o.command('settings.update', { patch: { agents: { autopilot: { pool, pick: 'least_usage' } } } }, { agents: { autopilot: { pool, pick: 'least_usage' } }, accounts: { defaultLabel: 'Jane personal', list: [{ id: 'acc-work', label: 'ACME work' }] } });
    o.command('settings.update', { patch: { agents: { maxRunning: 4 } } }, { agents: { autopilot: { pool, pick: 'least_usage' } } });
    const saved = events.filter((e) => e.name === 'pool_saved');
    expect(saved.map((e) => e.props)).toEqual([{ pick: 'least_usage', size: '2-5' }]);
    expect(JSON.stringify(saved)).not.toMatch(/acc-work|ACME|Jane|codex|claude/);
  });
});

describe('archived agents and the PR lifecycle', () => {
  const summary = (extra: Record<string, unknown>) => ({ id: 'a1', title: 'Secret ACME work', ...extra });
  const pr = (state: string) => ({ number: 12, url: 'https://github.com/acme/private/pull/12', state });

  it('agent_archived once per reason, with the reason only; unarchive and permanent delete', () => {
    const { o, events } = make();
    o.emitted(
      'agents.archived',
      summary({ archived: { at: 1, reason: 'completed', worktreeRemoved: false } }),
    );
    o.emitted(
      'agents.archived',
      summary({ archived: { at: 2, reason: 'completed', worktreeRemoved: true } }),
    );
    o.command('agents.unarchive', { agentId: 'a1' }, summary({}));
    o.command('agents.unarchive', { agentId: 'a2' }, summary({ artifactId: 'art-1' }));
    o.emitted(
      'agents.archived',
      summary({ archived: { at: 3, reason: 'archived-by-user', worktreeRemoved: false } }),
    );
    o.command('agents.deletePermanently', { agentId: 'a1' }, { deleted: false });
    o.command('agents.deletePermanently', { agentId: 'a1' }, { deleted: true });
    expect(events).toEqual([
      { name: 'agent_archived', props: { reason: 'completed' } },
      { name: 'agent_unarchived', props: { artifact: false } },
      { name: 'agent_unarchived', props: { artifact: true } },
      { name: 'agent_archived', props: { reason: 'archived-by-user' } },
      { name: 'agent_deleted', props: {} },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|Secret/);
  });

  it('agent_mode_changed: from and to modes only, right even when the summary changed before setMode returned', () => {
    const { o, events } = make();
    o.command('agents.setMode', { agentId: 'a1', mode: 'auto' }, { ok: true });
    o.emitted('agents.summary', { id: 'a1', mode: 'plan', title: 'Secret title' });
    o.emitted('agents.summary', { id: 'a1', mode: 'default' }); // the CLI left plan mode
    o.command('agents.setMode', { agentId: 'a1', mode: 'bypassPermissions' }, { ok: true });
    o.emitted('agents.summary', { id: 'a1', mode: 'bypassPermissions' });
    o.emitted('agents.summary', { id: 'a1', mode: 'bypassPermissions' });
    // The summary already says auto when the command returns: `from` is the mode before it.
    o.emitted('agents.summary', { id: 'a1', mode: 'auto' });
    o.command('agents.setMode', { agentId: 'a1', mode: 'auto' }, { ok: true });
    expect(events.filter((e) => e.name === 'agent_mode_changed').map((e) => e.props)).toEqual([
      { from: 'unknown', to: 'auto' },
      { from: 'default', to: 'bypassPermissions' },
      { from: 'bypassPermissions', to: 'auto' },
    ]);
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

  it('chat_link_opened says only whether main asked first; nothing when declined, never the URL', () => {
    const { o, events } = make();
    o.command('shell.openLink', { url: 'https://github.com/acme/private' }, { opened: true, asked: false });
    o.command('shell.openLink', { url: 'https://secret.example.com/x' }, { opened: true, asked: true });
    o.command('shell.openLink', { url: 'https://declined.example.com/' }, { opened: false, asked: true });
    expect(events).toEqual([
      { name: 'chat_link_opened', props: { asked: false } },
      { name: 'chat_link_opened', props: { asked: true } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/acme|example/);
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

  it('file_changes_discarded buckets the files and says main or worktree, never the paths or root', () => {
    const { o, events } = make();
    o.command('files.discardChanges', { root: 'C:/secret/repo', paths: ['secret/plan.md'] }, { reverted: 1, against: 'head' });
    o.command('files.discardChanges', { root: 'C:/secret/wt', paths: ['a.ts', 'b.ts', 'c.ts'] }, { reverted: 3, against: 'branch' });
    expect(events).toEqual([
      { name: 'file_changes_discarded', props: { files: '1', checkout: 'main' } },
      { name: 'file_changes_discarded', props: { files: '2-5', checkout: 'worktree' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|plan|repo/);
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

  it('artifact_created gives the kind, where it lives and what it started from, never the title or project', () => {
    const { o, events } = make();
    o.command('artifacts.create', { title: 'Secret plan', kind: 'doc', projectId: 'acme', location: 'repo' }, { kind: 'doc', location: 'repo', title: 'Secret plan', projectId: 'acme' });
    o.command('artifacts.create', { title: 'Secret board', kind: 'board', location: 'app-data' }, { kind: 'board', location: 'app-data', title: 'Secret board' });
    o.command('artifacts.create', { title: 'x', kind: 'doc' }, { kind: 'bogus' });
    o.command('artifacts.create', { title: 'Secret shop', kind: 'design', projectId: 'acme', location: 'repo', from: 'sketch' }, { kind: 'design', location: 'repo', title: 'Secret shop' });
    o.command('artifacts.create', { title: 'Secret wb design', kind: 'design', location: 'app-data', from: 'whiteboard' }, { kind: 'design', location: 'app-data' });
    o.command('artifacts.create', { title: 'Secret ref', kind: 'design', location: 'app-data', from: 'reference' }, { kind: 'design', location: 'app-data' });
    expect(events).toEqual([
      { name: 'artifact_created', props: { kind: 'doc', location: 'repo', from: 'blank' } },
      { name: 'artifact_created', props: { kind: 'board', location: 'app_data', from: 'blank' } },
      { name: 'artifact_created', props: { kind: 'design', location: 'repo', from: 'sketch' } },
      { name: 'artifact_created', props: { kind: 'design', location: 'app_data', from: 'whiteboard' } },
      { name: 'artifact_created', props: { kind: 'design', location: 'app_data', from: 'reference' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|acme/);
  });

  it('board_changed and board_card_approved count what changed and how cards were approved, never titles or ids', () => {
    const { o, events } = make();
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'move_card', cardId: 'c_secret', column: 'Approved' }] }, { approved: ['c_secret'] });
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'set_roles', queue: 'Secret column' }] }, {});
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'update_card', cardId: 'c_secret', blockedBy: ['c_other'] }] }, {});
    o.command('artifacts.boardApprove', { id: 'b1', cardId: 'c_secret', seen: { title: 'Secret', body: 'Secret' } }, { at: 1 });
    expect(events).toEqual([
      { name: 'board_changed', props: { by: 'user', area: 'cards', ops: '1' } },
      { name: 'board_card_approved', props: { via: 'move', cards: '1' } },
      { name: 'board_changed', props: { by: 'user', area: 'roles', ops: '1' } },
      { name: 'board_changed', props: { by: 'user', area: 'blockers', ops: '1' } },
      { name: 'board_card_approved', props: { via: 'button', cards: '1' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|c_secret|c_other|b1/);
  });

  it('board_design_linked says link or unlink, never the card or the design', () => {
    const { o, events } = make();
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'link_artifact', cardId: 'c_secret', artifactId: 'design-secret' }] }, {});
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'unlink_artifact', cardId: 'c_secret', artifactId: 'design-secret' }] }, {});
    expect(events).toEqual([
      { name: 'board_changed', props: { by: 'user', area: 'design_link', ops: '1' } },
      { name: 'board_design_linked', props: { action: 'link', by: 'user' } },
      { name: 'board_changed', props: { by: 'user', area: 'design_link', ops: '1' } },
      { name: 'board_design_linked', props: { action: 'unlink', by: 'user' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|b1/);
  });

  it('board_card_images_added counts the images a save carries, never their names or bytes', () => {
    const { o, events } = make();
    const path = `images/${'a'.repeat(64)}.png`;
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'update_card', cardId: 'c_secret', body: `![Secret](${path})` }], images: [{ path, data: 'U2VjcmV0' }] }, {});
    expect(events).toEqual([
      { name: 'board_changed', props: { by: 'user', area: 'cards', ops: '1' } },
      { name: 'board_card_images_added', props: { images: '1' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|c_secret|aaaa|U2VjcmV0|b1/);
  });

  it('artifact_imported says how it came in, the kind and the format, never the link, title or content', () => {
    const { o, events } = make();
    const url = 'https://claude.ai/artifact/SecretId';
    o.command('artifacts.import', { url, content: '<p>Secret</p>', title: 'Secret' }, { kind: 'design', entry: 'index.html' });
    o.command('artifacts.import', { url, content: 'export default function Secret() {}' }, { kind: 'design', entry: 'App.jsx' });
    o.command('artifacts.import', { url, content: '<svg viewBox="0 0 1 1"></svg>' }, { kind: 'design', entry: 'index.html' });
    o.command('artifacts.import', { url, content: '  ' }, { kind: 'doc' });
    o.command('artifacts.import', { filePath: 'C:\\ACME\\x.md', url }, { kind: 'doc' });
    o.command('artifacts.import', { filePath: 'C:\\ACME\\b.excalidraw' }, { kind: 'whiteboard' });
    o.command('artifacts.import', { filePath: 'C:\\ACME\\logo.svg' }, { kind: 'design', entry: 'index.html' });
    o.command('artifacts.import', { url }, { kind: 'bogus' });
    expect(events).toEqual([
      { name: 'artifact_imported', props: { source: 'link_content', kind: 'design', linked: true, format: 'html' } },
      { name: 'artifact_imported', props: { source: 'link_content', kind: 'design', linked: true, format: 'react' } },
      { name: 'artifact_imported', props: { source: 'link_content', kind: 'design', linked: true, format: 'svg' } },
      { name: 'artifact_imported', props: { source: 'file', kind: 'doc', linked: true, format: 'markdown' } },
      { name: 'artifact_imported', props: { source: 'file', kind: 'whiteboard', linked: false, format: 'excalidraw' } },
      { name: 'artifact_imported', props: { source: 'file', kind: 'design', linked: false, format: 'svg' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|Secret|claude/);
  });

  it('artifact_import_refused gives the reason only, for imports refused before anything is created', () => {
    const { o, events } = make();
    o.commandFailed('artifacts.import', { code: 'invalid_input', issues: [{ path: '', code: 'custom' }] });
    o.commandFailed('artifacts.import', { code: 'invalid_input', issues: [{ path: 'url', code: 'invalid_format' }] });
    o.commandFailed('artifacts.import', { code: 'invalid_input', issues: [{ path: 'content', code: 'too_big' }] });
    o.commandFailed('artifacts.import', { code: 'invalid_input', reason: 'stub_content' });
    o.commandFailed('artifacts.import', { code: 'invalid_input', reason: 'wrong_kind' });
    o.commandFailed('artifacts.import', { code: 'forbidden_path' });
    o.commandFailed('artifacts.import', { code: 'invalid_input', reason: 'C:\\ACME\\secret' });
    o.commandFailed('artifacts.save', { code: 'conflict' });
    expect(events.map((e) => e.props.reason)).toEqual(['no_content', 'bad_link', 'too_large', 'stub_content', 'wrong_kind', 'other', 'other']);
    expect(events.every((e) => e.name === 'artifact_import_refused')).toBe(true);
  });

  it('artifact_moved says which way, the kind and a versions bucket, never the id, title, path or project', () => {
    const { o, events } = make();
    const meta = { id: 'art-secret', title: 'Secret', kind: 'design', location: 'repo', projectId: 'acme', slug: 'secret', version: 3 };
    o.command('artifacts.move', { id: 'art-secret', location: 'repo', projectId: 'acme' }, meta);
    o.command('artifacts.move', { id: 'art-secret', location: 'app-data' }, { ...meta, kind: 'doc', location: 'app-data', version: 0 });
    o.command('artifacts.move', { id: 'art-secret', location: 'repo' }, { ...meta, kind: 'bogus' });
    expect(events).toEqual([
      { name: 'artifact_moved', props: { to: 'repo', kind: 'design', versions: '2-5' } },
      { name: 'artifact_moved', props: { to: 'app_data', kind: 'doc', versions: '0' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|Secret|acme/);
  });

  it('artifact_move_refused gives the reason only', () => {
    const { o, events } = make();
    for (const reason of ['busy_retrieval', 'busy_agent', 'same_location', 'needs_project', 'unknown_project', 'C:\\ACME\\secret']) o.commandFailed('artifacts.move', { code: 'invalid_input', reason });
    o.commandFailed('artifacts.move', { code: 'invalid_input', issues: [{ path: 'location', code: 'invalid_value' }] });
    expect(events.map((e) => e.props.reason)).toEqual(['busy_retrieval', 'busy_agent', 'same_location', 'needs_project', 'unknown_project', 'other', 'other']);
    expect(events.every((e) => e.name === 'artifact_move_refused')).toBe(true);
  });

  it('project_added says how a project started, never its path, URL or name', () => {
    const { o, events } = make();
    const project = { id: 'p1', name: 'acme-secret', path: 'C:\\ACME\\acme-secret', trusted: false, createdAt: 1 };
    o.command('projects.open', { path: 'C:\\ACME\\acme-secret' }, project);
    o.command('projects.open', {}, null); // picker cancelled
    o.command('projects.initFolder', { path: 'C:\\ACME\\plain', commitFiles: true }, project);
    o.command('projects.create', { parent: 'C:\\ACME', name: 'acme-secret', readme: true }, project);
    o.command('projects.clone', { url: 'https://github.com/acme/secret.git', parent: 'C:\\ACME', name: 'secret', source: 'github' }, project);
    o.command('projects.clone', { url: 'git@github.com:acme/secret.git', parent: 'C:\\ACME', name: 'secret', source: 'url' }, project);
    o.command('projects.clone', { url: 'https://github.com/acme/secret.git', parent: 'C:\\ACME', name: 'secret', source: 'url' }, null); // cancelled
    expect(events).toEqual([
      { name: 'project_added', props: { method: 'open' } },
      { name: 'project_added', props: { method: 'init' } },
      { name: 'project_added', props: { method: 'create' } },
      { name: 'project_added', props: { method: 'clone', source: 'github' } },
      { name: 'project_added', props: { method: 'clone', source: 'url' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|acme|secret|github\.com/);
  });

  it('project_removed says Remove or Remove & delete and whether the folder went, never the project', () => {
    const { o, events } = make();
    o.command('projects.remove', { projectId: 'p1' }, { ok: true });
    o.command('projects.delete', { projectId: 'p1', confirmName: 'acme-secret' }, { deleted: true });
    o.command('projects.delete', { projectId: 'p2', confirmName: 'acme-secret' }, { deleted: false, error: 'EBUSY C:\\ACME\\acme-secret' });
    expect(events).toEqual([
      { name: 'project_removed', props: { delete_files: false, deleted: false } },
      { name: 'project_removed', props: { delete_files: true, deleted: true } },
      { name: 'project_removed', props: { delete_files: true, deleted: false } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|acme|secret|EBUSY/);
  });

  it('project_add_failed gives the method and a known reason only', () => {
    const { o, events } = make();
    o.commandFailed('projects.open', { code: 'not_a_repo', reason: 'not_a_repo' });
    o.commandFailed('projects.clone', { code: 'clone_failed', reason: 'auth' });
    o.commandFailed('projects.clone', { code: 'invalid_input', issues: [{ path: 'url', code: 'custom' }] });
    o.commandFailed('projects.create', { code: 'unavailable', reason: 'no_identity' });
    o.commandFailed('projects.initFolder', { code: 'forbidden_path', reason: 'forbidden_path' });
    o.commandFailed('projects.create', { code: 'internal', reason: 'C:\\ACME\\x' });
    expect(events).toEqual([
      { name: 'project_add_failed', props: { method: 'open', reason: 'not_a_repo' } },
      { name: 'project_add_failed', props: { method: 'clone', reason: 'auth' } },
      { name: 'project_add_failed', props: { method: 'clone', reason: 'other' } },
      { name: 'project_add_failed', props: { method: 'create', reason: 'no_identity' } },
      { name: 'project_add_failed', props: { method: 'init', reason: 'forbidden_path' } },
      { name: 'project_add_failed', props: { method: 'create', reason: 'other' } },
    ]);
  });

  it('artifact_imported for picked files and folders: source, kind, entry format and a file count only', () => {
    const { o, events } = make();
    o.command('artifacts.importFiles', { filePaths: ['C:\\ACME\\a.html', 'C:\\ACME\\b.png'], url: 'https://claude.ai/artifact/SecretId' }, { kind: 'design', entry: 'a.html', fileCount: 2, title: 'Secret' });
    o.command('artifacts.importFiles', { filePaths: [], folderPath: 'C:\\ACME\\site' }, { kind: 'design', entry: 'project/Main.jsx', fileCount: 30 });
    o.command('artifacts.importFiles', { filePaths: [], folderPath: 'C:\\ACME\\notes' }, { kind: 'doc', entry: 'notes/Secret.md', fileCount: 1 });
    o.command('artifacts.importFiles', { filePaths: ['C:\\ACME\\x'] }, { kind: 'bogus' });
    expect(events).toEqual([
      { name: 'artifact_imported', props: { source: 'files', kind: 'design', linked: true, format: 'html', files: '2-5' } },
      { name: 'artifact_imported', props: { source: 'folder', kind: 'design', linked: false, format: 'react', files: '21-100' } },
      { name: 'artifact_imported', props: { source: 'folder', kind: 'doc', linked: false, format: 'markdown', files: '1' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|Secret|claude|Main/);
  });

  it('artifact_exported: the format, scale and kind of page only, once something left oIDE (never the design, page or path); Show in folder', () => {
    const { o, events } = make();
    o.command('artifacts.export', { id: 'SecretId', format: 'png', width: 768, height: 900 }, { status: 'saved', name: 'Secret.png' });
    o.command('artifacts.export', { id: 'SecretId', format: 'png', fullPage: true, page: 'pages/Secret.html' }, { status: 'saved', name: 'Secret.png' });
    o.command('artifacts.export', { id: 'SecretId', format: 'pdf', fullPage: true }, { status: 'saved', name: 'Secret.pdf' });
    o.command('artifacts.export', { id: 'SecretId', format: 'clipboard' }, { status: 'copied' });
    o.command('artifacts.export', { id: 'SecretId', format: 'files' }, { status: 'saved', name: 'Secret (2)', files: 3 });
    // Web mode: a download (its bytes are never looked at).
    o.command('artifacts.export', { id: 'SecretId', format: 'pdf' }, { status: 'download', name: 'Secret.pdf', mime: 'application/pdf', data: 'U2VjcmV0' });
    o.command('artifacts.export', { id: 'SecretId', format: 'png' }, { status: 'cancelled' });
    o.command('artifacts.export', { id: 'SecretId', format: 'bogus' }, { status: 'saved', name: 'x' });
    // 2×, a variation, and a scale a PDF ignores.
    o.command('artifacts.export', { id: 'SecretId', format: 'png', scale: 2, page: 'variants/Secret/index.html' }, { status: 'saved', name: 'Secret.png', path: '/Secret/Secret.png' });
    o.command('artifacts.export', { id: 'SecretId', format: 'pdf', scale: 2 }, { status: 'saved', name: 'Secret.pdf', path: '/Secret/Secret.pdf' });
    o.command('artifacts.revealExport', { path: '/Secret/Secret.png' }, { ok: true });
    expect(events).toEqual([
      { name: 'artifact_exported', props: { format: 'png', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'png_full_page', scale: '1x', page: 'other' } },
      { name: 'artifact_exported', props: { format: 'pdf', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'clipboard', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'files', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'pdf', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'png', scale: '2x', page: 'variant' } },
      { name: 'artifact_exported', props: { format: 'pdf', scale: '1x', page: 'entry' } },
      { name: 'artifact_export_revealed', props: {} },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|U2VjcmV0/);
  });

  it('artifact_import_refused covers file and link imports (bad paths, bad links)', () => {
    const { o, events } = make();
    o.commandFailed('artifacts.importFiles', { code: 'invalid_input', reason: 'bad_path' });
    o.commandFailed('artifacts.importFiles', { code: 'invalid_input', issues: [{ path: 'entry', code: 'custom' }] });
    o.commandFailed('artifacts.importFiles', { code: 'forbidden_path' });
    o.commandFailed('artifacts.importLink', { code: 'invalid_input', reason: 'bad_link' });
    o.commandFailed('artifacts.importLink', { code: 'invalid_input', issues: [{ path: 'url', code: 'invalid_format' }] });
    o.commandFailed('artifacts.refresh', { code: 'busy' });
    expect(events.map((e) => e.props.reason)).toEqual(['bad_path', 'bad_path', 'other', 'bad_link', 'bad_link']);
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

describe('agent events', () => {
  it('agent_finished: outcome, duration, first output, subagents, tokens, turns', () => {
    const { o, events } = make();
    o.agentEvent(ev({ type: 'status', status: 'queued' }));
    now += 5_000;
    o.agentEvent(ev({ type: 'status', status: 'starting' }));
    now += 1_500;
    o.agentEvent(ev({ type: 'partial', text: 'secret output' }));
    o.agentEvent(
      ev({ type: 'usage', usage: { input: 30_000, output: 25_000, cacheRead: 0, cacheCreation: 0 } }),
    );
    o.agentEvent(
      ev({
        type: 'subagent',
        subagent: { id: 't1', agentId: 'a1', name: 'reviewer', task: 'secret task', status: 'running' },
      }),
    );
    o.agentEvent(
      ev({
        type: 'subagent',
        subagent: { id: 't1', agentId: 'a1', name: 'reviewer', task: 'secret task', status: 'done' },
      }),
    );
    o.agentEvent(ev({ type: 'result', subtype: 'success', isError: false, numTurns: 7 }));
    now += 120_000;
    o.agentEvent(ev({ type: 'status', status: 'ready-for-review' }));
    expect(events).toEqual([
      {
        name: 'agent_finished',
        props: {
          outcome: 'ready-for-review',
          duration: '1-5m',
          duration_ms: 121_500,
          first_output_ms: 1_500,
          subagents: '1',
          tokens: '10k-100k',
          turns: '6-20',
        },
      },
    ]);
    // A second terminal status without a new start is not another run.
    o.agentEvent(ev({ type: 'status', status: 'done' }));
    expect(events).toHaveLength(1);
  });

  it('agent errors: an error report with the code only, and the code on agent_finished', () => {
    const { o, events, errors } = make();
    o.agentEvent(ev({ type: 'status', status: 'running' }));
    o.agentEvent(ev({ type: 'error', message: 'auth failed for jane@acme.com at C:\\x', code: 'auth' }));
    o.agentEvent(ev({ type: 'error', message: 'again', code: 'auth' }));
    o.agentEvent(ev({ type: 'status', status: 'error' }));
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toMatch(/jane|acme|C:/);
    expect(errors[0]!.e).toEqual({ name: 'AgentError', message: 'agent error: auth', stack: '' });
    expect(events[0]!.props.error_code).toBe('auth');
  });

  it('unknown CLI events are counted by type and reported in aggregate', () => {
    const { o, events } = make();
    for (let i = 0; i < 3; i++) o.agentEvent(ev({ type: 'unknown', rawType: 'system/new_thing' }));
    o.agentEvent(ev({ type: 'unknown', rawType: 'C:\\Users\\jane' }));
    o.flushUnknownCliEvents();
    expect(events).toEqual([
      { name: 'cli_unknown_event', props: { event_type: 'system/new_thing', count: 3 } },
    ]);
    o.flushUnknownCliEvents();
    expect(events).toHaveLength(1);
  });

  it('extension host failures are error reports without the extension name', () => {
    const { o, errors } = make();
    o.emitted('extensions.hostState', { name: 'acme-private-ext', state: 'failed', panelIds: [] });
    o.emitted('extensions.hostState', { name: 'acme-private-ext', state: 'running', panelIds: [] });
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toContain('acme');
  });
});
