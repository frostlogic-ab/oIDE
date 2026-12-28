import { describe, expect, it } from 'vitest';
import { AgentStatus, AgentSummary, AgentVerification, ArchiveReason, lineNodeOf, type LineNode } from '@oide/protocol';
import { agentStatusMeta } from '@oide/ui';
import { LINE_MARKS, LINE_STEPS, MARK_PHRASE, lineGroups, lineMarkOf, lineOrder, lineParts, lineStepOf, placeOf, sortStep, type LineMark, type LineStep } from './line';
import { formatResetTime } from './format';
import { statusTime } from './lineStatus';
import { summaryBlock } from './mergeAgent';
import { tileStatusLabel } from '../screens/Wall/logic';
import { isGateFailed, isNeedsYou, isReview, isRunning } from '../stores/agents';

type GateState = AgentVerification['state'];
const GATE_STATES = AgentVerification.shape.state.options;

const agent = (patch: Partial<AgentSummary> = {}): AgentSummary =>
  AgentSummary.parse({
    id: 'a1',
    projectId: 'p1',
    title: 'Agent',
    status: 'running',
    mode: 'default',
    model: 'claude-opus-5-6',
    workIn: 'worktree-from-main',
    branch: 'oide/agent',
    worktreePath: '/wt/agent',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  });

const gate = (state: GateState, patch: Partial<AgentVerification> = {}): AgentVerification =>
  AgentVerification.parse({ state, round: 0, maxRounds: 3, startedAt: 1, ...patch });

const guarded: NonNullable<AgentSummary['needsPerson']> = { count: 1, sample: [], submittedAt: 1 };

/** Every status without a gate result. A new AgentStatus fails the test below until it has a row. */
const BY_STATUS: Record<AgentStatus, [LineStep, LineMark, string]> = {
  queued: ['queued', 'queued', 'Queued'],
  starting: ['working', 'running', 'Starting'],
  running: ['working', 'running', 'Running'],
  'waiting-on-job': ['working', 'running', 'Waiting on a job'],
  'rate-limited': ['working', 'limit', 'Waits for the plan limit'],
  'needs-permission': ['working', 'permission', 'Needs permission'],
  'has-question': ['working', 'question', 'Has a question'],
  'turn-ended': ['working', 'ended', 'Turn ended'],
  error: ['working', 'stopped', 'Error'],
  stopped: ['working', 'stopped', 'Stopped'],
  paused: ['working', 'stopped', 'Paused'],
  'ready-for-review': ['ready', 'unverified', 'Ready for review, not checked'],
  done: ['ready', 'unverified', 'Ready for review, not checked'],
};

/** Every gate state on submitted work. A new state fails the test below until it has a row. */
const BY_GATE: Record<GateState, [LineStep, LineMark, string]> = {
  checking: ['checking', 'checks', 'Checking'],
  'base-failing': ['checking', 'checks', 'Main fails this check too'],
  'checks-missing': ['checking', 'unchecked', 'Checks did not run: merge main'],
  reviewing: ['checking', 'review', 'In review'],
  fixing: ['working', 'failing', 'Fixing checks'],
  failed: ['working', 'failed', 'Gate failed'],
  verified: ['ready', 'ready', 'Verified'],
  'needs-person': ['ready', 'person', 'Needs a person'],
};

const row = (a: AgentSummary) => {
  const p = lineMarkOf(a);
  return p && [p.step, p.mark, p.text];
};

