import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentEventDraft, AgentProvider, BackgroundCommandInfo } from '@oide/protocol';
import { fixtureEvents, REPO, stamp } from '../test/helpers.js';
import { AcpTranslator } from './acp/translate.js';
import { BackgroundCommandTracker, readResultText } from './background.js';
import { CodexTranslator } from './codex/translate.js';
import { AgentReducer, createSummary } from './reducer.js';

/**
 * BackgroundCommandTracker on the REAL recordings of background commands (2026-12-14): Claude Code 2.1.333
 * (tools/fake-claude/fixtures/real-background-*.jsonl), Codex 0.172.0 and agy 1.5.30 (tools/codex-fixtures,
 * tools/agy-fixtures real-background*.jsonl). Wiki: cli-integration, codex and antigravity › Background commands.
 */

interface Replay {
  tracker: BackgroundCommandTracker;
  /** Each command's statuses in the order they changed. */
  statuses: Map<string, string[]>;
}

function replay(events: AgentEvent[], provider?: AgentProvider, before?: (t: BackgroundCommandTracker, e: AgentEvent) => void): Replay {
  const tracker = new BackgroundCommandTracker('agent-1', provider ? { provider } : {});
  const statuses = new Map<string, string[]>();
  for (const e of events) {
    before?.(tracker, e);
    for (const c of tracker.onEvent(e)) {
      const seen = statuses.get(c.id) ?? [];
      if (seen.at(-1) !== c.status) seen.push(c.status);
      statuses.set(c.id, seen);
    }
  }
  return { tracker, statuses };
}

const claude = (name: string) => replay(fixtureEvents(`real-background-${name}.jsonl`));

