// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, AgentVerification, ReviewComment } from '@oide/protocol';
import { setupMockApp } from '../SourceControl/testing';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useUi } from '../../stores/ui';
import { SummaryPanel } from './SummaryPanel';

afterEach(cleanup);

const comment = (id: string, sent = false): ReviewComment => ({ id, agentId: 'a-webhook', path: 'src/x.ts', line: 1, side: 'new', body: `Note ${id}`, sent, createdAt: 1, author: 'user' });

describe('SummaryPanel send feedback', () => {
  it('goes back to "Send N comments" when comments are added after a send, and cannot resend nothing', async () => {
    await setupMockApp();
    const agent = useAgents.getState().byId['a-webhook']!;
    const send = vi.fn(async () => {});
    let add: () => void = () => {};
    function Harness() {
      const [comments, setComments] = useState<ReviewComment[]>([comment('c1')]);
      add = () => setComments((p) => [...p, comment(`c${p.length + 1}`)]);
      return (
        <SummaryPanel
          agent={agent}
          comments={comments}
          onSendFeedback={async () => {
            await send();
            setComments((p) => p.map((c) => ({ ...c, sent: true })));
          }}
          onJump={() => {}}
        />
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'Send 1 comment to agent' }));
    await waitFor(() => expect(screen.getByText('Feedback sent · agent is revising')).toBeTruthy());
    const idle = screen.getByRole('button', { name: 'Send feedback to agent' }) as HTMLButtonElement;
    expect(idle.disabled).toBe(true);
    fireEvent.click(idle);
    expect(send).toHaveBeenCalledTimes(1);

    act(() => add());
    const again = screen.getByRole('button', { name: 'Send 1 comment to agent' }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    expect(screen.queryByText('Feedback sent · agent is revising')).toBeNull();
  });
});

describe('SummaryPanel independent review', () => {
  const verdict = (over: Record<string, unknown> = {}) => ({
    result: 'fail' as const,
    summary: 'Retries never stop.\n<img src=x onerror=alert(1)>',
    findings: 3,
    severities: { blocker: 1, major: 2, minor: 0 },
    reviewerId: 'a-rev',
    provider: 'claude' as const,
    fingerprint: 'fp',
    trigger: 'manual' as const,
    at: 1,
    ...over,
  });

  /** Answers review.reviewerState (and requestReview) and passes everything else through to the mock. */
  async function setup(state: { canStart: boolean; reason?: string; reviewerId?: string; changedSinceReview?: boolean }) {
    const mock = await setupMockApp();
    mock.invoke.mockImplementation(async (command, input) => {
      if (command === 'review.reviewerState') return state;
      if (command === 'review.requestReview') return useAgents.getState().byId['a-webhook']!;
      return mock.real(command, input as never);
    });
    return mock;
  }

  const panel = (agent: AgentSummary) => <SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />;

  it('disables Request a review and says why', async () => {
    await setup({ canStart: false, reason: 'No changes to review yet.' });
    render(panel(useAgents.getState().byId['a-webhook']!));
    const button = (await screen.findByRole('button', { name: 'Request a review' })) as HTMLButtonElement;
    await waitFor(() => expect(screen.getByText('No changes to review yet.')).toBeTruthy());
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe(screen.getByText('No changes to review yet.').id);
  });

  it('starts a review and shows an error when it cannot start', async () => {
    const mock = await setup({ canStart: true });
    render(panel(useAgents.getState().byId['a-webhook']!));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Request a review' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Request a review' }));
    await waitFor(() => expect(mock.invoke).toHaveBeenCalledWith('review.requestReview', { agentId: 'a-webhook' }));

    mock.invoke.mockImplementation(async (command, input) => {
      if (command === 'review.reviewerState') return { canStart: true };
      if (command === 'review.requestReview') throw new Error('[invalid_input] No second CLI is signed in');
      return mock.real(command, input as never);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Request a review' }));
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.message.includes("Couldn't start a review"))).toBe(true));
  });

  it('shows Reviewing… with a link to the reviewer while one runs', async () => {
    await setup({ canStart: false, reason: 'A review is already running.' });
    const builder = useAgents.getState().byId['a-webhook']!;
    const reviewer = { ...builder, id: 'a-rev', title: 'Review: webhooks', status: 'running' as const, reviewOf: builder.id, reviewVerdict: undefined };
    useAgents.setState((s) => ({ byId: { ...s.byId, 'a-rev': reviewer } }));
    render(panel(builder));
    expect(await screen.findByText('Reviewing…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Request a review' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open the reviewer' }));
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'a-rev' } });
  });

  it('shows the verdict as plain text with its findings by severity, and that the work changed since', async () => {
    await setup({ canStart: true, changedSinceReview: true });
    const builder = { ...useAgents.getState().byId['a-webhook']!, reviewVerdict: verdict() };
    const { container } = render(panel(builder));
    expect(await screen.findByText('Fail')).toBeTruthy();
    expect(screen.getByText('1 blocker · 2 major · 0 minor')).toBeTruthy();
    expect(screen.getByText(/Retries never stop\./).textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.querySelector('img')).toBeNull();
    expect(await screen.findByText('Changed since this review')).toBeTruthy();
  });

  it('shows Pass in green and no "changed" note for an up-to-date review', async () => {
    await setup({ canStart: true, changedSinceReview: false });
    const builder = { ...useAgents.getState().byId['a-webhook']!, reviewVerdict: verdict({ result: 'pass', findings: 0, severities: { blocker: 0, major: 0, minor: 0 }, summary: 'Looks right.' }) };
    render(panel(builder));
    const pass = await screen.findByText('Pass');
    expect(pass.style.color).toBe('rgb(127, 200, 169)');
    expect(screen.getByText('0 blocker · 0 major · 0 minor')).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByText('Changed since this review')).toBeNull();
  });

  it('counts reviewer comments with the pending ones to send', async () => {
    await setup({ canStart: true });
    const agent = useAgents.getState().byId['a-webhook']!;
    const reviewerComment: ReviewComment = { ...comment('r1'), author: 'reviewer', severity: 'major' };
    render(<SummaryPanel agent={agent} comments={[comment('c1'), reviewerComment]} onSendFeedback={async () => {}} onJump={() => {}} />);
    expect(screen.getByRole('button', { name: 'Send 2 comments to agent' })).toBeTruthy();
    expect(screen.getByText(/Reviewer \(major\) · /)).toBeTruthy();
  });
});