describe('lineMarkOf', () => {
  it('has a row for every status and every gate state', () => {
    expect(Object.keys(BY_STATUS).sort()).toEqual([...AgentStatus.options].sort());
    expect(Object.keys(BY_GATE).sort()).toEqual([...GATE_STATES].sort());
  });

  it.each(AgentStatus.options)('status %s', (status) => {
    expect(row(agent({ status }))).toEqual(BY_STATUS[status]);
    expect(lineStepOf(agent({ status }))).toBe(BY_STATUS[status][0]);
  });

  it.each(GATE_STATES)('gate %s on submitted work', (state) => {
    for (const status of ['ready-for-review', 'done'] as const) expect(row(agent({ status, verification: gate(state) }))).toEqual(BY_GATE[state]);
  });

  it('never gives work the gate handed over the mark or chip of work oIDE is still on, and says why it waits', () => {
    const settled = GATE_STATES.map((state) => agent({ status: 'ready-for-review', verification: gate(state, { reason: ' Because. ' }) }));
    const waits = settled.filter(isGateFailed).map((a) => lineMarkOf(a)!);
    const goesOn = settled.filter((a) => !isGateFailed(a)).map((a) => lineMarkOf(a)!);
    expect(waits.map((p) => p.mark).sort()).toEqual(['failed', 'unchecked']);
    for (const p of waits) {
      expect(goesOn.map((o) => o.mark)).not.toContain(p.mark);
      expect(p.why).toBe('Because.');
      expect(lineParts(p.step).find((c) => c.mark === p.mark)!.label(1)).toContain('needs you');
    }
    for (const p of goesOn) expect(p.why).toBeUndefined();
    expect(lineMarkOf(agent({ status: 'done', verification: gate('failed') }))!.why).toBeUndefined();
  });

  it('marks an agent at work on a send-back as failing, unless it waits for something else', () => {
    const fixing = gate('fixing', { fixing: 'review' });
    for (const status of ['starting', 'running', 'waiting-on-job'] as const) expect(row(agent({ status, verification: fixing }))).toEqual(['working', 'failing', 'Fixing review findings']);
    for (const status of ['rate-limited', 'needs-permission', 'has-question', 'error', 'paused'] as const) expect(row(agent({ status, verification: fixing }))).toEqual(BY_STATUS[status]);
  });

  it('an open question is a question, not a permission, here and on the tile', () => {
    const asks = (toolName: string) => agent({ status: 'needs-permission', pendingPermission: { requestId: 'r', agentId: 'a1', toolUseId: 't', toolName, input: {}, summary: 'x', createdAt: 60_000 } });
    const question = asks('AskUserQuestion');
    expect(row(question)).toEqual(BY_STATUS['has-question']);
    expect(tileStatusLabel(question, agentStatusMeta('needs-permission').label)).toBe('Has a question');
    expect(statusTime(question, 'question', 240_000)).toBe('3m');
    expect(isNeedsYou(question)).toBe(true);
    expect(row(asks('Bash'))).toEqual(BY_STATUS['needs-permission']);
  });

  it('uses the words of the tile for a turn that ended, and never the question mark', () => {
    const ended = agent({ status: 'turn-ended' });
    const words = tileStatusLabel(ended, agentStatusMeta('turn-ended').label);
    expect(lineMarkOf(ended)).toEqual({ step: 'working', mark: 'ended', text: words });
    expect(lineParts('working').find((p) => p.mark === 'ended')!.label(1)).toBe(words.toLowerCase());
  });

  it('goes by the status, not by an old gate result, while the agent works again', () => {
    expect(row(agent({ status: 'running', verification: gate('verified') }))).toEqual(BY_STATUS.running);
    expect(row(agent({ status: 'stopped', verification: gate('verified') }))).toEqual(BY_STATUS.stopped);
  });

  it('never claims that checks passed when there is no gate result, or when they did not run', () => {
    const claims = /pass|verified|(?<!not )checked/i;
    expect(lineMarkOf(agent({ status: 'ready-for-review' }))!.text).not.toMatch(claims);
    expect(lineMarkOf(agent({ status: 'done' }))!.text).not.toMatch(claims);
    expect(lineMarkOf(agent({ status: 'ready-for-review', needsPerson: guarded }))!.text).toBe('Needs a person');
    expect(lineMarkOf(agent({ status: 'ready-for-review', verification: gate('needs-person', { checks: 'skipped' }) }))!.text).not.toMatch(claims);
    expect(lineMarkOf(agent({ status: 'ready-for-review', verification: gate('checks-missing') }))!.text).not.toMatch(claims);
  });

  it('says why an agent stands still', () => {
    const over: AgentSummary['budget'] = { tokens: 2, workingMs: 1, maxTokens: 1, maxMs: 1, budgets: 1, over: { kind: 'tokens', at: 1 } };
    expect(row(agent({ status: 'paused', budget: over }))).toEqual(['working', 'stopped', 'Over its budget']);
    expect(row(agent({ status: 'stopped', interrupted: { at: 1, reason: 'restart' } }))).toEqual(['working', 'stopped', 'Interrupted']);

    const autoBlocked: AgentSummary['autoBlocked'] = { count: 1, last: { toolUseId: 't', tool: 'Bash', summary: 'x', at: 1 } };
    for (const status of ['turn-ended', 'waiting-on-job'] as const) expect(row(agent({ status, autoBlocked }))).toEqual(['working', 'question', 'Auto mode blocked an action']);
    expect(row(agent({ status: 'ready-for-review', autoBlocked }))).toEqual(['ready', 'person', 'Auto mode blocked an action']);

    const checksRun: AgentSummary['checksRun'] = { state: 'queued', trigger: 'submit', startedAt: 1, checks: [], waiting: 'accept' };
    expect(row(agent({ status: 'ready-for-review', verification: gate('checking'), checksRun }))).toEqual(['checking', 'unchecked', 'Checks list changed: accept it']);
  });
});

