import { describe, expect, it } from 'vitest';
import { AgentSummary, type AgentVerification } from './agent.js';
import { LINE_EDGES, LINE_NODES, LINE_SETTING_DEFS, LineNode, lineGraph, lineNodeOf, lineSettingsChangeText, lineStageOfPatch, lineStageOfSetting, reviewingCli, settingsPatchLeaves } from './autopilot-line.js';
import { Settings } from './settings.js';

const base = { claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} };
const settings = (agents: Record<string, unknown> = {}, rest: Record<string, unknown> = {}): Settings => Settings.parse({ ...base, ...rest, agents: { notifications: {}, ...agents } });

const ids = (g: ReturnType<typeof lineGraph>) => g.edges.map((e) => e.id);
const nodeOf = (g: ReturnType<typeof lineGraph>, id: LineNode) => g.nodes.find((n) => n.id === id)!;

describe('LINE_NODES and LINE_EDGES', () => {
  it('has every stage once, and every edge between known stages with a unique id', () => {
    expect(LineNode.options).toEqual([...LINE_NODES]);
    expect(new Set(LINE_EDGES.map((e) => e.id)).size).toBe(LINE_EDGES.length);
    for (const e of LINE_EDGES) {
      expect(LINE_NODES).toContain(e.from);
      expect(LINE_NODES).toContain(e.to);
      expect(e.id).toBe(`${e.from}-${e.to}`);
    }
  });

  it('draws the happy path as flow edges from the approval to shipped', () => {
    const flow = LINE_EDGES.filter((e) => e.kind === 'flow').map((e) => e.id);
    expect(flow).toEqual(expect.arrayContaining(['approved-dispatch', 'dispatch-setup', 'setup-build', 'build-checks', 'checks-review', 'review-verified', 'verified-landing', 'landing-shipped', 'checks-verified']));
  });
});

describe('lineGraph', () => {
  it('default settings draw review off, with checks → verified', () => {
    const g = lineGraph(settings());
    expect(nodeOf(g, 'review').off).toBe(true);
    expect(nodeOf(g, 'checks').off).toBeUndefined();
    expect(ids(g)).toContain('checks-verified');
    expect(ids(g)).not.toContain('checks-review');
    expect(ids(g)).not.toContain('review-verified');
    expect(ids(g)).not.toContain('review-build');
    expect(ids(g)).not.toContain('review-needs_you');
    expect(g.nodes.map((n) => n.id)).toEqual([...LINE_NODES]);
  });

  it('the reviewer on draws checks → review → verified, run by the reviewing CLI', () => {
    const g = lineGraph(settings({ verification: { reviewer: true } }));
    expect(nodeOf(g, 'review').off).toBeUndefined();
    expect(ids(g)).toEqual(expect.arrayContaining(['checks-review', 'review-verified', 'review-build', 'review-needs_you']));
    expect(ids(g)).not.toContain('checks-verified');
    expect(nodeOf(g, 'review').runBy).toBe('Reviewer agent · Antigravity');
    expect(nodeOf(g, 'build').runBy).toBe('Builder agent · Claude Code');
  });

  it('checks off turns checks off: work passes it by, nothing is sent back or handed over from it', () => {
    const g = lineGraph(settings({ verification: { checks: false } }));
    expect(nodeOf(g, 'checks').off).toBe(true);
    expect(ids(g)).toEqual(expect.arrayContaining(['build-checks', 'checks-verified']));
    expect(ids(g)).not.toContain('checks-build');
    expect(ids(g)).not.toContain('checks-needs_you');
  });

  it('maxRounds: 2 labels both send-back edges "at most 2 rounds"', () => {
    const g = lineGraph(settings({ verification: { reviewer: true, maxRounds: 2 } }));
    const back = g.edges.filter((e) => e.kind === 'send_back');
    expect(back.map((e) => e.id).sort()).toEqual(['checks-build', 'review-build']);
    for (const e of back) expect(e.label).toBe('at most 2 rounds');
    expect(lineGraph(settings({ verification: { maxRounds: 1 } })).edges.find((e) => e.id === 'checks-build')?.label).toBe('at most 1 round');
  });

  it('a project in Merge into main gets the landing chip "Merge into main"; no project reads "Per project"', () => {
    const s = settings({ landing: { mode: { p1: 'merge_main', p2: 'pull_request' } } });
    expect(nodeOf(lineGraph(s, { projectId: 'p1' }), 'landing').chips).toEqual(['Merge into main']);
    expect(nodeOf(lineGraph(s, { projectId: 'p2' }), 'landing').chips).toEqual(['Pull request']);
    const manual = lineGraph(s, { projectId: 'p3' });
    expect(nodeOf(manual, 'landing')).toMatchObject({ chips: ['Manual'], runBy: 'You' });
    expect(nodeOf(lineGraph(s), 'landing').chips).toEqual(['Per project']);
    expect(nodeOf(lineGraph(s, { projectId: 'p1' }), 'landing').runBy).toBe('oIDE');
  });

  it('a technique on by default is a build chip, with the CLI and the budget per card', () => {
    const technique = (id: string, name: string, enabledByDefault: boolean) => ({ id, name, text: 'x', placement: 'first-message', enabledByDefault });
    const g = lineGraph(settings({ autopilot: { maxTokens: 2_000_000, maxHours: 3 } }, { techniques: [technique('gates', 'Quality gates must pass', true), technique('tdd', 'Test first', false)], spawn: { defaultProvider: 'codex' } }));
    const build = nodeOf(g, 'build');
    expect(build.chips).toEqual(['Codex', 'Quality gates must pass', 'Budget 2M tokens · 3 h']);
    expect(build.runBy).toBe('Builder agent · Codex');
  });

  it('dispatch chips come from the Autopilot limits', () => {
    const g = lineGraph(settings({ autopilot: { usageCeiling: 0.7, startsPerDay: 1, reviewWip: 4, gateReserve: 0 } }));
    expect(nodeOf(g, 'dispatch')).toMatchObject({ runBy: 'Autopilot', chips: ['Usage ceiling 70%', '1 start per day', 'Review limit 4', 'Gate reserve off'] });
    expect(nodeOf(lineGraph(settings()), 'dispatch').chips).toEqual(['Usage ceiling 80%', '20 starts per day', 'Review limit 5', 'Gate reserve 1']);
  });

  it('counts checks and paths that need a person when given', () => {
    const g = lineGraph(settings(), { checksCount: 3, humanPathsCount: 1 });
    expect(nodeOf(g, 'checks').chips).toEqual(['3 checks']);
    expect(nodeOf(g, 'needs_you').chips).toEqual(['1 path needs a person']);
  });
});

