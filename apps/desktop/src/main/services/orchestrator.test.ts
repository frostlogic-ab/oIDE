import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ClaudeCliDriver, Supervisor, type DriverStartOptions, type EventSink, type SettingsProvider, type WorktreeProvider } from '@oide/agent-core';
import { OideMcpServer } from '@oide/mcp-server';
import { CliInfo, Settings, type AgentEvent, type AgentSpecInput, type AgentSummary, type OrchestratorEvent } from '@oide/protocol';
import { ORCHESTRATOR_HELLO, OrchestratorService, toolLine, type OrchestratorDeps } from './orchestrator.js';

const FAKE_CLAUDE = fileURLToPath(new URL('../../../../../tools/fake-claude/bin/fake-claude.mjs', import.meta.url));
const fakeCli = CliInfo.parse({ found: true, path: FAKE_CLAUDE, version: '2.1.325', inTestedRange: true, features: {} });

const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

async function waitFor<T>(fn: () => T | undefined | false, what: string, ms = 15_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/**
 * Main's orchestrator service on a real Supervisor, driving fake-claude through oIDE's MCP server (the permission
 * prompts). Worktrees: the orchestrator gets an empty scratch folder, builders a temp folder, as main's provider does.
 */
async function harness(opts: { maxRunning?: number; restore?: Array<{ spec: AgentSpecInput; summary: AgentSummary }>; voice?: OrchestratorDeps['voice'] } = {}) {
  const settings = Settings.parse({
    claude: { defaultMode: 'default', allowBypass: false },
    models: {},
    agents: { maxRunning: opts.maxRunning ?? 3, notifications: {} },
    permissions: {},
    ui: {},
    orchestrator: { enabled: true, model: 'sonnet' },
  });
  const mcp = new OideMcpServer({ appDataDir: tempDir('oide-orch-app-') });
  await mcp.start();
  const scratch = tempDir('oide-orch-');
  const worktrees: WorktreeProvider = {
    create: async ({ agentId, spec }) => {
      if (spec.kind === 'orchestrator') {
        const path = join(scratch, agentId);
        mkdirSync(path, { recursive: true });
        return { path };
      }
      return { path: tempDir('oide-orch-wt-'), branch: `oide/${agentId}`, baseRef: 'main' };
    },
  };
  const events: AgentEvent[] = [];
  const saved = new Map<string, AgentSummary>();
  const sink: EventSink = { append: (e) => void events.push(e), saveSummary: (s) => void saved.set(s.id, s) };
  const provider: SettingsProvider = {
    get: () => settings,
    cli: () => fakeCli,
    project: () => ({ path: '/repo', name: 'repo', trusted: true, rules: { allow: [], deny: [] } }),
  };
  const launches: Array<{ agentId: string; args: string[] }> = [];
  const real = new ClaudeCliDriver();
  const driver = {
    start: (s: Parameters<ClaudeCliDriver['start']>[0], o?: DriverStartOptions) => {
      if (o) launches.push({ agentId: o.agentId, args: o.launch.args });
      return real.start(s, o);
    },
  };
  const sup = new Supervisor({ worktrees, sink, settings: provider, broker: mcp, driver });
  if (opts.restore) sup.restore(opts.restore.map((r) => ({ spec: r.spec as never, summary: r.summary })));
  const pushed: OrchestratorEvent[] = [];
  const tracked: Array<[string, Record<string, unknown>]> = [];
  const svc = new OrchestratorService({
    supervisor: sup,
    spawn: async (spec) => (await sup.spawn(spec))[0]!,
    settings: () => settings,
    homeProject: () => 'p1',
    emit: (e) => void pushed.push(e),
    track: (name, props) => void tracked.push([name, props]),
    restartDelayMs: 0,
    ...(opts.voice ? { voice: opts.voice } : {}),
  });
  sup.on('summary', (s) => svc.onSummary(s));
  sup.on('event', (e) => svc.onEvent(e));
  cleanups.push(async () => {
    svc.dispose();
    await sup.shutdown();
    await mcp.close();
  });
  const orchestrators = () => sup.list().filter((a) => a.kind === 'orchestrator');
  const statusOf = (id: string, s: string) => waitFor(() => sup.get(id)?.status === s && sup.get(id), `${id} → ${s} (now ${sup.get(id)?.status})`);
  const idle = () => waitFor(() => svc.status().state === 'idle' && svc.status(), `orchestrator idle (now ${svc.status().state})`);
  const userTexts = (id: string) => events.filter((e): e is Extract<AgentEvent, { type: 'user-text' }> => e.agentId === id && e.type === 'user-text').map((e) => e.text);
  return { sup, mcp, settings, svc, events, saved, pushed, tracked, launches, orchestrators, statusOf, idle, userTexts };
}

const builder = (patch: Partial<AgentSpecInput> = {}): AgentSpecInput => ({
  projectId: 'p1',
  title: 'Build the login',
  goal: '[fake-scenario:permission] Build the login.',
  mode: 'default',
  strategy: { kind: 'single', lead: { model: 'sonnet' } },
  ...patch,
});

describe('OrchestratorService with fake-claude (ADR 0059)', { timeout: 20_000 }, () => {
  it('starting twice keeps one agent, in its scratch folder, with the orchestrator contract', async () => {
    const h = await harness();
    await Promise.all([h.svc.start(), h.svc.start()]);
    await h.svc.start();
    expect(h.orchestrators()).toHaveLength(1);
    const status = await h.idle();
    const [a] = h.orchestrators();
    expect(status.agentId).toBe(a!.id);
    expect(a!.workIn).toBe('artifact-folder');
    expect(h.userTexts(a!.id)).toEqual([ORCHESTRATOR_HELLO]);
    // Its system prompt is the orchestrator's contract, not a builder's.
    const args = h.launches.find((l) => l.agentId === a!.id)!.args;
    expect(args[args.indexOf('--append-system-prompt') + 1]).toMatch(/^You are oIDE's orchestrator/);
    // Untrusted settings: oIDE's MCP server only, whatever its home project.
    expect(args).toContain('--strict-mcp-config');
    // Its reply reached the window; the turn was not the person's (no orchestrator_turn).
    expect(h.pushed.some((e) => e.kind === 'reply' && e.text.startsWith('Hello from fake-claude'))).toBe(true);
    expect(h.tracked.map(([n]) => n)).toEqual(['orchestrator_started']);
    // Again once idle: still one.
    await h.svc.start();
    expect(h.orchestrators()).toHaveLength(1);
  });

  it('never counts toward Max running, while an agent it starts does', async () => {
    const h = await harness({ maxRunning: 1 });
    // Its first turn waits on a permission prompt: a turn under way.
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'voice');
    const orch = h.orchestrators()[0]!;
    await h.statusOf(orch.id, 'needs-permission');
    expect(h.svc.status().state).toBe('needs-you');
    expect(h.sup.runningCount()).toBe(0);
    // An agent it starts takes the one slot: it starts at once, and the next one queues behind it.
    const [b1] = await h.sup.spawn(builder({ startedBy: orch.id }));
    await h.statusOf(b1!.id, 'needs-permission');
    expect(h.sup.runningCount()).toBe(1);
    const [b2] = await h.sup.spawn(builder({ startedBy: orch.id, title: 'Build the signup' }));
    expect(h.sup.get(b2!.id)!.status).toBe('queued');
    // The person's words reach the orchestrator although every slot is taken.
    const prompt = h.sup.get(orch.id)!.pendingPermission!;
    await h.sup.answerPermission(orch.id, { requestId: prompt.requestId, behavior: 'allow', always: false });
    await h.idle();
    await h.svc.send('And the lint?', 'text');
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.includes('You said: And the lint?')), 'the reply to the second request');
    expect(h.sup.get(b2!.id)!.status).toBe('queued');
  });

  it('text sent mid-turn arrives in the next turn, as the person’s message', async () => {
    const h = await harness();
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'voice');
    const orch = h.orchestrators()[0]!;
    const s = await h.statusOf(orch.id, 'needs-permission');
    await h.svc.send('Then open the board.', 'voice');
    await h.svc.send('And the login design.', 'text');
    // Nothing reached the CLI mid-turn.
    expect(h.userTexts(orch.id)).toEqual(['[fake-scenario:permission] Run the tests.']);
    expect(h.pushed.some((e) => e.kind === 'activity' && e.text === 'Bash')).toBe(true);
    await h.sup.answerPermission(orch.id, { requestId: s.pendingPermission!.requestId, behavior: 'allow', always: false });
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.includes('You said: Then open the board.')), 'the next turn');
    // Both waited, then went out together as one message once the first turn's result was in.
    const firstResult = h.events.findIndex((e) => e.agentId === orch.id && e.type === 'result');
    const next = h.events.findIndex((e) => e.agentId === orch.id && e.type === 'user-text' && e.text === 'Then open the board.\n\nAnd the login design.');
    expect(firstResult).toBeGreaterThan(-1);
    expect(next).toBeGreaterThan(firstResult);
    const sent = h.events[next] as Extract<AgentEvent, { type: 'user-text' }>;
    expect(sent.origin).toBeUndefined();
    expect(sent.notice).toBeUndefined();
    await h.idle();
    expect(h.tracked.filter(([n]) => n === 'orchestrator_turn').map(([, p]) => p)).toEqual([
      { source: 'voice', tools: '1' },
      { source: 'text', tools: '0' },
    ]);
  });

  it('"stop" ends the running turn instead of waiting for it', async () => {
    const h = await harness();
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'voice');
    const orch = h.orchestrators()[0]!;
    await h.statusOf(orch.id, 'needs-permission');
    await h.svc.send('Then open the board.', 'voice');
    await h.svc.send('Stop.', 'voice');
    await h.idle();
    expect(h.mcp.pendingRequests(orch.id)).toEqual([]);
    expect(h.userTexts(orch.id)).toEqual(['[fake-scenario:permission] Run the tests.']);
  });

  /** Voice out (ADR 0061), recorded: what main asks it to speak, ack and stop. */
  const recordVoice = () => {
    const calls: Array<[string, string?]> = [];
    const voice: NonNullable<OrchestratorDeps['voice']> = {
      reply: async (text) => void calls.push(['reply', text]),
      ack: () => void calls.push(['ack']),
      stop: (reason) => (calls.push(['stop', reason]), true),
      prewarm: async () => undefined,
    };
    return { voice, calls, of: (kind: string) => calls.filter(([k]) => k === kind) };
  };

  it('speaks the final reply of each turn the person asked for (never its hello), and acks a voice request', async () => {
    const v = recordVoice();
    const h = await harness({ voice: v.voice });
    await h.svc.start();
    await h.idle();
    // oIDE's hello turn is not spoken.
    expect(v.of('reply')).toEqual([]);
    await h.svc.send('Hello.', 'voice');
    await waitFor(() => v.of('reply').length === 1, 'the spoken reply');
    expect(v.of('reply')[0]![1]).toContain('You said: Hello.');
    expect(v.of('ack')).toHaveLength(1);
    // A typed request is answered aloud too, with no earcon.
    await h.idle();
    await h.svc.send('Open the board.', 'text');
    await waitFor(() => v.of('reply').length === 2, 'the second spoken reply');
    expect(v.of('ack')).toHaveLength(1);
  });

  it('"stop" stops the speech as well as the running turn', async () => {
    const v = recordVoice();
    const h = await harness({ voice: v.voice });
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'voice');
    const orch = h.orchestrators()[0]!;
    await h.statusOf(orch.id, 'needs-permission');
    await h.svc.send('Cancel.', 'voice');
    await h.idle();
    expect(v.of('stop')).toEqual([['stop', 'voice']]);
    expect(h.mcp.pendingRequests(orch.id)).toEqual([]);
    // Said while idle, "stop" still silences it, and starts no turn.
    await h.svc.send('stop', 'voice');
    expect(v.of('stop')).toHaveLength(2);
    expect(h.userTexts(orch.id)).toEqual(['[fake-scenario:permission] Run the tests.']);
  });

  it('Esc twice (interruptTurn) stops speaking and interrupts the turn; nothing of that turn is spoken', async () => {
    const v = recordVoice();
    const h = await harness({ voice: v.voice });
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'text');
    const orch = h.orchestrators()[0]!;
    await h.statusOf(orch.id, 'needs-permission');
    await h.svc.interruptTurn('esc');
    await h.idle();
    expect(v.of('stop')).toEqual([['stop', 'esc']]);
    expect(h.mcp.pendingRequests(orch.id)).toEqual([]);
    expect(v.of('reply')).toEqual([]);
    // Idle: it only stops speaking; no turn is started.
    await h.svc.interruptTurn('esc');
    expect(v.of('stop')).toHaveLength(2);
    expect(h.userTexts(orch.id)).toHaveLength(1);
  });

  it('resumes the same session after an oIDE restart', async () => {
    const first = await harness();
    await first.svc.send('Hello.', 'text');
    await first.idle();
    const orch = first.orchestrators()[0]!;
    const sessionId = first.sup.get(orch.id)!.sessionId!;
    const spec = first.sup.spec(orch.id)!;
    await first.sup.shutdown();
    const summary = first.saved.get(orch.id)!;

    const second = await harness({ restore: [{ spec, summary }] });
    await second.svc.start();
    expect(second.orchestrators().map((a) => a.id)).toEqual([orch.id]);
    await second.svc.send('Are you there?', 'text');
    // fake-claude answers the first turn of a resumed session with its session id.
    await waitFor(() => second.pushed.some((e) => e.kind === 'reply' && e.text === `Resumed session ${sessionId}.`), 'the reply after the restart');
    expect(second.userTexts(orch.id)).toEqual(['Are you there?']);
    const args = second.launches.find((l) => l.agentId === orch.id)!.args;
    expect(args[args.indexOf('--resume') + 1]).toBe(sessionId);
    expect(second.tracked.map(([n]) => n)).not.toContain('orchestrator_started');
  }, 30_000);

  it('stop ends its CLI and keeps the session; the next start resumes it', async () => {
    const h = await harness();
    await h.svc.start();
    await h.idle();
    const id = h.orchestrators()[0]!.id;
    expect((await h.svc.stop()).state).toBe('off');
    expect(h.sup.get(id)!.status).toBe('stopped');
    await h.svc.start();
    await h.idle();
    expect(h.orchestrators().map((a) => a.id)).toEqual([id]);
    expect(h.launches.filter((l) => l.agentId === id).map((l) => l.args.includes('--resume'))).toEqual([false, true]);
  });
});