type Rec = { dir: string; msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown } };
const records = (dir: string, name: string): Rec[] =>
  readFileSync(join(REPO, 'tools', dir, 'fixtures', `real-${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Rec);

/** A Codex recording through the translator as the driver feeds it (turn/completed ends the turn). */
function codexEvents(name: string): AgentEvent[] {
  const t = new CodexTranslator();
  const out: AgentEventDraft[] = [];
  for (const e of records('codex-fixtures', name)) {
    if (e.dir !== 'in' || !e.msg.method || e.msg.id !== undefined) continue;
    if (e.msg.method === 'turn/started') t.beginTurn();
    else if (e.msg.method === 'turn/completed') out.push(...t.endTurn(e.msg.params));
    else out.push(...t.notification(e.msg.method, e.msg.params));
  }
  return stamp(out);
}

/** An agy recording through the ACP translator: session updates, and each `session/prompt` answer ends its turn. */
function agyEvents(name: string): AgentEvent[] {
  const t = new AcpTranslator();
  const prompts = new Set<number>();
  const out: AgentEventDraft[] = [];
  for (const e of records('agy-fixtures', name)) {
    if (e.dir === 'out' && e.msg.method === 'session/prompt' && e.msg.id !== undefined) {
      prompts.add(e.msg.id);
      t.beginTurn();
    } else if (e.dir === 'in' && e.msg.method === 'session/update') out.push(...t.update(e.msg.params));
    else if (e.dir === 'in' && !e.msg.method && e.msg.id !== undefined && prompts.has(e.msg.id)) out.push(...t.endTurn(e.msg.result as { stopReason: string }));
  }
  return stamp(out);
}

const only = (r: Replay): BackgroundCommandInfo => {
  const list = r.tracker.list();
  expect(list).toHaveLength(1);
  return list[0]!;
};

describe('BackgroundCommandTracker: Claude Code 2.1.333 (real recordings)', () => {
  it('finish: ends on its own with exit code 3; the output tail is what the agent read', () => {
    const r = claude('finish');
    const c = only(r);
    expect(c).toMatchObject({ id: 'bqcm7mzjh', agentId: 'agent-1', toolUseId: 'toolu_0001', command: 'node finish.js', description: 'Run finish.js in background', status: 'failed', exitCode: 3 });
    expect(r.statuses.get('bqcm7mzjh')).toEqual(['running', 'failed']);
    expect(c.outputTail).toBe('step 1\nstep 2\nstep 3\nfinish done\n');
    expect(c.subagentId).toBeUndefined();
    expect(c.endedAt).toBeGreaterThan(c.startedAt);
  });

  it('kill: the agent stops it with TaskStop', () => {
    const r = claude('kill');
    expect(only(r)).toMatchObject({ id: 'bwytgk1c5', command: 'node sleep.js', status: 'stopped' });
    expect(only(r).exitCode).toBeUndefined();
    expect(r.statuses.get('bwytgk1c5')).toEqual(['running', 'stopped']);
  });

  it('watcher: three reads refresh the tail, then TaskStop stops it', () => {
    const tails: string[] = [];
    const tracker = new BackgroundCommandTracker('agent-1');
    for (const e of fixtureEvents('real-background-watcher.jsonl')) for (const c of tracker.onEvent(e)) if (c.outputTail && tails.at(-1) !== c.outputTail) tails.push(c.outputTail);
    expect(tails).toEqual(['tick 1\n', 'tick 1\ntick 2\ntick 3\ntick 4\n', 'tick 1\ntick 2\ntick 3\ntick 4\ntick 5\ntick 6\ntick 7\ntick 8\n']);
    expect(tracker.list()).toEqual([expect.objectContaining({ id: 'bxj55x0xb', command: 'node tick.js', status: 'stopped' })]);
  });

  it('timeout: a foreground command moved past its timeout, and a background one killed at its limit', () => {
    const r = claude('timeout');
    const [moved, limited] = r.tracker.list();
    expect(r.tracker.list()).toHaveLength(2); // `sleep 6` (task_started is_backgrounded: false) is no background command.
    expect(moved).toMatchObject({ id: 'bbwmn5hu2', toolUseId: 'toolu_0001', command: 'node sleep.js', status: 'done', exitCode: 0, outputTail: 'sleeping', timeoutMs: 30 * 60_000 });
    expect(r.statuses.get('bbwmn5hu2')).toEqual(['running', 'done']);
    expect(limited).toMatchObject({ id: 'brmi940yh', toolUseId: 'toolu_0002', status: 'timed-out', timeoutMs: 3000, outputTail: 'sleeping\n\n[killed]\n' });
    expect(limited!.exitCode).toBeUndefined();
    expect(r.statuses.get('brmi940yh')).toEqual(['running', 'stopped', 'timed-out']);
  });

  it('turn-end: it ends between turns, after the result', () => {
    const r = claude('turn-end');
    expect(only(r)).toMatchObject({ id: 'bqho35tj9', command: 'node later.js', status: 'done', exitCode: 0 });
    expect(r.statuses.get('bqho35tj9')).toEqual(['running', 'done']);
  });

  it("stop-task: oIDE's stop_task ends it as stopped", () => {
    const r = claude('stop-task');
    expect(only(r)).toMatchObject({ id: 'bpg1ken5h', command: 'node tick.js', description: 'Start tick.js watcher in background', status: 'stopped' });
    expect(r.statuses.get('bpg1ken5h')).toEqual(['running', 'stopped']);
  });

  it('subagent: a command a subagent starts is attributed to that subagent', () => {
    // The lead's Agent call is toolu_0001; the subagent's Bash call (toolu_0002) carries it as parent_tool_use_id.
    // task_started / task_notification name the subagent's Bash call and add owned_by_subagent + parent_task_id.
    const r = claude('subagent');
    const c = only(r);
    expect(c).toMatchObject({ id: 'bnqosszf6', toolUseId: 'toolu_0002', subagentId: 'toolu_0001', command: 'node finish.js', status: 'failed', exitCode: 3 });
    // The subagent's own Reads of the output file refresh the tail ("[exited with code 3]" is the CLI's own line).
    expect(c.outputTail).toBe('step 1\nstep 2\nstep 3\nfinish done\n\n[exited with code 3]\n');
    expect(r.statuses.get('bnqosszf6')).toEqual(['running', 'failed']);
  });

  it('the CLI exiting stops every command still running', () => {
    const events = fixtureEvents('real-background-turn-end.jsonl');
    const cut = events.findIndex((e) => e.type === 'result');
    const exit: AgentEvent = { type: 'exit', code: 0, signal: null, agentId: 'agent-1', seq: 9999, ts: 9_999 };
    const r = replay([...events.slice(0, cut + 1), exit]);
    expect(only(r)).toMatchObject({ id: 'bqho35tj9', status: 'stopped', endedAt: 9_999 });
    expect(r.statuses.get('bqho35tj9')).toEqual(['running', 'stopped']);
  });

  it('a task that leaves the CLI’s task list without a notification is gone', () => {
    const events = fixtureEvents('real-background-kill.jsonl').filter((e) => !(e.type === 'subagent-task' && e.phase !== 'started') && !(e.type === 'tool-use' && e.name === 'TaskStop'));
    expect(only(replay(events))).toMatchObject({ id: 'bwytgk1c5', status: 'stopped' });
  });

  it('events stored before the typed fields (no task list, no task type, no backgroundTaskId) give the same records', () => {
    const strip = (e: AgentEvent): AgentEvent => {
      if (e.type === 'background-tasks') return { ...e, tasks: undefined } as AgentEvent;
      if (e.type === 'tool-result') return { ...e, backgroundTaskId: undefined } as AgentEvent;
      if (e.type === 'subagent-task') return { ...e, taskType: undefined, outputFile: undefined } as AgentEvent;
      return e;
    };
    for (const name of ['finish', 'kill', 'timeout', 'turn-end', 'watcher', 'stop-task']) {
      const events = fixtureEvents(`real-background-${name}.jsonl`);
      expect(replay(events.map(strip)).tracker.list(), name).toEqual(replay(events).tracker.list());
    }
  });
});

describe('BackgroundCommandTracker: Codex 0.172.0 (real recordings)', () => {
  it('background: a watcher left open past its turn; the agent’s Ctrl-C ends it (exit 1). later.js ended in its turn.', () => {
    const r = replay(codexEvents('background'), 'codex');
    const c = only(r);
    expect(c).toMatchObject({ id: '14125', command: 'node tick.js', status: 'failed', exitCode: 1 });
    expect(c.toolUseId).toMatch(/^exec-/);
    expect(c.outputTail).toMatch(/^tick 1\ntick 2\n/);
    expect(c.outputTail).not.toMatch(/\(exit 1\)$/);
    expect(r.statuses.get('14125')).toEqual(['running', 'failed']);
  });

  it('background-terminate: terminate ends it with exit -1; after oIDE asked for the stop it reads as stopped', () => {
    expect(only(replay(codexEvents('background-terminate'), 'codex'))).toMatchObject({ command: 'node tick.js', status: 'failed', exitCode: -1 });
    const r = replay(codexEvents('background-terminate'), 'codex', (t, e) => {
      if (e.type === 'tool-result') for (const c of t.list()) if (c.status === 'running') t.requestStop(c.id);
    });
    expect(only(r)).toMatchObject({ status: 'stopped', exitCode: -1, stopRequested: true });
  });
});

describe('BackgroundCommandTracker: agy 1.5.30 (real recordings)', () => {
  it('background: run_command open past its turn; manage_task kill stops it. later.js ended inside its turn.', () => {
    const r = replay(agyEvents('background'), 'antigravity');
    const c = only(r);
    expect(c).toMatchObject({ id: c.toolUseId, command: 'node tick.js', description: 'Start tick.js watcher', status: 'stopped', exitCode: -1 });
    expect(c.outputTail).toMatch(/^tick 1\ntick 2\n/);
    expect(r.statuses.get(c.id)).toEqual(['running', 'stopped']);
  });

  it('background-kill-tree: ended from outside it reads as exit 1; stopped once oIDE asked for it', () => {
    const plain = only(replay(agyEvents('background-kill-tree'), 'antigravity'));
    expect(plain).toMatchObject({ command: 'node tick.js', status: 'failed', exitCode: 1 });
    expect(plain.outputTail).toMatch(/^tick 1\n/);
    const r = replay(agyEvents('background-kill-tree'), 'antigravity', (t, e) => {
      if (e.type === 'tool-result') for (const c of t.list()) if (c.status === 'running') t.requestStop(c.id);
    });
    expect(only(r)).toMatchObject({ status: 'stopped', exitCode: 1 });
  });
});

describe('background commands in the summary', () => {
  it.each([
    ['codex', codexEvents('background')],
    ['antigravity', agyEvents('background')],
  ] as const)('%s: a turn that ends without a question while its command runs is waiting-on-job (ADR 0064)', (provider, events) => {
    const reducer = new AgentReducer(createSummary({ id: 'agent-1', projectId: 'p1', title: 'T', mode: 'default', model: 'default', provider, status: 'running', now: 1 }));
    const atResult: Array<[number, string]> = [];
    for (const e of events) {
      reducer.apply(e);
      if (e.type === 'result') atResult.push([reducer.background.running(), reducer.summary.status]);
    }
    expect(atResult.filter(([running]) => running > 0).length).toBeGreaterThan(0);
    for (const [running, status] of atResult) expect(status).toBe(running > 0 ? 'waiting-on-job' : 'turn-ended');
  });

  it('the reducer keeps them in AgentSummary.backgroundCommands', () => {
    const reducer = new AgentReducer(createSummary({ id: 'agent-1', projectId: 'p1', title: 'T', mode: 'default', model: 'sonnet', now: 1 }));
    expect(reducer.summary.backgroundCommands).toEqual([]);
    for (const e of fixtureEvents('real-background-finish.jsonl')) reducer.apply(e);
    expect(reducer.summary.backgroundCommands).toEqual([expect.objectContaining({ id: 'bqcm7mzjh', status: 'failed', exitCode: 3 })]);
    expect(reducer.summary.backgroundTasks).toBe(0);
  });

  it("a subagent's command is listed once, under that subagent; the bash task is not a second subagent", () => {
    const reducer = new AgentReducer(createSummary({ id: 'agent-1', projectId: 'p1', title: 'T', mode: 'default', model: 'sonnet', now: 1 }));
    for (const e of fixtureEvents('real-background-subagent.jsonl')) reducer.apply(e);
    expect(reducer.summary.subagents.map((s) => s.id)).toEqual(['toolu_0001']);
    expect(reducer.summary.backgroundCommands).toEqual([expect.objectContaining({ id: 'bnqosszf6', subagentId: 'toolu_0001', status: 'failed', exitCode: 3 })]);
    expect(reducer.summary.backgroundTasks).toBe(0);
  });

  it('a new reducer (restart, unarchive) takes what was running as stopped: its process is gone', () => {
    const events = fixtureEvents('real-background-turn-end.jsonl');
    const first = new AgentReducer(createSummary({ id: 'agent-1', projectId: 'p1', title: 'T', mode: 'default', model: 'sonnet', now: 1 }));
    for (const e of events.slice(0, events.findIndex((e) => e.type === 'result') + 1)) first.apply(e);
    expect(first.summary.backgroundCommands.map((c) => c.status)).toEqual(['running']);
    const second = new AgentReducer(first.summary);
    expect(second.summary.backgroundCommands).toEqual([expect.objectContaining({ id: 'bqho35tj9', status: 'stopped', endedAt: first.summary.updatedAt })]);
    expect(second.background.list()).toEqual(second.summary.backgroundCommands);
  });
});

describe('readResultText', () => {
  it('drops the Read tool’s line numbers, keeps other text as is', () => {
    expect(readResultText('1\tstep 1\n2\tstep 2\n3\t')).toBe('step 1\nstep 2\n');
    expect(readResultText('     1\ta\n     2\t')).toBe('a\n');
    expect(readResultText('no numbers here')).toBe('no numbers here');
  });
});
