import { describe, expect, it } from 'vitest';
import { AgentSummary, type AgentVerification, type SubagentInfo } from '@oide/protocol';
import { agents } from '../../lib/mock/fixtures';
import { allowedFromTile, branchLabel, filterCounts, matchesFilter, matchesQuery, modeBadge, parseActivity, permissionView, statusDetail, subagentDetail, stoppedForText, subagentSummary, tileBodyKind, tileStatusLabel, VIDEO_REPLY_PLACEHOLDER, worksInProjectFolder, isVideoExport } from './logic';

const byId = Object.fromEntries(agents.map((a) => [a.id, a]));
const sub = (status: SubagentInfo['status'], extra: Partial<SubagentInfo> = {}): SubagentInfo => ({ id: `s-${Math.random()}`, agentId: 'a', name: 'S', task: '', status, ...extra });

describe('subagentSummary', () => {
  it('matches the canvas wording', () => {
    expect(subagentSummary(byId['a-shell']!.subagents)).toBe('2 of 3 running');
    expect(subagentSummary(byId['a-bridge']!.subagents)).toBe('1 needs you');
    expect(subagentSummary(byId['a-manifest']!.subagents)).toBe('1 done');
    expect(subagentSummary(byId['a-webhook']!.subagents)).toBe('3 done');
    expect(subagentSummary(byId['a-docs']!.subagents)).toBe('1 running, 1 queued');
    expect(subagentSummary([])).toBe('No subagents');
    expect(subagentSummary([sub('done'), sub('error')])).toBe('1 done, 1 failed');
    expect(subagentSummary([sub('needs-permission'), sub('needs-permission')])).toBe('2 need you');
  });

  it('describes a chip like the canvas tooltip', () => {
    const bridge = byId['a-bridge']!;
    const deps = bridge.subagents.find((s) => s.id === 'sa-deps')!;
    expect(subagentDetail(deps, bridge.pendingPermission, Date.now())).toBe('Sonnet, medium effort · routed as standard · needs permission · asking to run npm install node-pty');
    const explore = byId['a-shell']!.subagents[0]!;
    expect(subagentDetail(explore, undefined, Date.now())).toBe('Haiku, low effort · routed as simple · done · 2m');
  });
});

describe('filters', () => {
  it('counts All / Needs you / Running / Review', () => {
    expect(filterCounts(agents)).toEqual({ all: 6, needs: 2, running: 3, review: 1 });
    expect(agents.filter((a) => matchesFilter(a, 'needs')).map((a) => a.id).sort()).toEqual(['a-bridge', 'a-invoice']);
  });

  describe('the verification gate (ADR 0036)', () => {
    const gate = (state: AgentVerification['state'], extra: Partial<AgentVerification> = {}): AgentVerification => ({
      state,
      round: 0,
      maxRounds: 3,
      checks: 'running',
      reviewer: 'off',
      startedAt: 1,
      ...extra,
    });
    /** The fixtures with the ready-for-review webhook agent in this gate state. */
    const withGate = (v: AgentVerification | undefined) => agents.map((a) => (a.id === 'a-webhook' ? { ...a, verification: v } : a));
    const filtersOf = (list: AgentSummary[], id: string) => (['needs', 'running', 'review'] as const).filter((f) => matchesFilter(list.find((a) => a.id === id)!, f));

    it('checking and reviewing count under Running, not Review', () => {
      for (const v of [gate('checking'), gate('reviewing', { checks: 'passed', reviewer: 'running' })]) {
        const list = withGate(v);
        expect(filterCounts(list)).toEqual({ all: 6, needs: 2, running: 4, review: 0 });
        expect(filtersOf(list, 'a-webhook')).toEqual(['running']);
      }
    });

    it('verified counts under Review as before; fixing follows the agent status', () => {
      const verified = withGate(gate('verified', { checks: 'passed', fingerprint: 'fp', finishedAt: 2 }));
      expect(filterCounts(verified)).toEqual({ all: 6, needs: 2, running: 3, review: 1 });
      expect(filtersOf(verified, 'a-webhook')).toEqual(['review']);
      // The agent works on the fix turn: Running because its status is running, once.
      const fixing = agents.map((a) => (a.id === 'a-webhook' ? { ...a, status: 'running' as const, verification: gate('fixing', { round: 1, checks: 'failed', fixing: 'checks' }) } : a));
      expect(filterCounts(fixing)).toEqual({ all: 6, needs: 2, running: 4, review: 0 });
    });

    it('a failed gate counts under Needs you only', () => {
      const list = withGate(gate('failed', { round: 3, checks: 'failed', reason: 'The checks still fail after 3 rounds of fixes.', finishedAt: 2 }));
      expect(filterCounts(list)).toEqual({ all: 6, needs: 3, running: 3, review: 0 });
      expect(filtersOf(list, 'a-webhook')).toEqual(['needs']);
    });

    it('no counting twice: each agent sits under at most one of Needs you, Running and Review', () => {
      for (const state of ['checking', 'reviewing', 'fixing', 'verified', 'failed'] as const) {
        for (const status of ['running', 'ready-for-review', 'done', 'needs-permission', 'error', 'paused'] as const) {
          const a = { ...byId['a-webhook']!, status, verification: gate(state) };
          expect(filtersOf([a], a.id).length, `${state} / ${status}`).toBeLessThanOrEqual(1);
        }
      }
    });

    it('the tile says Verifying while the gate checks or reviews', () => {
      const a = byId['a-webhook']!;
      expect(tileStatusLabel({ ...a, verification: gate('checking') }, 'Ready for review')).toBe('Verifying');
      expect(tileStatusLabel({ ...a, verification: gate('reviewing') }, 'Ready for review')).toBe('Verifying');
      expect(tileStatusLabel({ ...a, verification: gate('verified') }, 'Ready for review')).toBe('Ready for review');
      expect(tileStatusLabel({ ...a, verification: gate('failed') }, 'Ready for review')).toBe('Ready for review');
      expect(tileStatusLabel(a, 'Ready for review')).toBe('Ready for review');
    });
  });
});

