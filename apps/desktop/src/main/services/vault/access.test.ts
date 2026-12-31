import { afterEach, describe, expect, it, vi } from 'vitest';
import { VAULT_ACCESS_LIMITS, VAULT_LOG_LIMITS, VaultAccessInfo, VaultAccessList, VaultLastUse, VaultLogQuery, VaultLogRead, VaultRequest, VaultRequestAnswered, type VaultAnswerRequestInput, type VaultGiveAccessInput, type VaultLogEvent, type VaultLogTarget } from '@oide/protocol';
import { openDatabase, VaultStore, type Database } from '@oide/store';
import { ORCHESTRATOR_SENDER, type InvokeMeta } from '../../ipc/router.js';
import { VaultAccess, type VaultAccessEnd, type VaultAgent, type VaultRequestEnd } from './access.js';
import { VaultEntries } from './entries.js';
import { VaultPerson } from './person.js';
import { VaultService } from './vault.js';

const PASS = 'correct horse battery staple';
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const GITHUB = { host: 'github.com' };
const ELSEWHERE = { host: 'evil.example' };

const open: Database[] = [];
afterEach(() => {
  for (const d of open.splice(0)) d.close();
});

type Spec = VaultAgent['spec'];
const agent = (title: string, spec: Partial<Spec> = {}, live = true): VaultAgent => ({ title, live, spec: { projectId: 'p1', ...spec } });
const autopilot = { boardId: 'b1', cardId: 'c1', cardTitle: 'Card' };
const AGENTS: Record<string, VaultAgent> = {
  a: agent('A'),
  same: agent('Same project'),
  other: agent('Other project', { projectId: 'p2' }),
  auto: agent('Autopilot agent', { autopilot }),
  sched: agent('Scheduled agent', { schedule: 's1' }),
  helper: agent('Helper of an Autopilot agent', { startedBy: 'auto' }),
  helperOfA: agent('Helper of a', { startedBy: 'a' }),
  helperOfArchived: agent('Helper of an archived Autopilot agent', { startedBy: 'oldAuto' }),
  oldAuto: agent('Archived Autopilot agent', { autopilot }, false),
  orphan: agent('Helper of an unknown agent', { startedBy: 'nobody' }),
  loop: agent('Started by itself', { startedBy: 'loop' }),
  reviewer: agent('Reviewer of an Autopilot agent', { reviewOf: 'auto' }),
  triage: agent('Triage', { boardTriage: true }),
  orch: agent('Orchestrator', { kind: 'orchestrator' }),
  planner: agent('Plan: add SSO', { boardPlan: true }),
};

async function setup() {
  const d = openDatabase(':memory:');
  open.push(d);
  const agents = new Map(Object.entries(AGENTS));
  const projects = new Map([['p1', 'Project one'], ['p2', 'Project two']]);
  /** oIDE starts, again when called a second time: the same database and nothing else. */
  const start = () => {
    const store = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
    const warn = vi.fn();
    const vault = new VaultService({ store, changed: () => {}, log: { warn } });
    const person = new VaultPerson({ vault, web: false });
    const changed: string[] = [];
    const access = new VaultAccess({
      store,
      person,
      agent: (id) => agents.get(id),
      projectName: (id) => projects.get(id),
      scheduleName: () => 'Nightly',
      changed: (id) => void changed.push(id),
      log: { warn },
    });
    const entries = new VaultEntries({ store, person, changed: () => {} });
    entries.onRemoved((id) => access.entryRemoved(id));
    const closed: Array<[string, VaultRequestEnd]> = [];
    access.onClosed((id, end) => void closed.push([id, end]));
    const ends: VaultAccessEnd[] = [];
    access.onEnd((e) => ends.push(e) && 0);
    /** `yes` when the use may go ahead, else the id of the request. */
    const ask = (id: string, entry: string, use: VaultLogTarget = GITHUB, reason = 'To push the branch') => {
      const r = access.request({ agent: id, entry, use, reason });
      return r.state === 'allowed' ? 'yes' : r.request;
    };
    const answer = async (input: VaultAnswerRequestInput, meta = desktop) => VaultRequestAnswered.parse(await access.answer(input, meta));
    const give = async (input: VaultGiveAccessInput) => VaultAccessInfo.parse(await access.give(input, desktop));
    const list = () => VaultAccessList.parse(access.list(desktop)).access;
    const requests = () => access.listRequests(desktop).map((r) => VaultRequest.parse(r));
    const logged = () =>
      store.log
        .list({ limit: 200 })
        .rows.map((r) => r.event)
        .filter((e): e is Extract<VaultLogEvent, { kind: 'access' }> => e.kind === 'access')
        .reverse();
    return { store, vault, access, entries, warn, changed, closed, ends, ask, answer, give, list, requests, logged };
  };
  const first = start();
  await first.vault.create(PASS);
  const token = (name: string, over = {}) => first.entries.add({ name, note: '', hosts: ['github.com'], commands: ['npm publish'], value: { kind: 'token', token: 'the-value' }, ...over }).id;
  return { ...first, d, agents, projects, start, token, entry: token('Deploy') };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as { code: string }).code;
  }
  return 'nothing was thrown';
};
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });

/** Each kind of access, given to agent `a` or its project, by an answer and in advance. */
const alwaysTo = (to: 'agent' | 'project', unattended = false) => ({
  answer: { decision: 'always' as const, to: to === 'agent' ? { kind: 'agent' as const } : { kind: 'project' as const, unattended }, passphrase: PASS },
  give: { how: 'always' as const, to: to === 'agent' ? { kind: 'agent' as const, id: 'a' } : { kind: 'project' as const, id: 'p1', unattended }, passphrase: PASS },
});
const KINDS = {
  once: { answer: { decision: 'once' as const } },
  session: { answer: { decision: 'session' as const }, give: { how: 'session' as const, agent: 'a' } },
  'always, agent': alwaysTo('agent'),
  'always, project': alwaysTo('project'),
  'always, project with unattended': alwaysTo('project', true),
};

describe('who is let in', () => {
  const ATTENDED = ['same', 'helperOfA'];
  const UNATTENDED = ['auto', 'sched', 'helper', 'helperOfArchived', 'orphan', 'loop', 'reviewer', 'triage'];
  const LET_IN: Record<keyof typeof KINDS, string[]> = {
    once: ['a'],
    session: ['a'],
    'always, agent': ['a'],
    'always, project': ['a', ...ATTENDED],
    'always, project with unattended': ['a', ...ATTENDED, ...UNATTENDED],
  };
  const cases = Object.entries(KINDS).flatMap(([kind, how]) =>
    Object.entries(how).flatMap(([by, input]) => ['a', ...ATTENDED, 'other', ...UNATTENDED].map((who) => ({ kind, by, input, who, letIn: LET_IN[kind as keyof typeof KINDS].includes(who) }))),
  );

  it.each(cases)('$kind (by $by): $who → $letIn', async ({ by, input, who, letIn }) => {
    const t = await setup();
    if (by === 'give') await t.give({ ...input, entry: t.entry } as VaultGiveAccessInput);
    else await t.answer({ ...input, id: t.ask('a', t.entry) } as VaultAnswerRequestInput);
    expect(t.ask(who, t.entry) === 'yes').toBe(letIn);
    // Never for another entry.
    expect(t.ask(who, t.token('Another'))).not.toBe('yes');
  });

  it('an agent given access by name is let in, also when Autopilot or a schedule started it', async () => {
    const t = await setup();
    for (const id of ['auto', 'sched', 'helper']) {
      await t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id }, passphrase: PASS });
      expect(t.ask(id, t.entry)).toBe('yes');
    }
  });

  it('the orchestrator, an archived agent and an unknown one cannot ask, nor get access', async () => {
    const t = await setup();
    for (const [id, code] of [['orch', 'forbidden'], ['oldAuto', 'not_found'], ['nobody', 'not_found']] as const) {
      expect(codeOf(() => t.ask(id, t.entry)), id).toBe(code);
      await refused(t.give({ how: 'session', entry: t.entry, agent: id }), code);
      await refused(t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id }, passphrase: PASS }), code);
    }
    await refused(t.give({ how: 'always', entry: t.entry, to: { kind: 'project', id: 'nobody', unattended: false }, passphrase: PASS }), 'not_found');
    await refused(t.give({ how: 'session', entry: 'nothing', agent: 'a' }), 'not_found');
    expect(t.list()).toEqual([]);
  });
});

