import { describe, expect, it } from 'vitest';
import { Commands, type OrchestratorStatus } from '@oide/protocol';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { ORCHESTRATOR_COMMANDS, registerOrchestratorHandlers } from './orchestrator.js';

const meta = { senderId: 1, frameUrl: 'file:///app/index.html' };

const status: OrchestratorStatus = { state: 'idle', agentId: 'agt-1', voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } };

function setup(web: boolean) {
  const sent: Array<[string, string]> = [];
  const orchestrator = {
    start: async () => status,
    stop: async () => ({ ...status, state: 'off' as const }),
    status: () => status,
    send: async (text: string, source: string) => void sent.push([text, source]),
  };
  const router = new IpcRouter();
  registerOrchestratorHandlers(router, { platform: { web }, orchestrator } as unknown as Services, {} as MainContext);
  return { sent, call: (command: string, input: unknown) => router.dispatch({ command, input }, meta) };
}

/** The orchestrator's commands (ADR 0059) on main's orchestrator service; `unavailable` in web mode. */
describe('orchestrator handlers', () => {
  it('cover every orchestrator.* command in the contract', () => {
    expect([...ORCHESTRATOR_COMMANDS].sort()).toEqual(Object.keys(Commands).filter((c) => c.startsWith('orchestrator.')).sort());
  });

  it('start, stop, status and send go to the service, after validating the input', async () => {
    const { call, sent } = setup(false);
    expect(await call('orchestrator.start', undefined)).toMatchObject({ ok: true, value: { state: 'idle', agentId: 'agt-1' } });
    expect(await call('orchestrator.status', undefined)).toMatchObject({ ok: true, value: { state: 'idle' } });
    expect(await call('orchestrator.stop', undefined)).toMatchObject({ ok: true, value: { state: 'off' } });
    expect(await call('orchestrator.send', { text: ' Create a design for this brief ', source: 'voice' })).toMatchObject({ ok: true });
    expect(sent).toEqual([['Create a design for this brief', 'voice']]);
    expect(await call('orchestrator.send', { text: 'hi', source: 'agent' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    // Cloud realtime keys arrive with the cloud realtime voice card.
    expect(await call('orchestrator.setRealtimeKey', { provider: 'openai-realtime', key: null })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });

  it('answer unavailable in web mode, after validating the input', async () => {
    const { call, sent } = setup(true);
    for (const name of ['orchestrator.start', 'orchestrator.stop', 'orchestrator.status']) {
      expect(await call(name, undefined), name).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    }
    expect(await call('orchestrator.send', { text: 'Create a design for this brief', source: 'voice' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('orchestrator.setRealtimeKey', { provider: 'openai-realtime', key: null })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('orchestrator.send', { text: 'hi', source: 'agent' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(sent).toEqual([]);
  });
});
