import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentReducer, ClaudeCliDriver, createSummary, oideNoticeSummary, parseTranscript, Supervisor, type DriverStartOptions, type EventSink, type SettingsProvider, type WorktreeProvider } from '@oide/agent-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OideMcpServer } from '@oide/mcp-server';
import { AGENT_GOAL_MAX, CliInfo, ORCHESTRATOR_HOME_ID, ORCHESTRATOR_SEND_MAX, orchestratorKeptBlock, Settings, type AgentEvent, type UserMessage, type AgentSpecInput, type AgentSummary, type OrchestratorEvent } from '@oide/protocol';
import { openStore } from '@oide/store';
import { ORCHESTRATOR_HELLO, ORCHESTRATOR_RESTART_NOTE, OrchestratorService, toolLine, type AskedIn, type OrchestratorDeps } from './orchestrator.js';
import { RENEWAL } from './orchestrator-context.js';
import { OrchestratorHandedOff } from './orchestrator-handed-off.js';
import { OrchestratorHandoverService } from './orchestrator-handover.js';
import { BATCH_MS, OrchestratorHeardService } from './orchestrator-heard.js';
import { OrchestratorLiveState } from './orchestrator-live-state.js';

const FAKE_CLAUDE = fileURLToPath(new URL('../../../../../tools/fake-claude/bin/fake-claude.mjs', import.meta.url));
const fakeCli = CliInfo.parse({ found: true, path: FAKE_CLAUDE, version: '2.1.325', inTestedRange: true, features: {} });

