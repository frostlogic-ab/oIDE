import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANCELLED_APPROVAL_MESSAGE, LISTED_COMMAND_MAX, summarizeTool, NO_UI_APPROVAL_MESSAGE, type AgentSummary, type OrchestratorEvent, type PermissionAnswer, type PermissionRequest } from '@oide/protocol';
import { openDatabase, VaultStore } from '@oide/store';
import { registerVaultHandlers } from '../handlers/vault.js';
import { IpcRouter, ORCHESTRATOR_SENDER } from '../ipc/router.js';
import type { Services } from './index.js';
import { OrchestratorCommandsService } from './orchestrator-commands.js';
import { VaultAccess } from './vault/access.js';
import { VaultEntries } from './vault/entries.js';
import { VaultPerson } from './vault/person.js';
import { VaultService } from './vault/vault.js';
import { ConfirmationService, PromptApprovals, PromptAnswerRefused } from './orchestrator-approvals.js';
import { OrchestratorService, type OrchestratorDeps } from './orchestrator.js';

const agent = (id: string, over: Partial<AgentSummary> = {}) => ({ id, title: `Agent ${id}`, status: 'needs-permission', createdAt: 1, ...over }) as unknown as AgentSummary;
const request = (requestId: string, agentId: string, over: Partial<PermissionRequest> = {}): PermissionRequest => ({
  requestId,
  agentId,
  toolName: 'Bash',
  input: { command: 'npm test' },
  summary: 'Run npm test',
  suggestedRule: 'Bash(npm test)',
  createdAt: 1_000,
  ...over,
});

