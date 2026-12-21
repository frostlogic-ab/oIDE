import { describe, expect, it } from 'vitest';
import { AutopilotRuns } from '@oide/protocol';
import { openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { registerAutopilotHandlers } from './autopilot.js';

const invokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };

/** autopilot.runs through the real router and an empty store. */
function setup() {
  const s = { store: openStore(':memory:') } as unknown as Services;
  const ctx = { log: { debug() {}, warn() {}, error() {} }, emit() {} } as unknown as MainContext;
  const router = new IpcRouter({});
  registerAutopilotHandlers(router, s, ctx);
  return (input: unknown) => router.dispatch({ command: 'autopilot.runs', input }, invokeMeta);
}

describe('autopilot.runs', () => {
  it('refuses a range its schema does not know', async () => {
    const call = setup();
    expect(await call({ range: '90d' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call({ range: '7d', startedBy: 'hand' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('answers a known range with no runs from an empty store', async () => {
    const res = (await setup()({ range: '30d', startedBy: 'any' })) as { ok: true; value: unknown };
    expect(res.ok).toBe(true);
    const out = AutopilotRuns.parse(res.value);
    expect(out).toMatchObject({ runs: [], more: false, edges: [], nodes: {}, outcomes: { merged: 0, discarded: 0, archived: 0, open: 0 } });
  });
});