describe('SummaryPanel verification (ADR 0035)', () => {
  const gate = (state: AgentVerification['state'], extra: Partial<AgentVerification> = {}): AgentVerification => ({
    state,
    round: 1,
    maxRounds: 3,
    checks: 'passed',
    reviewer: 'pass',
    startedAt: Date.now() - 10 * 60_000,
    ...extra,
  });
  const panel = (agent: AgentSummary) => <SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />;
  const block = () => screen.getByRole('group', { name: 'Verification' });

  it('renders nothing without a verification state', async () => {
    await setupMockApp();
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: undefined }));
    expect(screen.queryByRole('group', { name: 'Verification' })).toBeNull();
  });

  it('shows Verified with its time, each step and the round; no "changed" note while unchanged', async () => {
    const { invoke } = await setupMockApp();
    const finishedAt = Date.now() - 5 * 60_000;
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('verified', { fingerprint: 'fp', finishedAt }) }));
    const b = within(block());
    expect(b.getByText('Verified')).toBeTruthy();
    expect(b.getByText('· 5 min ago').getAttribute('title')).toBe(new Date(finishedAt).toLocaleString());
    expect(b.getByText('Round 1 of 3')).toBeTruthy();
    const steps = within(b.getByRole('list', { name: 'Verification steps' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(steps).toEqual(['ChecksPassed', 'ReviewPass']);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('verification.changed', { agentId: 'a-webhook' }));
    await act(async () => {});
    expect(b.queryByText('Changed since verified')).toBeNull();
  });

  it('says "Changed since verified" when the worktree moved on', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(async (command, input) => (command === 'verification.changed' ? { changed: true } : real(command, input)) as never);
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('verified', { fingerprint: 'fp', finishedAt: Date.now() }) }));
    expect(await within(block()).findByText('Changed since verified')).toBeTruthy();
  });

  it('shows Gate failed with the reason, and never asks whether it changed', async () => {
    const { invoke } = await setupMockApp();
    const reason = 'The checks still fail after 3 rounds of fixes.';
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('failed', { round: 3, checks: 'failed', reviewer: 'off', reason, finishedAt: Date.now() }) }));
    const b = within(block());
    expect(b.getByText('Gate failed')).toBeTruthy();
    expect(b.getByText('Round 3 of 3')).toBeTruthy();
    expect(b.getByText(reason)).toBeTruthy();
    const steps = within(b.getByRole('list', { name: 'Verification steps' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(steps).toEqual(['ChecksFailed', 'ReviewOff']);
    await act(async () => {});
    expect(invoke).not.toHaveBeenCalledWith('verification.changed', expect.anything());
  });

  it('says Verifying at the top while the gate checks', async () => {
    await setupMockApp();
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('checking', { round: 0, checks: 'running', reviewer: 'pending' }) }));
    expect(screen.getByText('Verifying')).toBeTruthy();
    const b = within(block());
    expect(b.getByText('Checking')).toBeTruthy();
    expect(b.getByText('First pass')).toBeTruthy();
    const steps = within(b.getByRole('list', { name: 'Verification steps' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(steps).toEqual(['ChecksRunning', 'ReviewWaiting']);
  });
});