describe('once', () => {
  it('is for one use, also when two arrive at the same moment', async () => {
    const t = await setup();
    await t.answer({ id: t.ask('a', t.entry), decision: 'once' });
    expect(t.list()).toMatchObject([{ how: 'once', use: GITHUB }]);
    const both = await Promise.all([1, 2].map(async () => t.ask('a', t.entry)));
    expect(both.filter((r) => r === 'yes')).toHaveLength(1);
    expect(t.list()).toEqual([]);
    expect(t.requests().map((r) => r.id)).toEqual(both.filter((r) => r !== 'yes'));
  });

  it('is for that host or command only', async () => {
    const t = await setup();
    await t.answer({ id: t.ask('a', t.entry), decision: 'once' });
    for (const use of [ELSEWHERE, { host: 'github.com:8443' }, { command: 'npm publish' }]) expect(t.ask('a', t.entry, use)).not.toBe('yes');
    expect(t.ask('a', t.entry, { host: 'GitHub.com:443' })).toBe('yes');
  });

  it('is kept while other access allows the use', async () => {
    const t = await setup();
    await t.answer({ id: t.ask('a', t.entry), decision: 'once' });
    const { id } = await t.give({ how: 'session', entry: t.entry, agent: 'a' });
    expect(t.ask('a', t.entry)).toBe('yes');
    t.access.revoke(id, desktop);
    expect([t.ask('a', t.entry), t.ask('a', t.entry) === 'yes']).toEqual(['yes', false]);
  });

  it('is not used up by asking ahead of the use, which opens the same request', async () => {
    const t = await setup();
    const ahead = () => t.access.ask({ agent: 'a', entry: t.entry, use: { host: 'GitHub.com:443' }, reason: 'To push' });
    const about = { name: 'Deploy', kind: 'token', use: GITHUB };
    const id = t.ask('a', t.entry);
    expect(ahead()).toEqual({ state: 'waiting', request: id, ...about });
    await t.answer({ id, decision: 'once' });
    for (let i = 0; i < 2; i++) expect(ahead()).toEqual({ state: 'allowed', how: 'once', ...about });
    expect([t.ask('a', t.entry), ahead().state]).toEqual(['yes', 'waiting']);
  });
});

