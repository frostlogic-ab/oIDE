import { designMismatch, unmetCriteria, type ReviewComment, type ReviewVerdict, type UserMessage } from '@oide/protocol';

export interface FeedbackDeps {
  send(agentId: string, msg: UserMessage): void | Promise<void>;
  review: { comments(agentId: string): ReviewComment[]; takeUnsent(agentId: string): ReviewComment[]; markSent(agentId: string, ids: readonly string[]): void };
  /** The agent's latest reviewer verdict: its unmet acceptance criteria go once, first. */
  verdict?(agentId: string): ReviewVerdict | undefined;
  /** Record that the verdict's unmet criteria (`criteriaSent`) and design mismatch (`designSent`) were sent. */
  setVerdict?(agentId: string, verdict: ReviewVerdict): void;
}

/**
 * Send the agent its unsent review comments, a reviewer's unmet acceptance criteria and design mismatch
 * (each once) and an optional note as one `review-feedback` message, then mark them sent. Review › Send feedback and the
 * verification gate (ADR 0036) both go through here. Returns false when there is nothing to send.
 * Delivery comes first, so a failed delivery leaves the comments unsent.
 */
export function sendReviewFeedback(deps: FeedbackDeps, agentId: string, note?: string, opts: { onlyReviewer?: boolean; since?: number } = {}): boolean {
  // The gate sends a reviewer's findings only: comments a person is still drafting stay theirs to send.
  // `since`: not the findings of an earlier verdict that did not count (`reviewWhileChecking`); they stay unsent.
  const pending = deps.review.comments(agentId).filter((c) => !c.sent && (!opts.onlyReviewer || c.author === 'reviewer') && (opts.since === undefined || c.createdAt >= opts.since));
  const verdict = deps.verdict?.(agentId);
  const unmet = verdict && !verdict.criteriaSent ? unmetCriteria(verdict) : [];
  const design = verdict && !verdict.designSent ? designMismatch(verdict) : [];
  const trimmed = note?.trim();
  if (!pending.length && !trimmed && !unmet.length && !design.length) return false;
  void deps.send(agentId, {
    kind: 'review-feedback',
    ...(unmet.length ? { criteria: unmet } : {}),
    ...(design.length ? { design: { findings: design } } : {}),
    // A reviewer agent's finding says so, with its severity (ADR 0034).
    comments: pending.map((c) => ({ path: c.path, ...(c.line !== undefined ? { line: c.line, side: c.side } : {}), body: c.author === 'reviewer' ? `Reviewer (${c.severity ?? 'finding'}): ${c.body}` : c.body })),
    ...(trimmed ? { note: trimmed } : {}),
  });
  if (opts.onlyReviewer) deps.review.markSent(agentId, pending.map((c) => c.id));
  else deps.review.takeUnsent(agentId);
  if (verdict && (unmet.length || design.length)) deps.setVerdict?.(agentId, { ...verdict, ...(unmet.length ? { criteriaSent: true } : {}), ...(design.length ? { designSent: true } : {}) });
  return true;
}