describe('finished work', () => {
  const OPEN = { number: 1, url: 'https://example.com/1', state: 'open' as const, baseBranch: 'main' };
  const checks = (state: 'pending' | 'success' | 'failure', failed = 0) => ({ state, total: 3, completed: 2, failed });
  const failing = { pr: { ...OPEN, checks: checks('failure', 1) } };
  const baseConflict: AgentSummary['baseConflict'] = { target: 'origin/main', targetSha: 'c0ffee1', files: [], binary: [], submodules: [], at: 1 };
  const mergeConflict: AgentSummary['mergeConflict'] = { target: 'main', targetSha: 'c0ffee1', files: [], sentAt: 1 };
  const prFix = (kind: 'ci' | 'conflicts') => ({ kind, pr: 1, headSha: 'c0ffee1', sentAt: 60_000, attempt: 1, submitted: true });
  const done = (patch: Partial<AgentSummary>) => agent({ status: 'ready-for-review', verification: gate('verified'), ...patch });

  it.each<[string, Partial<AgentSummary>, LineMark, string]>([
    ['Verified', {}, 'ready', 'Verified'],
    ['an open pull request with nothing in its way', { pr: { ...OPEN, mergeable: 'mergeable', checks: checks('success') } }, 'ready', 'Verified'],
    ['CI still running', { pr: { ...OPEN, checks: checks('pending') } }, 'ready', 'Verified'],
    ['CI fails', failing, 'ci', 'CI fails'],
    ['CI fails on a draft', { pr: { ...failing.pr, state: 'draft' } }, 'ci', 'CI fails'],
    ['one check failed, others still run', { pr: { ...OPEN, checks: checks('pending', 1) } }, 'ci', 'CI fails'],
    ['CI had no runner', { pr: { ...OPEN, checks: { ...checks('failure', 1), notRun: [{ name: 'Unit', reason: 'no-runner' }] } } }, 'ci', 'CI did not run'],
    ['a closed pull request that failed', { pr: { ...failing.pr, state: 'closed', mergeable: 'conflicting' } }, 'ready', 'Verified'],
    ['a base conflict', { baseConflict }, 'conflicts', 'Conflicts with main'],
    ['a merge conflict', { mergeConflict, baseConflict }, 'conflicts', 'Resolving merge conflicts'],
    ['a pull request that conflicts', { pr: { ...OPEN, mergeable: 'conflicting' } }, 'conflicts', 'Conflicts with main'],
    ['conflicts and failing CI', { ...failing, baseConflict }, 'conflicts', 'Conflicts with main, CI fails'],
    ['a CI fix under way', { ...failing, prFix: prFix('ci') }, 'fixing', 'CI fails, fixing CI'],
    ['a conflict fix under way', { pr: OPEN, prFix: prFix('conflicts') }, 'fixing', 'Fixing PR conflicts'],
    ['a CI fix, and conflicts of the branch itself', { prFix: prFix('ci'), baseConflict }, 'conflicts', 'Conflicts with main, fixing CI'],
    ['no gate, CI fails', { ...failing, verification: undefined }, 'ci', 'CI fails'],
    ['needs a person, CI fails', { ...failing, needsPerson: guarded }, 'ci', 'CI fails, needs a person'],
    ['needs a person', { needsPerson: guarded }, 'person', 'Needs a person'],
    ['no gate result', { verification: undefined }, 'unverified', 'Ready for review, not checked'],
    ['no gate, but the person had it reviewed', { verification: undefined, reviewVerdict: {} as AgentSummary['reviewVerdict'] }, 'person', 'Ready for review'],
  ])('%s', (_, patch, mark, text) => {
    const { reviewVerdict, ...rest } = patch;
    expect(row({ ...done(rest), ...(reviewVerdict && { reviewVerdict }) })).toEqual(['ready', mark, text]);
  });

  it('a gate that is not done with the work still decides', () => {
    expect(row(done({ ...failing, baseConflict, verification: gate('checking') }))).toEqual(BY_GATE.checking);
    expect(row(done({ ...failing, baseConflict, verification: gate('failed') }))).toEqual(BY_GATE.failed);
  });

  it('gives a time only where the summary has one for that status', () => {
    const v = gate('verified', { finishedAt: 1 });
    expect(statusTime(done({ verification: v }), 'ready', 120_001)).toBe('2m');
    expect(statusTime(done({ verification: v, ...failing }), 'ci', 120_001)).toBeUndefined();
    expect(statusTime(done({ verification: v, prFix: prFix('ci') }), 'fixing', 120_000)).toBe('1m');
  });
});