describe('reviewingCli', () => {
  it('names the CLI the readiness panel names', () => {
    expect(reviewingCli('other', 'claude')).toBe('antigravity');
    expect(reviewingCli('same', 'codex')).toBe('codex');
    expect(reviewingCli('other', 'claude', ['codex'])).toBe('codex');
  });
});

describe('lineNodeOf', () => {
  const agent = { id: 'a1', projectId: 'p1', title: 'T', status: 'running', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: 'oide/x', worktreePath: '/w/x', createdAt: 1, updatedAt: 2 };
  const of = (over: Record<string, unknown>) => lineNodeOf(AgentSummary.parse({ ...agent, ...over }));
  const gate = (state: AgentVerification['state'], over: Record<string, unknown> = {}) => ({ verification: { state, round: 0, maxRounds: 3, startedAt: 1, ...over } });
  const overBudget = { budget: { tokens: 3_000_000, workingMs: 1, maxTokens: 2_000_000, maxMs: 10_800_000, budgets: 1, over: { kind: 'tokens', at: 5 } } };

  it('queued for a slot → dispatch', () => expect(of({ status: 'queued', worktreePath: undefined, branch: undefined })).toBe('dispatch'));
  it('starting or in setup → setup', () => expect(of({ status: 'starting' })).toBe('setup'));
  it('running → build', () => expect(of({ status: 'running' })).toBe('build'));
  it('asking → build', () => {
    expect(of({ status: 'needs-permission' })).toBe('build');
    expect(of({ status: 'has-question' })).toBe('build');
  });
  it('fixing a send-back → build', () => {
    expect(of({ status: 'ready-for-review', ...gate('fixing', { fixing: 'checks', round: 1 }) })).toBe('build');
    expect(of({ status: 'running', ...gate('fixing', { fixing: 'review', round: 1 }) })).toBe('build');
  });
  it('gate checking → checks', () => expect(of({ status: 'ready-for-review', ...gate('checking') })).toBe('checks'));
  it('reviewing → review', () => expect(of({ status: 'ready-for-review', ...gate('reviewing') })).toBe('review'));
  it('gate failed → needs_you', () => expect(of({ status: 'ready-for-review', ...gate('failed', { round: 3 }) })).toBe('needs_you'));
  it('needs a person → needs_you', () => expect(of({ status: 'ready-for-review', ...gate('needs-person') })).toBe('needs_you'));
  it('ended its turn without a submit or a question → needs_you', () => expect(of({ status: 'turn-ended' })).toBe('needs_you'));
  it('waits on a command it left running → build', () => expect(of({ status: 'waiting-on-job' })).toBe('build'));
  it('over budget → needs_you', () => {
    expect(of({ status: 'paused', ...overBudget })).toBe('needs_you');
    expect(of({ status: 'stopped', ...overBudget, ...gate('checking') })).toBe('needs_you');
  });
  it('Verified and waiting to land, or in the landing queue → landing', () => {
    expect(of({ status: 'ready-for-review', ...gate('verified') })).toBe('landing');
    expect(of({ status: 'stopped', ...gate('verified') })).toBe('landing');
  });

  it('is undefined for a reviewer', () => expect(of({ reviewOf: 'b1' })).toBeUndefined());
  it('is undefined for an artifact agent', () => {
    expect(of({ artifactId: 'art1', workIn: 'artifact-folder', branch: undefined, worktreePath: undefined })).toBeUndefined();
    expect(of({ artifactId: 'art1' })).toBeUndefined();
  });
  it('is undefined for an agent in the project folder', () => {
    expect(of({ workIn: 'project-folder', branch: undefined, worktreePath: undefined })).toBeUndefined();
    expect(of({ workIn: undefined, branch: undefined, worktreePath: undefined })).toBeUndefined();
  });
  it('is undefined for an archived agent', () => expect(of({ status: 'stopped', archived: { at: 5, reason: 'merged', mergeCommit: 'abc' } })).toBeUndefined());
});