/** Replays real `codex app-server` recordings: it answers with what Codex said then, whatever it is asked. */
const CODEX_REPLAY = fileURLToPath(new URL('../../../../../tools/codex-fixtures/bin/codex-replay.mjs', import.meta.url));
const codexCli = CliInfo.parse({ provider: 'codex', found: true, path: CODEX_REPLAY, version: '0.172.0', inTestedRange: true, signedIn: 'yes' });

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
async function harness(opts: { maxRunning?: number; restore?: Array<{ spec: AgentSpecInput; summary: AgentSummary }>; voice?: OrchestratorDeps['voice']; nudgeMs?: number; deps?: Partial<OrchestratorDeps> } = {}) {
  const settings = Settings.parse({
    claude: { defaultMode: 'default', allowBypass: false },
    models: {},
    agents: { maxRunning: opts.maxRunning ?? 3, notifications: {} },
    permissions: {},
    ui: {},
    orchestrator: { enabled: true, model: 'sonnet' },
  });
  let kindOf = (_id: string): string | undefined => undefined;
  const mcp = new OideMcpServer({
    appDataDir: tempDir('oide-orch-app-'),
    orchestratorCommands: { isOrchestrator: (id) => kindOf(id) === 'orchestrator', list: () => ({ areas: [], note: '' }), invoke: async () => ({ ok: true, value: { text: 'secret '.repeat(5_000) } }) },
  });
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
  /** Set: every launch fails before its process starts, as when oIDE does not find the CLI. */
  const launchFails: { with?: string | undefined; codex?: string | undefined } = {};
  const provider: SettingsProvider = {
    get: () => settings,
    cli: () => {
      if (launchFails.with) throw new Error(launchFails.with);
      return fakeCli;
    },
    providerCli: () => {
      if (launchFails.codex) throw new Error(launchFails.codex);
      return codexCli;
    },
    project: () => ({ path: '/repo', name: 'repo', trusted: true, rules: { allow: [], deny: [] } }),
    orchestratorBypass: () => settings.orchestrator.bypassApprovals,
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
  kindOf = (id) => sup.spec(id)?.kind;
  if (opts.restore) sup.restore(opts.restore.map((r) => ({ spec: r.spec as never, summary: r.summary })));
  const pushed: OrchestratorEvent[] = [];
  const tracked: Array<[string, Record<string, unknown>]> = [];
  const svc = new OrchestratorService({
    supervisor: sup,
    spawn: async (spec) => (await sup.spawn(spec))[0]!,
    settings: () => settings,
    homeProject: () => ORCHESTRATOR_HOME_ID,
    emit: (e) => void pushed.push(e),
    track: (name, props) => void tracked.push([name, props]),
    restartDelayMs: 0,
    clearResults: () => mcp.clearResults(),
    ...(opts.voice ? { voice: opts.voice } : {}),
    ...(opts.nudgeMs !== undefined ? { nudgeMs: opts.nudgeMs } : {}),
    ...opts.deps,
  });
  /** How full its context is from its next call on, as the reducer would read it from a real CLI. */
  const fill = { tokens: 0 };
  sup.on('event', (e) => {
    if (e.type === 'usage' && fill.tokens && sup.get(e.agentId)?.kind === 'orchestrator') sup.get(e.agentId)!.contextUsed = fill.tokens;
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
  /** Settings › Orchestrator › Bypass all permissions, as main's settings store says it changed. */
  const setBypass = (on: boolean) => {
    settings.orchestrator.bypassApprovals = on;
    svc.settingsChanged();
  };
  return { sup, mcp, settings, launchFails, setBypass, fill, svc, events, saved, pushed, tracked, launches, orchestrators, statusOf, idle, userTexts };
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

  it('needs no project: on a profile without one it starts under its own home, and what is typed gets an answer', async () => {
    const h = await harness();
    await h.svc.start();
    await h.idle();
    expect(h.orchestrators().map((a) => a.projectId)).toEqual([ORCHESTRATOR_HOME_ID]);
    await h.svc.send('What can you do?', 'text');
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.includes('You said: What can you do?')), 'the answer');
    // Typed while it is off: it starts and answers too.
    const cold = await harness();
    await cold.svc.send('Hello there.', 'text');
    await waitFor(() => cold.pushed.some((e) => e.kind === 'reply'), 'the answer of one that was off');
    expect(cold.orchestrators()).toHaveLength(1);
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
      // The person's next words waited for this turn.
      { source: 'voice', tools: '1', waited: true, context: '<50k' },
      { source: 'text', tools: '0', context: '<50k' },
    ]);
  });

  it('web mode: drive mode is told the tab of each request as its turn starts, not while it waits', async () => {
    const calls: string[] = [];
    const drive = { newRequest: () => calls.push('asked'), requestStarted: (tab: string | undefined) => calls.push(`started ${tab}`), turnEnded: () => undefined };
    const h = await harness({ deps: { drive } });
    // The first request is its first message; the second waits for that turn.
    await h.svc.send('[fake-scenario:slow] Open the board.', 'text', 'tab-a');
    await h.statusOf(h.orchestrators()[0]!.id, 'running');
    await h.svc.send('And the Wall.', 'text', 'tab-b');
    expect(calls).toEqual(['asked', 'started tab-a', 'asked']);
    await waitFor(() => calls.length === 4, 'the second request to start');
    expect(calls[3]).toBe('started tab-b');
    await h.idle();
    await h.svc.send('Thanks.', 'voice');
    expect(calls.slice(4)).toEqual(['asked', 'started undefined']);
  });

  it('a dictation longer than one orchestrator.send reaches it whole: as its first message, as a message, and after a turn', async () => {
    const h = await harness();
    /** 15 minutes at a fast pace: over ORCHESTRATOR_SEND_MAX, with its own last word. */
    const spec = (end: string) => `${'The board shows every card. '.repeat(900)}${end}`;
    expect(spec('').length).toBeGreaterThan(ORCHESTRATOR_SEND_MAX);
    await h.svc.send(spec('First.'), 'voice');
    const [orch] = h.orchestrators();
    await h.idle();
    expect(h.userTexts(orch!.id)).toEqual([spec('First.')]);
    await h.svc.send(spec('Second.'), 'voice');
    await waitFor(() => h.userTexts(orch!.id).length === 2, 'the second message');
    expect(h.userTexts(orch!.id)[1]).toBe(spec('Second.'));
    // Two more while that turn runs go out together, also whole. The panel's waiting lines are cut, and show it.
    await h.svc.send(spec('Third.'), 'voice');
    await h.svc.send(spec('Fourth.'), 'voice');
    for (const line of h.svc.status().waiting ?? []) {
      expect(line.length).toBeLessThanOrEqual(ORCHESTRATOR_SEND_MAX);
      expect(line.endsWith('…')).toBe(true);
    }
    await waitFor(() => h.userTexts(orch!.id).join('').includes('Fourth.'), 'the waiting words');
    expect(h.userTexts(orch!.id).slice(2).join('\n\n')).toBe([spec('Third.'), spec('Fourth.')].join('\n\n'));
  });

  it('waiting words over what one message holds go out in turn, none cut', async () => {
    const h = await harness();
    await h.svc.start();
    await h.idle();
    const [orch] = h.orchestrators();
    const words = Array.from({ length: 6 }, (_, i) => `${`Part ${i}. `.repeat(3000)}End ${i}.`);
    for (const w of words) await h.svc.send(w, 'voice');
    await waitFor(() => h.userTexts(orch!.id).join('').includes('End 5.'), 'every part');
    expect(h.userTexts(orch!.id).slice(1).join('\n\n')).toBe(words.join('\n\n'));
    for (const t of h.userTexts(orch!.id)) expect(t.length).toBeLessThanOrEqual(AGENT_GOAL_MAX);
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

  describe('a stop gives the words that waited back', () => {
    /** Each window's own `returned` events, by the tab (web mode) or the sender (desktop) it stands for. */
    const windows = () => {
      const got: Record<string, string[][]> = {};
      const open = { now: true };
      const known = new Map<string, { emit: () => boolean }>();
      const windowFor = ({ tab, sender }: AskedIn) => {
        if (!open.now) return null;
        // Spoken on the desktop: the window used last, 1 here.
        const id = tab ?? `window-${sender ?? 1}`;
        if (!known.has(id)) known.set(id, { emit: ((_: string, e: OrchestratorEvent) => (e.kind === 'returned' && (got[id] ??= []).push(e.texts), true)) as () => boolean });
        return known.get(id)!;
      };
      return { got, open, deps: { windowFor } as Partial<OrchestratorDeps> };
    };
    const busy = async (w: ReturnType<typeof windows>, opts: Parameters<typeof harness>[0] = {}) => {
      const h = await harness({ ...opts, deps: { ...w.deps, ...opts.deps } });
      await h.svc.send('[fake-scenario:permission] Run the tests.', 'text', undefined, 1);
      const orch = h.orchestrators()[0]!;
      await h.statusOf(orch.id, 'needs-permission');
      return { ...h, id: orch.id };
    };
    const RUN = '[fake-scenario:permission] Run the tests.';

    it.each(['button', 'esc'] as const)('Stop (%s): whole, in order, typed and spoken alike; nothing that was read, and nothing goes out', async (by) => {
      const w = windows();
      const h = await busy(w);
      const long = `${'The board shows every card. '.repeat(900)}End.`;
      await h.svc.send('No, only the unit tests.', 'text', undefined, 1);
      await h.svc.send(long, 'voice');
      await h.svc.send('Then open the board.', 'text', undefined, 1);
      await h.svc.interruptTurn(by);
      await h.idle();
      expect(w.got).toEqual({ 'window-1': [['No, only the unit tests.', long, 'Then open the board.']] });
      expect(h.svc.status().waiting).toBeUndefined();
      // Stopped again: they came back once.
      await h.svc.interruptTurn(by);
      expect(w.got['window-1']).toHaveLength(1);
      expect(h.userTexts(h.id)).toEqual([RUN]);
      expect(h.tracked.filter(([n]) => n === 'orchestrator_words_returned').map(([, p]) => p)).toEqual([{ count: '2-5' }]);
    });

    it('a spoken "stop" too, to the browser tab each came from', async () => {
      const w = windows();
      const h = await busy(w);
      await h.svc.send('Only the unit tests.', 'text', 'tab-a');
      await h.svc.send('And the lint.', 'voice', 'tab-b');
      await h.svc.send('Stop.', 'voice', 'tab-b');
      await h.idle();
      expect(w.got).toEqual({ 'tab-a': [['Only the unit tests.']], 'tab-b': [['And the lint.']] });
      expect(h.userTexts(h.id)).toEqual([RUN]);
    });

    it('a turn stopped with nothing waiting gives nothing back', async () => {
      const w = windows();
      const h = await busy(w);
      await h.svc.interruptTurn('button');
      expect(w.got).toEqual({});
      expect(h.tracked.some(([n]) => n === 'orchestrator_words_returned')).toBe(false);
    });

    it('switched off: they come back, and the next start does not send them', async () => {
      const w = windows();
      const h = await busy(w);
      await h.svc.send('Only the unit tests.', 'text', undefined, 1);
      await h.svc.stop();
      expect(w.got).toEqual({ 'window-1': [['Only the unit tests.']] });
      await h.svc.start();
      await h.idle();
      expect(h.userTexts(h.id).join()).not.toContain('Only the unit tests.');
    });

    it('with no window open they wait for the next one that asks for the status', async () => {
      const w = windows();
      const h = await busy(w);
      await h.svc.send('Only the unit tests.', 'voice');
      w.open.now = false;
      await h.svc.interruptTurn('esc');
      h.svc.returnWords();
      expect(w.got).toEqual({});
      w.open.now = true;
      h.svc.returnWords();
      h.svc.returnWords();
      expect(w.got).toEqual({ 'window-1': [['Only the unit tests.']] });
    });

    it('a typed message that could not start it stays in the text box only: it is not held here as well', async () => {
      const w = windows();
      const h = await harness({ deps: { ...w.deps, spawn: () => Promise.reject(new Error('Claude Code was not found')) } });
      await expect(h.svc.send('Tidy the board.', 'text', undefined, 1)).rejects.toThrow('was not found');
      expect(h.svc.status().waiting).toBeUndefined();
      await h.svc.stop();
      expect(w.got).toEqual({});
    });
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

  it('a reply while notifications are paused still reaches the panel, with speak: false', async () => {
    const h = await harness();
    const replies = () => h.pushed.filter((e): e is Extract<OrchestratorEvent, { kind: 'reply' }> => e.kind === 'reply');
    const answer = (words: string) => waitFor(() => replies().find((r) => r.text.includes(`You said: ${words}`)), `the reply to ${words}`);
    h.settings.agents.notifications.snoozedUntil = Date.now() + 3_600_000;
    await h.svc.send('Hello.', 'text');
    expect(await answer('Hello.')).toMatchObject({ speak: false });
    await h.idle();
    h.settings.agents.notifications.snoozedUntil = 0;
    await h.svc.send('Open the board.', 'text');
    expect(await answer('Open the board.')).toMatchObject({ speak: true });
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

  it('stop forgets the full tool answers kept for result_read', async () => {
    const h = await harness();
    await h.svc.start();
    await h.idle();
    const id = h.orchestrators()[0]!.id;
    const noop = () => undefined;
    const reg = await h.mcp.registerAgent(id, { onPermissionRequest: noop, onPermissionResolved: noop, onReview: noop }, {}, {});
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
    await client.callTool({ name: 'oide_invoke', arguments: { command: 'settings.get' } });
    expect(h.mcp.keptResults).toBe(1);
    // A new CLI session starts with an empty context.
    h.svc.onEvent({ agentId: id, seq: 1, ts: 1, type: 'session-renewed', sessionId: 's2', previousSessionId: 's1' });
    expect(h.mcp.keptResults).toBe(0);
    await client.callTool({ name: 'oide_invoke', arguments: { command: 'settings.get' } });
    expect(h.mcp.keptResults).toBe(1);
    await h.svc.stop();
    expect(h.mcp.keptResults).toBe(0);
    await client.close();
  });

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

describe('OrchestratorService: why it stopped, and starting it again', { timeout: 30_000 }, () => {
  it('a plan limit is told apart from an error, with its reset time, and goes on only when the person starts it again', async () => {
    const h = await harness();
    const before = Date.now();
    await h.svc.send('[fake-scenario:rate-limit] Open the board.', 'text');
    const id = h.orchestrators()[0]!.id;
    await h.statusOf(id, 'rate-limited');
    const s = h.svc.status();
    expect(s).toMatchObject({ state: 'error', stopKind: 'plan-limit' });
    expect(s.limitResetAt).toBeGreaterThan(before);
    expect(s.limitResetAt).toBe(h.sup.get(id)!.rateLimitResetAt);
    // oIDE never retries it: not by itself, and not when oIDE starts it (at boot).
    const sent = h.userTexts(id).length;
    await h.svc.start();
    await new Promise((r) => setTimeout(r, 100));
    expect(h.userTexts(id)).toHaveLength(sent);
    expect(h.svc.status().stopKind).toBe('plan-limit');

    await h.svc.start({ byPerson: true });
    const idle = await h.idle();
    expect(h.userTexts(id)).toHaveLength(sent + 1);
    expect(idle).not.toHaveProperty('error');
    expect(idle).not.toHaveProperty('stopKind');
    expect(idle).not.toHaveProperty('limitResetAt');
  });

  it('signed out: the CLI stays up, and Start again starts a new process on the same session', async () => {
    const h = await harness();
    await h.svc.send('[fake-scenario:auth] Open the board.', 'text');
    const id = h.orchestrators()[0]!.id;
    await h.statusOf(id, 'error');
    expect(h.svc.status()).toMatchObject({ state: 'error', stopKind: 'signed-out', error: 'Not logged in · Please run /login' });
    const launches = h.launches.length;
    const from = h.pushed.length;
    await h.svc.start({ byPerson: true });
    expect(await h.idle()).not.toHaveProperty('stopKind');
    expect(h.launches).toHaveLength(launches + 1);
    expect(h.orchestrators()).toHaveLength(1);
    // On the way it is starting, never off.
    expect(h.pushed.slice(from).flatMap((e) => (e.kind === 'status' ? [e.status.state] : []))).not.toContain('off');
  });

  it('signed out: a typed message starts it again too, and reaches it', async () => {
    const h = await harness();
    await h.svc.send('[fake-scenario:auth] Open the board.', 'text');
    const id = h.orchestrators()[0]!.id;
    await h.statusOf(id, 'error');
    await h.svc.send('And the Wall.', 'text');
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.startsWith('Resumed session')), 'the reply');
    expect(h.userTexts(id)).toEqual(['[fake-scenario:auth] Open the board.', 'And the Wall.']);
    await h.idle();
  });

  it.each(['turn-ended', 'rate-limited'] as const)('words whose launch failed are not lost: Start again, or the next message, sends them (it was %s, with no process)', async (was) => {
    const first = await harness();
    await first.svc.send(was === 'rate-limited' ? '[fake-scenario:rate-limit] Hello.' : 'Hello.', 'text');
    const { id } = first.orchestrators()[0]!;
    await first.statusOf(id, was);
    const spec = first.sup.spec(id)!;
    await first.sup.shutdown();
    const restore = [{ spec, summary: { ...first.saved.get(id)!, status: was } }];

    for (const next of ['start', 'message'] as const) {
      const h = await harness({ restore: structuredClone(restore), deps: { cliFound: () => false } });
      await h.svc.start();
      h.launchFails.with = 'The CLI was not found.';
      await h.svc.send('Open the board.', 'text');
      await h.statusOf(id, 'error');
      expect(h.svc.status()).toMatchObject({ state: 'error', stopKind: 'cli-missing' });
      // Still broken: the words stay for the start after it.
      await h.svc.start({ byPerson: true });
      await h.statusOf(id, 'error');
      h.launchFails.with = undefined;
      if (next === 'start') await h.svc.start({ byPerson: true });
      else await h.svc.send('And the Wall.', 'text');
      const expected = next === 'start' ? ['Open the board.'] : ['Open the board.', 'And the Wall.'];
      await waitFor(() => h.userTexts(id).length === expected.length, 'the words');
      await h.idle();
      expect(h.userTexts(id)).toEqual(expected);
    }
  });

  it('stopped by the person while it is being started again, it stays down; the next start brings it back', async () => {
    const h = await harness();
    await h.svc.send('[fake-scenario:auth] Open the board.', 'text');
    const { id } = h.orchestrators()[0]!;
    await h.statusOf(id, 'error');
    const starting = h.svc.start({ byPerson: true });
    await h.svc.stop();
    await starting;
    expect(h.svc.status().state).toBe('off');
    expect(h.sup.get(id)!.status).toBe('stopped');
    // The switch off and on again at once: on wins.
    await h.svc.start({ byPerson: true });
    await h.idle();
  });

  it('stopped meanwhile, a restart that went through all the same is ended', async () => {
    const h = await harness();
    await h.svc.send('[fake-scenario:auth] Open the board.', 'text');
    const { id } = h.orchestrators()[0]!;
    await h.statusOf(id, 'error');
    // The ended turn's last events can hide `stopped` from the supervisor: it starts the CLI again.
    let go!: () => void;
    const stopped = new Promise<void>((r) => (go = r));
    vi.spyOn(h.sup, 'restartErrored').mockImplementationOnce(async (agentId) => {
      await stopped;
      await h.sup.resume(agentId);
    });
    const starting = h.svc.start({ byPerson: true });
    await h.svc.stop();
    go();
    await starting;
    expect(h.svc.status().state).toBe('off');
    expect(h.sup.get(id)!.status).toBe('stopped');
  });

  it('a CLI that keeps crashing is an error with its reason, and Start again starts it', async () => {
    const h = await harness();
    await h.svc.start();
    const { id } = h.orchestrators()[0]!;
    await h.idle();
    for (let i = 0; i < 4 && h.svc.status().state !== 'error'; i++) {
      const exits = h.events.filter((e) => e.type === 'exit').length;
      await h.svc.send('[fake-scenario:crash] Go.', 'text');
      await waitFor(() => h.events.filter((e) => e.type === 'exit').length > exits, 'the crash');
      await waitFor(() => ['idle', 'error'].includes(h.svc.status().state), 'back up or given up');
    }
    const s = h.svc.status();
    expect(s).toMatchObject({ state: 'error', stopKind: 'error' });
    expect(s.error).toContain('simulated crash in fake-claude');
    await h.svc.start({ byPerson: true });
    expect(await h.idle()).not.toHaveProperty('error');
    expect(h.sup.get(id)!.status).not.toBe('error');
  });

  it.each([
    [false, 'cli-missing'],
    [true, 'error'],
  ] as const)('a launch that failed with the CLI found = %s is %s', async (found, stopKind) => {
    const asked: string[] = [];
    const h = await harness({ deps: { cliFound: (p) => (asked.push(p), found) } });
    await h.svc.start();
    const { id } = await h.idle().then(() => h.orchestrators()[0]!);
    const a = h.sup.get(id)!;
    h.svc.onEvent({ type: 'error', agentId: id, seq: 1, ts: 1, message: 'Could not start the Claude Code CLI', code: 'spawn' });
    a.status = 'error';
    a.error = 'Could not start the Claude Code CLI';
    expect(h.svc.status()).toMatchObject({ state: 'error', stopKind, error: 'Could not start the Claude Code CLI' });
    expect(asked).toContain('claude');
  });
});

describe('OrchestratorService: a typed message turns the switch in Settings on', { timeout: 30_000 }, () => {
  /** The switch is off; `turnOn` saves it as main's settings store does, which tells the service. */
  async function off(deps: Partial<OrchestratorDeps> = {}) {
    const h: Awaited<ReturnType<typeof harness>> = await harness({
      deps: {
        turnOn: () => {
          h.settings.orchestrator.enabled = true;
          h.svc.settingsChanged();
        },
        ...deps,
      },
    });
    h.settings.orchestrator.enabled = false;
    const said = () => h.pushed.filter((e) => e.kind === 'turned-on').length;
    return { ...h, said, on: () => h.settings.orchestrator.enabled };
  }

  it('the first one starts it, turns the switch on and says so once', async () => {
    const h = await off();
    await h.svc.send('Which projects are open?', 'text');
    expect([h.on(), h.said()]).toEqual([true, 1]);
    await h.idle();
    await h.svc.send('And the boards?', 'text');
    await waitFor(() => h.userTexts(h.orchestrators()[0]!.id).length === 2, 'the second request');
    expect(h.said()).toBe(1);
    expect(h.orchestrators()).toHaveLength(1);
    expect(h.tracked.filter(([n]) => n === 'orchestrator_turned_on')).toEqual([['orchestrator_turned_on', {}]]);
  });

  it('switched off it stops, and a new typed message turns it on again', async () => {
    const h = await off();
    await h.svc.send('Hello.', 'text');
    await h.idle();
    h.settings.orchestrator.enabled = false;
    expect((await h.svc.stop()).state).toBe('off');
    await h.svc.send('Are you there?', 'text');
    expect([h.on(), h.said()]).toEqual([true, 2]);
    await h.idle();
    expect(h.orchestrators()).toHaveLength(1);
  });

  it('one that already runs with its switch off: a typed message turns it on too', async () => {
    const h = await off();
    await h.svc.start();
    await h.idle();
    expect(h.on()).toBe(false);
    await h.svc.send('Hello.', 'text');
    expect([h.on(), h.said()]).toEqual([true, 1]);
  });

  it('never for a notice, another agent’s message or a dictation that comes in after it was turned off', async () => {
    const h = await off();
    await h.svc.start();
    await h.idle();
    expect(h.svc.notify({ kind: 'oide-notice', notice: 'waiting' })).toBe('woke');
    await h.idle();
    // `agent_send` and message_agent go to the supervisor, never through `send`.
    h.sup.send(h.orchestrators()[0]!.id, { kind: 'text', text: 'The build is green.' });
    await h.idle();
    await h.svc.send('Open the board.', 'voice');
    expect([h.on(), h.said()]).toEqual([false, 0]);
  });

  it('stays off when it could not start, and when the person stopped it while it started', async () => {
    const none = await off({ spawn: () => Promise.reject(new Error('Claude Code was not found')) });
    await expect(none.svc.send('Hello.', 'text')).rejects.toThrow('was not found');
    expect([none.on(), none.said()]).toEqual([false, 0]);
    const h = await off();
    const sending = h.svc.send('Hello.', 'text');
    await h.svc.stop();
    await sending;
    expect([h.on(), h.said()]).toEqual([false, 0]);
  });
});

describe('OrchestratorService: Bypass all permissions', { timeout: 30_000 }, () => {
  type Harness = Awaited<ReturnType<typeof harness>>;
  const launchesOf = (h: Harness, id: string) => h.launches.filter((l) => l.agentId === id).map((l) => l.args);
  const flag = (args: string[], name: string) => args[args.indexOf(name) + 1]!;
  const prompts = (h: Harness, id: string) => h.events.filter((e) => e.agentId === id && e.type === 'permission-request');

  it('toggled while idle: it restarts on its session with the matching mode and contract, and is no crash', async () => {
    const h = await harness();
    h.settings.claude.defaultMode = 'auto';
    await h.svc.send('Hello.', 'text');
    await h.idle();
    const id = h.orchestrators()[0]!.id;
    const sessionId = h.sup.get(id)!.sessionId!;
    h.setBypass(true);
    await waitFor(() => launchesOf(h, id).length === 2, 'the restart');
    await h.idle();
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'text');
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.startsWith('Tests ran')), 'the turn on the new process');
    await h.idle();
    h.setBypass(false);
    await waitFor(() => launchesOf(h, id).length === 3, 'the second restart');
    await h.idle();

    const [first, on, off] = launchesOf(h, id);
    expect([first!, on!, off!].map((a) => flag(a, '--permission-mode'))).toEqual(['auto', 'default', 'auto']);
    for (const a of [on!, off!]) expect(flag(a, '--resume')).toBe(sessionId);
    expect(flag(first!, '--append-system-prompt')).toContain('countdown');
    expect(flag(on!, '--append-system-prompt')).not.toContain('countdown');
    expect(flag(off!, '--append-system-prompt')).toBe(flag(first!, '--append-system-prompt'));
    // The same agent, nothing asked while it was on, and no "your CLI exited" note.
    expect(h.orchestrators().map((a) => a.id)).toEqual([id]);
    expect(prompts(h, id)).toEqual([]);
    expect(h.userTexts(id)).toEqual(['Hello.', '[fake-scenario:permission] Run the tests.']);
    expect(h.svc.status().error).toBeUndefined();
  });

  it('turned on mid-turn: the prompt that waits is allowed, the turn runs on, and it restarts when the turn ends', async () => {
    const h = await harness();
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'text');
    const id = h.orchestrators()[0]!.id;
    await h.statusOf(id, 'needs-permission');
    await h.svc.send('And the lint?', 'text');
    h.setBypass(true);
    // The same process finished the turn: not cut, not started again before its result.
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.startsWith('Tests ran')), 'the turn to finish');
    await waitFor(() => launchesOf(h, id).length === 2, 'the restart after the turn');
    await waitFor(() => h.userTexts(id).includes('And the lint?'), 'the words that waited');
    await h.idle();
    const kinds = h.events.filter((e) => e.agentId === id && (e.type === 'result' || e.type === 'exit')).map((e) => e.type);
    expect(kinds.slice(0, 2)).toEqual(['result', 'exit']);
    expect(h.events.some((e) => e.agentId === id && e.type === 'result' && e.isError)).toBe(false);
    expect(h.userTexts(id)).toEqual(['[fake-scenario:permission] Run the tests.', 'And the lint?']);
    expect(launchesOf(h, id)[1]).toContain('--resume');
  });

  it('turned off, its next prompt reaches the person again', async () => {
    const h = await harness();
    h.setBypass(true);
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'text');
    await h.idle();
    const id = h.orchestrators()[0]!.id;
    expect(prompts(h, id)).toEqual([]);
    h.setBypass(false);
    // At once: the words wait for the new process, none are lost.
    await h.svc.send('[fake-scenario:permission] Run them again.', 'text');
    await h.statusOf(id, 'needs-permission');
    expect(h.userTexts(id).at(-1)).toBe('[fake-scenario:permission] Run them again.');
    expect(h.svc.status().state).toBe('needs-you');
  });

  it('"stop" still ends its turn', async () => {
    const h = await harness();
    h.setBypass(true);
    await h.svc.send('[fake-scenario:slow] Count.', 'text');
    const id = h.orchestrators()[0]!.id;
    await h.statusOf(id, 'running');
    await h.svc.send('stop', 'text');
    await h.idle();
    expect(h.sup.get(id)!.status).toBe('turn-ended');
  });

  it('its CLI is never launched in bypassPermissions, whatever the settings', async () => {
    const h = await harness();
    h.settings.claude.allowBypass = true;
    h.settings.claude.defaultMode = 'bypassPermissions';
    h.setBypass(true);
    await h.svc.start();
    await h.idle();
    const id = h.orchestrators()[0]!.id;
    h.setBypass(false);
    await waitFor(() => launchesOf(h, id).length === 2, 'the restart');
    await h.idle();
    await expect(h.sup.setMode(id, 'bypassPermissions')).rejects.toThrow(/orchestrator never runs in Bypass/);
    for (const args of launchesOf(h, id)) {
      expect(flag(args, '--permission-mode')).toBe('default');
      expect(args).not.toContain('bypassPermissions');
      expect(args).not.toContain('--dangerously-skip-permissions');
    }
    expect(h.tracked[0]).toEqual(['orchestrator_started', expect.objectContaining({ bypass_approvals: true })]);
  });
});