it('a plan limit says when it resets, or did, and no time when the CLI gave none', () => {
  const at = 1_800_000_000_000;
  const limited = agent({ status: 'rate-limited', rateLimitResetAt: at });
  expect(statusTime(limited, 'limit', at - 1)).toBe(`resets ${formatResetTime(at)}`);
  expect(statusTime(limited, 'limit', at)).toBe(`reset ${formatResetTime(at)}`);
  expect(statusTime(agent({ status: 'rate-limited' }), 'limit', at)).toBeUndefined();
});

describe('who is on the line', () => {
  it('leaves out reviewers, artifact agents and the orchestrator', () => {
    for (const status of AgentStatus.options) {
      expect(lineStepOf(agent({ status, reviewOf: 'b1' }))).toBeUndefined();
      expect(lineStepOf(agent({ status, artifactId: 'art1', workIn: 'artifact-folder' }))).toBeUndefined();
      expect(lineStepOf(agent({ status, kind: 'orchestrator' }))).toBeUndefined();
    }
  });

  it('gives a project-folder agent and a video export session a step', () => {
    const folder = { workIn: 'project-folder' as const, branch: undefined };
    expect(lineNodeOf(agent(folder))).toBeUndefined();
    for (const status of AgentStatus.options) expect(lineStepOf(agent({ status, ...folder }))).toBe(BY_STATUS[status][0]);
    expect(lineStepOf(agent({ artifactId: 'art1', purpose: 'video-export' }))).toBe('working');
  });

  it('of the archived agents, only merged ones landed', () => {
    for (const reason of ArchiveReason.options) {
      const a = agent({ status: 'done', archived: { at: 1, reason, worktreeRemoved: false } });
      expect(row(a)).toEqual(reason === 'merged' ? ['landed', 'landed', 'Merged'] : undefined);
    }
    expect(lineStepOf(agent({ reviewOf: 'b1', archived: { at: 1, reason: 'merged', worktreeRemoved: false } }))).toBeUndefined();
  });
});

it("agrees with Autopilot's lineNodeOf wherever that names a stage", () => {
  // needs_you covers cases in several steps, so it says nothing here.
  const STEP: Partial<Record<LineNode, LineStep>> = { dispatch: 'queued', setup: 'working', build: 'working', checks: 'checking', review: 'checking', landing: 'ready' };
  const seen = new Set<LineNode>();
  const all = [...AgentStatus.options.map((status) => agent({ status })), ...GATE_STATES.map((s) => agent({ status: 'ready-for-review', verification: gate(s) }))];
  for (const a of all) {
    const node = lineNodeOf(a);
    if (!node || !STEP[node]) continue;
    seen.add(node);
    expect(lineStepOf(a), `${a.status} / ${a.verification?.state}`).toBe(STEP[node]);
  }
  expect([...seen].sort()).toEqual(Object.keys(STEP).sort());
});

