import { z } from 'zod';
import type { ThreadLine } from './orchestrator-thread.js';

/**
 * The person's topics (ADR 0066, wiki orchestrator.md › The person's topics): they change subjects without saying so, and
 * the orchestrator notes each change with `topic_set`, so the handover note holds the current topic in full and earlier
 * ones in a line. The person never hears of topics. Main's side: `services/orchestrator-topics.ts`.
 */

/** The orchestrator's tool that begins a topic or goes back to one (offered to `kind: 'orchestrator'` only). */
export const TOPIC_SET_TOOL = 'topic_set';

export const TOPIC_LIMITS = {
  /** Topics kept in `<userData>/orchestrator/topics.json`, the last used ones. */
  topics: 30,
  /** Characters of a title; a longer one is cut. */
  title: 80,
  /** Parts of the thread one topic keeps, the newest ones. */
  parts: 100,
  /** Characters of the lines `topic_set` answers when the person goes back to a topic. */
  lines: 3_000,
} as const;

/** One line, cut to its limit: a title never spans lines, so it cannot look like another line of the note. */
const TopicTitle = z
  .string()
  .max(2_000)
  .transform((t) => {
    const line = t.replace(/[\p{Cc}\s]+/gu, ' ').trim();
    return line.length > TOPIC_LIMITS.title ? `${line.slice(0, TOPIC_LIMITS.title - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : line;
  })
  .pipe(z.string().min(1).max(TOPIC_LIMITS.title));

export const TopicId = z.string().trim().regex(/^t\d{1,9}$/, 'the id of a topic ("t3")');

/** `topic_set`: a new topic, or (`returnTo`) an earlier one the person went back to. */
export const TopicSetInput = z.object({ title: TopicTitle, returnTo: TopicId.optional() }).strict();
export type TopicSetInput = z.infer<typeof TopicSetInput>;

const Seq = z.number().int().min(0);

/** Events of one orchestrator agent, `from` and `to` included; without `to` it goes on (the current topic). */
export const TopicPart = z.object({ agentId: z.string().min(1).max(128), from: Seq, to: Seq.optional() });
export type TopicPart = z.infer<typeof TopicPart>;

/** Where a topic is in the thread, never what was said in it. */
export const OrchestratorTopic = z.object({
  id: TopicId,
  title: TopicTitle,
  /** When it was last used (ms since epoch). */
  usedAt: z.number(),
  /** Oldest first. */
  parts: z.array(TopicPart).max(TOPIC_LIMITS.parts),
});
export type OrchestratorTopic = z.infer<typeof OrchestratorTopic>;

/** The file's shape on disk, the last used topic last; each is checked on its own, so one that does not read costs only itself. */
export const OrchestratorTopicsFile = z.object({ version: z.literal(1), topics: z.array(z.unknown()) });

export interface TopicSetAnswer {
  ok: true;
  /** The current topic now. */
  topic: { id: string; title: string };
  /** Going back only: what its lines are (`THREAD_RECORD_NOTE`), and the topic's last lines, oldest first. */
  note?: string;
  lines?: ThreadLine[];
}