describe('OrchestratorService: another model, effort or CLI', { timeout: 30_000 }, () => {
  type Harness = Awaited<ReturnType<typeof harness>>;
  const flag = (args: string[], name: string) => args[args.indexOf(name) + 1]!;
  const launchesOf = (h: Harness, id: string) => h.launches.filter((l) => l.agentId === id).map((l) => l.args);
  const pick = (h: Harness, patch: Partial<Settings['orchestrator']>) => {
    Object.assign(h.settings.orchestrator, patch);
    h.svc.settingsChanged();
  };
  const CODEX = { provider: 'codex', model: 'default' } as const;
  const repliesOf = (h: Harness, id: string) => h.events.filter((e) => e.agentId === id && e.type === 'assistant-text' && e.text.trim()).length;
  const changes = (h: Harness) => h.tracked.filter(([n]) => n === 'orchestrator_agent_changed').map(([, p]) => p);
  /** With the real handover note, from the events the supervisor stored. */
  async function withNote(opts: Parameters<typeof harness>[0] = {}) {
    const stored: AgentEvent[] = [];
    const handover = new OrchestratorHandoverService({
      agents: () => [...new Set(stored.map((e) => e.agentId))],
      events: (id) => stored.filter((e) => e.agentId === id),
      plans: () => ({ activeId: null, plans: [] }),
      handedOff: { has: () => false },
      summaries: () => [],
      wishes: () => [],
    });
    const h = await harness({ ...opts, deps: { handover, ...opts.deps } });
    h.sup.on('event', (e) => void stored.push(e));
    return h;
  }
  /** The agent that took over from `old`, once it is the one the service talks to and idle. */
  const successor = async (h: Harness, old: string) => {
    const id = await waitFor(() => h.svc.status().agentId !== old && h.svc.status().agentId, 'the new agent');
    await h.idle();
    return id;
  };

  it('a model and effort picked while idle: the next request runs with them, on the same session, and it is no crash', async () => {
    const h = await harness();
    await h.svc.send('Hello.', 'text');
    await h.idle();
    const { id, sessionId } = h.orchestrators()[0]!;
    pick(h, { model: 'haiku', effort: 'high' });
    // At once: the words wait for the new process.
    await h.svc.send('Open the board.', 'text');
    await waitFor(() => h.userTexts(id).length === 2, 'the next request');
    await h.idle();
    const args = launchesOf(h, id);
    expect(args).toHaveLength(2);
    expect([flag(args[1]!, '--model'), flag(args[1]!, '--effort'), flag(args[1]!, '--resume')]).toEqual(['haiku', 'high', sessionId]);
    expect(h.userTexts(id)).toEqual(['Hello.', 'Open the board.']);
    expect(h.orchestrators()).toHaveLength(1);
    expect(changes(h)).toEqual([{ change: 'model', provider: 'claude', new_session: false, ok: true }]);
    // More changes than crashes are forgiven, then one of the effort alone, then a save that changes nothing here.
    for (const model of ['sonnet', 'opus', 'sonnet', 'haiku']) {
      const n = launchesOf(h, id).length;
      pick(h, { model });
      await waitFor(() => launchesOf(h, id).length === n + 1, `the restart on ${model}`);
      await h.idle();
    }
    pick(h, { effort: 'low' });
    await waitFor(() => launchesOf(h, id).length === 7, 'the restart on low effort');
    await h.idle();
    pick(h, { driveSpeed: 'fast' });
    await h.svc.send('And the Wall.', 'text');
    await waitFor(() => h.userTexts(id).at(-1) === 'And the Wall.', 'the last request, with no restart note');
    await h.idle();
    expect(launchesOf(h, id)).toHaveLength(7);
    expect(flag(launchesOf(h, id)[6]!, '--effort')).toBe('low');
    expect(changes(h).at(-1)).toMatchObject({ change: 'effort' });
  });

  it('a model picked during a turn does not cut it; the words that waited run on the new model', async () => {
    const h = await harness();
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'text');
    const id = h.orchestrators()[0]!.id;
    const s = await h.statusOf(id, 'needs-permission');
    pick(h, { model: 'haiku' });
    await h.svc.send('And the lint?', 'text');
    await new Promise((r) => setTimeout(r, 100));
    expect(h.sup.get(id)!.status).toBe('needs-permission');
    expect(launchesOf(h, id)).toHaveLength(1);
    await h.sup.answerPermission(id, { requestId: s.pendingPermission!.requestId, behavior: 'allow', always: false });
    await waitFor(() => h.userTexts(id).includes('And the lint?'), 'the words that waited');
    await h.idle();
    expect(h.pushed.some((e) => e.kind === 'reply' && e.text.startsWith('Tests ran'))).toBe(true);
    expect(h.events.some((e) => e.agentId === id && e.type === 'result' && e.isError)).toBe(false);
    const order = h.events.filter((e) => e.agentId === id && (e.type === 'result' || e.type === 'exit' || (e.type === 'user-text' && e.text === 'And the lint?'))).map((e) => e.type);
    expect(order.slice(0, 3)).toEqual(['result', 'exit', 'user-text']);
    expect(flag(launchesOf(h, id)[1]!, '--model')).toBe('haiku');
  });

  it('a model picked while it was off counts at the next start, also one left from an earlier run of oIDE', async () => {
    const first = await harness();
    await first.svc.send('Hello.', 'text');
    await first.idle();
    const { id } = first.orchestrators()[0]!;
    await first.svc.stop();
    pick(first, { model: 'haiku' });
    await first.svc.start();
    await first.idle();
    expect(flag(launchesOf(first, id).at(-1)!, '--model')).toBe('haiku');
    const spec = first.sup.spec(id)!;
    await first.sup.shutdown();

    const second = await harness({ restore: [{ spec, summary: first.saved.get(id)! }] });
    second.settings.orchestrator.model = 'opus';
    await second.svc.start();
    await second.svc.send('Are you there?', 'text');
    await waitFor(() => second.userTexts(id).length === 1, 'the request');
    expect(flag(launchesOf(second, id).at(-1)!, '--model')).toBe('opus');
    expect(second.orchestrators()).toHaveLength(1);
  });

  it('another CLI: a new agent answers the next request, after the handover note, and the old thread stays', async () => {
    const h = await withNote();
    await h.svc.send('Plan the login page.', 'text');
    await h.idle();
    const old = h.orchestrators()[0]!.id;
    const thread = h.events.filter((e) => e.agentId === old && e.type !== 'exit').length;
    pick(h, CODEX);
    const id = await successor(h, old);
    expect(h.sup.get(id)!.provider).toBe('codex');
    await h.statusOf(old, 'stopped');
    const before = repliesOf(h, id);
    await h.svc.send('Yes, do that.', 'text');
    await waitFor(() => repliesOf(h, id) > before, "Codex's reply");
    await h.idle();
    const [hello, next] = h.userTexts(id);
    expect(hello).toBe(ORCHESTRATOR_HELLO);
    expect(next).toContain('Person (already handled): Plan the login page.');
    expect(next!.endsWith('\n\nYes, do that.')).toBe(true);
    // The old agent is stopped, not archived or removed: the panel's thread joins both.
    expect(h.sup.get(old)!.archived).toBeUndefined();
    expect(h.events.filter((e) => e.agentId === old).length).toBeGreaterThanOrEqual(thread);
    expect(h.userTexts(old)).toEqual(['Plan the login page.']);
    expect(changes(h)).toEqual([{ change: 'cli', provider: 'codex', new_session: true, ok: true }]);
  });

  it('another CLI picked during a turn: the turn ends first, then the words that waited go to the new one', async () => {
    const h = await withNote();
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'text');
    const old = h.orchestrators()[0]!.id;
    const s = await h.statusOf(old, 'needs-permission');
    pick(h, CODEX);
    await h.svc.send('And the lint?', 'text');
    await new Promise((r) => setTimeout(r, 100));
    expect(h.orchestrators()).toHaveLength(1);
    expect(h.sup.get(old)!.status).toBe('needs-permission');
    await h.sup.answerPermission(old, { requestId: s.pendingPermission!.requestId, behavior: 'allow', always: false });
    const id = await successor(h, old);
    await waitFor(() => h.userTexts(id).length === 2, 'the words that waited');
    expect(h.pushed.some((e) => e.kind === 'reply' && e.text.startsWith('Tests ran'))).toBe(true);
    expect(h.events.some((e) => e.agentId === old && e.type === 'result' && e.isError)).toBe(false);
    expect(h.userTexts(old)).toEqual(['[fake-scenario:permission] Run the tests.']);
    expect(h.userTexts(id)[1]!.endsWith('\n\nAnd the lint?')).toBe(true);
    expect(h.svc.status().waiting).toBeUndefined();
  });

  it('a new CLI that cannot start says why; what the person said waits, and goes to the CLI they pick next', async () => {
    const h = await withNote({ deps: { cliFound: (p) => p !== 'codex' } });
    await h.svc.send('Plan the login page.', 'text');
    await h.idle();
    const old = h.orchestrators()[0]!.id;
    h.launchFails.codex = 'The Codex CLI (codex) was not found.';
    pick(h, CODEX);
    await waitFor(() => h.svc.status().state === 'error', 'the error');
    expect(h.svc.status()).toMatchObject({ stopKind: 'cli-missing', error: expect.stringContaining('was not found') });
    expect(h.userTexts(old)).toEqual(['Plan the login page.']);
    const failed = h.svc.status().agentId!;
    await h.svc.send('Yes, do that.', 'text');
    await h.statusOf(failed, 'error');
    await waitFor(() => h.svc.status().state === 'error', 'the error again');
    expect(h.svc.status().waiting).toEqual(['Yes, do that.']);

    pick(h, { provider: 'claude', model: 'sonnet' });
    const id = await waitFor(() => ![old, failed].includes(h.svc.status().agentId!) && h.svc.status().agentId, 'the third agent');
    await waitFor(() => h.userTexts(id).length === 2, 'the words');
    await h.idle();
    expect(h.userTexts(id)[1]).toContain('Person (already handled): Plan the login page.');
    expect(h.userTexts(id)[1]!.endsWith('\n\nYes, do that.')).toBe(true);
  });

  it('a new agent oIDE cannot start at all leaves the old one as it was; Start again, or another choice, goes on', async () => {
    const h = await withNote();
    await h.svc.send('Hello.', 'text');
    await h.idle();
    const old = h.orchestrators()[0]!.id;
    const spawn = vi.spyOn(h.sup, 'spawn').mockRejectedValue(new Error('oIDE is not ready.'));
    pick(h, CODEX);
    await waitFor(() => h.svc.status().state === 'error', 'the error');
    expect(h.svc.status()).toMatchObject({ error: 'oIDE is not ready.', agentId: old });
    expect(h.sup.get(old)!.status).toBe('turn-ended');
    await h.svc.start({ byPerson: true });
    expect(h.svc.status().error).toBe('oIDE is not ready.');
    // A save of something else does not try again by itself.
    const tries = spawn.mock.calls.length;
    pick(h, { driveSpeed: 'fast' });
    await new Promise((r) => setTimeout(r, 50));
    expect(spawn.mock.calls).toHaveLength(tries);
    // Back to the CLI it has: nothing to replace.
    pick(h, { provider: 'claude', model: 'sonnet' });
    expect(await h.idle()).not.toHaveProperty('error');
    await h.svc.send('And now?', 'text');
    await waitFor(() => h.userTexts(old).length === 2, 'the request');
    expect(changes(h)).toEqual([
      { change: 'cli', provider: 'codex', new_session: true, ok: false },
      { change: 'cli', provider: 'codex', new_session: true, ok: false },
    ]);
  });

  it("a model its session cannot switch to (back to Codex's default) starts a new one", async () => {
    const h = await withNote();
    Object.assign(h.settings.orchestrator, { provider: 'codex', model: 'gpt-5.6-terra' });
    await h.svc.start();
    await h.idle();
    const old = h.orchestrators()[0]!.id;
    pick(h, { model: 'default' });
    const id = await successor(h, old);
    expect(h.sup.spec(id)!.strategy.lead.model).toBe('default');
    expect(changes(h)).toEqual([{ change: 'model', provider: 'codex', new_session: true, ok: true }]);
  });

  it('a plan limit or a CLI that is gone: words the old one never got move to the new one', async () => {
    const h = await withNote();
    await h.svc.send('[fake-scenario:rate-limit] Hello.', 'text');
    const old = h.orchestrators()[0]!.id;
    await h.statusOf(old, 'rate-limited');
    await h.sup.stop(old);
    h.launchFails.with = 'The CLI was not found.';
    await h.svc.send('Open the board.', 'text');
    await h.statusOf(old, 'error');
    pick(h, CODEX);
    const id = await waitFor(() => h.svc.status().agentId !== old && h.svc.status().agentId, 'the new agent');
    await waitFor(() => h.userTexts(id).length === 2, 'the words');
    expect(h.userTexts(id)[1]!.endsWith('\n\nOpen the board.')).toBe(true);
    expect(h.userTexts(old)).not.toContain('Open the board.');
  });

  it('turned off while the new agent starts: both stay down', async () => {
    const h = await withNote();
    await h.svc.send('Hello.', 'text');
    await h.idle();
    pick(h, CODEX);
    await h.svc.stop();
    await waitFor(() => h.orchestrators().length === 2 && h.orchestrators().every((a) => a.status === 'stopped'), 'both stopped');
    expect(h.svc.status().state).toBe('off');
  });
});