describe('MARK_PHRASE', () => {
  it('has a short phrase of its own for every mark', () => {
    for (const mark of LINE_MARKS) expect(MARK_PHRASE[mark], mark).toMatch(/^[A-Z].{3,29}$/);
    expect(Object.keys(MARK_PHRASE).sort()).toEqual([...LINE_MARKS].sort());
    expect(new Set(Object.values(MARK_PHRASE)).size).toBe(LINE_MARKS.length);
  });

  it('is the status text where nothing more exact is known, and gives way where something is', () => {
    const text = (patch: Partial<AgentSummary>) => lineMarkOf(agent(patch))?.text;
    expect(text({ status: 'rate-limited' })).toBe(MARK_PHRASE.limit);
    expect(text({ status: 'done' })).toBe(MARK_PHRASE.unverified);
    expect(text({ status: 'done', verification: gate('needs-person') })).toBe(MARK_PHRASE.person);
    expect(text({ status: 'done', archived: { at: 1, reason: 'merged', worktreeRemoved: false } })).toBe(MARK_PHRASE.landed);
    expect(text({ status: 'paused' })).toBe('Paused');
  });
});

describe('lineParts', () => {
  const chips = (step: LineStep, n: number) => lineParts(step).map((p) => [p.mark, p.label(n)]);

  it("has the design's chips", () => {
    expect(chips('working', 2)).toEqual([
      ['running', 'running'],
      ['failing', 'failing checks'],
      ['failed', 'failed, need you'],
      ['vault', 'wait for the vault'],
      ['permission', 'need permission'],
      ['question', 'questions'],
      ['stopped', 'stopped'],
      ['limit', 'plan limit'],
      ['ended', 'turn ended'],
    ]);
    expect(chips('working', 1).map((c) => c[1])).toEqual(['running', 'failing checks', 'failed, needs you', 'waits for the vault', 'needs permission', 'question', 'stopped', 'plan limit', 'turn ended']);
    expect(chips('checking', 2)).toEqual([
      ['unchecked', 'not checked, need you'],
      ['checks', 'in checks'],
      ['review', 'in review'],
    ]);
    expect(chips('ready', 1)).toEqual([
      ['ci', 'CI fails'],
      ['conflicts', 'has conflicts'],
      ['fixing', 'being fixed'],
      ['person', 'needs your review'],
      ['unverified', 'not checked'],
    ]);
    for (const step of ['queued', 'landed'] as const) expect(lineParts(step)).toEqual([]);
  });

  it('counts every agent of Working and Checking under exactly one chip, and all marks but the blocked ones come from a status or a gate', () => {
    const all = [...AgentStatus.options.map((status) => agent({ status })), ...GATE_STATES.map((s) => agent({ status: 'done', verification: gate(s) }))];
    const places = all.map((a) => lineMarkOf(a)!);
    for (const step of ['working', 'checking'] as const) {
      const marks = lineParts(step).map((p) => p.mark);
      expect(new Set(marks).size).toBe(marks.length);
      for (const p of places) if (p.step === step) expect(marks).toContain(p.mark);
    }
    expect(new Set(places.map((p) => p.mark))).toEqual(new Set(LINE_MARKS.filter((m) => !['landed', 'ci', 'conflicts', 'fixing', 'vault'].includes(m))));
  });
});

