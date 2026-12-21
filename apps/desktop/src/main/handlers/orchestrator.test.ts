import { describe, expect, it } from 'vitest';
import { Commands, type OrchestratorStatus } from '@oide/protocol';
import { MemorySecretStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { ORCHESTRATOR_COMMANDS, registerOrchestratorHandlers } from './orchestrator.js';

const meta = { senderId: 1, frameUrl: 'file:///app/index.html' };

const status: OrchestratorStatus = { state: 'idle', agentId: 'agt-1', voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } };

function setup(web: boolean, secrets = new MemorySecretStore()) {
  const sent: Array<[string, string]> = [];
  const orchestrator = {
    start: async () => status,
    stop: async () => ({ ...status, state: 'off' as const }),
    status: () => ({ ...status, realtimeKeys: { 'openai-realtime': secrets.has('voice:openai-realtime'), 'gemini-live': secrets.has('voice:gemini-live') } }),
    send: async (text: string, source: string) => void sent.push([text, source]),
  };
  const answered: Array<[string, string]> = [];
  const confirmations = { answer: (id: string, action: string) => id === 'confirm-1' && answered.push([id, action]) > 0 };
  const closed: string[] = [];
  const voice = { realtime: { closeAll: () => closed.push('closeAll'), keyChanged: (p: string) => closed.push(`keyChanged:${p}`) } };
  const router = new IpcRouter();
  registerOrchestratorHandlers(router, { platform: { web }, orchestrator, confirmations, secrets, voice } as unknown as Services, {} as MainContext);
  return { sent, answered, secrets, closed, call: (command: string, input: unknown) => router.dispatch({ command, input }, meta) };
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
  });

  it('"stop" (Esc twice, the Stop button) also closes the cloud realtime voice; other requests do not', async () => {
    const { call, closed, sent } = setup(false);
    await call('orchestrator.send', { text: 'Open the board', source: 'text' });
    expect(closed).toEqual([]);
    await call('orchestrator.send', { text: 'stop', source: 'text' });
    expect(closed).toEqual(['closeAll']);
    expect(sent.at(-1)).toEqual(['stop', 'text']);
  });

  it("setRealtimeKey stores the person's own key in the secrets store and Remove deletes it; the key never comes back", async () => {
    const { call, secrets } = setup(false);
    const saved = await call('orchestrator.setRealtimeKey', { provider: 'openai-realtime', key: ' sk-test-12345678 ' });
    expect(saved).toMatchObject({ ok: true, value: { realtimeKeys: { 'openai-realtime': true, 'gemini-live': false } } });
    expect(JSON.stringify(saved)).not.toContain('sk-test');
    expect(secrets.get('voice:openai-realtime')).toBe('sk-test-12345678');
    expect(await call('orchestrator.setRealtimeKey', { provider: 'openai-realtime', key: null })).toMatchObject({ ok: true, value: { realtimeKeys: { 'openai-realtime': false } } });
    expect(secrets.has('voice:openai-realtime')).toBe(false);
    expect(await call('orchestrator.setRealtimeKey', { provider: 'gemini-live', key: 'short' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('orchestrator.setRealtimeKey', { provider: 'local', key: 'sk-test-12345678' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('setRealtimeKey answers unavailable when secure storage is off, and saves nothing', async () => {
    const secrets = new MemorySecretStore();
    secrets.set = () => {
      throw new Error('Secure storage is not available on this system; the secret was not saved.');
    };
    const { call } = setup(false, secrets);
    expect(await call('orchestrator.setRealtimeKey', { provider: 'gemini-live', key: 'AIza-test-12345678' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(secrets.has('voice:gemini-live')).toBe(false);
  });

  it("confirmAnswer passes the pill's Cancel or Now on for the exact running countdown only", async () => {
    const { call, answered } = setup(false);
    expect(await call('orchestrator.confirmAnswer', { id: 'confirm-1', action: 'now' })).toMatchObject({ ok: true });
    expect(await call('orchestrator.confirmAnswer', { id: 'confirm-2', action: 'cancel' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call('orchestrator.confirmAnswer', { id: 'confirm-1', action: 'allow' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(answered).toEqual([['confirm-1', 'now']]);
    expect(await setup(true).call('orchestrator.confirmAnswer', { id: 'confirm-1', action: 'now' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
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
