import { z } from 'zod';

/** What main and the file watcher process (watch-worker.ts, ADR 0071) say to each other. Each side parses what it gets. */

/** `id` names one subscription; main picks it and never uses it twice. */
const id = z.number().int().positive();
/** Library errors carry a path at most; the cap keeps a surprise out of the log. */
const error = z.string().max(2000);

export const watchRequestSchema = z.discriminatedUnion('type', [
  /** First message to a child: oIDE's own process, whose end must end the child. */
  z.object({ type: z.literal('start'), mainPid: z.number().int().positive() }),
  z.object({ type: z.literal('subscribe'), id, dir: z.string().min(1) }),
  z.object({ type: z.literal('unsubscribe'), id }),
  z.object({ type: z.literal('ping') }),
]);
export type WatchRequest = z.infer<typeof watchRequestSchema>;

export const watchReplySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), id }),
  /** The subscribe failed; the child holds nothing for this id. */
  z.object({ type: z.literal('failed'), id, error }),
  z.object({ type: z.literal('unsubscribed'), id }),
  /** Absolute paths. */
  z.object({ type: z.literal('changed'), id, paths: z.array(z.string()) }),
  /** The watcher of this folder lost events and may never report again. */
  z.object({ type: z.literal('watch-error'), id, error }),
  z.object({ type: z.literal('pong') }),
]);
export type WatchReply = z.infer<typeof watchReplySchema>;