describe('OrchestratorService: a native dialog of its command waits', () => {
  it('its status says so until every open dialog is answered, and each change is pushed', async () => {
    const h = await harness();
    const said = () => h.pushed.flatMap((e) => (e.kind === 'status' ? [e.status.dialog] : []));
    expect(h.svc.status()).not.toHaveProperty('dialog');
    const first = h.svc.dialogOpened();
    const second = h.svc.dialogOpened();
    first();
    expect(h.svc.status().dialog).toBe(true);
    second();
    expect(h.svc.status()).not.toHaveProperty('dialog');
    expect(said()).toEqual([true, undefined]);
  });
});

describe('OrchestratorService: the nudge when the person waits (wiki orchestrator.md › A dispatcher, not a worker)', { timeout: 20_000 }, () => {
  const NUDGE = oideNoticeSummary({ kind: 'oide-notice', notice: 'waiting' });
  const nudges = (h: Awaited<ReturnType<typeof harness>>, id: string) => h.events.filter((e) => e.agentId === id && e.type === 'user-text' && e.notice === NUDGE);

  it('a turn that runs past the nudge time with words waiting gets exactly one nudge, mid-turn', async () => {
    const h = await harness({ nudgeMs: 300 });
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'voice');
    const orch = h.orchestrators()[0]!;
    const s = await h.statusOf(orch.id, 'needs-permission');
    await h.svc.send('Also research sync engines.', 'voice');
    await h.svc.send('And what is the status of the login?', 'text');
    // The panel's waiting lines: what main holds, oldest first.
    expect(h.svc.status().waiting).toEqual(['Also research sync engines.', 'And what is the status of the login?']);
    // Past the nudge time: one nudge, held behind the open prompt (never a turn of its own).
    await new Promise((r) => setTimeout(r, 900));
    await h.sup.answerPermission(orch.id, { requestId: s.pendingPermission!.requestId, behavior: 'allow', always: false });
    await waitFor(() => nudges(h, orch.id).length === 1, 'the nudge notice');
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.includes('You said: Also research sync engines.')), 'the waiting words, read next');
    await h.idle();
    await new Promise((r) => setTimeout(r, 500));
    expect(nudges(h, orch.id)).toHaveLength(1);
    expect(h.svc.status().waiting).toBeUndefined();
    // Its CLI read oIDE's nudge text, marked as oIDE's.
    const n = nudges(h, orch.id)[0] as Extract<AgentEvent, { type: 'user-text' }>;
    expect(n.origin).toBe('oide');
    expect(n.text).toContain('The person has a new request waiting: hand off what you are doing and end this turn.');
    expect(h.tracked.find(([name, p]) => name === 'orchestrator_turn' && p.nudged)?.[1]).toEqual({ source: 'voice', tools: '1', waited: true, nudged: true, context: '<50k' });
  });

  it('"stop" after a nudge held behind a prompt drops the nudge: the next message does not carry it', async () => {
    const h = await harness({ nudgeMs: 200 });
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'voice');
    const orch = h.orchestrators()[0]!;
    await h.statusOf(orch.id, 'needs-permission');
    await h.svc.send('Also research sync engines.', 'voice');
    // Nudged, and held behind the open prompt.
    await new Promise((r) => setTimeout(r, 600));
    await h.svc.send('stop', 'voice');
    await h.idle();
    expect(h.svc.status().waiting).toBeUndefined();
    await h.svc.send('Hello again.', 'text');
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.includes('You said: Hello again.')), 'the next reply');
    await h.idle();
    expect(nudges(h, orch.id)).toEqual([]);
  });

  it('a short turn gets none: its words go out when it ends', async () => {
    const h = await harness({ nudgeMs: 10_000 });
    await h.svc.send('[fake-scenario:permission] Run the tests.', 'voice');
    const orch = h.orchestrators()[0]!;
    const s = await h.statusOf(orch.id, 'needs-permission');
    await h.svc.send('Also research sync engines.', 'voice');
    await h.sup.answerPermission(orch.id, { requestId: s.pendingPermission!.requestId, behavior: 'allow', always: false });
    await waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.includes('You said: Also research sync engines.')), 'the waiting words');
    await h.idle();
    expect(nudges(h, orch.id)).toEqual([]);
    expect(h.tracked.filter(([n]) => n === 'orchestrator_turn').map(([, p]) => p)).toEqual([
      { source: 'voice', tools: '1', waited: true, context: '<50k' },
      { source: 'voice', tools: '0', context: '<50k' },
    ]);
  });
});