describe('parseActivity', () => {
  it('splits diff counts, results, subagent lines and in-progress markers', () => {
    const a = byId['a-shell']!;
    const lines = parseActivity(a.activity, a.subagents, true);
    expect(lines[0]).toEqual({ kind: 'step', text: 'Edit src/shell/Layout.tsx', active: false, additions: 38, deletions: 12 });
    expect(lines[2]).toEqual({ kind: 'result', text: '0 errors' });
    expect(lines[3]).toMatchObject({ kind: 'step', active: true });
    expect(lines[4]).toEqual({ kind: 'sub', subagent: 'Grid tests', text: 'Write SessionGrid.test.tsx', active: true });
  });
});

describe('permissionView', () => {
  it('shows a PowerShell command whole, not its cut summary', () => {
    const command = `Get-ChildItem; ${'x'.repeat(300)}`;
    const view = permissionView({ requestId: 'r', agentId: 'a', toolName: 'PowerShell', input: { command }, summary: 'Run Get-ChildItem…', createdAt: 1 }, []);
    expect(view).toMatchObject({ verb: 'wants to run:', target: command });
  });

  it("shows all of a planning agent's command on a server, with who and where, not its cut summary", () => {
    const command = `uptime #\nsudo rm -rf /srv/data; ${'x'.repeat(300)}`;
    const input = { entry: 'k', host: 'web.example.com', user: 'deploy', command, reason: 'To plan the update' };
    const view = permissionView({ requestId: 'r', agentId: 'a', toolName: 'mcp__oide__vault_ssh', input, summary: 'Run on deploy@web.example.com: uptime…', createdAt: 1 }, []);
    expect(view).toEqual({ subagent: undefined, verb: 'wants to run on a server:', target: `deploy@web.example.com:22\n${command}`, note: 'To plan the update' });
  });

  it('names the subagent and shows the command', () => {
    const a = byId['a-bridge']!;
    expect(permissionView(a.pendingPermission!, a.subagents)).toEqual({
      subagent: 'Dependency setup',
      verb: 'wants to run:',
      target: 'npm install node-pty',
      note: 'Needed to host each CLI session in a real terminal.',
    });
  });
  it('handles edits by the lead', () => {
    const v = permissionView({ requestId: 'r', agentId: 'a', toolName: 'Edit', input: { file_path: 'src/a.ts' }, summary: 'Edit src/a.ts', createdAt: 0 }, []);
    expect(v).toEqual({ subagent: undefined, verb: 'wants to edit:', target: 'src/a.ts', note: undefined });
  });
  it('shows an Antigravity command or file, not the tool name (agy 1.5.20 inputs)', () => {
    const run = permissionView({ requestId: 'r', agentId: 'a', toolName: 'run_command', input: { CommandLine: 'git push origin main', toolSummary: 'Push' }, summary: 'Run git push origin main', createdAt: 0 }, []);
    expect(run).toMatchObject({ verb: 'wants to run:', target: 'git push origin main' });
    const edit = permissionView({ requestId: 'r', agentId: 'a', toolName: 'edit_file', input: { Path: '/wt/a.ts', Target: 'a', Replacement: 'b' }, summary: 'Edit a.ts', createdAt: 0 }, []);
    expect(edit).toMatchObject({ verb: 'wants to edit:', target: '/wt/a.ts' });
  });
  it('an agent start is not allowed from the tile: it sends the user to the whole goal (ADR 0027)', () => {
    const req = { requestId: 'r', agentId: 'a', toolName: 'mcp__oide__agents_start', input: { title: 'Fix login', goal: 'rm -rf it all', mode: 'auto' }, summary: 'Start an agent: Fix login', createdAt: 0 };
    expect(permissionView(req, [])).toEqual({ subagent: undefined, verb: 'wants to start a new agent:', target: 'Start an agent: Fix login', note: 'Open the agent to read the whole goal, then allow or deny it there.' });
    expect(allowedFromTile(req)).toBe(false);
    expect(allowedFromTile({ toolName: 'Bash' })).toBe(true);
  });
  it('a question is answered in the agent, not allowed from the tile', () => {
    const q = (question: string) => ({ question, options: [{ label: 'A' }], multiSelect: false });
    const req = { requestId: 'r', agentId: 'a', toolName: 'AskUserQuestion', input: { questions: [q('Which one?')] }, summary: 'Asks: Which one?', createdAt: 0 };
    expect(permissionView(req, [])).toEqual({ subagent: undefined, verb: 'has a question:', target: 'Which one?', note: 'Open the agent to answer.' });
    expect(permissionView({ ...req, input: { questions: [q('First?'), q('Second?')] } }, []).verb).toBe('has 2 questions:');
    expect(allowedFromTile(req)).toBe(false);
  });
  it('a plan (ExitPlanMode) is approved where the whole plan is shown; the tile names its first line', () => {
    const req = { requestId: 'r', agentId: 'a', toolName: 'ExitPlanMode', input: { plan: '\n## Add dark mode\n\n1. Tokens' }, summary: 'Approve its plan and start implementing', createdAt: 0 };
    expect(permissionView(req, [])).toEqual({
      subagent: undefined,
      verb: 'has a plan ready:',
      target: 'Add dark mode',
      note: 'Open the agent to read the whole plan, then start implementing or keep planning.',
    });
    expect(allowedFromTile(req)).toBe(false);
  });
});