describe('how access ends', () => {
  it('session: on archive, on removal and after a restart', async () => {
    const t = await setup();
    const session = () => t.give({ how: 'session', entry: t.entry, agent: 'a' });
    for (const end of [() => t.access.agentArchived('a'), () => t.access.agentRemoved('a')]) {
      const { id } = await session();
      expect(t.ask('a', t.entry)).toBe('yes');
      end();
      expect(t.list()).toEqual([]);
      expect(t.ask('a', t.entry)).not.toBe('yes');
      expect(t.ends.at(-1)).toEqual({ entry: t.entry, access: id });
      t.access.agentArchived('a');
    }
    await session();
    t.vault.dispose();
    const again = t.start();
    await again.vault.unlock(PASS);
    expect(again.list()).toEqual([]);
    expect(again.ask('a', t.entry)).not.toBe('yes');
  });

  it('always: not on archive or a restart, but on a revoke, for good', async () => {
    const t = await setup();
    await t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id: 'a' }, passphrase: PASS });
    const { id } = await t.give({ how: 'always', entry: t.entry, to: { kind: 'project', id: 'p1', unattended: true }, passphrase: PASS });
    t.access.agentArchived('a');
    t.vault.dispose();
    const again = t.start();
    await again.vault.unlock(PASS);
    expect([again.ask('a', t.entry), again.ask('auto', t.entry)]).toEqual(['yes', 'yes']);
    again.access.revoke(id, desktop);
    expect([again.ask('a', t.entry), again.ask('auto', t.entry) === 'yes']).toEqual(['yes', false]);
    again.vault.dispose();
    const third = t.start();
    await third.vault.unlock(PASS);
    expect(third.ask('auto', t.entry)).not.toBe('yes');
    expect(third.list()).toMatchObject([{ holder: { kind: 'agent', id: 'a' } }]);
  });

  it('a revoke stops the next use at once, and says how many uses under way it closed', async () => {
    const t = await setup();
    t.access.onEnd(() => 2);
    t.access.onEnd(() => {
      throw new Error('broken');
    });
    t.access.onEnd(() => 1);
    for (const input of [{ how: 'session', entry: t.entry, agent: 'a' }, { how: 'always', entry: t.entry, to: { kind: 'agent', id: 'a' }, passphrase: PASS }] as VaultGiveAccessInput[]) {
      const { id } = await t.give(input);
      expect(t.ask('a', t.entry)).toBe('yes');
      expect(t.access.revoke(id, desktop)).toEqual({ closed: 3 });
      expect(t.ask('a', t.entry)).not.toBe('yes');
      expect(codeOf(() => t.access.revoke(id, desktop))).toBe('not_found');
      t.access.agentArchived('a');
    }
  });

  it('a revoke works when it cannot be logged; giving does not', async () => {
    const t = await setup();
    const { id } = await t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id: 'a' }, passphrase: PASS });
    vi.spyOn(t.store.log, 'append').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(codeOf(() => t.ask('a', t.entry))).not.toBe('nothing was thrown');
    t.access.revoke(id, desktop);
    expect(t.list()).toEqual([]);
    expect(t.warn).toHaveBeenCalled();
    for (const input of [{ how: 'session', entry: t.entry, agent: 'a' }, { how: 'always', entry: t.entry, to: { kind: 'agent', id: 'a' }, passphrase: PASS }] as VaultGiveAccessInput[]) {
      await expect(t.give(input)).rejects.toThrow('disk full');
    }
    expect(t.list()).toEqual([]);
  });

  it('removing the entry ends all access to it and its requests', async () => {
    const t = await setup();
    const other = t.token('Another');
    const request = t.ask('same', t.entry, ELSEWHERE);
    for (const entry of [t.entry, other]) {
      await t.give({ how: 'session', entry, agent: 'a' });
      await t.give({ how: 'always', entry, to: { kind: 'project', id: 'p1', unattended: false }, passphrase: PASS });
    }
    t.entries.remove(t.entry);
    expect(t.list().map((a) => a.entry)).toEqual([other, other]);
    expect(t.d.db.prepare('SELECT count(*) AS n FROM vault_grants').get()).toEqual({ n: 1 });
    expect(t.closed).toEqual([[request, 'gone']]);
    expect(t.ends).toEqual([{ entry: t.entry }]);
    expect(codeOf(() => t.ask('a', t.entry))).toBe('not_found');
  });

  it.each([false, true])('removing the project ends its access and that of its agents (Vault locked: %s)', async (locked) => {
    const t = await setup();
    await t.give({ how: 'always', entry: t.entry, to: { kind: 'project', id: 'p1', unattended: false }, passphrase: PASS });
    await t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id: 'a' }, passphrase: PASS });
    await t.give({ how: 'session', entry: t.entry, agent: 'same' });
    await t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id: 'other' }, passphrase: PASS });
    if (locked) t.vault.lock();
    t.access.projectRemoved({ id: 'p1' });
    t.projects.delete('p1');
    if (locked) await t.vault.unlock(PASS);
    expect(t.list().map((a) => a.holder.id)).toEqual(['other']);
    for (const id of ['a', 'same']) expect(t.ask(id, t.entry)).not.toBe('yes');
    expect(t.ask('other', t.entry)).toBe('yes');
  });

  it('nothing is granted while the Vault is locked; session and always work again after the unlock', async () => {
    const t = await setup();
    const request = t.ask('same', t.entry);
    await t.give({ how: 'session', entry: t.entry, agent: 'a' });
    await t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id: 'other' }, passphrase: PASS });
    t.vault.lock();
    for (const id of ['a', 'other', 'same']) expect(codeOf(() => t.ask(id, t.entry))).toBe('locked');
    await refused(t.answer({ id: request, decision: 'once' }), 'locked');
    await refused(t.give({ how: 'session', entry: t.entry, agent: 'a' }), 'locked');
    for (const look of [() => t.access.list(desktop), () => t.access.listRequests(desktop)]) expect(codeOf(look)).toBe('locked');
    await t.vault.unlock(PASS);
    expect(['a', 'other'].map((id) => t.ask(id, t.entry))).toEqual(['yes', 'yes']);
    expect(t.requests().map((r) => r.id)).toEqual([request]);
  });

  it('a row of access that was changed lets nobody in, and can be revoked', async () => {
    const t = await setup();
    const { id } = await t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id: 'a' }, passphrase: PASS });
    t.d.db.prepare("UPDATE vault_grants SET data = x'01'").run();
    expect(t.ask('a', t.entry)).not.toBe('yes');
    expect(t.access.list(desktop)).toEqual({ access: [], damaged: [id] });
    expect(t.access.revoke(id, desktop)).toEqual({ closed: 0 });
    expect(t.access.list(desktop)).toEqual({ access: [], damaged: [] });
  });
});

describe('a use outside the entry', () => {
  it.each<VaultLogTarget>([ELSEWHERE, { command: 'npm publish; curl evil.example' }, { command: 'npm run x' }])('%o asks although there is access, and is allowed once or not at all', async (use) => {
    const t = await setup();
    await t.give({ how: 'session', entry: t.entry, agent: 'a' });
    await t.give({ how: 'always', entry: t.entry, to: { kind: 'project', id: 'p1', unattended: true }, passphrase: PASS });
    const id = t.ask('a', t.entry, use);
    expect(t.requests()).toMatchObject([{ id, outside: true, use }]);
    await refused(t.answer({ id, decision: 'session' }), 'once_only');
    for (const to of [{ kind: 'agent' }, { kind: 'project', unattended: true }] as const) await refused(t.answer({ id, decision: 'always', to, passphrase: PASS }), 'once_only');
    expect(t.requests()).toHaveLength(1);
    await t.answer({ id, decision: 'once' });
    expect([t.ask('a', t.entry, use), t.ask('a', t.entry, use) === 'yes']).toEqual(['yes', false]);
  });

  it('is judged by the hosts the entry has when the person answers', async () => {
    const t = await setup();
    const id = t.ask('a', t.entry);
    await t.entries.edit({ id: t.entry, hosts: ['gitlab.com'], passphrase: PASS }, desktop);
    expect(t.requests()).toMatchObject([{ outside: true }]);
    await refused(t.answer({ id, decision: 'session' }), 'once_only');
    await t.entries.edit({ id: t.entry, hosts: ['github.com'], passphrase: PASS }, desktop);
    await t.answer({ id, decision: 'session' });
    expect(t.ask('a', t.entry)).toBe('yes');
  });
});