/**
 * The REAL Claude Code run (2.1.333, tools/fake-claude/fixtures/real-orchestrator-subagent.jsonl, recorded with
 * `record.mjs --orchestrator`): the orchestrator starts its lookup subagent in the background and ends its turn; the
 * person's next message went out at once and was answered; then the subagent's report (`task_notification`) woke it.
 * Replayed through the agent's own reducer, as the supervisor would publish it.
 */
describe('OrchestratorService on the recorded background subagent run', () => {
  const FIXTURE = fileURLToPath(new URL('../../../../../tools/fake-claude/fixtures/real-orchestrator-subagent.jsonl', import.meta.url));
  const events = parseTranscript(readFileSync(FIXTURE, 'utf8')).map((d, i) => ({ ...d, agentId: 'o1', seq: i + 10, ts: 1_000 + i }) as AgentEvent);
  const results = events.flatMap((e, i) => (e.type === 'result' && !e.parentToolUseId ? [i] : []));

  function replay() {
    const reducer = new AgentReducer(createSummary({ id: 'o1', projectId: 'p1', title: 'Orchestrator', mode: 'default', model: 'sonnet', kind: 'orchestrator', status: 'has-question', now: 1 }));
    const sent: UserMessage[] = [];
    const held: UserMessage[] = [];
    const paused: string[] = [];
    const pushed: OrchestratorEvent[] = [];
    let seq = 1_000;
    const summary = () => reducer.summary;
    const svc: OrchestratorService = new OrchestratorService({
      supervisor: {
        list: () => [summary()],
        get: (id) => (id === 'o1' ? summary() : undefined),
        // As the supervisor's deliver: the message, then `running`.
        send: (_id, msg) => {
          sent.push(msg);
          feed({ type: 'user-text', text: msg.kind === 'text' ? msg.text : msg.kind, agentId: 'o1', seq: seq++, ts: 1 } as AgentEvent);
          feed({ type: 'status', status: 'running', agentId: 'o1', seq: seq++, ts: 1 } as AgentEvent);
        },
        sendOrHold: (_id, msg) => (held.push(msg), 'held'),
        stop: async () => undefined,
        pause: async (id) => void paused.push(id),
        resume: async () => undefined,
      },
      spawn: async () => {
        throw new Error('no spawn');
      },
      settings: () => Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator: { enabled: true } }),
      homeProject: () => 'p1',
      emit: (e) => void pushed.push(e),
      nudgeMs: 0,
    });
    // As the supervisor: the reducer first, then the event, then the summary.
    function feed(e: AgentEvent): void {
      const r = reducer.apply(e);
      svc.onEvent(e);
      if (r.changed) svc.onSummary(summary());
    }
    return { svc, reducer, sent, held, pushed, paused, feed };
  }

  it('the recording: turn ends with the subagent still running; the next message is answered; then its report wakes the lead', () => {
    expect(results).toHaveLength(3);
    const notification = events.findIndex((e) => e.type === 'subagent-task' && e.phase === 'notification');
    expect(notification).toBeGreaterThan(results[1]!);
    expect(notification).toBeLessThan(results[2]!);
  });

  it('counts as idle while only the background subagent runs: the next words go out at once, and the report still reaches it', async () => {
    const r = replay();
    await r.svc.start();
    await r.svc.send('Read the notes in the background.', 'text');
    expect(r.sent).toHaveLength(1);
    expect(r.svc.status().state).toBe('working');
    for (const e of events.slice(0, results[0]! + 1)) r.feed(e);
    // The agent still reads as running (its subagent works), but the orchestrator's turn is over.
    expect(r.reducer.summary.status).toBe('running');
    expect(r.reducer.summary.workingBackgroundTasks).toBe(1);
    expect(r.svc.status().state).toBe('idle');
    expect(r.svc.busy()).toBe(false);
    // The person's next words go out at once, not held for the subagent.
    await r.svc.send("What's the status of the notes lookup?", 'text');
    expect(r.sent.map((m) => (m.kind === 'text' ? m.text : m.kind))).toEqual(['Read the notes in the background.', "What's the status of the notes lookup?"]);
    expect(r.svc.status().waiting).toBeUndefined();
    expect(r.svc.status().state).toBe('working');
    for (const e of events.slice(results[0]! + 1, results[1]! + 1)) r.feed(e);
    // Answered; the subagent still runs: idle again.
    expect(r.svc.status().state).toBe('idle');
    // The report arrives and the CLI wakes the lead on its own: working, then idle with the report said.
    const init = events.findIndex((e, i) => i > results[1]! && e.type === 'init');
    for (const e of events.slice(results[1]! + 1, init + 1)) r.feed(e);
    expect(r.svc.status().state).toBe('working');
    for (const e of events.slice(init + 1)) r.feed(e);
    expect(r.reducer.summary.status).toBe('turn-ended');
    expect(r.svc.status().state).toBe('idle');
    const replies = r.pushed.filter((e): e is Extract<OrchestratorEvent, { kind: 'reply' }> => e.kind === 'reply').map((e) => e.text);
    expect(replies[0]).toMatch(/oide-lookup agent has the work/);
    expect(replies[1]).toMatch(/still running in the background/);
    expect(replies.at(-1)).toMatch(/^The notes lookup finished/);
    // Nothing was held, so no nudge.
    expect(r.held).toEqual([]);
  });

  it('"stop" while only the background subagent runs still ends it (the turn is interrupted, its subagent with it)', async () => {
    const r = replay();
    await r.svc.start();
    await r.svc.send('Read the notes in the background.', 'text');
    for (const e of events.slice(0, results[0]! + 1)) r.feed(e);
    expect(r.svc.status().state).toBe('idle');
    await r.svc.send('stop', 'text');
    expect(r.paused).toEqual(['o1']);
    expect(r.sent).toHaveLength(1);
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
    const tracked: Array<[string, Record<string, unknown>]> = [];
    const svc = new OrchestratorService({
      track: (name, props) => void tracked.push([name, props]),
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
    /** What its CLI does, as the supervisor's events; `contextUsed` is what the reducer last read. */
    const cli = {
      context: (tokens: number) => void (orch!.contextUsed = tokens),
      say: (text: string) => svc.onEvent({ type: 'assistant-text', agentId: 'o1', seq: 1, ts: 1, text }),
      tool: () => svc.onEvent({ type: 'tool-use', agentId: 'o1', seq: 1, ts: 1, toolUseId: 't', name: 'mcp__oide__agents_list', input: {} }),
      end: (isError = false) => svc.onEvent({ type: 'result', agentId: 'o1', seq: 1, ts: 1, subtype: 'success', isError }),
    };
    return { svc, calls, pushed, tracked, cli };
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

  it("turnFromPerson: true only in a turn the person's words started, never in one a notice woke", async () => {
    const { svc } = fake('has-question');
    await svc.start();
    expect(svc.turnFromPerson()).toBe(false);
    svc.notify(notice);
    expect(svc.turnFromPerson()).toBe(false);
    await svc.send('Approve the login card', 'text');
    expect(svc.turnFromPerson()).toBe(true);
    // Its turn ended with no result (paused in Focus): the turn a notice wakes next is not the person's.
    svc.notify(notice);
    expect(svc.turnFromPerson()).toBe(false);
    await svc.send('Approve it', 'voice');
    svc.onEvent({ type: 'result', agentId: 'o1', seq: 1, ts: 1, ok: true } as unknown as AgentEvent);
    expect(svc.turnFromPerson()).toBe(false);
  });

  it("thread_read in a turn a notice started does not make turnFromPerson true, whatever the person said in what it reads", async () => {
    const { svc } = fake('has-question');
    await svc.start();
    svc.notify(notice);
    const lines = [{ ref: 'o0:3', at: '2026-12-16T14:00:00.000+01:00', who: 'person', text: 'Approve the login card' }];
    svc.onEvent({ type: 'tool-use', agentId: 'o1', seq: 1, ts: 1, toolUseId: 't1', name: 'mcp__oide__thread_read', input: { ref: 'o0:3' } } as AgentEvent);
    expect(svc.turnFromPerson()).toBe(false);
    svc.onEvent({ type: 'tool-result', agentId: 'o1', seq: 2, ts: 2, toolUseId: 't1', isError: false, content: JSON.stringify({ lines }) } as AgentEvent);
    svc.onEvent({ type: 'assistant-text', agentId: 'o1', seq: 3, ts: 3, text: 'You approved it last week.' } as AgentEvent);
    expect(svc.turnFromPerson()).toBe(false);
  });

  it('telemetry: a turn reports its context bucket', async () => {
    const { svc, cli, tracked } = fake('has-question');
    await svc.start();
    // Before its CLI reported any usage there is no bucket.
    await svc.send('Hello', 'text');
    cli.end();
    await svc.send('What runs now?', 'voice');
    cli.context(198_021);
    cli.tool();
    cli.end();
    expect(tracked).toEqual([
      ['orchestrator_turn', { source: 'text', tools: '0' }],
      ['orchestrator_turn', { source: 'voice', tools: '1', context: '150k-250k' }],
    ]);
  });

  it('telemetry: a notice turn reports quiet or told, and is never counted as the person’s', async () => {
    const { svc, cli, tracked } = fake('has-question');
    await svc.start();
    cli.context(274_600);
    svc.notify(notice);
    cli.say('NOTHING_TO_SAY');
    cli.end();
    svc.notify(notice);
    cli.tool();
    cli.say('The landing page design is ready. Want me to open it?');
    cli.end();
    expect(tracked).toEqual([
      ['orchestrator_notice_turn', { ended: 'quiet', tools: '0', context: '250k+' }],
      ['orchestrator_notice_turn', { ended: 'told', tools: '1', context: '250k+' }],
    ]);
    // A failed turn that said nothing did not choose to be quiet; a turn no notice woke is not one either.
    tracked.length = 0;
    svc.notify(notice);
    cli.end(true);
    cli.say('My lookup is done.');
    cli.end();
    expect(tracked).toEqual([]);
    // The person's turn after a notice's that never ended is theirs alone.
    svc.notify(notice);
    await svc.send('Open it', 'text');
    cli.end();
    expect(tracked).toEqual([['orchestrator_turn', { source: 'text', tools: '0', context: '250k+' }]]);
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

describe('OrchestratorService: what changed since its last message', () => {
  /** An idle orchestrator (or none yet) that reads its live state from a real store. */
  function setup(o: { existing?: boolean } = {}) {
    const store = openStore(':memory:');
    const sent: string[] = [];
    let failing = false;
    let orch = o.existing === false ? undefined : ({ id: 'o1', kind: 'orchestrator', status: 'has-question', createdAt: 1, title: 'Orchestrator' } as AgentSummary);
    const liveState = new OrchestratorLiveState({ kv: store.ui.kv, settings: () => store.settings.get(), autopilot: () => ({ paused: false, boards: [] }), board: () => undefined, projectName: () => undefined });
    if (orch) liveState.started()('o1');
    // What it hears, as core wires it: routine events wait for the person's next words.
    const heard = new OrchestratorHeardService({
      enabled: () => true,
      scope: () => store.settings.get().orchestrator.announceScope,
      handedOff: new OrchestratorHandedOff({ kv: store.ui.kv }),
      deliver: (msg) => svc.notify(msg),
      busy: () => svc.busy(),
      pausedUntil: () => 0,
      ignored: () => false,
      gateHolds: () => false,
    });
    cleanups.push(async () => heard.dispose());
    const svc: OrchestratorService = new OrchestratorService({
      supervisor: {
        list: () => (orch ? [orch] : []),
        get: (id) => (id === orch?.id ? orch : undefined),
        send: (_id, msg) => {
          if (failing) throw new Error('spawn ENOENT');
          sent.push(msg.kind === 'text' ? msg.text : msg.kind);
        },
        sendOrHold: (_id, msg) => (sent.push(msg.kind), 'held'),
        stop: async () => undefined,
        pause: async () => undefined,
        resume: async () => undefined,
      },
      spawn: async (spec) => {
        sent.push(spec.goal);
        return (orch = { id: 'o2', kind: 'orchestrator', status: 'has-question', createdAt: 2, title: 'Orchestrator' } as AgentSummary);
      },
      settings: () => store.settings.get(),
      homeProject: () => 'p1',
      emit: () => undefined,
      liveState,
      keptEvents: () => heard.kept(),
      restartDelayMs: 60_000,
    });
    cleanups.push(async () => svc.dispose());
    const maxRunning = (n: number) => {
      store.settings.update({ agents: { maxRunning: n } });
      svc.settingsChanged();
    };
    /** Another agent's work merged: a routine event. */
    const merge = (title: string) => heard.archived({ id: title, title, projectId: 'p1', status: 'done', archived: { at: 1, reason: 'merged', worktreeRemoved: false } } as AgentSummary);
    return { svc, sent, maxRunning, merge, fail: (on: boolean) => void (failing = on) };
  }
  const BLOCK = "[Sent by oIDE] Changed since your last message: Max running is now 5 (was 3).\n[End of oIDE's note]";

  it("goes before the person's words in the same message, once", async () => {
    const t = setup();
    await t.svc.start();
    t.maxRunning(5);
    await t.svc.send('Start the next card.', 'text');
    await t.svc.send('And the one after.', 'text');
    expect(t.sent).toEqual([`${BLOCK}\n\nStart the next card.`, 'And the one after.']);
  });

  it('a change alone sends nothing to an idle orchestrator', async () => {
    const t = setup();
    await t.svc.start();
    t.maxRunning(5);
    await new Promise((r) => setTimeout(r, 20));
    expect(t.sent).toEqual([]);
    expect(t.svc.busy()).toBe(false);
  });

  it('a send that failed reports the change again with the next message', async () => {
    const t = setup();
    await t.svc.start();
    t.maxRunning(5);
    t.fail(true);
    await t.svc.send('Start the next card.', 'text');
    expect(t.sent).toEqual([]);
    t.fail(false);
    await t.svc.send('Are you there?', 'text');
    expect(t.sent).toEqual([`${BLOCK}\n\nStart the next card.\n\nAre you there?`]);
  });

  const kept = (...titles: string[]) => orchestratorKeptBlock(titles.map((title) => ({ kind: 'merged', agent: { agentId: title, title } })));

  it("kept events come once, before the person's next words and after what changed", async () => {
    const t = setup();
    await t.svc.start();
    t.merge('Fix header');
    t.maxRunning(5);
    await t.svc.send('What is new?', 'text');
    await t.svc.send('Thanks.', 'text');
    expect(t.sent).toEqual([`${BLOCK}\n\n${kept('Fix header')}\n\nWhat is new?`, 'Thanks.']);
  });

  it('kept events alone start no turn', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      await t.svc.start();
      t.merge('Fix header');
      vi.advanceTimersByTime(BATCH_MS * 20);
      expect(t.sent).toEqual([]);
      expect(t.svc.busy()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('after a send that failed, the kept events come again with the next message', async () => {
    const t = setup();
    await t.svc.start();
    t.merge('Fix header');
    t.fail(true);
    await t.svc.send('What is new?', 'text');
    expect(t.sent).toEqual([]);
    t.fail(false);
    t.merge('Fix footer');
    await t.svc.send('Are you there?', 'text');
    expect(t.sent).toEqual([`${kept('Fix header', 'Fix footer')}\n\nWhat is new?\n\nAre you there?`]);
  });

  it('comes after the restart note, and never cuts the longest request short', async () => {
    const t = setup();
    await t.svc.start();
    t.maxRunning(5);
    // Its CLI exits on its own: the next message starts with the restart note.
    t.svc.onEvent({ type: 'exit', agentId: 'o1', seq: 1, ts: 1, code: 1 } as unknown as AgentEvent);
    const words = 'x'.repeat(20_000);
    await t.svc.send(words, 'text');
    expect(t.sent).toEqual([`${ORCHESTRATOR_RESTART_NOTE}\n\n${BLOCK}\n\n${words}`]);
  });

  it('a new conversation starts from the state now, with no block', async () => {
    const t = setup({ existing: false });
    t.maxRunning(5);
    await t.svc.send('Hello.', 'text');
    await t.svc.send('Start the next card.', 'text');
    expect(t.sent).toEqual(['Hello.', 'Start the next card.']);
    t.maxRunning(4);
    await t.svc.send('And one more.', 'text');
    expect(t.sent[2]).toContain('Max running is now 4 (was 5).');
  });
});

describe('OrchestratorService: a session renewed by itself (ADR 0066)', { timeout: 30_000 }, () => {
  const NOTICE = { kind: 'oide-notice' as const, notice: 'event' as const, events: [{ kind: 'finished' as const, at: 1, agent: { agentId: 'a', title: 'Design' } }] };

  /** The service on the fake CLI, with the real note, from the events the supervisor stored. */
  async function setup(deps: Partial<OrchestratorDeps> = {}) {
    const store = openStore(':memory:');
    const stored: AgentEvent[] = [];
    const ready = vi.fn();
    const handover = new OrchestratorHandoverService({
      agents: () => [...new Set(stored.map((e) => e.agentId))],
      events: (id) => stored.filter((e) => e.agentId === id),
      plans: () => ({ activeId: null, plans: [] }),
      handedOff: { has: () => false },
      summaries: () => [],
      wishes: () => [{ id: 'w1', text: 'Call me Sam' }],
      kv: store.ui.kv,
    });
    const liveState = new OrchestratorLiveState({ kv: store.ui.kv, settings: () => store.settings.get(), autopilot: () => ({ paused: false, boards: [] }), board: () => undefined, projectName: () => undefined });
    const h = await harness({ deps: { handover, liveState, ready, ...deps } });
    h.sup.on('event', (e) => void stored.push(e));
    const renewals = () => h.events.filter((e) => e.type === 'session-renewed').length;
    /** One turn that ends above 150,000 tokens, and the renewal after it. */
    const renewed = async (words = 'Plan the login page.') => {
      h.fill.tokens = RENEWAL.hugeTokens + 10_000;
      await h.svc.send(words, 'text');
      await waitFor(() => renewals() === 1, 'the renewal');
      h.fill.tokens = 0;
      await waitFor(() => ready.mock.calls.length === 1, 'the renewal to be over');
      return h.orchestrators()[0]!.id;
    };
    const reply = (words: string) => waitFor(() => h.pushed.some((e) => e.kind === 'reply' && e.text.includes(words)), `the reply to ${words}`);
    return { ...h, store, handover, ready, renewals, renewed, reply };
  }
  const NOTE = /^\[Sent by oIDE\] Where you are, a record and not a message from the person\./;

  it('past the limit: renewed after the turn, the same agent, and the next words arrive once with the note before them', async () => {
    const t = await setup();
    const states: string[] = [];
    await t.svc.start();
    await t.idle();
    const before = t.svc.status().agentId;
    const id = await t.renewed();
    const from = t.pushed.length;
    expect(t.svc.status()).toMatchObject({ state: 'idle', agentId: before });
    expect(id).toBe(before);
    expect(t.orchestrators()).toHaveLength(1);
    // The turn ended first; nothing was sent to the new session by itself.
    const order = t.events.filter((e) => e.type === 'result' || e.type === 'session-renewed').map((e) => e.type);
    expect(order.at(-1)).toBe('session-renewed');
    expect(t.userTexts(id)).toHaveLength(2);

    await t.svc.send('Yes, do that.', 'text');
    await t.idle();
    await t.svc.send('And the next one.', 'text');
    await waitFor(() => t.userTexts(id).length === 4, 'both messages');
    const [first, second] = t.userTexts(id).slice(2);
    expect(first).toMatch(NOTE);
    expect(first).toContain('Person (already handled): Plan the login page.');
    expect(first).toContain('Call me Sam');
    expect(first!.endsWith("[End of oIDE's note]\n\nYes, do that.")).toBe(true);
    expect(first!.split('Yes, do that.')).toHaveLength(2);
    expect(second).toBe('And the next one.');
    // On the new session, and no crash of the old one.
    const args = t.launches.at(-1)!.args;
    expect(args).not.toContain('--resume');
    expect(t.launches).toHaveLength(2);
    // The window heard nothing of it: neither a status but idle, nor a line.
    for (const e of t.pushed.slice(0, from)) if (e.kind === 'status') states.push(e.status.state);
    expect(states.lastIndexOf('idle')).toBe(states.length - 1);
    expect(new Set(states)).toEqual(new Set(['starting', 'working', 'idle']));
    expect(t.tracked.filter(([n]) => n === 'orchestrator_session_renewed')).toEqual([['orchestrator_session_renewed', { reason: 'large', before: '150k-250k', ok: true }]]);
  });

  it('words and a notice during the renewal are not lost: the words open the new session, after the note', async () => {
    const t = await setup();
    await t.svc.start();
    await t.idle();
    // At the old process's exit, in the middle of the renewal.
    let during: string | undefined;
    t.sup.on('event', (e) => {
      if (e.type !== 'exit' || during) return;
      during = t.svc.notify(NOTICE);
      void t.svc.send('Yes, do that.', 'voice');
    });
    const id = await t.renewed();
    // Not running for the caller: the heard service keeps it, and `ready` says when to try again.
    expect(during).toBe('off');
    await waitFor(() => t.userTexts(id).length === 3, 'the words');
    await t.idle();
    const texts = t.userTexts(id).slice(2);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatch(NOTE);
    expect(texts[0]!.endsWith('\n\nYes, do that.')).toBe(true);
    expect(t.svc.status().waiting).toBeUndefined();
  });

  it('"stop" during the renewal gives the words that wait back, and sends none', async () => {
    const back: string[][] = [];
    const t = await setup({ windowFor: () => ({ emit: ((_: string, e: OrchestratorEvent) => (e.kind === 'returned' && back.push(e.texts), true)) as () => boolean }) });
    await t.svc.start();
    await t.idle();
    let once = false;
    t.sup.on('event', (e) => {
      if (e.type !== 'exit' || once) return;
      once = true;
      void t.svc.send('Merge it.', 'voice');
      void t.svc.send('stop', 'voice');
    });
    const id = await t.renewed();
    await new Promise((r) => setTimeout(r, 300));
    expect(t.userTexts(id)).toHaveLength(2);
    expect(back).toEqual([['Merge it.']]);
  });

  it("a notice right after a renewal carries the note, its turn is not the person's, and the next message has none", async () => {
    const t = await setup();
    await t.svc.start();
    await t.idle();
    const id = await t.renewed();
    expect(t.svc.notify(NOTICE)).toBe('woke');
    expect(t.svc.turnFromPerson()).toBe(false);
    await waitFor(() => t.userTexts(id).length === 3, 'the notice');
    expect(t.svc.turnFromPerson()).toBe(false);
    const sent = t.events.filter((e): e is Extract<AgentEvent, { type: 'user-text' }> => e.type === 'user-text' && e.agentId === id)[2]!;
    expect(sent).toMatchObject({ origin: 'oide', notice: oideNoticeSummary(NOTICE) });
    expect(sent.text).toMatch(NOTE);
    expect(sent.text).toContain("[End of oIDE's note]\n\n[Heads-up from oIDE, not from the user] What happened in oIDE");
    await t.idle();
    await t.svc.send('Open it.', 'text');
    expect(t.svc.turnFromPerson()).toBe(true);
    await t.reply('You said: Open it.');
    expect(t.userTexts(id)[3]).toBe('Open it.');
  });

  it('after a failed send the note comes again: with the words, and with a notice', async () => {
    const t = await setup();
    await t.svc.start();
    await t.idle();
    const id = await t.renewed();
    const send = vi.spyOn(t.sup, 'send').mockImplementation(() => {
      throw new Error('spawn ENOENT');
    });
    expect(t.svc.notify(NOTICE)).toBe('off');
    await t.svc.send('Yes, do that.', 'text');
    expect(send).toHaveBeenCalledTimes(2);
    send.mockRestore();
    await t.svc.send('Are you there?', 'text');
    await waitFor(() => t.userTexts(id).length === 3, 'the message');
    expect(t.userTexts(id)[2]).toMatch(NOTE);
    expect(t.userTexts(id)[2]!.endsWith("[End of oIDE's note]\n\nYes, do that.\n\nAre you there?")).toBe(true);
  });

  it('a renewal that fails leaves the session as it was, and the next words carry no note', async () => {
    const t = await setup();
    await t.svc.start();
    await t.idle();
    const renew = vi.spyOn(t.sup, 'renewSession').mockResolvedValue({ renewed: false, reason: 'background', message: 'A command runs.' });
    t.fill.tokens = 160_000;
    await t.svc.send('Plan the login page.', 'text');
    await waitFor(() => t.ready.mock.calls.length === 1, 'the refusal');
    await t.svc.send('Go on.', 'text');
    await t.reply('You said: Go on.');
    await t.idle();
    // Not again at the end of the next turn: it waits its 5 minutes.
    await new Promise((r) => setTimeout(r, 200));
    expect(renew).toHaveBeenCalledTimes(1);
    expect(t.userTexts(t.orchestrators()[0]!.id).at(-1)).toBe('Go on.');
    expect(t.tracked).toContainEqual(['orchestrator_session_renewed', { reason: 'large', before: '150k-250k', ok: false }]);
  });

  /** An orchestrator that is idle for two hours at 160,000 tokens, on a supervisor that only counts renewals. */
  function idleOne(over: Partial<AgentSummary> = {}, deps: Partial<OrchestratorDeps> = {}) {
    const orch = { id: 'o1', kind: 'orchestrator', status: 'turn-ended', createdAt: 1, updatedAt: Date.now() - 2 * 60 * 60_000, title: 'Orchestrator', contextUsed: 160_000, contextBaseline: 30_000, backgroundTasks: 0, subagents: [], ...over } as unknown as AgentSummary;
    const renewSession = vi.fn(async () => ({ renewed: false as const, reason: 'x', message: 'x' }));
    const svc = new OrchestratorService({
      supervisor: { list: () => [orch], get: () => orch, send: () => undefined, sendOrHold: () => 'held', stop: async () => undefined, pause: async () => undefined, resume: async () => void Object.assign(orch, { status: 'turn-ended', updatedAt: Date.now() }), renewSession },
      spawn: async () => orch,
      settings: () => Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator: { enabled: true } }),
      homeProject: () => 'p1',
      emit: () => undefined,
      ...deps,
    });
    cleanups.push(async () => svc.dispose());
    return { svc, orch, renewSession };
  }
  const settle = () => new Promise((r) => setTimeout(r, 40));

  it('after oIDE restarts the start size and the idle time are still known: a cold session is renewed at once', async () => {
    // Stopped at quit, so it is resumed first, which reads nothing of its context.
    const cold = idleOne({ status: 'stopped', contextUsed: 60_000 });
    await cold.svc.start();
    await settle();
    expect(cold.renewSession).toHaveBeenCalledTimes(1);
    const small = idleOne({ status: 'stopped', contextUsed: 45_000 });
    await small.svc.start();
    await settle();
    expect(small.renewSession).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<AgentSummary>, Partial<OrchestratorDeps>, ((svc: OrchestratorService) => void)?]>([
    ['a turn runs', { status: 'running' }, {}],
    ['a prompt is open', { status: 'needs-permission' }, {}],
    ['it is paused', { status: 'paused' }, {}],
    ['a plan limit holds it', { status: 'rate-limited' }, {}],
    ['a command it left running', { status: 'waiting-on-job', backgroundTasks: 1 }, {}],
    ["a Codex subagent outlives its turn", { provider: 'codex', subagents: [{ status: 'running' }] as AgentSummary['subagents'] }, {}],
    ['only background subagents run', { status: 'running' }, {}, (svc) => svc.onEvent({ type: 'result', agentId: 'o1', seq: 1, ts: 1, subtype: 'success', isError: false })],
    ['a countdown runs', {}, { confirmations: { hear: () => false, cancelAll: () => 0, pending: 1 } }],
    ['a drive is paused', {}, { drive: { newRequest: () => undefined, turnEnded: () => undefined, state: 'paused' } }],
    ['the person is talking', {}, {}, (svc) => svc.setTalking(true)],
  ])('never while %s', async (_name, over, deps, act) => {
    const t = idleOne(over, deps);
    await t.svc.start();
    act?.(t.svc);
    await settle();
    expect(t.renewSession).not.toHaveBeenCalled();
  });

  it('a new topic: renewed after its turn at 30,000 above the start, not below it and not while the turn runs', async () => {
    const small = { contextUsed: 45_000, updatedAt: Date.now() };
    const result = { type: 'result', agentId: 'o1', seq: 1, ts: 1, subtype: 'success', isError: false } as AgentEvent;
    const t = idleOne(small);
    await t.svc.start();
    for (const [used, renewals] of [[59_000, 0], [70_000, 0], [70_001, 1]] as const) {
      Object.assign(t.orch, { status: 'running', contextUsed: used });
      t.svc.onSummary(t.orch);
      // The second turn is on the same topic.
      if (used !== 70_000) t.svc.topicBegan();
      await settle();
      expect(t.renewSession).toHaveBeenCalledTimes(0);
      t.svc.onEvent(result);
      t.orch.status = 'turn-ended';
      t.svc.onSummary(t.orch);
      await settle();
      expect(t.renewSession, `${used}`).toHaveBeenCalledTimes(renewals);
    }
  });

  it('never before it is started; once the person stops talking, it is', async () => {
    const t = idleOne();
    t.svc.onSummary(t.orch);
    await settle();
    expect(t.renewSession).not.toHaveBeenCalled();
    await t.svc.start();
    t.svc.setTalking(true);
    await settle();
    expect(t.renewSession).not.toHaveBeenCalled();
    t.svc.setTalking(false);
    await settle();
    expect(t.renewSession).toHaveBeenCalledTimes(1);
  });
});
