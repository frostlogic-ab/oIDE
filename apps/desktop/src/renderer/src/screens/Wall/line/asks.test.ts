import { describe, expect, it } from 'vitest';
import type { AgentSummary, PermissionRequest } from '@oide/protocol';
import { formatResetTime } from '../../../lib/format';
import { lineAgents } from '../../../lib/mock/wall';
import { answeredToast, askGroups, askText, canResume, countWaiting, MAX_CARDS, requestKey } from './asks';

const base = lineAgents()[0]!;
let made = 0;
const agent = (patch: Partial<AgentSummary>): AgentSummary => {
  const id = `a${made++}`;
  return { ...base, id, title: `Agent ${id}`, projectId: 'oide', worktreePath: `C:/wt/${id}`, createdAt: made, status: 'running', ...patch };
};
const asks = (input: unknown, patch: Partial<AgentSummary> = {}, toolName = 'Bash'): AgentSummary => {
  const a = agent({ status: 'needs-permission', ...patch });
  return { ...a, pendingPermission: { requestId: `r-${a.id}`, agentId: a.id, toolName, input, summary: 'a summary', createdAt: 1 } };
};
const install = (patch?: Partial<AgentSummary>) => asks({ command: 'pnpm install' }, patch);
const sizes = (agents: AgentSummary[]) => askGroups(agents).map((g) => g.agents.length);
const text = (...agents: AgentSummary[]) => askText(askGroups(agents)[0]!);

describe('askGroups: which requests are the same', () => {
  it('groups the same command in the same project, each agent with its own request', () => {
    const agents = [install(), install(), install()];
    const [group, ...more] = askGroups(agents);
    expect(more).toEqual([]);
    expect(group).toMatchObject({ kind: 'permission', asked: agents.map((a) => ({ agentId: a.id, request: { requestId: `r-${a.id}` } })) });
  });

  it.each<[string, AgentSummary]>([
    ['another command', asks({ command: 'pnpm install --force' })],
    ['another case or space', asks({ command: 'pnpm  install' })],
    ['another option of the tool', asks({ command: 'pnpm install', dangerouslyDisableSandbox: true })],
    ['another folder', asks({ command: 'pnpm install', cwd: 'C:/elsewhere' })],
    ['another tool', asks({ command: 'pnpm install' }, {}, 'PowerShell')],
    ['another project', install({ projectId: 'billing-api' })],
  ])('never groups %s', (_, other) => {
    expect(sizes([install(), other])).toEqual([1, 1]);
  });

  it('two edits of one file are the same only with the same change', () => {
    const edit = (to: string) => asks({ file_path: 'src/a.ts', old_string: 'a', new_string: to }, {}, 'Edit');
    expect(sizes([edit('b'), edit('c')])).toEqual([1, 1]);
    expect(sizes([edit('b'), edit('b')])).toEqual([2]);
  });

  it('looks past how the agent describes a command, the order of the fields, and Codex naming the agent’s own folder', () => {
    const agents = [
      asks({ command: 'pnpm install', timeout: 1000, description: 'Install dependencies' }),
      asks({ timeout: 1000, description: 'Install the new package', command: 'pnpm install' }),
      asks({ command: 'pnpm install', timeout: 1000, cwd: 'C:\\wt\\own' }, { worktreePath: 'C:/wt/own' }),
    ];
    expect(sizes(agents)).toEqual([3]);
    // Only a shell tool's description is a note: elsewhere it can be the content.
    const issue = (description: string) => asks({ description }, {}, 'mcp__github__create_issue');
    expect(sizes([issue('one'), issue('two')])).toEqual([1, 1]);
  });

  it('a command cannot be made to look like another request', () => {
    const key = (toolName: string, input: unknown) => requestKey(base, { toolName, input });
    expect(key('Bash', { command: 'a","b":"c' })).not.toBe(key('Bash', { command: 'a', b: 'c' }));
    expect(key('T', [1, 2])).not.toBe(key('T', ['1,2']));
    expect(key('T', undefined)).not.toBe(key('T', 'undefined'));
  });

  it.each(['mcp__oide__agents_start', 'ExitPlanMode', 'AskUserQuestion'])('%s never gets an Allow or a Deny: it is answered in Focus', (toolName) => {
    const groups = askGroups([asks({}, {}, toolName), asks({}, {}, toolName)]);
    expect(groups.map((g) => g.kind)).toEqual(['question']);
    expect(askText(groups[0]!).button).toBe('Answer');
    expect(askText(groups[0]!).deny).toBeUndefined();
  });
});