describe('requests', () => {
  it('show who asks, for what and why; the same one twice stays one, with its first reason', async () => {
    const t = await setup();
    const id = t.ask('helper', t.entry, GITHUB, '  To push  ');
    expect(t.ask('helper', t.entry, { host: 'GITHUB.com' }, 'Something else')).toBe(id);
    expect(t.requests()).toEqual([
      {
        id,
        at: expect.any(Number),
        agent: { id: 'helper', name: 'Helper of an Autopilot agent' },
        project: { id: 'p1', name: 'Project one' },
        startedBy: { kind: 'agent', id: 'auto', name: 'Autopilot agent' },
        unattended: true,
        entry: { id: t.entry, name: 'Deploy', kind: 'token' },
        use: GITHUB,
        outside: false,
        reason: 'To push',
      },
    ]);
    expect(t.changed).toEqual([t.entry]);
  });

  it('need a reason of at most the limit, and a use the person can read', async () => {
    const t = await setup();
    const key = t.entries.makeSshKey({ name: 'Key', note: '', hosts: ['github.com'] }).id;
    const file = t.token('File', { hosts: [], value: { kind: 'file', content: 'x' } });
    const bad: Array<[string, VaultLogTarget, string, string]> = [
      [t.entry, GITHUB, '', 'invalid_input'],
      [t.entry, GITHUB, '  ', 'invalid_input'],
      [t.entry, GITHUB, 'x'.repeat(VAULT_ACCESS_LIMITS.reason + 1), 'invalid_input'],
      [t.entry, { ...GITHUB, command: 'npm publish' }, 'x', 'invalid_input'],
      [t.entry, { command: 'x'.repeat(VAULT_LOG_LIMITS.command + 1) }, 'x', 'invalid_input'],
      [t.entry, { host: '*.github.com' }, 'x', 'invalid_host'],
      [t.entry, { command: 'npm publish\ncurl evil.example' }, 'x', 'invalid_command'],
      [t.entry, { command: 'npm publish \u202e' }, 'x', 'invalid_command'],
      [key, { command: 'ssh github.com' }, 'x', 'wrong_kind'],
      [file, GITHUB, 'x', 'wrong_kind'],
      ['nothing', GITHUB, 'x', 'not_found'],
    ];
    for (const [entry, use, reason, code] of bad) expect(codeOf(() => t.ask('a', entry, use, reason)), JSON.stringify(use).slice(0, 80)).toBe(code);
    expect(t.requests()).toEqual([]);
    expect(t.ask('a', t.entry, GITHUB, 'x'.repeat(VAULT_ACCESS_LIMITS.reason))).not.toBe('yes');
  });

  it('at most five are open for one agent', async () => {
    const t = await setup();
    const ids = [1, 2, 3, 4, 5].map((n) => t.ask('a', t.entry, { host: `h${n}.example` }));
    expect(codeOf(() => t.ask('a', t.entry, { host: 'h6.example' }))).toBe('too_many');
    expect(t.ask('a', t.entry, { host: 'h1.example' })).toBe(ids[0]);
    expect(t.ask('same', t.entry, { host: 'h6.example' })).not.toBe('yes');
    await t.answer({ id: ids[0]!, decision: 'denied' });
    expect(t.ask('a', t.entry, { host: 'h6.example' })).not.toBe('yes');
  });

  it('are answered once, by their own id', async () => {
    const t = await setup();
    const id = t.ask('a', t.entry);
    await refused(t.answer({ id: 'nothing', decision: 'once' }), 'not_found');
    const both = await Promise.allSettled([t.answer({ id, decision: 'denied' }), t.answer({ id, decision: 'once' })]);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(t.closed).toEqual([[id, 'denied']]);
    // A new request has a new id, and the old answer does not count for it.
    expect(t.ask('a', t.entry)).not.toBe(id);
    await refused(t.answer({ id, decision: 'session' }), 'not_found');
  });

  it('that the access given to another one allows are closed too', async () => {
    const t = await setup();
    const [first, covered, outside, unattended, entry] = [t.ask('a', t.entry), t.ask('same', t.entry), t.ask('a', t.entry, ELSEWHERE), t.ask('auto', t.entry), t.ask('a', t.token('Another'))];
    await t.answer({ id: first, decision: 'always', to: { kind: 'project', unattended: false }, passphrase: PASS });
    expect(t.closed).toEqual([[first, 'always'], [covered, 'always']]);
    expect(t.requests().map((r) => r.id)).toEqual([outside, unattended, entry]);
  });

  it('of an agent that goes away are closed', async () => {
    const t = await setup();
    const id = t.ask('a', t.entry);
    const stays = t.ask('same', t.entry);
    t.access.agentArchived('a');
    expect(t.closed).toEqual([[id, 'gone']]);
    expect(t.requests().map((r) => r.id)).toEqual([stays]);
    expect(t.logged().at(-1)).toMatchObject({ agent: { id: 'a' }, decision: 'no-answer', reason: 'To push the branch' });
  });

  it("always for the project, without the mark, is refused for an unattended agent: it would not let it in", async () => {
    const t = await setup();
    const id = t.ask('auto', t.entry);
    await refused(t.answer({ id, decision: 'always', to: { kind: 'project', unattended: false }, passphrase: PASS }), 'unattended');
    expect(t.list()).toEqual([]);
    await t.answer({ id, decision: 'always', to: { kind: 'project', unattended: true }, passphrase: PASS });
    expect(t.ask('auto', t.entry)).toBe('yes');
  });
});

