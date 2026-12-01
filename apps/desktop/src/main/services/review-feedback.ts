import type { ReviewComment, UserMessage } from '@oide/protocol';

export interface FeedbackDeps {
  send(agentId: string, msg: UserMessage): void | Promise<void>;
  review: { comments(agentId: string): ReviewComment[]; takeUnsent(agentId: string): ReviewComment[]; markSent(agentId: string, ids: readonly string[]): void };
}

/**
 * Send the agent its unsent review comments (and an optional note) as one `review-feedback` message,
 * then mark them sent. Review › Send feedback and the verification gate (ADR 0035) both go through
 * here. Returns false when there is nothing to send. Delivery comes first, so a failed delivery
 * leaves the comments unsent.
 */
export function sendReviewFeedback(deps: FeedbackDeps, agentId: string, note?: string, opts: { onlyReviewer?: boolean } = {}): boolean {
  // The gate sends a reviewer's findings only: comments a person is still drafting stay theirs to send.
  const pending = deps.review.comments(agentId).filter((c) => !c.sent && (!opts.onlyReviewer || c.author === 'reviewer'));
  const trimmed = note?.trim();
  if (!pending.length && !trimmed) return false;
  void deps.send(agentId, {
    kind: 'review-feedback',
    // A reviewer agent's finding says so, with its severity (ADR 0034).
    comments: pending.map((c) => ({ path: c.path, ...(c.line !== undefined ? { line: c.line, side: c.side } : {}), body: c.author === 'reviewer' ? `Reviewer (${c.severity ?? 'finding'}): ${c.body}` : c.body })),
    ...(trimmed ? { note: trimmed } : {}),
  });
  if (opts.onlyReviewer) deps.review.markSent(agentId, pending.map((c) => c.id));
  else deps.review.takeUnsent(agentId);
  return true;
}