describe('an agent that waits for the Vault', () => {
  const wait = (patch: Partial<AgentSummary['vaultWait'] & object> = {}) => ({ vaultWait: { since: 1, locked: true, ...patch } });

  it('has its own mark in Working while its call waits, and after it ended its turn without an answer', () => {
    const key = { step: 'working', mark: 'vault', text: 'Waits for the vault' };
    expect(placeOf(agent({ status: 'needs-permission', ...wait() }))).toEqual(key);
    for (const status of ['turn-ended', 'has-question'] as const) expect(placeOf(agent({ status, ...wait({ locked: false, requestId: 'r', noAnswer: true }) }))).toEqual(key);
  });

  it('has it too while it is queued because the key of its model or a token of its MCP servers is in the Vault', () => {
    for (const needs of [{ modelKey: true }, { mcpTokens: true }, { modelKey: true, mcpTokens: true }] as const) expect(placeOf(agent({ status: 'queued', ...wait(needs) }))).toEqual({ step: 'working', mark: 'vault', text: 'Waits for the vault' });
    // An unlock starts it: no wait is left.
    expect(placeOf(agent({ status: 'queued' }))).toMatchObject({ mark: 'queued' });
  });

  it('keeps the mark of what it does, asks or stopped at', () => {
    const noAnswer = wait({ noAnswer: true, requestId: 'r' });
    expect(placeOf(agent({ status: 'running', ...noAnswer })).mark).toBe('running');
    expect(placeOf(agent({ status: 'ready-for-review', ...noAnswer })).mark).toBe('unverified');
    expect(placeOf(agent({ status: 'needs-permission', pendingPermission: { requestId: 'p', agentId: 'a', toolName: 'Bash', input: {}, summary: 'x', createdAt: 1 }, ...noAnswer })).mark).toBe('permission');
    expect(placeOf(agent({ status: 'turn-ended', ...wait({ noAnswer: true, notWoken: 'budget' }) })).mark).toBe('ended');
  });

  it('is first in Working and in Focus’s Needs you, and none of it changes without a Vault', () => {
    const vault = agent({ id: 'v', createdAt: 9, status: 'turn-ended', ...wait({ noAnswer: true }) });
    const asks = agent({ id: 'q', createdAt: 1, status: 'has-question' });
    const ended = agent({ id: 'e', createdAt: 1, status: 'turn-ended' });
    expect(sortStep('working', [asks, ended, vault]).map((a) => a.id)).toEqual(['v', 'q', 'e']);
    expect(lineGroups([asks, ended, vault]).map((g) => [g.group, g.agents.map((a) => a.id)])).toEqual([['needs', ['v', 'q']], ['working', ['e']]]);
  });

  it.each<[string, boolean, Partial<AgentSummary>]>([
    ['its turn ended, the Vault is locked', true, { status: 'turn-ended', ...wait({ noAnswer: true }) }],
    ['its turn ended, the request is open', true, { status: 'turn-ended', ...wait({ locked: false, noAnswer: true, requestId: 'r' }) }],
    ['it submitted, the request is open', true, { status: 'ready-for-review', ...wait({ locked: false, noAnswer: true, requestId: 'r' }) }],
    ['stopped, the request is open', true, { status: 'stopped', ...wait({ noAnswer: true, requestId: 'r' }) }],
    ['stopped: an unlock does not wake it', false, { status: 'stopped', ...wait({ noAnswer: true }) }],
    ['it carries on without it', false, { status: 'running', ...wait({ noAnswer: true, requestId: 'r' }) }],
    ['oIDE still verifies what it submitted', false, { status: 'ready-for-review', verification: gate('checking'), ...wait({ noAnswer: true, requestId: 'r' }) }],
    ['the answer is there and waits for the agent', false, { status: 'turn-ended', ...wait({ noAnswer: true, requestId: 'r', notWoken: 'limit' }) }],
  ])('Needs you: %s (%s)', (_, needs, patch) => {
    const a = agent(patch);
    expect(isNeedsYou(a)).toBe(needs);
    // One of the three at most.
    expect([isNeedsYou(a), isRunning(a), isReview(a)].filter(Boolean).length).toBeLessThanOrEqual(1);
  });

  it('an open request does not keep finished work from merging', () => {
    const a = agent({ status: 'ready-for-review', branch: 'b', workIn: 'worktree-from-main', verification: gate('verified') });
    const facts = { landing: 'manual', openPr: false } as const;
    expect(summaryBlock({ ...a, ...wait({ noAnswer: true, requestId: 'r' }) }, facts)).toBe(summaryBlock(a, facts));
  });
});

