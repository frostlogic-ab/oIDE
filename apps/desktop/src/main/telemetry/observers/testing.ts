import { afterEach, beforeEach, expect, vi } from 'vitest';
import { validateTelemetryEvent, type AgentEvent } from '@oide/protocol';
import { TelemetryObservers, type TelemetrySink } from '../observers.js';

/** Shared fixtures for the observer section tests (`observers/<section>.test.ts`). */

export function sink() {
  const events: Array<{ name: string; props: Record<string, unknown> }> = [];
  const errors: Array<{ e: unknown; opts: unknown }> = [];
  const s: TelemetrySink = {
    track: (name, props) => {
      // Everything an observer emits must pass the catalogue.
      expect(validateTelemetryEvent(name, props), `${name} ${JSON.stringify(props)}`).not.toBeNull();
      events.push({ name, props: props as Record<string, unknown> });
      return true;
    },
    error: (e, opts) => {
      errors.push({ e, opts });
      return true;
    },
  };
  return { s, events, errors };
}

/** The observers' clock; tests move it with `clock.now += ms`. */
export const clock = { now: 0 };

/** Fake timers and a fresh clock for every test of the file that calls it. */
export function useObserverClock(): void {
  beforeEach(() => {
    clock.now = 1_000_000;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());
}

export const ev = (e: Record<string, unknown>): AgentEvent =>
  ({ agentId: 'a1', seq: 1, ts: clock.now, ...e }) as AgentEvent;

export const make = (official = true) => {
  const x = sink();
  return {
    ...x,
    o: new TelemetryObservers(x.s, { officialIndex: () => official, now: () => clock.now, searchIdleMs: 1000 }),
  };
};

/** An agent summary as main emits it (the title must never reach an event). */
export const summary = (extra: Record<string, unknown>) => ({ id: 'a1', title: 'Secret ACME work', ...extra });
export const pr = (state: string) => ({ number: 12, url: 'https://github.com/acme/private/pull/12', state });