describe('tile helpers', () => {
  it('picks the body for each status', () => {
    expect(agents.map((a) => tileBodyKind(a))).toEqual(['activity', 'permission', 'activity', 'review', 'question', 'activity']);
    const base = AgentSummary.parse({ id: 'x', projectId: 'p', title: 't', status: 'rate-limited', mode: 'auto', model: 'opus', createdAt: 0, updatedAt: 0 });
    expect(tileBodyKind(base)).toBe('rate-limited');
    expect(tileBodyKind({ ...base, status: 'error' })).toBe('error');
    expect(tileBodyKind({ ...base, status: 'queued' })).toBe('queued');
    // oIDE stopped it because its card was closed: the reason, only while it is stopped.
    const closed = { reason: 'card-closed' as const, cardTitle: 'Fix login', column: "Won't do", at: 1 };
    expect(tileBodyKind({ ...base, status: 'stopped', stoppedFor: closed })).toBe('stopped-for-card');
    expect(tileBodyKind({ ...base, status: 'running', stoppedFor: closed })).toBe('activity');
    expect(stoppedForText(closed)).toBe("Card moved to Won't do");
    // Over its budget per card: paused after its turn, Continue on the tile.
    const budget = { tokens: 2_100_000, workingMs: 3 * 3_600_000, maxTokens: 2_000_000, maxMs: 3 * 3_600_000, budgets: 1, over: { kind: 'tokens' as const, at: 1 } };
    expect(tileBodyKind({ ...base, status: 'paused', budget })).toBe('over-budget');
    expect(tileBodyKind({ ...base, status: 'stopped', budget })).toBe('over-budget');
    expect(tileBodyKind({ ...base, status: 'running', budget })).toBe('activity');
    expect(stoppedForText({ reason: 'card-deleted', cardTitle: 'Fix login', at: 1 })).toBe('Card deleted');
    // An artifact agent's finished turn: open the artifact or commit it, no diff or PR.
    expect(tileBodyKind({ ...base, status: 'ready-for-review', artifactId: 'art-1' })).toBe('artifact-review');
    expect(tileBodyKind({ ...base, status: 'has-question', artifactId: 'art-1' })).toBe('question');
    // A turn that asked nothing: the same last message and reply box.
    expect(tileBodyKind({ ...base, status: 'turn-ended' })).toBe('question');
    expect(tileBodyKind({ ...base, status: 'waiting-on-job' })).toBe('job');
    expect(tileBodyKind({ ...base, status: 'needs-permission' })).toBe('activity'); // no request yet
    // A prompt cut off by quitting oIDE shows its note while the agent waits for the user.
    const cut = { ...base, interruptedPermission: { toolName: 'Bash', summary: 'Run npm i', at: 1 } };
    expect(tileBodyKind({ ...cut, status: 'has-question' })).toBe('interrupted');
    expect(tileBodyKind({ ...cut, status: 'turn-ended' })).toBe('interrupted');
    expect(tileBodyKind({ ...cut, status: 'stopped' })).toBe('interrupted');
    expect(tileBodyKind({ ...cut, status: 'running' })).toBe('activity');
  });
  it('the time after Running counts from when this run began, not from when the agent was created', () => {
    const now = 2 * 24 * 3_600_000;
    const resumed = { ...byId['a-shell']!, createdAt: now - 24 * 3_600_000, runningSince: now - 60_000 };
    expect(statusDetail(resumed, now)).toBe('1m');
    // A summary stored before the field: no time instead of a wrong one.
    expect(statusDetail({ ...resumed, runningSince: undefined }, now)).toBeUndefined();
    expect(statusDetail({ ...resumed, status: 'starting', runningSince: undefined }, now)).toBeUndefined();
  });
  it('mode badge: Bypass always warns, others only when not the default', () => {
    expect(modeBadge('bypassPermissions', 'auto')).toMatchObject({ label: 'Bypass', warn: true });
    expect(modeBadge('auto', 'auto')).toBeNull();
    expect(modeBadge('plan', 'auto')).toMatchObject({ label: 'Plan mode', warn: false });
    // Same words as Spawn and Settings, not a private abbreviation.
    expect(modeBadge('acceptEdits', 'auto')).toMatchObject({ label: 'Edit automatically', warn: false });
    expect(modeBadge('acceptEdits', 'auto')!.title).toMatch(/without asking/);
  });
  it('branch label', () => {
    expect(branchLabel({ branch: 'oide/shell-layout' })).toBe('shell-layout');
    expect(branchLabel({})).toBe('project folder');
    // An artifact agent works from a scratch folder on an artifact, never in the project folder.
    expect(branchLabel({ artifactId: 'art-1', workIn: 'artifact-folder' })).toBe('artifact');
    // A video export session (ADR 0052) also works from a scratch folder, but its tile says what it makes.
    expect(branchLabel({ artifactId: 'art-1', workIn: 'artifact-folder', purpose: 'video-export' })).toBe('video');
  });
  it('a video export session (ADR 0052): the video body between turns once it has a take or a failure, never review actions', () => {
    const base = AgentSummary.parse({ id: 'v', projectId: 'p', title: 'Video of Site', status: 'ready-for-review', mode: 'auto', model: 'opus', createdAt: 0, updatedAt: 0, workIn: 'artifact-folder', artifactId: 'art-1', purpose: 'video-export' });
    const state = { artifactId: 'art-1', artifactTitle: 'Site', options: { goal: 'Show it', durationSec: 30 as const, voice: null, aspect: '16:9' as const }, takes: [] };
    const take = { n: 1, path: '/videos/take-1', at: 10 };
    expect(isVideoExport(base)).toBe(true);
    expect(isVideoExport({ purpose: undefined })).toBe(false);
    // Idle with at least one take, or with a failure: the takes and the reply box.
    for (const status of ['ready-for-review', 'has-question', 'turn-ended', 'stopped', 'paused', 'done'] as const) {
      expect(tileBodyKind({ ...base, status, videoExport: { ...state, takes: [take] } })).toBe('video');
      expect(tileBodyKind({ ...base, status, videoExport: { ...state, lastFailure: { reason: 'No Chrome', at: 5 } } })).toBe('video');
    }
    // No take yet: its turn's report and the reply box, never "artifact-review" (Open artifact, Commit).
    expect(tileBodyKind({ ...base, videoExport: state })).toBe('question');
    expect(tileBodyKind(base)).toBe('question');
    expect(tileBodyKind({ ...base, status: 'has-question' })).toBe('question');
    // At work, or asking: as any agent.
    expect(tileBodyKind({ ...base, status: 'running', videoExport: { ...state, takes: [take] } })).toBe('activity');
    expect(tileBodyKind({ ...base, status: 'queued', videoExport: { ...state, takes: [take] } })).toBe('queued');
    expect(tileBodyKind({ ...base, status: 'error', videoExport: { ...state, takes: [take] } })).toBe('error');
    const req = byId['a-bridge']!.pendingPermission!;
    expect(tileBodyKind({ ...base, status: 'needs-permission', pendingPermission: req, videoExport: { ...state, takes: [take] } })).toBe('permission');
    // Interrupted by a quit: Resume first, as for any agent.
    expect(tileBodyKind({ ...base, status: 'stopped', interrupted: { reason: 'restart', at: 1 }, videoExport: { ...state, takes: [take] } })).toBe('interrupted-run');
    expect(VIDEO_REPLY_PLACEHOLDER).toBe('Ask for changes to the video…');
  });
});

