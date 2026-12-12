import type { AgentEvent, CommandName, EventName } from '@oide/protocol';
import { flushUnknownCliEvents, observeAgentEvent } from './observers/agent-events.js';
import { closeSearch } from './observers/files.js';
import { buildDispatch, OBSERVER_SECTIONS } from './observers/sections.js';
import {
  createObserverState,
  type CommandFailure,
  type ObserverContext,
  type ObserverOptions,
  type TelemetrySink,
} from './observers/state.js';

export type { ObserverOptions, TelemetrySink } from './observers/state.js';

/**
 * Turns what main already sees into catalogue events, so screens need no instrumentation:
 * - `command(name, input, output, ms)`: every successful IPC command and how long it took (IpcRouter `observe`);
 * - `commandFailed(name, failure)`: every command main refused (IpcRouter `observeFailure`);
 * - `agentEvent(e)`: every normalized agent event (the `agentEvents` batcher);
 * - `emitted(event, payload)`: every main → renderer event.
 * The handlers live in `observers/<section>.ts` (agents, source-control, files, projects, artifacts,
 * settings, agent-events), named like the protocol catalogue's sections, and share one state object
 * (`observers/state.ts`). Only enum-like facts leave them (model family, mode, counts, buckets); never
 * titles, goals, paths, tool inputs or text.
 */
const DISPATCH = buildDispatch(OBSERVER_SECTIONS);

export class TelemetryObservers {
  private readonly ctx: ObserverContext;

  constructor(sink: TelemetrySink, o: ObserverOptions) {
    this.ctx = {
      emit: (name, props) => sink.track(name, props),
      error: (e, opts) => sink.error(e, opts),
      now: () => (o.now ?? Date.now)(),
      options: o,
      state: createObserverState(),
    };
  }

  command(name: CommandName, input: unknown, output: unknown, ms?: number): void {
    DISPATCH.commands.get(name)?.(this.ctx, { name, input, output, ...(ms === undefined ? {} : { ms }) });
  }

  /**
   * A command main refused: codes, reasons and issue paths only, never the input. Used for project adds,
   * artifact moves and claude.ai imports refused before anything was created.
   */
  commandFailed(name: CommandName, failure: CommandFailure): void {
    DISPATCH.failures.get(name)?.(this.ctx, name, failure);
  }

  /** One `file_search_used` per run of queries (typing in quick open fires one query per keystroke). */
  closeSearch(kind: 'name' | 'content'): void {
    closeSearch(this.ctx, kind);
  }

  agentEvent(e: AgentEvent): void {
    observeAgentEvent(this.ctx, e);
  }

  /** Report the CLI event types oIDE did not recognise since the last call (top 5), then reset. */
  flushUnknownCliEvents(): void {
    flushUnknownCliEvents(this.ctx);
  }

  emitted(event: EventName, payload: unknown): void {
    for (const h of DISPATCH.emitted.get(event) ?? []) h(this.ctx, payload, event);
  }

  dispose(): void {
    for (const k of ['name', 'content'] as const) {
      const t = this.ctx.state.search[k].timer;
      if (t) clearTimeout(t);
    }
  }
}
