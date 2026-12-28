import { describe, expect, it } from 'vitest';
import type { AgentSummary, PermissionRequest } from '@oide/protocol';
import { formatResetTime } from '../../../lib/format';
import { lineAgents } from '../../../lib/mock/wall';
import { answeredToast, askGroups, askText, canResume, MAX_CARDS, requestKey, waitingAgents, waitText, type AskGroup, type VaultAsked } from './asks';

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
/** The card's text, with what comes next as it reads. */
const read = (group: AskGroup) => {
  const { next, ...rest } = askText(group);
  return { ...rest, next: next.map((part) => (typeof part === 'string' ? part : part.title)).join('') };
};
const text = (...agents: AgentSummary[]) => read(askGroups(agents)[0]!);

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

  it('a request for the Vault is in no group, so "Allow all" never answers it', () => {
    const vault = agent({ status: 'needs-permission', pendingPermission: undefined, vaultWait: { since: 1, locked: false, requestId: 'v1' } });
    const groups = askGroups([install(), install(), vault]);
    expect(groups.flatMap((g) => g.agents.map((a) => a.id))).not.toContain(vault.id);
    expect(sizes([install(), install(), vault])).toEqual([2]);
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
    expect(waitingAgents(ended)).toEqual([]);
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

  it('leaves none out, however many there are', () => {
    const single = Array.from({ length: 6 }, (_, i) => asks({ command: `cmd ${i}` }));
    expect(sizes([...single, install(), install(), agent({ status: 'error' })])).toEqual([2, 1, 1, 1, 1, 1, 1, 1]);
  });
});

describe('waitingAgents and waitText: what no card can answer', () => {
  type Gate = NonNullable<AgentSummary['verification']>;
  const gate = (state: Gate['state'], patch: Partial<Gate> = {}) =>
    agent({ status: 'ready-for-review', verification: { state, round: 0, maxRounds: 3, checks: 'passed', reviewer: 'pass', startedAt: 1, finishedAt: 2, ...patch } });
  const failed = () => gate('failed', { checks: 'failed' });
  const review = () => agent({ status: 'ready-for-review' });
  const lost = (status: 'error' | 'rate-limited') => agent({ status, resumeBlocked: 'gone' });

  it('nothing waits: no cards and no agents', () => {
    const agents = [agent({}), agent({ status: 'queued' })];
    expect(askGroups(agents)).toEqual([]);
    expect(waitingAgents(agents)).toEqual([]);
    expect(waitText([])).toBe('');
  });

  it('in the order of their rows, without the work oIDE lands on its own', () => {
    const [toReview, lands, unchecked, toFix, stuck] = [review(), gate('verified'), gate('checks-missing'), failed(), lost('error')];
    const agents = [toReview, lands, agent({}), unchecked, toFix, stuck];
    expect(waitingAgents(agents, (a) => a === lands)).toEqual([stuck, toFix, unchecked, toReview]);
    expect(waitingAgents(agents)).toContain(lands);
  });

  it('says how many wait for what, each reason once', () => {
    expect(waitText([review(), review(), failed()])).toBe('2 wait for your review, 1 failed its checks');
    expect(waitText([failed(), review(), failed()])).toBe('2 failed their checks, 1 waits for your review');
  });

  it.each<[string, () => AgentSummary]>([
    ['1 failed its checks', failed],
    ['1 could not be verified', () => gate('failed', { reviewer: 'no_verdict' })],
    ['1 was not checked', () => gate('checks-missing', { checks: 'skipped', missing: 'not-run' })],
    ['1 waits for you to accept the checks', () => gate('checks-missing', { checks: 'skipped', missing: 'not-accepted' })],
    ['1 stopped with an error and cannot be resumed', () => lost('error')],
    ['1 hit the plan limit and cannot be resumed', () => lost('rate-limited')],
    ['1 is over its budget', () => agent({ status: 'paused', budget: { tokens: 2, workingMs: 1, maxTokens: 1, maxMs: 1, budgets: 1, over: { kind: 'tokens', at: 1 } } })],
    ['1 wants permission', () => agent({ status: 'needs-permission', pendingPermission: undefined })],
    ['1 waits for your review', () => gate('needs-person')],
  ])('%s', (said, make) => {
    const a = make();
    expect(askGroups([a])).toEqual([]);
    expect(waitingAgents([a])).toEqual([a]);
    expect(waitText([a])).toBe(said);
  });
});

describe('askGroups: plan limits', () => {
  const NOW = 1_800_000_000_000;
  const MIN = 60_000;
  const limited = (title: string, resetAt?: number, patch: Partial<AgentSummary> = {}) => agent({ title, status: 'rate-limited', rateLimitResetAt: resetAt, ...patch });
  const cards = (agents: AgentSummary[], now = NOW) =>
    askGroups(agents, undefined, now).map((g) => {
      const { title, next, button } = read(g);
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
    expect(askGroups([...waits, ...single], undefined, NOW).slice(0, MAX_CARDS).every((g) => g.kind === 'permission')).toBe(true);
  });

  it('canResume: errors, and plan limits known to have reset', () => {
    expect(canResume(agent({ status: 'error' }), NOW)).toBe(true);
    expect(canResume(limited('A', NOW), NOW)).toBe(true);
    for (const a of [limited('A', NOW + 1), limited('A'), limited('A', NOW, { resumeBlocked: 'gone' }), agent({ rateLimitResetAt: NOW - 1 }), agent({ status: 'paused' })]) expect(canResume(a, NOW)).toBe(false);
  });
});