describe('askGroups: the cards', () => {
  it('questions are one card, errors another; agents that cannot be resumed or were stopped by hand are left out', () => {
    const agents = [
      agent({ status: 'has-question' }),
      agent({ status: 'turn-ended' }),
      agent({ status: 'error' }),
      agent({ status: 'error', resumeBlocked: 'Its worktree was deleted.' }),
      agent({ status: 'paused' }),
      agent({ status: 'stopped' }),
      agent({ status: 'has-question', reviewOf: 'x' }),
      agent({}),
    ];
    expect(askGroups(agents).map((g) => [g.kind, g.agents.length])).toEqual([['question', 1], ['stopped', 1]]);
  });

  it('a turn that asked nothing gets no card, unless Auto mode stopped it', () => {
    const autoBlocked: AgentSummary['autoBlocked'] = { count: 1, last: { toolUseId: 't', tool: 'Bash', summary: 'x', at: 1 } };
    const ended = [agent({ status: 'turn-ended' }), agent({ status: 'turn-ended' })];
    expect(askGroups(ended)).toEqual([]);
    expect(countWaiting(ended)).toBe(0);
    const [group, ...rest] = askGroups([...ended, agent({ id: 'blocked', status: 'turn-ended', autoBlocked })]);
    expect(rest).toEqual([]);
    expect([group!.kind, group!.agents.map((a) => a.id)]).toEqual(['question', ['blocked']]);
    const [asked] = askGroups([...ended, agent({ status: 'has-question' })]);
    expect(askText(asked!)).toMatchObject({ title: '1 has a question', button: 'Answer' });
  });

  it('the largest first; of one size requests, questions, errors, and the oldest agent’s request first', () => {
    const agents = [agent({ status: 'error' }), agent({ status: 'has-question' }), asks({ command: 'one' }), asks({ command: 'two' }), install(), install()];
    expect(askGroups(agents).map((g) => askText(g).target ?? g.kind)).toEqual(['pnpm install', 'one', 'two', 'question', 'stopped']);
  });

  it('shows at most five, and drops the smallest', () => {
    const single = Array.from({ length: 6 }, (_, i) => asks({ command: `cmd ${i}` }));
    const groups = askGroups([...single, install(), install(), agent({ status: 'error' })]);
    expect(groups).toHaveLength(MAX_CARDS);
    expect(MAX_CARDS).toBe(5);
    expect(groups[0]!.agents).toHaveLength(2);
  });

  it('nothing waits: no cards; countWaiting also counts what no card can answer', () => {
    expect(askGroups([agent({}), agent({ status: 'queued' })])).toEqual([]);
    expect(countWaiting([agent({}), agent({ status: 'queued' })])).toBe(0);
    expect(countWaiting([agent({ status: 'ready-for-review' }), agent({ status: 'error', resumeBlocked: 'gone' }), agent({})])).toBe(2);
  });
});

describe('askGroups: plan limits', () => {
  const NOW = 1_800_000_000_000;
  const MIN = 60_000;
  const limited = (title: string, resetAt?: number, patch: Partial<AgentSummary> = {}) => agent({ title, status: 'rate-limited', rateLimitResetAt: resetAt, ...patch });
  const cards = (agents: AgentSummary[], now = NOW) =>
    askGroups(agents, undefined, now).map((g) => {
      const { title, next, button } = askText(g);
      return [title, next, button];
    });

  it('offers Resume only once the reset time has passed', () => {
    const agents = [limited('A', NOW), limited('B', NOW)];
    expect(cards(agents, NOW - 1)).toEqual([['2 wait for the plan limit', `Resets ${formatResetTime(NOW)}. A and B.`, 'Open']]);
    expect(cards(agents, NOW)).toEqual([['2 waited for the plan limit', 'It has reset. A and B carry on.', 'Resume']]);
    expect(cards(agents.slice(0, 1))).toEqual([['1 waited for the plan limit', 'It has reset. A carries on.', 'Resume']]);
  });

  it('never offers Resume without a known reset time, and says so', () => {
    expect(cards([limited('A')])).toEqual([['1 waits for the plan limit', 'When it resets is not known. A.', 'Open']]);
  });

  it('one card for all that can go on, one per reset time, and none for an agent that cannot be resumed', () => {
    const agents = [limited('Unknown'), limited('Late', NOW + 90 * MIN), limited('Soon', NOW + 5 * MIN), limited('Soon too', NOW + 5 * MIN + 1), limited('Over', NOW - MIN), limited('Long over', NOW - 90 * MIN), limited('Gone', NOW - MIN, { resumeBlocked: 'Its worktree was deleted.' })];
    const groups = askGroups(agents, undefined, NOW).map((g) => [g.kind === 'limit' && g.canResume, g.agents.map((a) => a.title)]);
    expect(groups).toEqual([[true, ['Over', 'Long over']], [false, ['Soon', 'Soon too']], [false, ['Late']], [false, ['Unknown']]]);
  });

  it('a card that can only wait never takes the place of one that clears something', () => {
    const waits = [limited('A', NOW + MIN), limited('B', NOW + MIN), limited('C', NOW + MIN)];
    const single = Array.from({ length: MAX_CARDS }, (_, i) => asks({ command: `cmd ${i}` }));
    expect(askGroups([...waits, ...single.slice(1)], undefined, NOW).map((g) => g.kind)).toEqual(['permission', 'permission', 'permission', 'permission', 'limit']);
    expect(askGroups([...waits, ...single], undefined, NOW).every((g) => g.kind === 'permission')).toBe(true);
  });

  it('canResume: errors, and plan limits known to have reset', () => {
    expect(canResume(agent({ status: 'error' }), NOW)).toBe(true);
    expect(canResume(limited('A', NOW), NOW)).toBe(true);
    for (const a of [limited('A', NOW + 1), limited('A'), limited('A', NOW, { resumeBlocked: 'gone' }), agent({ rateLimitResetAt: NOW - 1 }), agent({ status: 'paused' })]) expect(canResume(a, NOW)).toBe(false);
  });
});