describe('lineStageOfSetting', () => {
  // Every setting the Autopilot inspector shows (LineSettings and ProjectSettings), with the stage that holds its row.
  const shown: Array<[string, { node?: LineNode; edge?: string; setting: string; projectId?: string }]> = [
    ['agents.autopilot.usageCeiling', { node: 'dispatch', setting: 'agents.autopilot.usageCeiling' }],
    ['agents.autopilot.startsPerDay', { node: 'dispatch', setting: 'agents.autopilot.startsPerDay' }],
    ['agents.autopilot.reviewWip', { node: 'dispatch', setting: 'agents.autopilot.reviewWip' }],
    ['agents.autopilot.gateReserve', { node: 'dispatch', setting: 'agents.autopilot.gateReserve' }],
    ['agents.autopilot.holdWhileMainFails', { node: 'dispatch', setting: 'agents.autopilot.holdWhileMainFails' }],
    ['agents.autopilot.triage', { node: 'dispatch', setting: 'agents.autopilot.triage' }],
    ['agents.autopilot.pool', { node: 'dispatch', setting: 'agents.autopilot.pool' }],
    ['agents.autopilot.pick', { node: 'dispatch', setting: 'agents.autopilot.pool' }],
    ['spawn.defaultProvider', { node: 'build', setting: 'spawn.defaultProvider' }],
    ['agents.autopilot.maxTokens', { node: 'build', setting: 'agents.autopilot.maxTokens' }],
    ['agents.autopilot.maxHours', { node: 'build', setting: 'agents.autopilot.maxHours' }],
    ['agents.autopilot.budgetHandStarted', { node: 'build', setting: 'agents.autopilot.budgetHandStarted' }],
    ['agents.verification.checks', { node: 'checks', setting: 'agents.verification.checks' }],
    ['agents.verification.rerunFailedChecks', { node: 'checks', setting: 'agents.verification.rerunFailedChecks' }],
    ['agents.verification.rerunOnlyFailed', { node: 'checks', setting: 'agents.verification.rerunOnlyFailed' }],
    ['agents.verification.reviewer', { node: 'review', setting: 'agents.verification.reviewer' }],
    ['agents.verification.reviewWhileChecking', { node: 'review', setting: 'agents.verification.reviewWhileChecking' }],
    ['agents.verification.reviewerCli', { node: 'review', setting: 'agents.verification.reviewerCli' }],
    ['agents.verification.reviewerOrder', { node: 'review', setting: 'agents.verification.reviewerOrder' }],
    ['agents.verification.maxRounds', { edge: 'checks-build', setting: 'agents.verification.maxRounds' }],
    ['agents.landing.keepCurrent', { node: 'landing', setting: 'agents.landing.keepCurrent' }],
    ['agents.autoFixPrs.ci', { node: 'landing', setting: 'agents.autoFixPrs' }],
    ['permissions.humanPaths', { node: 'needs_you', setting: 'permissions.humanPaths' }],
    // A project's own: the project comes with it.
    ['agents.worktrees.pool.p1', { node: 'setup', setting: 'agents.worktrees.pool.p1', projectId: 'p1' }],
    ['agents.autopilot.models.p1.model.effort', { node: 'build', setting: 'agents.autopilot.models.p1', projectId: 'p1' }],
    ['agents.autopilot.extensions.p1', { node: 'build', setting: 'agents.autopilot.extensions.p1', projectId: 'p1' }],
    ['agents.verification.gateBatch.p1', { node: 'checks', setting: 'agents.verification.gateBatch.p1', projectId: 'p1' }],
    ['agents.landing.mode.p1', { node: 'landing', setting: 'agents.landing.mode.p1', projectId: 'p1' }],
    ['agents.landing.localMerge.p1.push', { node: 'landing', setting: 'agents.landing.localMerge.p1', projectId: 'p1' }],
    ['agents.landing.batch.p1', { node: 'landing', setting: 'agents.landing.batch.p1', projectId: 'p1' }],
    ['agents.landing.autoMerge.p1.on', { node: 'landing', setting: 'agents.landing.autoMerge.p1', projectId: 'p1' }],
    ['agents.landing.keepBoth.p1', { node: 'landing', setting: 'agents.landing.keepBoth.p1', projectId: 'p1' }],
    ['agents.autopilot.fixMain.p1', { node: 'landing', setting: 'agents.autopilot.fixMain.p1', projectId: 'p1' }],
  ];

  it.each(shown)('%s is on its stage', (path, want) => {
    expect(lineStageOfSetting(path)).toMatchObject(want);
  });

  it('covers every setting in LINE_SETTING_DEFS', () => {
    const covered = new Set(shown.map(([p]) => lineStageOfSetting(p)!.def.path));
    for (const d of LINE_SETTING_DEFS) expect(covered, d.path).toContain(d.path);
    for (const d of LINE_SETTING_DEFS) if (d.node) expect(LINE_NODES).toContain(d.node);
  });

  it('is undefined for a setting the inspector does not show, a part of a path, or a project setting without its project', () => {
    expect(lineStageOfSetting('ui.accent')).toBeUndefined();
    expect(lineStageOfSetting('agents.verification')).toBeUndefined();
    expect(lineStageOfSetting('agents.verification.maxRoundsX')).toBeUndefined();
    expect(lineStageOfSetting('agents.landing.mode')).toBeUndefined();
    expect(lineStageOfSetting('agents..reviewer')).toBeUndefined();
  });
});

