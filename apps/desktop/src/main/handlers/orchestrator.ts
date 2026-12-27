import { z } from 'zod';
import { Id, isOrchestratorInterrupt } from '@oide/protocol';
import { secretKeys, type ThreadPosition } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { ORCHESTRATOR_PLAN_COMMANDS, registerOrchestratorPlanHandlers } from './orchestrator-plans.js';

/** The `orchestrator.*` commands (ADR 0059, wiki orchestrator.md), in registry order. */
export const ORCHESTRATOR_COMMANDS = ['orchestrator.start', 'orchestrator.stop', 'orchestrator.send', 'orchestrator.status', 'orchestrator.thread', 'orchestrator.setRealtimeKey', 'orchestrator.confirmAnswer', 'orchestrator.drive', 'orchestrator.interrupt', ...ORCHESTRATOR_PLAN_COMMANDS] as const;

/** What an `orchestrator.thread` cursor holds: per agent with events left, the seq they come before. */
const ThreadCursor = z.array(z.tuple([Id, z.number().int().min(0)]));

function encodeCursor(next: ReadonlyArray<Required<ThreadPosition>>): string {
  return Buffer.from(JSON.stringify(next.map((p) => [p.agentId, p.beforeSeq]))).toString('base64url');
}

function decodeCursor(cursor: string): ThreadPosition[] {
  try {
    return ThreadCursor.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))).map(([agentId, beforeSeq]) => ({ agentId, beforeSeq }));
  } catch {
    throw new IpcError('That is not a cursor of the orchestrator thread.', 'invalid_input');
  }
}

/**
 * The orchestrator's commands (ADR 0059), on main's `OrchestratorService`, the same in web mode (ADR 0025 amendment
 * 2026-12-27). `orchestrator.setRealtimeKey` stores (or removes) the person's own cloud realtime voice key in the
 * secrets store (`safeStorage`, `voice:<provider>`); the key never comes back over IPC, only whether one is stored.
 */
export function registerOrchestratorHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  // The person's Start again, or the switch in Settings: also one its plan limit stopped goes on.
  router.register('orchestrator.start', () => s.orchestrator.start({ byPerson: true }));
  router.register('orchestrator.stop', () => s.orchestrator.stop());
  router.register('orchestrator.send', async ({ text, source }, { tab, senderId }) => {
    // "stop" (Esc twice, the panel's Stop): the cloud realtime voice stops talking and closes too.
    if (isOrchestratorInterrupt(text)) s.voice?.realtime.closeAll();
    await s.orchestrator.send(text, source, tab, senderId);
    return { ok: true as const };
  });
  router.register('orchestrator.status', () => {
    // A window asks when it opens and when its connection is back: words a stop gave back while none was there go to it.
    s.orchestrator.returnWords();
    return s.orchestrator.status();
  });
  // The panel's history. A cursor only ever reads orchestrator agents; one deleted since is left out.
  router.register('orchestrator.thread', ({ before, limit }) => {
    const ids = s.store.agents.idsOfKind('orchestrator');
    const from: ThreadPosition[] = before === undefined ? ids.map((agentId) => ({ agentId })) : decodeCursor(before).filter((p) => ids.includes(p.agentId));
    const { events, next } = s.store.events.thread(from, limit);
    return { events, ...(next.length ? { next: encodeCursor(next) } : {}) };
  });
  // Its plans (the panel's stepper): orchestrator-plans.ts.
  registerOrchestratorPlanHandlers(router, s);
  // Esc twice or its Stop button: stop speaking at once and end the running turn (voice out, ADR 0061).
  router.register('orchestrator.interrupt', async ({ by }) => {
    // The cloud realtime voice stops talking and closes too (wiki realtime-voice.md).
    s.voice?.realtime.closeAll();
    await s.orchestrator.interruptTurn(by);
    return { ok: true as const };
  });
  // The approval pill: Cancel (or Esc) and Now, for the exact running countdown only.
  router.register('orchestrator.confirmAnswer', ({ id, action }) => {
    if (!s.confirmations.answer(id, action)) throw new IpcError('No approval countdown with that id is running.', 'not_found');
    return { ok: true as const };
  });
  // Drive mode: the person's own input takes the window (the window sends it), Show me again hands it back, Stop or Esc twice ends it.
  // In web mode only the driven tab's count.
  router.register('orchestrator.drive', async ({ action }, { tab }) => {
    if (action === 'pause') s.drive.pause(tab);
    else if (action === 'resume') s.drive.resume(tab);
    else await s.drive.stop(tab);
    return { ok: true as const };
  });
  // Settings › Orchestrator › Voice mode: the key is written only to the secrets store and never logged or returned.
  router.register('orchestrator.setRealtimeKey', ({ provider, key }) => {
    if (key === null) s.secrets.delete(secretKeys.realtimeVoice(provider));
    else {
      try {
        s.secrets.set(secretKeys.realtimeVoice(provider), key);
      } catch {
        throw new IpcError('Secure storage (the OS keychain) is not available, so oIDE cannot save the key.', 'unavailable');
      }
    }
    // A new (or removed) key is tried again at the next voice session, after a fallback for the old one.
    s.voice?.realtime.keyChanged(provider);
    return s.orchestrator.status();
  });
}
