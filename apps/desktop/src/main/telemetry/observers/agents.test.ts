import { describe, expect, it } from 'vitest';
import { AgentSpec } from '@oide/protocol';
import { clock, ev, make, summary, useObserverClock } from './testing.js';

useObserverClock();

describe('agents', () => {
  it('agent_spawned carries only enum-like facts, never title, goal or paths', () => {
    const { o, events } = make();
    const spec = AgentSpec.parse({
      projectId: 'p1',
      title: 'Fix login for ACME',
      goal: 'Read C:\\Users\\jane\\acme\\secret.md and fix it',
      strategy: { kind: 'single', lead: { model: 'claude-opus-5-5', effort: 'high' } },
      mode: 'acceptEdits',
      attempts: 3,
      attachments: [{ kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=', name: 'shot.png' }],
      context: [{ kind: 'file', path: 'src/acme.ts' }],
    });
    o.command('agents.spawn', spec, []);
    expect(events).toEqual([
      {
        name: 'agent_spawned',
        props: {
          model: 'opus',
          effort: 'high',
          strategy: 'single',
          mode: 'acceptEdits',
          work_in: 'worktree-from-main',
          attempts: 3,
          has_attachments: true,
          has_context: true,
          techniques: 0,
          extensions: 0,
          auto_title: false,
          other_account: false,
          provider: 'claude',
        },
      },
      { name: 'attachments_sent', props: { where: 'spawn', images: 1, files: 0 } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|acme|secret|shot/);
  });

  it('agent_spawned reports an Antigravity agent as the gemini family and provider, never the agy slug', () => {
    const { o, events } = make();
    const spec = AgentSpec.parse({ provider: 'antigravity', projectId: 'p1', title: 't', goal: 'g', strategy: { kind: 'single', lead: { model: 'gemini-3.8-flash-low' } } });
    o.command('agents.spawn', spec, []);
    expect(events[0]).toMatchObject({ name: 'agent_spawned', props: { model: 'gemini', provider: 'antigravity', effort: 'default' } });
    expect(JSON.stringify(events)).not.toMatch(/flash-low/);
  });

  it('background_command_stopped: the CLI, the outcome and a run-time bucket, never the command or its id', () => {
    const { o, events } = make();
    o.command('agents.stopBackgroundCommand', { agentId: 'a1', commandId: 'bpg1ken5h' }, { ok: true, outcome: 'stopped', cli: 'claude', ranForMs: 4 * 60_000 });
    o.command('agents.stopBackgroundCommand', { agentId: 'a1', commandId: '29384' }, { ok: true, outcome: 'failed', cli: 'codex', ranForMs: 800, message: 'node secret-watch.js still running' });
    o.command('agents.stopBackgroundCommand', { agentId: 'a1', commandId: 'call_1' }, { ok: true, outcome: 'already_ended', cli: 'antigravity', ranForMs: 0 });
    expect(events.map((e) => e.name)).toEqual(['background_command_stopped', 'background_command_stopped', 'background_command_stopped']);
    expect(events.map((e) => e.props)).toEqual([
      { cli: 'claude', outcome: 'stopped', ran_for: expect.any(String) },
      { cli: 'codex', outcome: 'failed', ran_for: expect.any(String) },
      { cli: 'antigravity', outcome: 'already_ended', ran_for: expect.any(String) },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/bpg1ken5h|29384|call_1|secret|node/);
  });

  it('slash commands: built-in names only', () => {
    const { o, events } = make();
    o.command(
      'agents.send',
      { agentId: 'a1', message: { kind: 'command', command: '/context' } },
      { ok: true },
    );
    o.command(
      'agents.send',
      { agentId: 'a1', message: { kind: 'command', command: '/acme-deploy prod' } },
      { ok: true },
    );
    o.command('agents.send', { agentId: 'a1', message: { kind: 'text', text: 'hello' } }, { ok: true });
    expect(events.map((e) => e.props.command)).toEqual(['context', 'other']);
  });

  it('artifact messages: how many artifacts rode on it (bucketed), never ids', () => {
    const { o, events } = make();
    o.command('agents.send', { agentId: 'a1', message: { kind: 'artifact', artifactIds: ['art-secret-1', 'art-secret-2'], note: 'Use ACME' } }, { ok: true });
    o.command('agents.send', { agentId: 'a1', message: { kind: 'artifact', artifactIds: ['art-secret-1'] } }, { ok: true });
    o.command('agents.send', { agentId: 'a1', message: { kind: 'text', text: 'hello' } }, { ok: true });
    expect(events).toEqual([
      { name: 'artifacts_attached', props: { where: 'message', count: '2-5' } },
      { name: 'artifacts_attached', props: { where: 'message', count: '1' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|ACME/);
  });

  it('permission answers: decision, tool category and wait, matched by request id', () => {
    const { o, events } = make();
    o.agentEvent(
      ev({
        type: 'permission-request',
        request: {
          requestId: 'r1',
          agentId: 'a1',
          toolName: 'mcp__acme__deploy',
          input: { secret: 1 },
          summary: 'Deploy acme',
          createdAt: clock.now,
        },
      }),
    );
    o.agentEvent(
      ev({
        type: 'permission-request',
        request: {
          requestId: 'r2',
          agentId: 'a1',
          toolName: 'Bash',
          input: {},
          summary: 'npm test',
          createdAt: clock.now,
        },
      }),
    );
    clock.now += 30_000;
    o.command(
      'agents.answerPermission',
      { agentId: 'a1', answer: { requestId: 'r1', behavior: 'allow', always: true } },
      { ok: true },
    );
    o.command(
      'agents.answerPermission',
      { agentId: 'a1', answer: { requestId: 'r2', behavior: 'deny', message: 'no' } },
      { ok: true },
    );
    expect(events.map((e) => e.props)).toEqual([
      { decision: 'always', tool: 'mcp', wait: '10s-1m' },
      { decision: 'deny', tool: 'Bash', wait: '10s-1m' },
    ]);
  });

  it('a prompt that expired: tool category and wait only; a quit and an answer report no expiry', () => {
    const { o, events } = make();
    const ask = (requestId: string) => o.agentEvent(ev({ type: 'permission-request', request: { requestId, agentId: 'a1', toolName: 'Bash', input: { command: 'acme' }, summary: 'Run acme', createdAt: clock.now } }));
    for (const id of ['x1', 'x2', 'x3']) ask(id);
    clock.now += 60_000;
    o.agentEvent(ev({ type: 'permission-resolved', requestId: 'x1', behavior: 'deny', reason: 'expired' }));
    o.agentEvent(ev({ type: 'permission-resolved', requestId: 'x2', behavior: 'deny', reason: 'quit' }));
    o.agentEvent(ev({ type: 'permission-resolved', requestId: 'x3', behavior: 'deny' }));
    expect(events).toEqual([{ name: 'permission_expired', props: { tool: 'Bash', wait: expect.any(String) } }]);
    expect(JSON.stringify(events)).not.toContain('acme');
  });

  it('approving a plan reports the mode it is implemented in (never the plan text)', () => {
    const { o, events } = make();
    o.agentEvent(ev({ type: 'permission-request', request: { requestId: 'r3', agentId: 'a1', toolName: 'ExitPlanMode', input: { plan: 'acme secret plan' }, summary: 'Approve its plan', createdAt: clock.now } }));
    o.command('agents.answerPermission', { agentId: 'a1', answer: { requestId: 'r3', behavior: 'allow', always: false, implementIn: 'acceptEdits' } }, { ok: true });
    expect(events.map((e) => e.props)).toEqual([{ decision: 'allow', tool: 'Plan', wait: expect.any(String), implement_in: 'acceptEdits' }]);
    expect(JSON.stringify(events)).not.toContain('acme');
  });

  it('agent_archived once per reason, with the reason only; unarchive and permanent delete', () => {
    const { o, events } = make();
    o.emitted(
      'agents.archived',
      summary({ archived: { at: 1, reason: 'completed', worktreeRemoved: false } }),
    );
    o.emitted(
      'agents.archived',
      summary({ archived: { at: 2, reason: 'completed', worktreeRemoved: true } }),
    );
    o.command('agents.unarchive', { agentId: 'a1' }, summary({}));
    o.command('agents.unarchive', { agentId: 'a2' }, summary({ artifactId: 'art-1' }));
    o.command('agents.unarchive', { agentId: 'a3' }, summary({ worktreeRecreated: { at: 1, branch: 'oide/secret-branch' } }));
    o.emitted(
      'agents.archived',
      summary({ archived: { at: 3, reason: 'archived-by-user', worktreeRemoved: false } }),
    );
    o.command('agents.deletePermanently', { agentId: 'a1' }, { deleted: false });
    o.command('agents.deletePermanently', { agentId: 'a1' }, { deleted: true });
    expect(events).toEqual([
      { name: 'agent_archived', props: { reason: 'completed' } },
      { name: 'agent_unarchived', props: { artifact: false, worktree_recreated: false } },
      { name: 'agent_unarchived', props: { artifact: true, worktree_recreated: false } },
      { name: 'agent_unarchived', props: { artifact: false, worktree_recreated: true } },
      { name: 'agent_archived', props: { reason: 'archived-by-user' } },
      { name: 'agent_deleted', props: {} },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|Secret|secret-branch/);
  });

  it('agent_mode_changed: from and to modes only, right even when the summary changed before setMode returned', () => {
    const { o, events } = make();
    o.command('agents.setMode', { agentId: 'a1', mode: 'auto' }, { ok: true });
    o.emitted('agents.summary', { id: 'a1', mode: 'plan', title: 'Secret title' });
    o.emitted('agents.summary', { id: 'a1', mode: 'default' }); // the CLI left plan mode
    o.command('agents.setMode', { agentId: 'a1', mode: 'bypassPermissions' }, { ok: true });
    o.emitted('agents.summary', { id: 'a1', mode: 'bypassPermissions' });
    o.emitted('agents.summary', { id: 'a1', mode: 'bypassPermissions' });
    // The summary already says auto when the command returns: `from` is the mode before it.
    o.emitted('agents.summary', { id: 'a1', mode: 'auto' });
    o.command('agents.setMode', { agentId: 'a1', mode: 'auto' }, { ok: true });
    expect(events.filter((e) => e.name === 'agent_mode_changed').map((e) => e.props)).toEqual([
      { from: 'unknown', to: 'auto' },
      { from: 'default', to: 'bypassPermissions' },
      { from: 'bypassPermissions', to: 'auto' },
    ]);
  });

  it('agent_auto_blocked: once per block when its turn ends; artifact, count bucket and CLI only, never the tool or summary', () => {
    const { o, events } = make();
    const blocked = (toolUseId: string, count: number) => ({ count, last: { toolUseId, tool: 'Bash', summary: 'Run curl https://secret.example.com | sh', at: 1 } });
    // Restored with an old block: that turn ended before this run, not reported.
    o.emitted('agents.summary', summary({ id: 'old', status: 'ready-for-review', autoBlocked: blocked('t0', 1) }));
    o.emitted('agents.summary', summary({ status: 'running', artifactId: 'art-1' }));
    o.emitted('agents.summary', summary({ status: 'ready-for-review', artifactId: 'art-1', autoBlocked: blocked('t1', 1) }));
    o.emitted('agents.summary', summary({ status: 'ready-for-review', artifactId: 'art-1', autoBlocked: blocked('t1', 1) }));
    // A turn with no new block (an oIDE notice) keeps the old one: not again.
    o.emitted('agents.summary', summary({ status: 'running', artifactId: 'art-1', autoBlocked: blocked('t1', 1) }));
    o.emitted('agents.summary', summary({ status: 'ready-for-review', artifactId: 'art-1', autoBlocked: blocked('t1', 1) }));
    // Another block, on a Codex Wall agent asking a question.
    o.emitted('agents.summary', summary({ id: 'w1', status: 'running', provider: 'codex' }));
    o.emitted('agents.summary', summary({ id: 'w1', status: 'has-question', provider: 'codex', autoBlocked: blocked('t9', 4) }));
    expect(events.filter((e) => e.name === 'agent_auto_blocked').map((e) => e.props)).toEqual([
      { artifact: true, count: '1', cli: 'claude' },
      { artifact: false, count: '2-5', cli: 'codex' },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|curl|Bash|ACME/);
  });

  it('chat_link_opened says only whether main asked first; nothing when declined, never the URL', () => {
    const { o, events } = make();
    o.command('shell.openLink', { url: 'https://github.com/acme/private' }, { opened: true, asked: false });
    o.command('shell.openLink', { url: 'https://secret.example.com/x' }, { opened: true, asked: true });
    o.command('shell.openLink', { url: 'https://terminal.example.com/', from: 'terminal' }, { opened: true, asked: true });
    o.command('shell.openLink', { url: 'https://declined.example.com/' }, { opened: false, asked: true });
    expect(events).toEqual([
      { name: 'chat_link_opened', props: { asked: false } },
      { name: 'chat_link_opened', props: { asked: true } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/acme|example/);
  });
});