describe('order', () => {
  const at = (id: string, createdAt: number, patch: Partial<AgentSummary>) => agent({ id, createdAt, ...patch });
  const agents = [
    at('landed-old', 1, { status: 'done', archived: { at: 100, reason: 'merged', worktreeRemoved: false } }),
    at('landed-new', 2, { status: 'done', archived: { at: 200, reason: 'merged', worktreeRemoved: false } }),
    at('ready-new', 9, { status: 'ready-for-review' }),
    at('ready-old', 3, { status: 'ready-for-review', verification: gate('verified') }),
    at('review', 5, { status: 'ready-for-review', verification: gate('reviewing') }),
    at('checks-new', 6, { status: 'ready-for-review', verification: gate('checking') }),
    at('checks-old', 4, { status: 'ready-for-review', verification: gate('checking') }),
    at('running-old', 1, { status: 'running' }),
    at('running-new', 8, { status: 'starting' }),
    at('failing', 7, { status: 'running', verification: gate('fixing') }),
    at('stopped', 7, { status: 'error' }),
    at('question', 8, { status: 'has-question' }),
    at('permission-new', 9, { status: 'needs-permission' }),
    at('permission-old', 2, { status: 'needs-permission' }),
    at('queued-b', 3, { status: 'queued' }),
    at('queued-a', 3, { status: 'queued' }),
    at('reviewer', 1, { status: 'running', reviewOf: 'review' }),
  ];
  const ids = (list: AgentSummary[]) => list.map((a) => a.id);
  const working = ['permission-old', 'permission-new', 'question', 'stopped', 'failing', 'running-old', 'running-new'];

  it('puts what waits for the person first inside Working, oldest first in each', () => {
    expect(ids(sortStep('working', agents))).toEqual(working);
  });

  it('puts work the gate handed over before work oIDE is still on, in Working and in Checking', () => {
    const more = [
      ...agents,
      at('gate-failed', 20, { status: 'ready-for-review', verification: gate('failed') }),
      at('checks-missing', 20, { status: 'ready-for-review', verification: gate('checks-missing') }),
    ];
    expect(ids(sortStep('working', more))).toEqual(['permission-old', 'permission-new', 'question', 'stopped', 'gate-failed', 'failing', 'running-old', 'running-new']);
    expect(ids(sortStep('checking', more))).toEqual(['checks-missing', 'checks-old', 'review', 'checks-new']);
  });

  it('how long handed-over work has waited counts from the end of the gate', () => {
    const v = { startedAt: 1, finishedAt: 60_001 };
    expect(statusTime(agent({ status: 'done', verification: gate('failed', v) }), 'failed', 240_001)).toBe('3m');
    expect(statusTime(agent({ status: 'done', verification: gate('checks-missing', v) }), 'unchecked', 240_001)).toBe('3m');
  });

  it('goes by age in the other steps, and newest first in Landed', () => {
    expect(ids(sortStep('queued', agents))).toEqual(['queued-a', 'queued-b']);
    expect(ids(sortStep('checking', agents))).toEqual(['checks-old', 'review', 'checks-new']);
    expect(ids(sortStep('ready', agents))).toEqual(['ready-old', 'ready-new']);
    expect(ids(sortStep('landed', agents))).toEqual(['landed-new', 'landed-old']);
  });

  it('J and K walk the columns left to right, without landed agents and reviewers', () => {
    const walk = ['queued-a', 'queued-b', ...working, 'checks-old', 'review', 'checks-new', 'ready-old', 'ready-new'];
    expect(ids(lineOrder(agents))).toEqual(walk);
    expect(ids(lineOrder([...agents].reverse()))).toEqual(walk);
    expect(LINE_STEPS).toEqual(['queued', 'working', 'checking', 'ready', 'landed']);
  });

  it("groups for Focus: what needs the person first and only there, then by step, without empty groups", () => {
    const more = [
      ...agents,
      at('gate-failed', 2, { status: 'ready-for-review', verification: gate('failed') }),
      at('checks-missing', 1, { status: 'ready-for-review', verification: gate('checks-missing') }),
      at('limited', 1, { status: 'rate-limited' }),
      at('ended', 1, { status: 'turn-ended' }),
      at('paused', 2, { status: 'paused' }),
    ];
    const groups = lineGroups(more).map((g) => [g.group, ids(g.agents)]);
    expect(groups).toEqual([
      ['needs', ['permission-old', 'permission-new', 'question', 'stopped', 'limited', 'gate-failed', 'checks-missing']],
      ['ready', ['ready-old', 'ready-new']],
      ['working', ['paused', 'failing', 'ended', 'running-old', 'running-new']],
      ['checking', ['checks-old', 'review', 'checks-new']],
      ['queued', ['queued-a', 'queued-b']],
    ]);
    expect(lineGroups(more).flatMap((g) => g.agents).filter(isNeedsYou)).toEqual(lineGroups(more)[0]!.agents);
    expect(lineGroups([at('only', 1, { status: 'queued' })]).map((g) => g.group)).toEqual(['queued']);
    expect(lineGroups([])).toEqual([]);
  });
});
