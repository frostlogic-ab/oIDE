import { z } from 'zod';

/** Building blocks for the event section files in `events/` (not exported from `@oide/protocol`). */

export const Ms = z.number().int().min(0).max(86_400_000);
export const SmallCount = z.number().int().min(0).max(10_000);

export interface EventDef<S extends z.ZodObject> {
  /** Who may report it: main observes it itself, or the renderer reports it over `telemetry.track`. */
  from: 'main' | 'renderer';
  /** The product question this event answers (every event must answer one). */
  question: string;
  props: S;
}

export const def = <S extends z.ZodObject>(d: EventDef<S>): EventDef<S> => d;