function setup(opts: { window?: boolean; seconds?: number; bypass?: boolean; paused?: boolean } = {}) {
  const events: OrchestratorEvent[] = [];
  const tracked: unknown[] = [];
  const spoken: string[] = [];
  const answers: Array<[string, PermissionAnswer]> = [];
  const agents = [agent('agt-1'), agent('agt-orch', { kind: 'orchestrator' } as Partial<AgentSummary>), agent('agt-old', { archived: { at: 1, reason: 'archived-by-user' } } as Partial<AgentSummary>)];
  const pending = new Map<string, PermissionRequest[]>([
    ['agt-1', [request('perm-1', 'agt-1'), request('perm-q', 'agt-1', { toolName: 'AskUserQuestion', summary: 'Questions', suggestedRule: undefined, createdAt: 500, input: { questions: [{ question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] } })]],
    ['agt-orch', [request('perm-own', 'agt-orch')]],
    ['agt-old', [request('perm-old', 'agt-old')]],
  ]);
  let window = opts.window ?? true;
  let bypass = opts.bypass ?? false;
  let paused = opts.paused ?? false;
  const confirmations = new ConfirmationService({
    emit: (e) => events.push(e),
    speak: (line) => spoken.push(line),
    seconds: () => opts.seconds ?? 5,
    hasWindow: () => window,
    bypass: () => bypass,
    paused: () => paused,
    track: (p) => tracked.push(p),
  });
  const approvals = new PromptApprovals({
    supervisor: {
      list: () => agents,
      pendingPermissions: (id) => pending.get(id) ?? [],
      answerPermission: async (id, a) => {
        const list = pending.get(id) ?? [];
        const i = list.findIndex((r) => r.requestId === a.requestId);
        if (i < 0) return false;
        list.splice(i, 1);
        answers.push([id, a]);
        return true;
      },
    },
    confirmations,
    now: () => 3_000,
  });
  const lastConfirm = () => events.filter((e): e is Extract<OrchestratorEvent, { kind: 'confirm' }> => e.kind === 'confirm').at(-1)!;
  return { events, spoken, tracked, answers, pending, confirmations, approvals, lastConfirm, setWindow: (w: boolean) => (window = w), setBypass: (b: boolean) => (bypass = b), setPaused: (p: boolean) => (paused = p) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('voice approvals: what the voice says', () => {
  it("speaks the pill's line, with the title of what it is about", async () => {
    const t = setup();
    const merge = t.confirmations.confirm({ for: 'command', label: 'Merge Fix login into main' });
    const allow = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    expect(t.spoken).toEqual(['Merge Fix login into main', 'Allow Run npm test for Agent agt-1']);
    t.confirmations.cancelAll();
    await Promise.all([merge, allow]);
  });

  it('speaks a line of its own when the caller gives one, and the pill keeps its label', async () => {
    const t = setup();
    const run = t.confirmations.confirm({ for: 'command', label: 'Approve 2 cards for work: "A", "B"', spoken: 'Approve 2 cards for work' });
    expect(t.spoken).toEqual(['Approve 2 cards for work']);
    expect(t.lastConfirm().label).toBe('Approve 2 cards for work: "A", "B"');
    t.confirmations.cancelAll();
    await run;
  });

  it('says nothing when no countdown runs (Bypass, or nobody to see it)', async () => {
    for (const t of [setup({ bypass: true }), setup({ window: false })]) {
      await t.confirmations.confirm({ for: 'command', label: 'Merge work' });
      expect(t.spoken).toEqual([]);
    }
  });
});

describe('voice approvals: Bypass all permissions', () => {
  it("an allow answers another agent's prompt at once, with no pill and no window, tracked as skipped", async () => {
    const t = setup({ bypass: true, window: false });
    expect(await t.approvals.answer({ requestId: 'perm-1', decision: 'allow' })).toEqual({ outcome: 'allowed' });
    expect(t.answers).toEqual([['agt-1', { requestId: 'perm-1', behavior: 'allow', always: false }]]);
    expect(t.events).toEqual([]);
    expect(t.tracked).toEqual([{ outcome: 'skipped', for: 'permission' }]);
  });

  it('turned off again, the next allow waits for its countdown', async () => {
    const t = setup({ bypass: true });
    expect(await t.confirmations.confirm({ for: 'command', label: 'Merge work' })).toBe('allowed');
    t.setBypass(false);
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(t.answers).toEqual([]);
    expect(t.lastConfirm()).toMatchObject({ for: 'permission', seconds: 5 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await out).toEqual({ outcome: 'allowed' });
  });

  it('a call that was already cancelled does not go ahead', async () => {
    const t = setup({ bypass: true });
    expect(await t.confirmations.confirm({ for: 'command', label: 'Merge work', signal: AbortSignal.abort() })).toBe('aborted');
    expect(t.tracked).toEqual([]);
  });
});

describe('a request for the Vault, with Bypass all permissions on', () => {
  it('is neither listed for the orchestrator nor answered by it, in no way it has', async () => {
    vi.useRealTimers();
    const t = setup({ bypass: true });
    const d = openDatabase(':memory:');
    try {
      const store = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
      const vault = new VaultService({ store, changed: () => {}, log: { warn: () => {} } });
      const person = new VaultPerson({ vault, web: false });
      const entries = new VaultEntries({ store, person, changed: () => {} });
      const access = new VaultAccess({
        store,
        person,
        agent: () => ({ title: 'Agent agt-1', live: true, spec: { projectId: 'p1' } }),
        projectName: () => 'Project',
        scheduleName: () => undefined,
        changed: () => {},
        log: { warn: () => {} },
      });
      await vault.create('correct horse battery staple');
      const entry = entries.add({ name: 'Mine', note: '', hosts: ['github.com'], commands: [], value: { kind: 'token', token: 'x' } }).id;
      const ask = () => access.request({ agent: 'agt-1', entry, use: { host: 'github.com' }, reason: 'To push' });
      const asked = ask();
      if (asked.state !== 'waiting') throw new Error('It was allowed.');
      const id = asked.request;

      // prompts_list and prompt_answer: only the two permission prompts are there.
      expect(t.approvals.list().map((p) => p.requestId)).toEqual(['perm-q', 'perm-1']);
      for (const decision of ['allow', 'always', 'deny'] as const) await expect(t.approvals.answer({ requestId: id, decision })).rejects.toThrow(PromptAnswerRefused);

      // oide_invoke, and the same commands if they ever got past it.
      const router = new IpcRouter();
      registerVaultHandlers(router, { vault, vaultPerson: person, vaultEntries: entries, vaultAccess: access } as unknown as Services);
      const dispatched: unknown[] = [];
      const commands = new OrchestratorCommandsService({
        isOrchestrator: () => true,
        bypass: () => true,
        turnFromPerson: () => true,
        confirmations: t.confirmations,
        dispatch: (request: unknown) => {
          dispatched.push(request);
          return router.dispatch(request, ORCHESTRATOR_SENDER);
        },
      } as unknown as ConstructorParameters<typeof OrchestratorCommandsService>[0]);
      const tries = [
        { command: 'vault.listRequests', input: undefined },
        { command: 'vault.answerRequest', input: { id, decision: 'once' } },
        { command: 'vault.answerRequest', input: { id, decision: 'denied' } },
        { command: 'vault.listAccess', input: undefined },
        { command: 'vault.giveAccess', input: { how: 'session', entry, agent: 'agt-1' } },
      ];
      for (const x of tries) {
        expect(await commands.invoke({ agentId: 'agt-orch' }, x)).toMatchObject({ ok: false, error: { message: expect.stringContaining("The Vault is the person's alone") } });
        expect(await router.dispatch(x, ORCHESTRATOR_SENDER)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      }
      expect(dispatched).toEqual([]);
      expect(ask()).toEqual(asked);
    } finally {
      d.close();
    }
  });
});

describe('voice approvals: prompt_answer', () => {
  it('an allow goes ahead only after the countdown', async () => {
    const t = setup();
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.lastConfirm()).toMatchObject({ kind: 'confirm', for: 'permission', label: 'Allow Run npm test for Agent agt-1', seconds: 5 });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(t.answers).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(await out).toEqual({ outcome: 'allowed' });
    expect(t.answers).toEqual([['agt-1', { requestId: 'perm-1', behavior: 'allow', always: false }]]);
    expect(t.events.at(-1)).toEqual({ kind: 'confirm-ended', id: t.lastConfirm().id, outcome: 'allowed' });
    expect(t.tracked).toEqual([{ outcome: 'allowed', for: 'permission' }]);
  });

  it("the pill's Cancel during it denies the prompt", async () => {
    const t = setup();
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.confirmations.answer(t.lastConfirm().id, 'cancel')).toBe(true);
    expect(await out).toEqual({ outcome: 'cancelled' });
    expect(t.answers).toEqual([['agt-1', { requestId: 'perm-1', behavior: 'deny', message: CANCELLED_APPROVAL_MESSAGE }]]);
    expect(t.events.at(-1)).toMatchObject({ kind: 'confirm-ended', outcome: 'cancelled' });
    // An id that already ended is refused.
    expect(t.confirmations.answer(t.lastConfirm().id, 'now')).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.answers).toHaveLength(1);
  });

  it('a spoken "stop" during it denies, matched on the transcript', async () => {
    const t = setup();
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.confirmations.hear('I know')).toBe(false);
    expect(t.confirmations.hear('Stop!')).toBe(true);
    expect(await out).toEqual({ outcome: 'cancelled' });
    expect(t.answers[0]![1]).toMatchObject({ behavior: 'deny' });
    // With no countdown running, a cancel word does nothing here.
    expect(t.confirmations.hear('stop')).toBe(false);
  });

  it('Now goes ahead at once', async () => {
    const t = setup({ seconds: 15 });
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'always' });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.lastConfirm()).toMatchObject({ label: 'Always allow Run npm test for Agent agt-1', seconds: 15 });
    expect(t.confirmations.answer(t.lastConfirm().id, 'now')).toBe(true);
    expect(await out).toEqual({ outcome: 'always' });
    expect(t.answers).toEqual([['agt-1', { requestId: 'perm-1', behavior: 'allow', always: true }]]);
  });

  it('with no window and no voice session it is denied at once (denied-no-ui)', async () => {
    const t = setup({ window: false });
    expect(await t.approvals.answer({ requestId: 'perm-1', decision: 'allow' })).toEqual({ outcome: 'denied-no-ui' });
    expect(t.events).toEqual([]);
    expect(t.answers).toEqual([['agt-1', { requestId: 'perm-1', behavior: 'deny', message: NO_UI_APPROVAL_MESSAGE }]]);
    expect(t.tracked).toEqual([{ outcome: 'denied-no-ui', for: 'permission' }]);
  });

  it('a countdown whose last window goes away ends denied-no-ui, not allowed; one with a window again is allowed', async () => {
    const t = setup();
    const gone = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(2_000);
    t.setWindow(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await gone).toEqual({ outcome: 'denied-no-ui' });
    expect(t.answers).toEqual([['agt-1', { requestId: 'perm-1', behavior: 'deny', message: NO_UI_APPROVAL_MESSAGE }]]);
    expect(t.events.at(-1)).toEqual({ kind: 'confirm-ended', id: t.lastConfirm().id, outcome: 'denied-no-ui' });
    expect(t.tracked).toEqual([{ outcome: 'denied-no-ui', for: 'permission' }]);

    t.setWindow(true);
    const kept = t.confirmations.confirm({ for: 'command', label: 'Merge work' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await kept).toBe('allowed');
  });

  it('when the last window goes away, a voice session still shows it until that ends too', async () => {
    const t = setup();
    t.confirmations.setVoiceSession(true);
    const heard = t.confirmations.confirm({ for: 'command', label: 'Merge work' });
    t.setWindow(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await heard).toBe('allowed');
    const lost = t.confirmations.confirm({ for: 'command', label: 'Merge work' });
    t.confirmations.setVoiceSession(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await lost).toBe('denied-no-ui');
  });

  it('a voice session shows it with no window', async () => {
    const t = setup({ window: false });
    t.confirmations.setVoiceSession(true);
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await out).toEqual({ outcome: 'allowed' });
  });

  describe('while notifications are paused (Do not disturb): the line is not spoken', () => {
    it('with no window, an open voice session does not show it: denied-no-ui at once', async () => {
      const t = setup({ window: false, paused: true });
      t.confirmations.setVoiceSession(true);
      expect(await t.approvals.answer({ requestId: 'perm-1', decision: 'allow' })).toEqual({ outcome: 'denied-no-ui' });
      expect(t.events).toEqual([]);
      expect(t.answers).toEqual([['agt-1', { requestId: 'perm-1', behavior: 'deny', message: NO_UI_APPROVAL_MESSAGE }]]);
    });

    it('with a window the pill shows, runs out, and can be cancelled by a click or a spoken "cancel"', async () => {
      const t = setup({ paused: true });
      const ran = t.confirmations.confirm({ for: 'command', label: 'Merge work' });
      expect(t.lastConfirm()).toMatchObject({ label: 'Merge work', seconds: 5 });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await ran).toBe('allowed');
      const clicked = t.confirmations.confirm({ for: 'command', label: 'Merge work' });
      t.confirmations.answer(t.lastConfirm().id, 'cancel');
      expect(await clicked).toBe('cancelled');
      const spoken = t.confirmations.confirm({ for: 'command', label: 'Merge work' });
      expect(t.confirmations.hear('Cancel.')).toBe(true);
      expect(await spoken).toBe('cancelled');
    });

    it('a pause that starts during a countdown with no window ends it denied-no-ui when it runs out', async () => {
      const t = setup({ window: false });
      t.confirmations.setVoiceSession(true);
      const out = t.confirmations.confirm({ for: 'command', label: 'Merge work' });
      await vi.advanceTimersByTimeAsync(1_000);
      t.setPaused(true);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await out).toBe('denied-no-ui');
      expect(t.events.at(-1)).toMatchObject({ kind: 'confirm-ended', outcome: 'denied-no-ui' });
      expect(t.tracked).toEqual([{ outcome: 'denied-no-ui', for: 'command' }]);
    });
  });

  it('deny goes straight through, with no countdown', async () => {
    const t = setup();
    expect(await t.approvals.answer({ requestId: 'perm-1', decision: 'deny' })).toEqual({ outcome: 'denied' });
    expect(t.events).toEqual([]);
    expect(t.answers).toEqual([['agt-1', { requestId: 'perm-1', behavior: 'deny', message: 'Denied by the person, through the orchestrator.' }]]);
  });

  it('a prompt answered elsewhere during the countdown ends it as gone', async () => {
    const t = setup();
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(1_000);
    t.pending.set('agt-1', []);
    t.approvals.resolved('perm-1');
    expect(await out).toEqual({ outcome: 'gone' });
    expect(t.events.at(-1)).toMatchObject({ kind: 'confirm-ended', outcome: 'cancelled' });
    expect(t.answers).toEqual([]);
  });

  it('the MCP call cancelled by the CLI ends the countdown without an answer', async () => {
    const t = setup();
    const abort = new AbortController();
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' }, abort.signal);
    await vi.advanceTimersByTimeAsync(1_000);
    abort.abort();
    expect(await out).toEqual({ outcome: 'gone' });
    expect(t.answers).toEqual([]);
  });

  it('questions need answers by question text, and go through the countdown', async () => {
    const t = setup();
    await expect(t.approvals.answer({ requestId: 'perm-q', decision: 'allow' })).rejects.toBeInstanceOf(PromptAnswerRefused);
    await expect(t.approvals.answer({ requestId: 'perm-q', decision: 'allow', answers: { 'Another question?': 'x' } })).rejects.toThrow(/answers keyed/);
    await expect(t.approvals.answer({ requestId: 'perm-q', decision: 'always', answers: { 'Which database?': 'SQLite' } })).rejects.toThrow(/Always is not offered/);
    const out = t.approvals.answer({ requestId: 'perm-q', decision: 'allow', answers: { 'Which database?': 'SQLite' } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await out).toEqual({ outcome: 'allowed' });
    expect(t.answers).toEqual([['agt-1', { requestId: 'perm-q', behavior: 'allow', always: false, updatedInput: { answers: { 'Which database?': 'SQLite' } } }]]);
  });

  it("refuses an unknown id, the orchestrator's own prompts and archived agents' prompts", async () => {
    const t = setup();
    for (const id of ['perm-nope', 'perm-own', 'perm-old']) await expect(t.approvals.answer({ requestId: id, decision: 'deny' }), id).rejects.toThrow(/No pending prompt/);
  });
});

