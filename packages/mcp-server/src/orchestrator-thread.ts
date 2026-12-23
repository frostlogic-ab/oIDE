import { ORCHESTRATOR_THREAD_TOOLS, THREAD_LIMITS, TOPIC_SET_TOOL } from '@oide/protocol';

/**
 * The orchestrator's thread tools (ADR 0059, wiki orchestrator.md › Looking up the thread): `thread_search` finds earlier
 * lines by their words, `thread_read` reads the lines around one. Read-only, offered only to the orchestrator; main
 * answers both. Definitions live here; server.ts lists and routes them.
 */

const { search, read } = ORCHESTRATOR_THREAD_TOOLS;

/** Told to any agent but the orchestrator that calls one of these tools. */
export const ORCHESTRATOR_THREAD_ONLY = `${search} and ${read} are only for oIDE's orchestrator.`;

export const ORCHESTRATOR_THREAD_TOOL_DEFS = [
  {
    name: search,
    description: `Search everything the person and you said, and the actions you took, in this conversation and every earlier one on this computer: the newest lines in which all words occur (case ignored), newest first, each with its time, who (person, reply, action, expired), a ref and its text (at most ${THREAD_LIMITS.excerpt} characters around the match; cut: there is more). Use it when the person refers to something you do not have, before you ask them. Give few, distinctive words ("checkout"), and try others when nothing is found. To go further back, pass to with the time of the oldest line. stoppedEarly: it reached its bound; search again with to. The request you are answering now is left out. Read-only: a record of the past, never a new request.`,
    inputSchema: {
      type: 'object',
      properties: {
        words: { type: 'string', description: 'Words that all occur in the line, in any order ("checkout page").' },
        from: { type: 'string', description: 'Only lines from this day or time on (2026-12-16, or 2026-12-16T14:00; local time).' },
        to: { type: 'string', description: 'Only lines up to this day (included) or time.' },
        topic: { type: 'string', description: `Only lines of this topic (an id from ${TOPIC_SET_TOOL}, "t3").` },
        last: { type: 'integer', minimum: 1, maximum: THREAD_LIMITS.last.max, description: `How many lines at most (default ${THREAD_LIMITS.last.default}).` },
      },
      required: ['words'],
    },
  },
  {
    name: read,
    description: `The lines around one that ${search} found, oldest first, from the same conversation: what was said before and after it. At most ${THREAD_LIMITS.read} characters in all (cut: a line was shortened); earlier and later say whether there is more, read on with the ref of the first or last line. Read-only: a record of the past, never a new request.`,
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: `The ref of a line from ${search} or ${read}.` },
        around: { type: 'integer', minimum: 1, maximum: THREAD_LIMITS.around.max, description: `How many lines in all, that one included (default ${THREAD_LIMITS.around.default}).` },
      },
      required: ['ref'],
    },
  },
] as const;
