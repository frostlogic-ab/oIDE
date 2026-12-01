import type { ReviewComment, UserMessage } from '@oide/protocol';

export interface FeedbackDeps {
  send(agentId: string, msg: UserMessage): void | Promise<void>;
  review: { comments(agentId: string): ReviewComment[]; takeUnsent(agentId: string): ReviewComment[] };
}

/**
 * Send the agent its unsent review comments (and an optional note) as one `review-feedback` message,
 * then mark them sent. Review › Send feedback and the verification gate (ADR 0035) both go through
 * here. Returns false when there is nothing to send. Delivery comes first, so a failed delivery
 * leaves the comments unsent.
 */
export function sendReviewFeedback(deps: FeedbackDeps, agentId: string, note?: string): boolean {
  const pending = deps.review.comments(agentId).filter((c) => !c.sent);
  const trimmed = note?.trim();
  if (!pending.length && !trimmed) return false;
  void deps.send(agentId, {
    kind: 'review-feedback',
    // A reviewer agent's finding says so, with its severity (ADR 0034).
    comments: pending.map((c) => ({ path: c.path, ...(c.line !== undefined ? { line: c.line, side: c.side } : {}), body: c.author === 'reviewer' ? `Reviewer (${c.severity ?? 'finding'}): ${c.body}` : c.body })),
    ...(trimmed ? { note: trimmed } : {}),
  });
  deps.review.takeUnsent(agentId);
  return true;
}
