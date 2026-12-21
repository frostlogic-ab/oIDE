import { describe, expect, it } from 'vitest';
import { AutopilotRuns } from '@oide/protocol';
import { openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { AutopilotError } from '../services/autopilot.js';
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

  it('takes a { from, to } window instead of a range, never both, never half of one', async () => {
    const call = setup();
    const res = (await call({ from: 1_000, to: 2_000 })) as { ok: true; value: unknown };
    expect(res.ok).toBe(true);
    expect(AutopilotRuns.parse(res.value)).toMatchObject({ from: 1_000, to: 2_000, runs: [] });
    for (const bad of [{ range: '7d', from: 1, to: 2 }, { from: 1 }, { to: 2 }, {}, { from: 5, to: 1 }]) {
      expect(await call(bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    }
  });
});

describe('autopilot.lineChanges', () => {
  it('lists the recorded changes, newest first, for a project or all', async () => {
    const store = openStore(':memory:');
    store.ui.kv.set('line-changes', [
      { at: 1, setting: 'max_rounds', from: 3, to: 2 },
      { at: 2, setting: 'landing_mode', from: 'manual', to: 'merge_main', projectId: 'p1' },
    ]);
    const s = { store } as unknown as Services;
    const ctx = { log: { debug() {}, warn() {}, error() {} }, emit() {} } as unknown as MainContext;
    const router = new IpcRouter({});
    registerAutopilotHandlers(router, s, ctx);
    const call = async (input: unknown) => ((await router.dispatch({ command: 'autopilot.lineChanges', input }, invokeMeta)) as { value: Array<{ setting: string }> }).value.map((c) => c.setting);
    expect(await call(undefined)).toEqual(['landing_mode', 'max_rounds']);
    expect(await call({ projectId: 'p2' })).toEqual(['max_rounds']);
  });
});

/** autopilot.triageAgain through the real router, with a stand-in Autopilot service. */
describe('autopilot.triageAgain', () => {
  function setupTriage() {
    const calls: string[] = [];
    const autopilot = {
      triageAgain: async (boardId: string) => {
        calls.push(boardId);
        return { paused: false, boards: [] };
      },
    };
    const s = { store: openStore(':memory:'), autopilot } as unknown as Services;
    const ctx = { log: { debug() {}, warn() {}, error() {} }, emit() {} } as unknown as MainContext;
    const router = new IpcRouter({});
    registerAutopilotHandlers(router, s, ctx);
    return { calls, call: (input: unknown) => router.dispatch({ command: 'autopilot.triageAgain', input }, invokeMeta) };
  }

  it('refuses input its schema does not know, without reaching Autopilot', async () => {
    const { calls, call } = setupTriage();
    expect(await call({})).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call({ boardId: '' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(calls).toEqual([]);
  });

  it('asks Autopilot to triage the board again and answers with its status', async () => {
    const { calls, call } = setupTriage();
    expect(await call({ boardId: 'b1' })).toMatchObject({ ok: true, value: { paused: false, boards: [] } });
    expect(calls).toEqual(['b1']);
  });

  it('turns an Autopilot refusal into an IPC error', async () => {
    const autopilot = { triageAgain: async () => Promise.reject(new AutopilotError('Autopilot runs on kanban boards only.', 'invalid_input')) };
    const router = new IpcRouter({});
    registerAutopilotHandlers(router, { store: openStore(':memory:'), autopilot } as unknown as Services, {} as MainContext);
    expect(await router.dispatch({ command: 'autopilot.triageAgain', input: { boardId: 'doc' } }, invokeMeta)).toMatchObject({ ok: false, error: { code: 'invalid_input', message: 'Autopilot runs on kanban boards only.' } });
  });
});

describe('user-only commands', () => {
  it('no MCP tool or extension API names autopilot.triageAgain', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const root = fileURLToPath(new URL('../../../../../packages/', import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : files(join(dir, e.name))) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    for (const pkg of ['mcp-server/src', 'extension-api/src', 'extension-host/src']) {
      for (const f of files(join(root, pkg))) expect(readFileSync(f, 'utf8'), f).not.toContain('triageAgain');
    }
  });
});