describe('matchesQuery', () => {
  const shell = byId['a-shell']!;
  it('matches an empty or blank query to everything', () => {
    expect(matchesQuery(shell, 'oide', '')).toBe(true);
    expect(matchesQuery(shell, 'oide', '   ')).toBe(true);
  });

  it('looks in the title, the branch, the project name and the latest activity line', () => {
    expect(matchesQuery(shell, 'oide', 'window shell')).toBe(true);
    expect(matchesQuery(shell, 'my-project', 'shell-layout')).toBe(true);
    expect(matchesQuery(shell, 'my-project', 'MY-PROJECT')).toBe(true);
    // The latest line is "Grid tests . Write SessionGrid.test.tsx" (with its marker); earlier lines do not count.
    expect(matchesQuery(shell, 'x', 'sessiongrid.test')).toBe(true);
    expect(matchesQuery(shell, 'x', 'typecheck')).toBe(false);
  });

  it('needs every word, in any order and in any field', () => {
    expect(matchesQuery(shell, 'oide', 'layout oide')).toBe(true);
    expect(matchesQuery(shell, 'oide', 'layout billing')).toBe(false);
  });

  it('handles an agent without a branch', () => {
    expect(matchesQuery({ title: 'Fix x', branch: undefined, activity: [] }, 'p', 'fix p')).toBe(true);
    expect(matchesQuery({ title: 'Fix x', branch: undefined, activity: [] }, 'p', 'undefined')).toBe(false);
  });
});

describe('worksInProjectFolder', () => {
  it('follows workIn, and falls back to "a folder but no branch" for older summaries', () => {
    expect(worksInProjectFolder({ workIn: 'project-folder', worktreePath: '/p' })).toBe(true);
    expect(worksInProjectFolder({ workIn: 'worktree-from-main', worktreePath: '/w', branch: 'oide/x' })).toBe(false);
    expect(worksInProjectFolder({ worktreePath: '/p' })).toBe(true);
    expect(worksInProjectFolder({ worktreePath: '/w', branch: 'oide/x' })).toBe(false);
    expect(worksInProjectFolder({ worktreePath: '/a', artifactId: 'art' })).toBe(false);
    expect(worksInProjectFolder({})).toBe(false);
  });
});
