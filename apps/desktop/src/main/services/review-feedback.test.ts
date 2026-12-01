import type { ReviewComment, UserMessage } from '@oide/protocol';
import { describe, expect, it } from 'vitest';
import { sendReviewFeedback, type FeedbackDeps } from './review-feedback.js';

function comment(id: string, author: 'user' | 'reviewer', sent = false): ReviewComment {
  return { id, agentId: 'a1', path: 'src/a.ts', line: 3, side: 'new', body: `body ${id}`, sent, createdAt: 1, author, ...(author === 'reviewer' ? { severity: 'major' as const } : {}) };
}

function fake(list: ReviewComment[]) {
  const sent: UserMessage[] = [];
  const marked: string[] = [];
  let took = false;
  const deps: FeedbackDeps = {
    send: (_id, m) => void sent.push(m),
    review: {
      comments: () => list,
      takeUnsent: () => {
        took = true;
        return list.filter((c) => !c.sent);
      },
      markSent: (_id, ids) => void marked.push(...ids),
    },
  };
  return { deps, sent, marked, took: () => took };
}

describe('sendReviewFeedback', () => {
  it('sends every unsent comment and marks them all sent (Review › Send feedback)', () => {
    const f = fake([comment('u1', 'user'), comment('r1', 'reviewer'), comment('old', 'user', true)]);
    expect(sendReviewFeedback(f.deps, 'a1', ' note ')).toBe(true);
    const msg = f.sent[0] as Extract<UserMessage, { kind: 'review-feedback' }>;
    expect(msg.comments.map((c) => c.body)).toEqual(['body u1', 'Reviewer (major): body r1']);
    expect(msg.note).toBe('note');
    expect(f.took()).toBe(true);
  });

  it("the gate sends only the reviewer's findings: a person's draft comments stay unsent", () => {
    const f = fake([comment('u1', 'user'), comment('r1', 'reviewer'), comment('r2', 'reviewer')]);
    expect(sendReviewFeedback(f.deps, 'a1', 'gate note', { onlyReviewer: true })).toBe(true);
    const msg = f.sent[0] as Extract<UserMessage, { kind: 'review-feedback' }>;
    expect(msg.comments).toHaveLength(2);
    expect(f.marked).toEqual(['r1', 'r2']);
    expect(f.took()).toBe(false);
  });

  it('returns false with nothing to send', () => {
    const f = fake([comment('u1', 'user')]);
    expect(sendReviewFeedback(f.deps, 'a1', '  ', { onlyReviewer: true })).toBe(false);
    expect(f.sent).toHaveLength(0);
  });
});
