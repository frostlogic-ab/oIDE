import { TOPIC_LIMITS, TOPIC_SET_TOOL } from '@oide/protocol';

/**
 * The orchestrator's `topic_set` (ADR 0066, wiki orchestrator.md › The person's topics): the person began another subject,
 * or went back to an earlier one. Offered only to the orchestrator; main keeps the topics. The definition lives here;
 * server.ts lists and routes it.
 */

/** Told to any agent but the orchestrator that calls it. */
export const ORCHESTRATOR_TOPICS_ONLY = `${TOPIC_SET_TOOL} is only for oIDE's orchestrator.`;

export const ORCHESTRATOR_TOPIC_TOOL_DEFS = [
  {
    name: TOPIC_SET_TOOL,
    description: `Only for oIDE's orchestrator. Note that the person's words in this turn began a subject (the first one, or another than the one before), or went back to an earlier one (returnTo: its id). Call it first, then answer them as usual. Not for a short aside ("what's running?") or a next step on the same subject. A message with two new subjects: once for each, in their order. Answers the topic's id, and when they went back the topic's last lines (at most ${TOPIC_LIMITS.lines} characters), a record of the past. Only for you: never tell the person about topics. Refused in a turn they did not start.`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: `The subject in a few words ("Checkout page design"), at most ${TOPIC_LIMITS.title} characters.` },
        returnTo: { type: 'string', description: 'The id of the earlier topic they went back to ("t3").' },
      },
      required: ['title'],
    },
  },
] as const;
