import { z } from 'zod';

/**
 * The Autopilot line's stages (wiki autopilot.md › The line as a graph), in the order the line draws them. Its own file,
 * with nothing to import, so `ui-open.ts` can take `LineNode` without the import cycle through `settings.ts`;
 * `autopilot-line.ts` re-exports it. `checks` and `review` are the verification gate (one Gate group); `verified` is a
 * milestone; `closed` is discarded, or archived without a merge.
 */
export const LINE_NODES = [
  'approved',
  'dispatch',
  'setup',
  'build',
  'checks',
  'review',
  'needs_you',
  'verified',
  'landing',
  'shipped',
  'closed',
] as const;
export const LineNode = z.enum(LINE_NODES);
export type LineNode = z.infer<typeof LineNode>;