describe('lineStageOfPatch and lineSettingsChangeText', () => {
  it('finds the one stage a patch changes, and only that', () => {
    expect(lineStageOfPatch({ agents: { verification: { maxRounds: 2 } } })).toMatchObject({ edge: 'checks-build', setting: 'agents.verification.maxRounds' });
    expect(lineStageOfPatch({ agents: { landing: { mode: { p1: 'merge_main' }, localMerge: { p1: { push: true } } } } })).toMatchObject({ node: 'landing', projectId: 'p1', setting: 'agents.landing.mode.p1' });
    // Two stages, a setting the inspector does not show, or nothing: no one stage.
    expect(lineStageOfPatch({ agents: { verification: { reviewer: true, checks: true } } })).toBeUndefined();
    expect(lineStageOfPatch({ agents: { verification: { reviewer: true } }, ui: { accent: '#7FC8A9' } })).toBeUndefined();
    expect(lineStageOfPatch({ ui: { accent: '#7FC8A9' } })).toBeUndefined();
    expect(lineStageOfPatch({})).toBeUndefined();
  });

  it('says what changed in a few words', () => {
    expect(lineSettingsChangeText({ agents: { verification: { reviewer: true } } })).toMatchObject({ title: 'Review', what: 'reviewer on' });
    expect(lineSettingsChangeText({ agents: { verification: { maxRounds: 2 } } })).toMatchObject({ title: 'Send back', what: 'send back at most 2' });
    expect(lineSettingsChangeText({ agents: { autopilot: { usageCeiling: 0.8, startsPerDay: 5 } } })).toMatchObject({ title: 'Dispatch', what: 'usage ceiling 80%, starts per day 5' });
    expect(lineSettingsChangeText({ ui: { accent: '#7FC8A9' } })).toBeUndefined();
  });

  it('settingsPatchLeaves lists each leaf path with its value; arrays are leaves', () => {
    expect(settingsPatchLeaves({ agents: { verification: { reviewerOrder: ['codex', 'claude'], maxRounds: 2 } } })).toEqual([
      { path: 'agents.verification.reviewerOrder', value: ['codex', 'claude'] },
      { path: 'agents.verification.maxRounds', value: 2 },
    ]);
  });
});