describe('askText', () => {
  it('says how many, what, and who carries on', () => {
    const named = (n: number, make = install) => [...'ABCDE'].slice(0, n).map((title) => make({ title }));
    expect(text(...named(1))).toEqual({ title: '1 wants', target: 'pnpm install', next: 'A carries on.', button: 'Allow', deny: 'Deny', about: 'pnpm install' });
    expect(text(...named(2))).toMatchObject({ title: '2 want', next: 'A and B carry on.', button: 'Allow for both', deny: 'Deny for both' });
    expect(text(...named(3))).toMatchObject({ next: 'A, B and C carry on.' });
    expect(text(...named(5))).toMatchObject({ title: '5 want', next: 'A, B and 3 more carry on.', button: 'Allow for all 5', deny: 'Deny for all 5' });
    const failed = (patch?: Partial<AgentSummary>) => agent({ status: 'error', ...patch });
    expect(text(...named(1, failed))).toEqual({ title: '1 stopped with an error', next: 'A carries on.', button: 'Resume' });
    expect(text(...named(4, failed))).toMatchObject({ next: 'A, B and 2 more carry on.' });
  });

  it('each title shown is its agent, also when two have the same title', () => {
    const agents = [install({ title: 'Same' }), install({ title: 'Same' })];
    expect(askText(askGroups(agents)[0]!).next).toEqual([agents[0], ' and ', agents[1], ' carry on.']);
  });

  describe('the error', () => {
    const error = (...errors: Array<string | undefined>) => text(...errors.map((e) => agent({ status: 'error', error: e }))).error;

    it('is the first line that says something', () => {
      expect(error('\n  \r\nAPI Error: 401 · Please run /login\n    at main.js:1')).toBe('API Error: 401 · Please run /login');
      expect(error(' \n ')).toBeUndefined();
      expect(error(undefined)).toBeUndefined();
    });

    it('of several agents shows only when they share it', () => {
      expect(error('No session\nat a.js', 'No session\nat b.js')).toBe('No session');
      expect(error('No session', 'Disk full')).toBeUndefined();
      expect(error('No session', undefined)).toBeUndefined();
      const long = 'x'.repeat(300);
      expect(error(`${long} a`, `${long} b`)).toBeUndefined();
    });

    it('is plain text of a safe length', () => {
      expect(error('\u001b[31mfailed\u001b[0m\u0007 \u202eexe.txt\u200b')).toBe('failed exe.txt');
      expect(error('x'.repeat(100_000))).toBe(`${'x'.repeat(199)}…`);
    });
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

describe('the Vault', () => {
  const at = new Date().setHours(14, 2, 0, 0);
  const waits = (title: string, patch: Partial<AgentSummary> = {}) => agent({ title, status: 'needs-permission', pendingPermission: undefined, vaultWait: { since: at, locked: true }, ...patch });
  const cards = (agents: AgentSummary[], vault: VaultAsked | undefined) => askGroups(agents, undefined, undefined, vault);
  const token = { id: 'e1', name: 'npm publish token' };

  it.each([
    [['Publish'], 'Vault locked, 1 agent waits', 'Publish waits until you unlock it.'],
    [['Publish', 'Nightly'], 'Vault locked, 2 agents wait', 'Publish and Nightly wait until you unlock it.'],
    [['Publish', 'Nightly', 'Retry'], 'Vault locked, 3 agents wait', 'Publish, Nightly and 1 more wait until you unlock it.'],
  ])('locked: one card, however many wait (%s)', (titles, title, next) => {
    const agents = titles.map((t) => waits(t));
    const groups = cards(agents, { locked: true, agents });
    expect(groups.map(read)).toEqual([{ title, next, button: 'Unlock…' }]);
  });

  it('locked and nobody waits: a quiet card, after all others', () => {
    const groups = cards([install()], { locked: true, agents: [] });
    expect(groups.map((g) => g.kind)).toEqual(['permission', 'vault']);
    expect(read(groups[1]!)).toEqual({ title: 'Vault locked', next: 'No agent waits for it yet.', button: 'Unlock…' });
  });

  it('of the same size it comes before a request', () => {
    const vault = waits('Publish');
    expect(cards([install(), vault], { locked: true, agents: [vault] }).map((g) => g.kind)).toEqual(['vault', 'permission']);
  });

  it('no access: a card per entry, that can only be answered elsewhere', () => {
    const [a, b, c] = [waits('Publish'), waits('Release'), waits('Nightly')];
    const groups = cards([a, b, c], { locked: false, asking: [{ agent: a, entry: token }, { agent: c, entry: { id: 'e2', name: 'Staging login' } }, { agent: b, entry: token }] });
    expect(groups.map(read)).toEqual([
      { title: '2 want', entry: 'npm publish token', next: 'Publish and Release have no access to it. Waiting since 14:02.', button: 'Answer' },
      { title: '1 wants', entry: 'Staging login', next: 'Nightly has no access to it. Waiting since 14:02.', button: 'Answer' },
    ]);
    expect(groups.flatMap((g) => (g.kind === 'permission' ? g.asked : []))).toEqual([]);
  });

  it('says so before it knows the name', () => {
    const a = waits('Publish');
    expect(read(cards([a], { locked: false, asking: [{ agent: a }] })[0]!)).toEqual({ title: '1 waits for your answer', next: 'Publish asks for an entry of the vault. Waiting since 14:02.', button: 'Answer' });
  });

  it('without a Vault there is no card', () => expect(cards([], undefined)).toEqual([]));

  it('what no card answers says that it waits for the vault', () => {
    expect(waitText([waits('Publish'), agent({ status: 'ready-for-review', vaultWait: { since: 1, locked: false, requestId: 'r', noAnswer: true } })])).toBe('2 wait for the vault');
  });
});
