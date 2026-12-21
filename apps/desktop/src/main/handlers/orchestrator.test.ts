import { describe, expect, it } from 'vitest';
import { Commands } from '@oide/protocol';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { ORCHESTRATOR_COMMANDS, registerOrchestratorHandlers } from './orchestrator.js';

const meta = { senderId: 1, frameUrl: 'file:///app/index.html' };

function setup(web: boolean) {
  const router = new IpcRouter();
  registerOrchestratorHandlers(router, { platform: { web } } as unknown as Services, {} as MainContext);
  return (command: string, input: unknown) => router.dispatch({ command, input }, meta);
}

/** The orchestrator's commands (ADR 0059) answer `unavailable` until the orchestrator service lands, and in web mode. */
describe('orchestrator handlers', () => {
  it('cover every orchestrator.* command in the contract', () => {
    expect([...ORCHESTRATOR_COMMANDS].sort()).toEqual(Object.keys(Commands).filter((c) => c.startsWith('orchestrator.')).sort());
  });

  it.each([false, true])('answer unavailable (web mode: %s), after validating the input', async (web) => {
    const call = setup(web);
    for (const name of ['orchestrator.start', 'orchestrator.stop', 'orchestrator.status']) {
      expect(await call(name, undefined), name).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    }
    expect(await call('orchestrator.send', { text: 'Create a design for this brief', source: 'voice' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('orchestrator.setRealtimeKey', { provider: 'openai-realtime', key: null })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await call('orchestrator.send', { text: 'hi', source: 'agent' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });
});