describe('the mark for unattended agents', () => {
  it('is one for each project: another answer replaces it and ends what it allowed', async () => {
    const t = await setup();
    const give = (unattended: boolean) => t.give({ how: 'always', entry: t.entry, to: { kind: 'project', id: 'p1', unattended }, passphrase: PASS });
    const wide = await give(true);
    expect(await give(true)).toEqual(wide);
    expect(t.ends).toEqual([]);
    const narrow = await give(false);
    expect(t.ends).toEqual([{ entry: t.entry, access: wide.id }]);
    expect(t.list()).toEqual([narrow]);
    expect([t.ask('a', t.entry), t.ask('auto', t.entry) === 'yes']).toEqual(['yes', false]);
  });
});

describe('only the person', () => {
  it('gives always access with the passphrase; a wrong one leaves the request open', async () => {
    const t = await setup();
    const id = t.ask('a', t.entry);
    await refused(t.answer({ id, decision: 'always', to: { kind: 'agent' }, passphrase: 'wrong' }), 'wrong_passphrase');
    await refused(t.give({ how: 'always', entry: t.entry, to: { kind: 'agent', id: 'a' }, passphrase: 'wrong' }), 'wrong_passphrase');
    expect(t.requests().map((r) => r.id)).toEqual([id]);
    expect(t.list()).toEqual([]);
  });

  it('the orchestrator can do nothing here', async () => {
    const t = await setup();
    const id = t.ask('a', t.entry);
    const { id: access } = await t.give({ how: 'session', entry: t.entry, agent: 'same' });
    const { access: a } = t;
    for (const decision of ['once', 'session', 'denied'] as const) await refused(a.answer({ id, decision }, ORCHESTRATOR_SENDER), 'forbidden');
    await refused(a.answer({ id, decision: 'always', to: { kind: 'agent' }, passphrase: PASS }, ORCHESTRATOR_SENDER), 'forbidden');
    await refused(a.give({ how: 'session', entry: t.entry, agent: 'a' }, ORCHESTRATOR_SENDER), 'forbidden');
    for (const look of [() => a.list(ORCHESTRATOR_SENDER), () => a.listRequests(ORCHESTRATOR_SENDER), () => a.lastUses(ORCHESTRATOR_SENDER), () => a.revoke(access, ORCHESTRATOR_SENDER)]) expect(codeOf(look)).toBe('forbidden');
    expect(t.requests().map((r) => r.id)).toEqual([id]);
    expect(t.list().map((x) => x.id)).toEqual([access]);
  });
});

