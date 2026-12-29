// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_LANDING_HOLDS, type AgentSummary, type AgentVerification, type LandingMode, type LocalLandingProjectStatus, type NeedsPerson, type ReviewCard, type ReviewComment } from '@oide/protocol';
import { setupMockApp } from '../SourceControl/testing';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useUi } from '../../stores/ui';
import { BaseConflictNote, PrFixHeldNote, SummaryPanel, landingNoteText, packageJsonReasonText } from './SummaryPanel';
import { useSettings } from '../../stores/settings';
import { formatResetTime } from '../../lib/format';
import { useLanding } from '../../stores/landing';
import { LandingHoldBar } from '../Artifacts/Board/LandingHoldBar';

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

describe('SummaryPanel: Needs a person', () => {
  const panel = async (needsPerson?: NeedsPerson, onJump = vi.fn()) => {
    await setupMockApp();
    const agent = { ...useAgents.getState().byId['a-webhook']!, ...(needsPerson ? { needsPerson } : {}) };
    render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={onJump} />);
    return onJump;
  };

  it('shows no block when nothing matched', async () => {
    await panel();
    expect(screen.queryByText('Needs a person')).toBeNull();
  });

  it('Gate failed does not hide it: Verification says both, the block lists the guarded path', async () => {
    await setupMockApp();
    const needsPerson: NeedsPerson = { count: 1, submittedAt: 1, sample: [{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' }] };
    const verification: AgentVerification = { state: 'failed', round: 0, maxRounds: 3, checks: 'pending', reviewer: 'off', reason: 'The checks were cancelled before they finished.', startedAt: 1, finishedAt: 2 };
    const agent = { ...useAgents.getState().byId['a-webhook']!, needsPerson, verification };
    render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={vi.fn()} />);
    expect(screen.getByTestId('verification').textContent).toContain('Gate failed · needs a person');
    const block = screen.getByRole('region', { name: 'Needs a person' });
    expect(within(block).getByText('.oide/checks.json')).toBeTruthy();
  });

  it('lists each file with the pattern and where it comes from, scripts and "and N more"', async () => {
    const onJump = await panel({
      count: 10,
      submittedAt: 1,
      sample: [
        { path: '.github/workflows/ci.yml', pattern: '.github/workflows/**', source: 'built-in' },
        { path: 'src/auth/login.ts', pattern: 'src/auth/**', source: 'global' },
        { path: 'db/migrations/001.sql', pattern: 'db/migrations/**', source: 'project' },
        { path: 'package.json', pattern: 'package.json "scripts"', source: 'scripts' },
        { path: 'web/package.json', pattern: 'package.json "test:check"', source: 'package-json', why: { kind: 'check-script', name: 'test:check', check: 'Test' } },
      ],
    });
    const block = screen.getByRole('region', { name: 'Needs a person' });
    expect(within(block).getByText('.github/workflows/ci.yml')).toBeTruthy();
    expect(within(block).getByText('matches .github/workflows/** (built in)')).toBeTruthy();
    expect(within(block).getByText('matches src/auth/** (your settings)')).toBeTruthy();
    expect(within(block).getByText("matches db/migrations/** (this project's .oide/config.json)")).toBeTruthy();
    expect(within(block).getByText('changes the scripts of package.json (the checks run them)')).toBeTruthy();
    expect(within(block).getByText('changes the test:check script used by the Test check')).toBeTruthy();
    expect(within(block).getByText('and 5 more')).toBeTruthy();
    expect(block.textContent).toMatch(/never marked Verified and is never opened or merged on its own/);
    fireEvent.click(within(block).getByRole('button', { name: 'src/auth/login.ts' }));
    expect(onJump).toHaveBeenCalledWith('src/auth/login.ts');
  });

  it('says which part of a package.json needs a person (ADR 0035 amendment 2026-12-02)', () => {
    expect(packageJsonReasonText({ kind: 'check-script', name: 'test', check: 'Test' })).toBe('changes the test script used by the Test check');
    expect(packageJsonReasonText({ kind: 'lifecycle', name: 'postinstall' })).toBe('changes the postinstall script, which npm or pnpm runs on its own');
    expect(packageJsonReasonText({ kind: 'dependencies', name: 'devDependencies' })).toBe('changes devDependencies (installing runs package code)');
    expect(packageJsonReasonText({ kind: 'package-manager', name: 'overrides' })).toMatch(/^changes overrides \(/);
    expect(packageJsonReasonText({ kind: 'unknown-checks', name: 'x', check: 'Lint' })).toBe("changes the x script, and the Lint check's command cannot be followed to the scripts it runs");
    expect(packageJsonReasonText({ kind: 'unknown-checks', name: 'x' })).toBe('changes the x script, and oIDE could not work out which scripts the checks run');
    expect(packageJsonReasonText({ kind: 'unreadable' })).toBe('it could not be read as JSON');
  });

  it('says the changes could not be checked when the check itself failed', async () => {
    await panel({ count: 1, submittedAt: 1, sample: [{ path: '', pattern: 'unusual path', source: 'unreadable' }] });
    const block = screen.getByRole('region', { name: 'Needs a person' });
    expect(within(block).getByText('the changes could not be checked')).toBeTruthy();
    expect(within(block).queryByText(/and \d+ more/)).toBeNull();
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
    expect(screen.getByTestId('review-verdict-cli').textContent).toBe('Reviewed by Claude Code');
  });

  it('names the CLI that reviewed, and why the builder’s own CLI reviewed when the other one could not', async () => {
    await setup({ canStart: true });
    const cross = { ...useAgents.getState().byId['a-webhook']!, reviewVerdict: verdict({ provider: 'antigravity', builderProvider: 'claude' }) };
    const { unmount } = render(panel(cross));
    expect((await screen.findByTestId('review-verdict-cli')).textContent).toBe('Reviewed by Antigravity');
    unmount();
    const fallback = { ...cross, reviewVerdict: verdict({ provider: 'claude', builderProvider: 'claude', fallbackReason: 'Antigravity is not signed in' }) };
    const { unmount: unmountFallback } = render(panel(fallback));
    expect((await screen.findByTestId('review-verdict-cli')).textContent).toBe('Reviewed by the same CLI (Claude Code): Antigravity is not signed in');
    expect(screen.queryByTestId('review-verdict-scope')).toBeNull();
    unmountFallback();
    // A resolution review (ADR 0036) says what it covered.
    const scoped = { ...cross, reviewVerdict: verdict({ provider: 'claude', builderProvider: 'claude', resolution: { files: ['docs/a.md', 'docs/b.md'], featureReviewedAt: '1a2b3c4d'.repeat(5) } }) };
    const { unmount: unmountScoped } = render(panel(scoped));
    expect((await screen.findByTestId('review-verdict-scope')).textContent).toBe('Resolution reviewed (2 files); feature reviewed at 1a2b3c4: docs/a.md, docs/b.md');
    expect(screen.queryByTestId('review-verdict-follow-up')).toBeNull();
    unmountScoped();
    // A follow-up review after a send-back (ADR 0034 amendment 2026-12-14) says how many earlier findings it checked.
    const followUp = { ...cross, reviewVerdict: verdict({ provider: 'claude', builderProvider: 'claude', followUp: { of: 'a'.repeat(40), findings: 3 } }) };
    render(panel(followUp));
    expect((await screen.findByTestId('review-verdict-follow-up')).textContent).toBe('Follow-up review: 3 earlier findings checked');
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

  it('shows "3 of 4 criteria met" with each note, that the card changed, and sends the unmet ones with no comment', async () => {
    await setup({ canStart: true });
    const criteria = [
      { text: 'Reload keeps the session', met: true, note: 'Covered by login.test.ts.' },
      { text: 'Sign out clears every tab', met: true },
      { text: 'A test covers the refresh', met: false, note: 'No test for the refresh.' },
      { text: 'No new dependency', met: true },
    ];
    const builder = { ...useAgents.getState().byId['a-webhook']!, reviewVerdict: verdict({ criteria, criteriaChanged: true }) };
    const sent = vi.fn(async () => {});
    render(<SummaryPanel agent={builder} comments={[]} onSendFeedback={sent} onJump={() => {}} />);
    const list = await screen.findByRole('group', { name: '3 of 4 criteria met' });
    expect(list.textContent).toContain('Met: Reload keeps the session');
    expect(list.textContent).toContain('Covered by login.test.ts.');
    expect(list.textContent).toContain('Not met: A test covers the refresh');
    expect(list.textContent).toContain('No test for the refresh.');
    expect(screen.getByText("The card's criteria changed since this agent started")).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Send 1 unmet criterion to agent' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(sent).toHaveBeenCalled());
  });

  it('a verdict without criteria shows as before (no checklist), and sent criteria are not offered again', async () => {
    await setup({ canStart: true });
    const builder = { ...useAgents.getState().byId['a-webhook']!, reviewVerdict: verdict() };
    render(panel(builder));
    expect(await screen.findByText('Fail')).toBeTruthy();
    expect(screen.queryByText(/criteria met/)).toBeNull();
    cleanup();
    const sentAlready = { ...builder, reviewVerdict: verdict({ criteria: [{ text: 'x', met: false }], criteriaSent: true }) };
    render(panel(sentAlready));
    expect(await screen.findByRole('group', { name: '0 of 1 criterion met' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send feedback to agent' }) as HTMLButtonElement).disabled).toBe(true);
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

describe('SummaryPanel verification (ADR 0036)', () => {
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

  it('shows what produced the verdict in one line under it, with the details on hover', async () => {
    await setupMockApp();
    const producedBy = { oide: '0.42.1', checksList: { hash: 'a1b2c3'.padEnd(64, '9'), source: 'checkout' as const, accepted: true }, reviewer: { cli: 'codex' as const, version: '1.3' } };
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('verified', { fingerprint: 'fp', finishedAt: Date.now(), producedBy }) }));
    const line = within(block()).getByTestId('verification-produced-by');
    expect(line.textContent).toBe('oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer Codex 1.3');
    expect(line.getAttribute('title')).toContain(`Checks list: ${'a1b2c3'.padEnd(64, '9')}`);
    expect(line.getAttribute('title')).toContain("Read from: the project's main checkout");
  });

  it('no produced-by line while the gate works, or for a verdict from before oIDE recorded it', async () => {
    await setupMockApp();
    const producedBy = { oide: '0.42.1' };
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('reviewing', { producedBy }) }));
    expect(within(block()).queryByTestId('verification-produced-by')).toBeNull();
    cleanup();
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('verified', { fingerprint: 'fp', finishedAt: Date.now() }) }));
    expect(within(block()).queryByTestId('verification-produced-by')).toBeNull();
  });

  it('says "Changed since verified" when the worktree moved on', async () => {
    const { invoke, real } = await setupMockApp();
    invoke.mockImplementation(async (command, input) => (command === 'verification.changed' ? { changed: true } : real(command, input)) as never);
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('verified', { fingerprint: 'fp', finishedAt: Date.now() }) }));
    expect(await within(block()).findByText('Changed since verified')).toBeTruthy();
  });

  it('shows "Main fails this check too" with the reason when main fails the same check', async () => {
    await setupMockApp();
    const reason = 'Main fails Test too, so this failure is not this branch’s.';
    render(panel({ ...useAgents.getState().byId['a-webhook']!, verification: gate('base-failing', { round: 0, checks: 'base-failing', reviewer: 'off', reason, base: { sha: 'b'.repeat(40), failing: ['Test'] }, finishedAt: Date.now() }) }));
    const b = within(block());
    expect(b.getByText('Main fails this check too')).toBeTruthy();
    expect(b.getByText(reason)).toBeTruthy();
    const steps = within(b.getByRole('list', { name: 'Verification steps' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(steps).toEqual(['ChecksFail on main too', 'ReviewOff']);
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

describe('SummaryPanel: the card', () => {
  const CARD: ReviewCard = { status: 'available', boardId: 'b-1', cardId: 'c-1', title: 'Retry webhooks', criteria: ['Retries stop after 5', 'A <b>test</b> covers it'] };
  const verdict = {
    result: 'fail' as const,
    summary: 'No test.',
    findings: 1,
    severities: { blocker: 0, major: 1, minor: 0 },
    reviewerId: 'a-rev',
    provider: 'claude' as const,
    fingerprint: 'fp',
    trigger: 'manual' as const,
    at: 1,
    criteria: [
      { text: 'Retries stop after 5', met: true },
      { text: 'A test covers it', met: false, note: 'None found.' },
    ],
  };
  /** Review of a-webhook with `patch`, whose card main answers with `card()` (it may throw). */
  async function open(card: () => ReviewCard | null, patch: Partial<AgentSummary> = {}) {
    const mock = await setupMockApp();
    mock.invoke.mockImplementation(async (command, input) => {
      if (command === 'review.card') return card();
      if (command === 'review.reviewerState') return { canStart: true };
      return mock.real(command, input as never);
    });
    const agent = { ...useAgents.getState().byId['a-webhook']!, ...patch };
    const view = render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);
    await act(async () => {});
    return { ...view, mock };
  }
  const block = () => screen.getByRole('region', { name: 'The card' });

  it('shows the title as a link that opens the card on its board', async () => {
    await open(() => CARD);
    fireEvent.click(within(block()).getByRole('button', { name: 'Retry webhooks' }));
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b-1', open: true, cardId: 'c-1' } });
  });

  it('without a verdict, lists the criteria as plain text, not as met or unmet', async () => {
    await open(() => CARD);
    const list = within(block()).getByRole('group', { name: 'Acceptance criteria' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Retries stop after 5', 'A <b>test</b> covers it']);
    expect(list.querySelector('svg')).toBeNull();
    expect(screen.queryByText(/criteria met|^Met: |^Not met: /)).toBeNull();
  });

  it('a verdict that judged no criteria leaves them plain', async () => {
    await open(() => CARD, { reviewVerdict: { ...verdict, criteria: undefined } });
    expect(within(block()).getByRole('group', { name: 'Acceptance criteria' })).toBeTruthy();
  });

  it('with a verdict, shows each result once, in the block and not under the verdict', async () => {
    await open(() => CARD, { reviewVerdict: verdict });
    const list = screen.getByRole('group', { name: '1 of 2 criteria met' });
    expect(block().contains(list)).toBe(true);
    expect(list.textContent).toContain('Not met: A test covers it');
    expect(screen.getAllByText('Retries stop after 5')).toHaveLength(1);
    expect(screen.getByTestId('review-verdict').textContent).not.toContain('Retries stop after 5');
    expect(screen.queryByRole('group', { name: 'Acceptance criteria' })).toBeNull();
  });

  it('says once that the card changed', async () => {
    const cardChange = { boardId: 'b-1', cardId: 'c-1', cardTitle: 'Retry webhooks', parts: ['criteria' as const], canSend: true };
    await open(() => CARD, { reviewVerdict: { ...verdict, criteriaChanged: true }, cardChange });
    expect(screen.getAllByText(/changed since this agent started/)).toHaveLength(1);
    expect(screen.getByRole('note', { name: 'Card changed' })).toBeTruthy();
  });

  it('work without a card has no block', async () => {
    await open(() => null);
    expect(screen.queryByRole('region', { name: 'The card' })).toBeNull();
  });

  it('a deleted card shows its last known title without a link, and keeps the results', async () => {
    await open(() => ({ status: 'deleted', boardId: 'b-1', title: 'Retry webhooks' }), { autopilot: { boardId: 'b-1', cardId: 'c-1', cardTitle: 'Older title' }, reviewVerdict: verdict });
    expect(within(block()).getByText('Retry webhooks')).toBeTruthy();
    expect(within(block()).getByText('This card was deleted.')).toBeTruthy();
    expect(within(block()).queryByRole('button')).toBeNull();
    expect(screen.getAllByRole('group', { name: '1 of 2 criteria met' })).toHaveLength(1);
  });

  it('a card that cannot be read still opens, and says its criteria are missing', async () => {
    await open(
      () => {
        throw new Error('offline');
      },
      { autopilot: { boardId: 'b-1', cardId: 'c-1', cardTitle: 'Retry webhooks' } },
    );
    expect(within(block()).getByRole('button', { name: 'Retry webhooks' })).toBeTruthy();
    expect(within(block()).getByText("Couldn't read the card's acceptance criteria.")).toBeTruthy();
  });

  it('follows the board: a card deleted while Review is open loses its link', async () => {
    let card: ReviewCard = CARD;
    const { mock } = await open(() => card);
    expect(within(block()).getByRole('button', { name: 'Retry webhooks' })).toBeTruthy();
    card = { status: 'deleted', boardId: 'b-1', title: 'Retry webhooks' };
    act(() => mock.bridge.emit('artifacts.changed', { id: 'b-1', change: 'saved' }));
    await waitFor(() => expect(within(block()).queryByRole('button')).toBeNull());
  });
});

describe('SummaryPanel: the card changed', () => {
  it('shows the card-change note with Send the changes, and none when the card is as the agent had it', async () => {
    await setupMockApp();
    const base = useAgents.getState().byId['a-webhook']!;
    const { rerender } = render(<SummaryPanel agent={base} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);
    expect(screen.queryByRole('note', { name: 'Card changed' })).toBeNull();
    const agent = { ...base, cardChange: { boardId: 'b-1', cardId: 'c-1', cardTitle: 'Webhook', parts: ['criteria' as const], canSend: true } };
    rerender(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);
    expect(screen.getByRole('note', { name: 'Card changed' }).textContent).toContain('The card changed since this agent started · criteria');
    expect(screen.getByRole('button', { name: 'Send the changes' })).toBeTruthy();
  });
});

describe('SummaryPanel: how the work lands (Settings › Projects › How work lands)', () => {
  const verified = { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', fingerprint: 'f', startedAt: 1 } as AgentVerification;

  it('names the landing mode in one line; nothing under Manual; never for work that needs a person', () => {
    const agent = { verification: verified } as AgentSummary;
    expect(landingNoteText('manual', agent, 'main')).toBeUndefined();
    expect(landingNoteText('pull_request', agent, 'main')).toBe('Will land as a pull request');
    expect(landingNoteText('pull_request', {} as AgentSummary, 'main')).toBe('Will land as a pull request once Verified');
    expect(landingNoteText('merge_main', agent, 'main')).toBe('Will merge into main once checks pass');
    expect(landingNoteText('merge_main', { verification: { ...verified, state: 'needs-person' } } as AgentSummary, 'main')).toBe('Needs a person: oIDE will not land it on its own.');
  });

  it('shows it under the buttons for the agent’s project', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const agent = useAgents.getState().byId['a-webhook']!;
    const s = useSettings.getState().settings!;
    act(() => useSettings.setState({ settings: { ...s, agents: { ...s.agents, landing: { ...s.agents.landing, mode: { [agent.projectId]: 'merge_main' } } } } }));
    render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);
    expect(screen.getByTestId('landing-note').textContent).toMatch(/^Will merge into .+ once checks pass$/);
  });

  it('says it is being checked with main and the others while it is in a landing batch', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const agent = useAgents.getState().byId['a-webhook']!;
    const s = useSettings.getState().settings!;
    act(() => {
      useSettings.setState({ settings: { ...s, agents: { ...s.agents, landing: { ...s.agents.landing, mode: { [agent.projectId]: 'merge_main' } } } } });
      useLanding.setState({ status: { paused: false, projects: [{ projectId: agent.projectId, push: true, current: { agentId: 'x', step: 'batch-checking' }, batch: ['x', agent.id, 'y'], queued: [] }] } });
    });
    render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);
    expect(screen.getByTestId('landing-note').textContent).toBe('Landing: being checked with main and 2 others');
    act(() => useLanding.setState({ status: { paused: false, projects: [] } }));
  });

  it('says why a queued agent waits while the project’s queue holds, with Show changes', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const agent = useAgents.getState().byId['a-webhook']!;
    const s = useSettings.getState().settings!;
    act(() => {
      useSettings.setState({ settings: { ...s, agents: { ...s.agents, landing: { ...s.agents.landing, mode: { [agent.projectId]: 'merge_main' } } } } });
      useLanding.setState({ status: { paused: false, projects: [{ projectId: agent.projectId, push: false, queued: [agent.id, 'other'], holding: 'main_dirty', holdingSince: 1, holdingDetail: { operation: 'merge', files: ['.oide/config.json'] } }] } });
    });
    render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);
    expect(screen.getByTestId('landing-note').textContent).toBe('Landing holds: a merge is unfinished in the project folder, with conflicts in .oide/config.json: finish or abort it · 2 waiting Show changes');
    fireEvent.click(within(screen.getByTestId('landing-note')).getByRole('button', { name: 'Show changes' }));
    expect(useRouter.getState().route.screen).toBe('source-control');
    act(() => useLanding.setState({ status: { paused: false, projects: [] } }));
  });

  it('a missing git identity shows both commands; work out of the queue shows its last error and what comes next', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const agent = useAgents.getState().byId['a-webhook']!;
    const s = useSettings.getState().settings!;
    const queue = (p: Partial<LocalLandingProjectStatus>) => act(() => useLanding.setState({ status: { paused: false, projects: [{ projectId: agent.projectId, push: false, queued: [], ...p }] } }));
    act(() => useSettings.setState({ settings: { ...s, agents: { ...s.agents, landing: { ...s.agents.landing, mode: { [agent.projectId]: 'merge_main' } } } } }));
    queue({ queued: [agent.id, 'other'], holding: 'no_identity', holdingSince: 1 });
    render(<SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />);
    const note = () => screen.getByTestId('landing-note');
    expect(note().textContent).toContain('Landing holds: git has no name and email for its merge commits');
    expect(note().textContent).toContain('on the computer oIDE runs on, as the user oIDE runs as');
    expect([...note().querySelectorAll('code')].map((c) => c.textContent)).toEqual(['git config --global user.name "Your Name"', 'git config --global user.email you@example.com']);
    expect(within(note()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Copy commands']);

    const nextAt = Date.now() + 10 * 60_000;
    queue({ retrying: [{ agentId: 'other', error: 'EBUSY', tries: 2, maxTries: 3, nextAt }, { agentId: agent.id, error: 'index.lock exists', tries: 1, maxTries: 3, nextAt }] });
    expect(note().textContent).toBe(`Try 1 of 3 failed: index.lock exists. Next try ${formatResetTime(nextAt)}, or when main moves`);
    queue({ stopped: [{ agentId: agent.id, why: 'tries', error: 'index.lock exists', tries: 3 }] });
    expect(note().textContent).toBe('oIDE stopped after 3 tries: index.lock exists. Merge it from Review');
    queue({ stopped: [{ agentId: agent.id, why: 'conflicts', error: 'main conflicts with its branch (a.ts)' }] });
    expect(note().textContent).toBe('oIDE did not merge it: main conflicts with its branch (a.ts). Ask it to resolve the conflicts from Review');
    act(() => useLanding.setState({ status: { paused: false, projects: [] } }));
  });
});

describe('SummaryPanel: the main button is the way the work lands', () => {
  const noGh = 'The GitHub CLI (gh) is not installed or not signed in. Install gh and run gh auth login in a terminal.';
  const verification = (state: AgentVerification['state']) => ({ state, round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', fingerprint: 'f', startedAt: 1, finishedAt: Date.now() }) as AgentVerification;

  async function panel(mode: LandingMode, props: { prAvailable?: boolean; prReason?: string } = { prAvailable: true }, patch: Partial<AgentSummary> = {}) {
    const mock = await setupMockApp();
    await useSettings.getState().load();
    const agent: AgentSummary = { ...useAgents.getState().byId['a-webhook']!, ...patch };
    const s = useSettings.getState().settings!;
    act(() => useSettings.setState({ settings: { ...s, agents: { ...s.agents, landing: { ...s.agents.landing, mode: { [agent.projectId]: mode } } } } }));
    render(<SummaryPanel agent={agent} comments={[]} {...props} onSendFeedback={async () => {}} onJump={() => {}} />);
    return mock;
  }
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  /** The names of the filled buttons: there is one main button. */
  const main = () => screen.getAllByRole('button').filter((b) => b.classList.contains('bg-accent')).map((b) => b.textContent);
  const note = () => screen.queryByTestId('landing-note')?.textContent;

  it.each(['manual', 'pull_request'] as const)('%s with GitHub available: Open pull request, and Merge into main is secondary', async (mode) => {
    await panel(mode);
    expect(main()).toEqual(['Open pull request']);
    expect(button('Open pull request').disabled).toBe(false);
    expect(button('Merge into main').disabled).toBe(false);
  });

  it('merge_main: Merge into main, which asks first, and Open pull request is secondary', async () => {
    const { invoke } = await panel('merge_main');
    expect(main()).toEqual(['Merge into main']);
    expect(button('Open pull request').disabled).toBe(false);
    fireEvent.click(button('Merge into main'));
    expect(await screen.findByRole('dialog', { name: 'Merge into main?' })).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('git.mergeLocal', expect.anything());
  });

  it.each(['manual', 'pull_request', 'merge_main'] as const)('%s without the GitHub CLI: an enabled Merge into main; the reason and its fix describe Open pull request', async (mode) => {
    await panel(mode, { prAvailable: false, prReason: noGh });
    expect(main()).toEqual(['Merge into main']);
    expect(button('Merge into main').disabled).toBe(false);
    const pr = button('Open pull request');
    expect(pr.disabled).toBe(true);
    expect(document.getElementById(pr.getAttribute('aria-describedby')!)!.textContent).toBe(noGh);
    // It cannot land as a pull request, so nothing says it will.
    if (mode === 'pull_request') expect(note()).toBeUndefined();
  });

  it.each([true, false])('an open pull request keeps View first in every mode (GitHub available: %s)', async (prAvailable) => {
    for (const mode of ['manual', 'pull_request', 'merge_main'] as const) {
      await panel(mode, { prAvailable }, { pr: { state: 'open', number: 21, url: 'https://github.com/you/billing-api/pull/21' } });
      expect(main(), mode).toEqual(['View pull request #21']);
      expect(button('View pull request #21').disabled).toBe(false);
      expect(button('Merge into main')).toBeTruthy();
      expect(screen.queryByText(/No click needed/)).toBeNull();
      cleanup();
    }
  });

  it('a closed pull request in a merge_main project: Merge into main, and View stays, also without the GitHub CLI', async () => {
    await panel('merge_main', { prAvailable: false }, { pr: { state: 'closed', number: 21, url: 'https://github.com/you/billing-api/pull/21' } });
    expect(main()).toEqual(['Merge into main']);
    expect(button('View pull request #21').disabled).toBe(false);
  });

  it('says no click is needed while oIDE lands the work itself: Verified, or still in the gate', async () => {
    for (const state of ['verified', 'checking'] as const) {
      await panel('merge_main', undefined, { verification: verification(state) });
      expect(note(), state).toBe('Will merge into main once checks pass. No click needed: Merge into main does it now.');
      cleanup();
    }
    await panel('pull_request', undefined, { verification: verification('verified') });
    expect(note()).toBe('Will land as a pull request. No click needed: Open pull request does it now.');
  });

  it('does not say it when the work waits for the person', async () => {
    const waiting: Array<Partial<AgentSummary>> = [
      { verification: verification('failed') },
      { verification: verification('needs-person') },
      { verification: undefined },
      { verification: verification('verified'), baseConflict: { target: 'main', targetSha: 'b'.repeat(40), files: ['a.ts'], binary: [], submodules: [], at: 1 } },
      { verification: verification('checking'), baseConflict: { target: 'main', targetSha: 'b'.repeat(40), files: ['a.ts'], binary: [], submodules: [], at: 1 } },
    ];
    for (const patch of waiting) {
      await panel('merge_main', undefined, patch);
      expect(note()).toBeTruthy();
      expect(note()).not.toContain('No click needed');
      cleanup();
    }
    await panel('merge_main', undefined, { verification: verification('checking') });
    expect(note()).toContain('No click needed');
    act(() => useLanding.setState({ status: { paused: false, projects: [{ projectId: 'billing-api', push: false, queued: [], holding: 'main_dirty', holdingSince: 1 }] } }));
    expect(note()).not.toContain('No click needed');
    act(() => useLanding.setState({ status: { paused: false, projects: [] } }));
  });
});

describe('SummaryPanel: the landing hold’s buttons', () => {
  it('are the same as on the board, for every hold', async () => {
    await setupMockApp();
    await useSettings.getState().load();
    const agent = useAgents.getState().byId['a-webhook']!;
    const s = useSettings.getState().settings!;
    act(() => useSettings.setState({ settings: { ...s, agents: { ...s.agents, landing: { ...s.agents.landing, mode: { [agent.projectId]: 'merge_main' } } } } }));
    render(
      <>
        <LandingHoldBar projectId={agent.projectId} boardId="b1" />
        <SummaryPanel agent={agent} comments={[]} onSendFeedback={async () => {}} onJump={() => {}} />
      </>,
    );
    for (const holding of LOCAL_LANDING_HOLDS.filter((h) => h !== 'paused')) {
      act(() => useLanding.setState({ status: { paused: false, projects: [{ projectId: agent.projectId, push: true, queued: [agent.id], holding }] } }));
      const names = (id: string) => within(screen.getByTestId(id)).getAllByRole('button').map((b) => b.textContent);
      expect(names('landing-note'), holding).toEqual(names('landing-hold'));
    }
    act(() => useLanding.setState({ status: { paused: false, projects: [] } }));
  });
});

describe('SummaryPanel: a conflicting PR whose fix oIDE could not send (Autopilot)', () => {
  const held = { pr: 12, headSha: 'a'.repeat(40), base: 'main', reason: 'budget' as const, since: 1 };
  const pr = { number: 12, url: 'https://github.com/o/r/pull/12', state: 'open' as const, mergeable: 'conflicting' as const };
  const agentOf = (extra: Partial<AgentSummary>) => ({ id: 'a1', title: 'Fix login', status: 'paused', pr, ...extra }) as AgentSummary;

  it('says why next to the auto-merge line', () => {
    render(<PrFixHeldNote agent={agentOf({ prFixHeld: held })} />);
    expect(screen.getByTestId('pr-fix-held-note').textContent).toBe('PR #12 conflicts with main, but Fix login is over its budget, so oIDE did not send it the conflicts. Continue it to let it fix them.');
    cleanup();
    render(<PrFixHeldNote agent={agentOf({ status: 'has-question', prFixHeld: { ...held, reason: 'status' } })} />);
    expect(screen.getByTestId('pr-fix-held-note').textContent).toBe('PR #12 conflicts with main, but Fix login is waiting for your answer, so oIDE did not send it the conflicts.');
  });

  it('nothing without a held fix, or for another or a closed PR', () => {
    for (const a of [agentOf({}), agentOf({ prFixHeld: { ...held, pr: 9 } }), agentOf({ prFixHeld: held, pr: { ...pr, state: 'closed' } })]) {
      const { container } = render(<PrFixHeldNote agent={a} />);
      expect(container.innerHTML).toBe('');
      cleanup();
    }
  });
});

describe('SummaryPanel: conflicts with main oIDE could not send yet (work that lands on its own)', () => {
  const bc = { target: 'origin/main', targetSha: 'b'.repeat(40), files: ['src/a.ts'], binary: [], submodules: [], at: 1 };
  const agentOf = (extra: Partial<AgentSummary>) => ({ id: 'a1', title: 'Fix login', status: 'ready-for-review', ...extra }) as AgentSummary;

  it('says why, and that oIDE tries again or that it is over to the person', () => {
    render(<BaseConflictNote agent={agentOf({ baseConflict: { ...bc, held: { reason: 'rate_limit', tries: 1, since: 1 } } })} />);
    expect(screen.getByTestId('base-conflict-held').textContent).toBe(' oIDE could not send Fix login its conflicts with main: its account is rate-limited. oIDE tries again on the next round.');
    cleanup();
    render(<BaseConflictNote agent={agentOf({ baseConflict: { ...bc, held: { reason: 'gate', tries: 3, gaveUp: true, since: 1 } } })} />);
    expect(screen.getByTestId('base-conflict-held').textContent).toContain('the verification gate is still working on it. It tried 3 times on this commit; over to you (Ask to resolve).');
  });

  it('nothing more when the send was not held', () => {
    render(<BaseConflictNote agent={agentOf({ baseConflict: bc })} />);
    expect(screen.getByTestId('base-conflict-note')).toBeTruthy();
    expect(screen.queryByTestId('base-conflict-held')).toBeNull();
  });
});

describe('SummaryPanel: work pushed to a pull request opened before the agent', () => {
  const pushedTo = { remote: 'origin', branch: 'feat/user-roles', pr: { number: 150, url: 'https://github.com/o/r/pull/150', state: 'open' as const }, at: 1 };

  it('offers View pull request #150 and Archive, never Open pull request or Merge into main', async () => {
    await setupMockApp();
    const agent: AgentSummary = { ...useAgents.getState().byId['a-webhook']!, pushedTo };
    render(<SummaryPanel agent={agent} comments={[]} prAvailable onSendFeedback={async () => {}} onJump={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'View pull request #150' })).toBeTruthy();
    expect(screen.getByTestId('pushed-elsewhere').textContent).toBe(
      `${agent.title} pushed its work to feat/user-roles, the branch of pull request #150. It lands through that pull request: there is nothing to open a pull request for or merge from this worktree.`,
    );
    expect(screen.getByRole('button', { name: 'Archive session' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open pull request' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Merge into / })).toBeNull();
    expect(screen.queryByTestId('landing-note')).toBeNull();
  });

  it('names the remote branch when gh found no pull request for it', async () => {
    await setupMockApp();
    const agent: AgentSummary = { ...useAgents.getState().byId['a-webhook']!, pushedTo: { remote: 'origin', branch: 'release/2', at: 1 } };
    render(<SummaryPanel agent={agent} comments={[]} prAvailable onSendFeedback={async () => {}} onJump={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /View pull request/ })).toBeNull();
    expect(screen.getByTestId('pushed-elsewhere').textContent).toContain('pushed its work to origin/release/2');
    expect(screen.queryByRole('button', { name: /^Merge into / })).toBeNull();
  });
});

describe('SummaryPanel on a phone', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps Send feedback, Open pull request and Merge outside the part that scrolls', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    await setupMockApp();
    const agent = useAgents.getState().byId['a-webhook']!;
    const props = { agent, comments: [comment('c1')], onSendFeedback: async () => {}, onJump: () => {} };
    const { rerender } = render(<SummaryPanel {...props} />);
    const actions = screen.getByRole('group', { name: 'Decide' });
    expect(within(actions).getAllByRole('button').map((b) => b.textContent).sort()).toEqual(['Merge into main', 'Open pull request', 'Send 1 comment to agent']);
    const scrolls = actions.previousElementSibling!;
    expect(scrolls.className).toContain('phone:overflow-y-auto');
    expect(scrolls.contains(screen.getByText('Tests · 18 passed'))).toBe(true);
    expect(scrolls.contains(screen.getByRole('heading', { name: 'Your feedback · 1 comment' }))).toBe(true);
    // Another part of Review shows: hidden, and still mounted.
    rerender(<SummaryPanel {...props} shown={false} />);
    expect(screen.queryByRole('group', { name: 'Decide' })).toBeNull();
    expect(actions.isConnected).toBe(true);
  });
});