describe('toolLine', () => {
  it('names the tool without its MCP prefix, and the command an oide_invoke runs; never other input', () => {
    expect(toolLine('mcp__oide__oide_invoke', { command: 'agents.spawn', input: { goal: 'secret' } })).toBe('oide_invoke agents.spawn');
    expect(toolLine('mcp__oide__oide_invoke', { command: 'rm -rf /' })).toBe('oide_invoke');
    expect(toolLine('mcp__oide__artifacts_read', { id: 'x' })).toBe('artifacts_read');
    expect(toolLine('Bash', { command: 'npm test' })).toBe('Bash');
  });
});

describe("OrchestratorService.notify: oIDE's event notices", () => {
  const notice = { kind: 'oide-notice' as const, notice: 'event' as const, events: [{ kind: 'finished' as const, at: 1, agent: { agentId: 'a', title: 'Design' } }] };
  function fake(status: AgentSummary['status'] | undefined) {
    const calls: Array<[string, string]> = [];
    const orch = status ? ({ id: 'o1', kind: 'orchestrator', status, createdAt: 1, title: 'Orchestrator' } as AgentSummary) : undefined;
    const pushed: OrchestratorEvent[] = [];
    const svc = new OrchestratorService({
      supervisor: {
        list: () => (orch ? [orch] : []),
        get: (id) => (id === orch?.id ? orch : undefined),
        send: (id) => void calls.push(['send', id]),
        sendOrHold: (id) => {
          calls.push(['sendOrHold', id]);
          return status === 'running' ? 'now' : 'held';
        },
        stop: async () => undefined,
        pause: async () => undefined,
        resume: async () => undefined,
      },
      spawn: async () => {
        throw new Error('no spawn');
      },
      settings: () => Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator: { enabled: true } }),
      homeProject: () => 'p1',
      emit: (e) => void pushed.push(e),
    });
    return { svc, calls, pushed };
  }

  it('off: nothing is sent', () => {
    const { svc, calls } = fake('has-question');
    expect(svc.notify(notice)).toBe('off');
    expect(calls).toEqual([]);
  });

  it('mid-turn through sendOrHold; idle, it is woken with the notice as its next turn', async () => {
    const running = fake('running');
    await running.svc.start();
    expect(running.svc.busy()).toBe(true);
    expect(running.svc.notify(notice)).toBe('now');
    expect(running.calls).toEqual([['sendOrHold', 'o1']]);

    const prompt = fake('needs-permission');
    await prompt.svc.start();
    expect(prompt.svc.notify(notice)).toBe('held');

    const idle = fake('has-question');
    await idle.svc.start();
    expect(idle.svc.busy()).toBe(false);
    expect(idle.svc.notify(notice)).toBe('woke');
    expect(idle.calls).toEqual([['send', 'o1']]);
  });

  it('a reply of only NOTHING_TO_SAY is neither shown nor spoken', async () => {
    const { svc, pushed } = fake('has-question');
    await svc.start();
    const ev = (text: string) => ({ type: 'assistant-text', agentId: 'o1', seq: 1, ts: 1, text }) as AgentEvent;
    svc.onEvent(ev('NOTHING_TO_SAY'));
    svc.onEvent(ev(' nothing_to_say. '));
    svc.onEvent(ev('The landing page design is ready. Want me to open it?'));
    expect(pushed.filter((e) => e.kind === 'reply').map((e) => (e as { text: string }).text)).toEqual(['The landing page design is ready. Want me to open it?']);
  });
});