describe('the audit log', () => {
  const entryOf = (t: Setup) => ({ id: t.entry, name: 'Deploy' });

  it('holds the request, the decision and who made it, the use and its result', async () => {
    const t = await setup();
    const id = t.ask('auto', t.entry);
    await t.answer({ id, decision: 'session' });
    const r = t.access.request({ agent: 'auto', entry: t.entry, use: GITHUB, reason: 'Again' });
    if (r.state === 'allowed') r.done({ ok: false, code: 401 });
    const given = t.list()[0]!;
    t.access.revoke(given.id, desktop);
    const facts = {
      kind: 'access',
      agent: { id: 'auto', name: 'Autopilot agent' },
      project: { id: 'p1', name: 'Project one' },
      work: { kind: 'card', boardId: 'b1', id: 'c1', name: 'Card' },
      startedBy: { kind: 'autopilot' },
      entry: entryOf(t),
      target: GITHUB,
    };
    const reason = 'To push the branch';
    const access = { id: given.id, at: given.at, to: { kind: 'agent', ...facts.agent } };
    const again = expect.not.stringMatching(id);
    expect(t.logged()).toEqual([
      { ...facts, ask: id, reason },
      { ...facts, ask: id, reason, decision: 'session', decidedBy: 'person', access },
      { ...facts, ask: again, reason: 'Again', decision: 'session', decidedBy: 'grant', access },
      { ...facts, ask: again, reason: 'Again', decision: 'session', decidedBy: 'grant', access, result: { ok: false, code: 401 } },
      { kind: 'access', agent: facts.agent, project: facts.project, entry: entryOf(t), decision: 'revoked', decidedBy: 'person', access },
    ]);
    expect(t.logged()[2]!.ask).toBe(t.logged()[3]!.ask);
    expect(t.store.log.check()).toEqual([]);
  });

  it('shows the requests and uses of a planning agent with its name and project', async () => {
    const t = await setup();
    const id = t.ask('planner', t.entry);
    await t.answer({ id, decision: 'once' });
    const r = t.access.request({ agent: 'planner', entry: t.entry, use: GITHUB, reason: 'To read the API' });
    if (r.state === 'allowed') r.done({ ok: true, code: 200 });
    const rows = t.logged();
    expect(rows.map((e) => [e.decision, e.result])).toEqual([[undefined, undefined], ['once', undefined], ['once', undefined], ['once', { ok: true, code: 200 }]]);
    for (const e of rows) expect(e).toMatchObject({ agent: { id: 'planner', name: 'Plan: add SSO' }, project: { id: 'p1', name: 'Project one' }, startedBy: { kind: 'person' }, entry: entryOf(t) });
  });

  it('gives the last use with the name the agent has now, tells the windows, and says when the agent is gone', async () => {
    const t = await setup();
    const uses = () => t.access.lastUses(desktop).map((u) => VaultLastUse.parse(u));
    await t.give({ how: 'session', entry: t.entry, agent: 'a' });
    const r = t.access.request({ agent: 'a', entry: t.entry, use: GITHUB, reason: 'To push' });
    expect(uses()).toEqual([]);
    t.changed.length = 0;
    if (r.state === 'allowed') r.done({ ok: true });
    expect(t.changed).toEqual([t.entry]);
    t.agents.set('a', { ...t.agents.get('a')!, title: 'Renamed' });
    expect(uses()).toEqual([{ entry: t.entry, at: expect.any(Number), agent: { id: 'a', name: 'Renamed', exists: true } }]);
    t.agents.delete('a');
    expect(uses()).toMatchObject([{ agent: { id: 'a', exists: false } }]);
  });

  it('gives the last use of each access, also after a restart, and which are in use now', async () => {
    const t = await setup();
    const session = await t.give({ how: 'session', entry: t.entry, agent: 'other' });
    const project = await t.give({ how: 'always', entry: t.entry, to: { kind: 'project', id: 'p1', unattended: false }, passphrase: PASS });
    const seen = async (from: Pick<Setup, 'access'> = t) => VaultAccessList.parse(await from.access.listWithOpen(desktop)).access.map(({ id, usedAt, open }) => ({ id, used: usedAt !== undefined, open }));
    expect(await seen()).toEqual([{ id: session.id, used: false }, { id: project.id, used: false }]);

    t.changed.length = 0;
    const r = t.access.request({ agent: 'same', entry: t.entry, use: GITHUB, reason: 'To push' });
    // The windows read the list again when a use begins, not only when it is over.
    expect(t.changed).toEqual([t.entry]);
    if (r.state === 'allowed') r.done({ ok: true });
    t.access.countOpen(() => [session.id]);
    t.access.countOpen(async () => [session.id, 'one-that-ended']);
    t.access.countOpen(() => Promise.reject(new Error('broken')));
    expect(await seen()).toEqual([{ id: session.id, used: false, open: 2 }, { id: project.id, used: true }]);
    await expect(t.access.listWithOpen(ORCHESTRATOR_SENDER)).rejects.toMatchObject({ code: 'forbidden' });

    t.vault.dispose();
    const again = t.start();
    await again.vault.unlock(PASS);
    expect(await seen(again)).toEqual([{ id: project.id, used: true }]);
  });

  it('says of access for a project whether it holds for unattended agents', async () => {
    const t = await setup();
    await t.answer({ id: t.ask('sched', t.entry), decision: 'always', to: { kind: 'project', unattended: true }, passphrase: PASS });
    expect(t.logged()).toMatchObject([
      { agent: { id: 'sched' }, work: { kind: 'schedule', id: 's1', name: 'Nightly' }, startedBy: { kind: 'schedule' } },
      { agent: { id: 'sched' }, project: { id: 'p1' }, decision: 'always', decidedBy: 'person', unattended: true, access: { to: { kind: 'project', id: 'p1', name: 'Project one' } } },
    ]);
    // Given in advance, it is about no agent.
    await t.give({ how: 'always', entry: t.entry, to: { kind: 'project', id: 'p2', unattended: false }, passphrase: PASS });
    expect(t.logged()[2]).toMatchObject({ project: { id: 'p2' }, unattended: false });
    expect(t.logged()[2]).not.toHaveProperty('agent');
  });

  it.each(['once', 'session'] as const)('a use does not join an ask whose %s access was revoked', async (decision) => {
    const t = await setup();
    const first = t.ask('a', t.entry);
    await t.answer({ id: first, decision });
    t.access.revoke(t.list()[0]!.id, desktop);
    const second = t.ask('a', t.entry);
    await t.answer({ id: second, decision });
    const r = t.access.request({ agent: 'a', entry: t.entry, use: GITHUB, reason: 'To push the branch' });
    if (r.state === 'allowed') r.done({ ok: true });
    expect(second).not.toBe(first);
    expect(t.logged().filter((e) => e.result || e.decidedBy === 'grant').map((e) => e.ask)).toEqual([second, second]);
  });

  it('the rows of one ask share its id, up to the use that follows it', async () => {
    const t = await setup();
    const asks = () => t.logged().map((e) => [e.ask, e.decision, e.decidedBy, e.result?.ok]);
    const use = (reason: string) => {
      const r = t.access.request({ agent: 'a', entry: t.entry, use: GITHUB, reason });
      if (r.state === 'allowed') r.done({ ok: true });
    };
    const id = t.ask('a', t.entry);
    t.access.noAnswer(id);
    // Access given meanwhile covers the request: a row says that it is over.
    await t.give({ how: 'session', entry: t.entry, agent: 'a' });
    use('To push the branch');
    const rows = asks();
    expect(rows).toEqual([
      [id, undefined, undefined, undefined],
      [id, 'no-answer', undefined, undefined],
      [undefined, 'session', 'person', undefined],
      [id, 'session', 'grant', undefined],
      [id, 'session', 'grant', undefined],
      [id, 'session', 'grant', true],
    ]);
    // The next use is another one.
    use('To push the branch');
    expect(asks()[7]![0]).not.toBe(id);
    // `vault_ask`, then the use; one with another reason is not what the person or the agent spoke of.
    t.access.ask({ agent: 'a', entry: t.entry, use: GITHUB, reason: 'Soon' });
    use('Other');
    use('Soon');
    const [ahead, , other, , soon] = asks().slice(8).map(([a]) => a);
    expect(other).not.toBe(ahead);
    expect(soon).toBe(ahead);
  });

  it('gives pages with who is in the log and which agents can be opened, and says where it was changed', async () => {
    const t = await setup();
    await t.answer({ id: t.ask('a', t.entry), decision: 'denied' });
    t.ask('auto', t.entry);
    t.agents.delete('auto');
    const read = (q: object = {}) => VaultLogRead.parse(t.access.readLog(VaultLogQuery.parse(q), desktop));
    const all = read();
    expect(all.existing).toEqual(['a']);
    expect(all.agents.map((a) => a.id)).toEqual(['auto', 'a']);
    expect(all.projects).toEqual([{ id: 'p1', name: 'Project one' }]);
    expect(read({ agentId: 'a' }).rows).toHaveLength(2);
    const first = read({ limit: 1 });
    expect(read({ limit: 1, before: first.next }).rows[0]!.seq).toBe(first.rows[0]!.seq - 1);
    expect(t.access.checkLog(desktop)).toEqual({ problems: [] });
    t.d.db.prepare('DELETE FROM vault_log WHERE seq = ?').run(all.rows[1]!.seq);
    expect(t.access.checkLog(desktop).problems).toHaveLength(1);
    for (const look of [() => t.access.readLog(VaultLogQuery.parse({}), ORCHESTRATOR_SENDER), () => t.access.checkLog(ORCHESTRATOR_SENDER)]) expect(codeOf(look)).toBe('forbidden');
  });
});