describe('askText', () => {
  it('says how many, what, and what happens next', () => {
    expect(text(install())).toEqual({ title: '1 wants', target: 'pnpm install', next: '1 agent carries on.', button: 'Allow', deny: 'Deny', about: 'pnpm install' });
    expect(text(install(), install())).toMatchObject({ title: '2 want', next: '2 agents carry on.', button: 'Allow for both', deny: 'Deny for both' });
    expect(text(...Array.from({ length: 5 }, () => install()))).toMatchObject({ title: '5 want', next: '5 agents carry on.', button: 'Allow for all 5', deny: 'Deny for all 5' });
    expect(text(agent({ status: 'error' }))).toEqual({ title: '1 stopped with an error', next: '1 agent carries on.', button: 'Resume' });
  });

  it('questions name their agents, and a plan is not called a question', () => {
    const q = (title: string) => agent({ status: 'has-question', title });
    expect(text(q('A'))).toMatchObject({ title: '1 has a question', next: 'A.' });
    expect(text(q('A'), q('B'))).toMatchObject({ title: '2 have a question', next: 'A and B.' });
    expect(text(q('A'), q('B'), q('C'))).toMatchObject({ next: 'A, B and C.' });
    expect(text(q('A'), q('B'), q('C'), q('D'))).toMatchObject({ next: 'A, B and 2 more.' });
    expect(text(q('A'), asks({ plan: 'x' }, {}, 'ExitPlanMode')).title).toBe('2 wait for your answer');
  });

  it('keeps all of a long command, and shows the whole input of a tool it has no words for', () => {
    const command = `${'x'.repeat(3000)}\nrm -rf /`;
    expect(text(asks({ command })).target).toBe(command);
    expect(text(asks({ command }, {}, 'PowerShell')).target).toBe(command);
    expect(text(asks({ file_path: 'src/a.ts' }, {}, 'Edit'))).toMatchObject({ title: '1 wants to edit', target: 'src/a.ts' });
    expect(text(asks({ title: 'Crash' }, {}, 'mcp__github__create_issue'))).toMatchObject({ title: '1 wants to use github: create_issue', target: '{\n  "title": "Crash"\n}' });
  });
});

describe('answeredToast', () => {
  const request = (command: string): PermissionRequest => asks({ command }).pendingPermission!;

  it('says how many got it, and names each that did not with the reason', () => {
    expect(answeredToast(request('pnpm install'), 'allow', { answered: ['a', 'b'], missed: [] })).toEqual({ message: 'pnpm install allowed for 2 agents', level: 'success' });
    const missed = [
      { title: 'Coupon field', why: 'the disk is full.', failed: true },
      { title: 'Order summary', why: 'no longer asks this', failed: false },
      { title: 'Apple Pay', why: 'no longer asks this', failed: false },
    ];
    expect(answeredToast(request('pnpm install'), 'allow', { answered: ['a'], missed })).toEqual({
      message: 'pnpm install allowed for 1 agent. Coupon field: the disk is full. Order summary and Apple Pay: no longer asks this',
      level: 'error',
    });
    expect(answeredToast(request('pnpm install'), 'allow', { answered: [], missed: missed.slice(1, 2) }).level).toBe('warning');
  });

  it('says denied after Deny', () => {
    expect(answeredToast(request('pnpm install'), 'deny', { answered: ['a'], missed: [] })).toEqual({ message: 'pnpm install denied for 1 agent', level: 'success' });
    expect(answeredToast(request('pnpm install'), 'deny', { answered: [], missed: [{ title: 'Coupon field', why: 'no longer asks this', failed: false }] })).toEqual({
      message: 'pnpm install denied for no agent. Coupon field: no longer asks this',
      level: 'warning',
    });
  });

  it('cuts a long command', () => {
    expect(answeredToast(request('y'.repeat(500)), 'allow', { answered: ['a'], missed: [] }).message.length).toBeLessThan(110);
  });
});