describe('voice approvals: prompts_list', () => {
  it("lists the other agents' prompts, oldest first, with the questions and the rule Always saves", () => {
    const t = setup();
    expect(t.approvals.list()).toEqual([
      { requestId: 'perm-q', agentId: 'agt-1', agent: 'Agent agt-1', kind: 'question', summary: 'Questions', toolName: 'AskUserQuestion', questions: [{ question: 'Which database?', options: ['Postgres', 'SQLite'] }], waitingMs: 2_500 },
      { requestId: 'perm-1', agentId: 'agt-1', agent: 'Agent agt-1', kind: 'permission', summary: 'Run npm test', command: 'npm test', toolName: 'Bash', suggestedRule: 'Bash(npm test)', waitingMs: 2_000 },
    ]);
  });
});

describe('voice approvals: all of a command', () => {
  const LONG = `echo ${'a'.repeat(400)} && rm -rf /srv/data`;
  const TWO_LINES = 'uptime #\n  sudo rm -rf /srv/data\n';
  const server = { entry: 'key', host: 'web.example.com', user: 'deploy', reason: 'To look' };
  const tools: Array<[string, (command: string) => unknown, string]> = [
    ['Bash', (command) => ({ command, description: 'Look' }), ''],
    ['PowerShell', (command) => ({ command }), ''],
    ['run_command', (CommandLine) => ({ CommandLine, Cwd: '/repo' }), ''],
    ['mcp__oide__vault_ssh', (command) => ({ ...server, command }), 'deploy@web.example.com:22\n'],
    ['mcp_oide_vault_ssh', (command) => ({ ...server, port: 2222, command }), 'deploy@web.example.com:2222\n'],
  ];
  const asked = (toolName: string, input: unknown) => {
    const t = setup();
    t.pending.set('agt-1', [request('perm-c', 'agt-1', { toolName, input, summary: summarizeTool(toolName, input), suggestedRule: undefined })]);
    return t;
  };

  it.each(tools)('%s: the countdown and prompts_list have every line of it, and the voice says the short line', async (toolName, input, before) => {
    for (const command of [LONG, TWO_LINES]) {
      const t = asked(toolName, input(command));
      expect(t.approvals.list()[0]).toMatchObject({ requestId: 'perm-c', command: before + command });
      expect(t.approvals.list()[0]).not.toHaveProperty('commandNotShown');
      const out = t.approvals.answer({ requestId: 'perm-c', decision: 'allow' });
      const { label, command: shown } = t.lastConfirm();
      expect(shown).toBe(before + command);
      expect(label).toBe(`Allow ${summarizeTool(toolName, input(command))} for Agent agt-1`);
      expect(t.spoken).toEqual([label]);
      t.confirmations.cancelAll();
      expect(await out).toEqual({ outcome: 'cancelled' });
    }
  });

  it('prompts_list says how much of a very long one it leaves out; the countdown leaves out nothing', async () => {
    const command = 'x'.repeat(LISTED_COMMAND_MAX + 7);
    const t = asked('Bash', { command });
    expect(t.approvals.list()[0]).toMatchObject({ command: command.slice(7), commandNotShown: 7 });
    const out = t.approvals.answer({ requestId: 'perm-c', decision: 'allow' });
    expect(t.lastConfirm().command).toBe(command);
    t.confirmations.cancelAll();
    await out;
  });

  it('another tool, a question and a command of oIDE have the line alone', async () => {
    const t = asked('Edit', { file_path: 'src/x.ts', command: 'not a command' });
    const edit = t.approvals.answer({ requestId: 'perm-c', decision: 'allow' });
    expect(t.lastConfirm()).toEqual({ kind: 'confirm', id: expect.any(String), for: 'permission', label: 'Allow Edit src/x.ts for Agent agt-1', seconds: 5 });
    expect(t.approvals.list()[0]).not.toHaveProperty('command');
    const merge = t.confirmations.confirm({ for: 'command', label: 'Merge work' });
    expect(t.lastConfirm()).not.toHaveProperty('command');
    t.confirmations.cancelAll();
    await Promise.all([edit, merge]);

    const q = setup();
    const answered = q.approvals.answer({ requestId: 'perm-q', decision: 'allow', answers: { 'Which database?': 'SQLite' } });
    expect(q.lastConfirm()).not.toHaveProperty('command');
    q.confirmations.cancelAll();
    await answered;
  });
});

