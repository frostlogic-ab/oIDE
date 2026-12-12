import { describe, expect, it } from 'vitest';
import { clock, ev, make, useObserverClock } from './testing.js';

useObserverClock();

describe('agent events', () => {
  it('agent_titled: how long after the start the agent named its task, never the title', () => {
    const { o, events } = make();
    o.agentEvent(ev({ type: 'title-changed', title: 'ACME secret task' })); // no run seen: nothing to measure
    o.agentEvent(ev({ type: 'status', status: 'starting' }));
    clock.now += 20_000;
    o.agentEvent(ev({ type: 'title-changed', title: 'ACME secret task', parentToolUseId: 'task-1' }));
    o.agentEvent(ev({ type: 'title-changed', title: 'ACME secret task' }));
    expect(events.filter((e) => e.name === 'agent_titled')).toHaveLength(1);
    expect(events.find((e) => e.name === 'agent_titled')!.props).toHaveProperty('after');
    expect(JSON.stringify(events)).not.toMatch(/ACME|secret/);
  });

  it('agent_finished: outcome, duration, first output, subagents, tokens, turns', () => {
    const { o, events } = make();
    o.agentEvent(ev({ type: 'status', status: 'queued' }));
    clock.now += 5_000;
    o.agentEvent(ev({ type: 'status', status: 'starting' }));
    clock.now += 1_500;
    o.agentEvent(ev({ type: 'partial', text: 'secret output' }));
    o.agentEvent(
      ev({ type: 'usage', usage: { input: 30_000, output: 25_000, cacheRead: 0, cacheCreation: 0 } }),
    );
    o.agentEvent(
      ev({
        type: 'subagent',
        subagent: { id: 't1', agentId: 'a1', name: 'reviewer', task: 'secret task', status: 'running' },
      }),
    );
    o.agentEvent(
      ev({
        type: 'subagent',
        subagent: { id: 't1', agentId: 'a1', name: 'reviewer', task: 'secret task', status: 'done' },
      }),
    );
    o.agentEvent(ev({ type: 'result', subtype: 'success', isError: false, numTurns: 7 }));
    clock.now += 120_000;
    o.agentEvent(ev({ type: 'status', status: 'ready-for-review' }));
    expect(events).toEqual([
      {
        name: 'agent_finished',
        props: {
          outcome: 'ready-for-review',
          duration: '1-5m',
          duration_ms: 121_500,
          first_output_ms: 1_500,
          subagents: '1',
          tokens: '10k-100k',
          turns: '6-20',
        },
      },
    ]);
    // A second terminal status without a new start is not another run.
    o.agentEvent(ev({ type: 'status', status: 'done' }));
    expect(events).toHaveLength(1);
  });

  it('agent errors: an error report with the code only, and the code on agent_finished', () => {
    const { o, events, errors } = make();
    o.agentEvent(ev({ type: 'status', status: 'running' }));
    o.agentEvent(ev({ type: 'error', message: 'auth failed for jane@acme.com at C:\\x', code: 'auth' }));
    o.agentEvent(ev({ type: 'error', message: 'again', code: 'auth' }));
    o.agentEvent(ev({ type: 'status', status: 'error' }));
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toMatch(/jane|acme|C:/);
    expect(errors[0]!.e).toEqual({ name: 'AgentError', message: 'agent error: auth', stack: '' });
    expect(events[0]!.props.error_code).toBe('auth');
  });

  it('unknown CLI events are counted by type and reported in aggregate', () => {
    const { o, events } = make();
    for (let i = 0; i < 3; i++) o.agentEvent(ev({ type: 'unknown', rawType: 'system/new_thing' }));
    o.agentEvent(ev({ type: 'unknown', rawType: 'C:\\Users\\jane' }));
    o.flushUnknownCliEvents();
    expect(events).toEqual([
      { name: 'cli_unknown_event', props: { event_type: 'system/new_thing', count: 3 } },
    ]);
    o.flushUnknownCliEvents();
    expect(events).toHaveLength(1);
  });
});
