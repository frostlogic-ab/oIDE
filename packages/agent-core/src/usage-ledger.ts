import type { AgentEventDraft, TokenUsage } from '@oide/protocol';

/** How many message keys to remember. Repeats arrive within one message, so a short window is plenty. */
const SEEN_LIMIT = 512;

/**
 * Makes the CLI's `usage` events count every API request exactly once (fixtures real-subagent.jsonl,
 * real-basic-multiturn.jsonl):
 *
 * - The CLI writes one `assistant` line per content block (thinking, text, each tool call), and each
 *   repeats the message id and the same usage. Only the first `usage` of a message id passes.
 * - Those per-message usages carry the output count from the start of the message (a handful of tokens),
 *   not the final one. The turn's `result` has the real totals of the lead's requests, so after it one
 *   `totalsOnly` usage event adds what the lead's messages left out (subagents' output stays low: the
 *   CLI reports no per-subagent totals).
 */
export class UsageLedger {
  private readonly seen = new Set<string>();
  private lead: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  private leadModel: string | undefined;

  /** The events to emit for `draft`: none (a repeat), the draft, or the draft and a correction. */
  filter(draft: AgentEventDraft): AgentEventDraft[] {
    if (draft.type === 'usage') {
      if (draft.totalsOnly) return [draft];
      if (draft.messageId) {
        const key = `${draft.parentToolUseId ?? ''}:${draft.messageId}`;
        if (this.seen.has(key)) return [];
        this.seen.add(key);
        if (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.values().next().value!);
      }
      if (!draft.parentToolUseId) {
        const u = draft.usage;
        this.lead = { input: this.lead.input + u.input, output: this.lead.output + u.output, cacheRead: this.lead.cacheRead + u.cacheRead, cacheCreation: this.lead.cacheCreation + u.cacheCreation };
        if (draft.model) this.leadModel = draft.model;
      }
      return [draft];
    }
    if (draft.type === 'result' && !draft.parentToolUseId) {
      const counted = this.lead;
      this.lead = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
      const r = draft.usage;
      if (!r) return [draft];
      const missing: TokenUsage = {
        input: Math.max(0, r.input - counted.input),
        output: Math.max(0, r.output - counted.output),
        cacheRead: Math.max(0, r.cacheRead - counted.cacheRead),
        cacheCreation: Math.max(0, r.cacheCreation - counted.cacheCreation),
      };
      if (missing.input + missing.output + missing.cacheRead + missing.cacheCreation === 0) return [draft];
      // After the result, so the raw line stays with the result event.
      return [draft, { type: 'usage', ...(this.leadModel ? { model: this.leadModel } : {}), usage: missing, totalsOnly: true }];
    }
    return [draft];
  }
}