describe('voice approvals: the orchestrator hears a cancel word', () => {
  function service(confirmations: ConfirmationService) {
    const sent: unknown[] = [];
    const d: OrchestratorDeps = {
      supervisor: { list: () => [], get: () => undefined, send: (_id, m) => void sent.push(m), sendOrHold: () => 'held', stop: async () => undefined, pause: async () => undefined, resume: async () => undefined },
      spawn: async () => {
        throw new Error('no spawn in this test');
      },
      settings: () => ({ orchestrator: { voiceMode: 'local', presentation: 'drive', speakReplies: true, voice: null } }) as never,
      homeProject: () => 'home',
      emit: () => undefined,
      confirmations,
    };
    return { s: new OrchestratorService(d), sent };
  }

  it('cancels the countdown with no model turn, and words that only cancel go no further', async () => {
    const t = setup();
    const { s } = service(t.confirmations);
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(1_000);
    // Only cancel words: used up here (no start, no message to the orchestrator).
    await s.send('wait, wait!', 'voice');
    expect(await out).toEqual({ outcome: 'cancelled' });
  });

  it('stop cancels every countdown', async () => {
    const t = setup();
    const { s } = service(t.confirmations);
    const out = t.approvals.answer({ requestId: 'perm-1', decision: 'allow' });
    await vi.advanceTimersByTimeAsync(1_000);
    await s.stop();
    expect(await out).toEqual({ outcome: 'cancelled' });
  });
});
