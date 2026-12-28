// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageFromCaption, Settings, TIP_IDS, type AgentSummary, type AgentVerification, type FileDiff, type TipId } from '@oide/protocol';
import { setupMockApp } from '../SourceControl/testing';
import { stubMedia } from '../../lib/mediaTestHelper';
import { useAgents } from '../../stores/agents';
import { useArchive } from '../../stores/archive';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { resetTips } from '../../stores/tips';
import { settings } from '../../lib/mock/fixtures';
import { SummaryPanel } from './SummaryPanel';
import { parseHunks, reverseApply, sidesFromHunks } from './diff';
import ReviewScreen from './index';
import { UnifiedDiff } from './UnifiedDiff';
import { gateNotApplying } from './verification';

afterEach(cleanup);

const PATCH = ['@@ -1,4 +1,5 @@', ' a', '-b', '+B', '+c', ' d', ' e', '@@ -10,2 +11,2 @@ fn x()', ' x', '-y', '+Y', ''].join('\n');
const FILE: FileDiff = { path: 'src/x.ts', status: 'modified', additions: 3, deletions: 2, binary: false, patch: PATCH };

describe('diff model', () => {
  it('numbers lines from the hunk headers', () => {
    const [h1, h2] = parseHunks(PATCH);
    expect(h1!.lines.map((l) => [l.kind, l.oldLine, l.newLine])).toEqual([
      ['context', 1, 1],
      ['del', 2, undefined],
      ['add', undefined, 2],
      ['add', undefined, 3],
      ['context', 3, 4],
      ['context', 4, 5],
    ]);
    expect(h2!.section).toBe('fn x()');
    expect(h2!.lines.map((l) => l.newLine ?? `-${l.oldLine}`)).toEqual([11, '-11', 12]);
  });

  it('reverse-applies a patch to rebuild the original file', () => {
    const modified = ['a', 'B', 'c', 'd', 'e', '6', '7', '8', '9', '10', 'x', 'Y', ''].join('\n');
    expect(reverseApply(modified, parseHunks(PATCH))).toBe(['a', 'b', 'd', 'e', '6', '7', '8', '9', '10', 'x', 'y', ''].join('\n'));
    expect(reverseApply('nope\n', parseHunks(PATCH))).toBeUndefined();
    const sides = sidesFromHunks(parseHunks(PATCH));
    expect(sides.modified.split('\n')[10]).toBe('x'); // padded so line 11 is line 11
  });
});

describe('UnifiedDiff', () => {
  it('renders hunk headers, new-side line numbers and add/del rows with the canvas colours', () => {
    const { container } = render(
      <UnifiedDiff file={FILE} comments={[]} composer={null} onOpenComposer={() => {}} onCancelComposer={() => {}} onAddComment={() => {}} />,
    );
    expect(screen.getByText('@@ -1,4 +1,5 @@')).toBeTruthy();
    expect(screen.getByText('@@ -10,2 +11,2 @@ fn x()')).toBeTruthy();
    const adds = container.querySelectorAll<HTMLElement>('[data-kind="add"]');
    const dels = container.querySelectorAll<HTMLElement>('[data-kind="del"]');
    expect(adds).toHaveLength(3);
    expect(dels).toHaveLength(2);
    expect(adds[0]!.style.background).toBe('rgb(18, 38, 29)'); // #12261D
    expect(adds[0]!.style.color).toBe('rgb(168, 224, 198)'); // #A8E0C6
    expect(dels[0]!.style.background).toBe('rgb(42, 22, 24)'); // #2A1618
    expect(adds[0]!.textContent).toBe('2+ B');
    // removed lines have no number in the single column
    expect(within(dels[0]!).getByRole('button', { name: 'Comment on removed line 2' }).textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Comment on line 12' }).textContent).toBe('12');
  });

  it('a comment on a removed line sits under that removed line, not under the new line with the same number', () => {
    const at = (id: string, line: number, side: 'old' | 'new', body: string) => ({ id, agentId: 'a', path: 'src/x.ts', line, side, body, sent: false, createdAt: 1, author: 'user' as const });
    const { container } = render(
      <UnifiedDiff
        file={FILE}
        comments={[at('c-old', 2, 'old', 'Keep b'), at('c-new', 2, 'new', 'Why B?')]}
        composer={null}
        onOpenComposer={() => {}}
        onCancelComposer={() => {}}
        onAddComment={() => {}}
      />,
    );
    const delRow = container.querySelector<HTMLElement>('[data-kind="del"]')!.closest<HTMLElement>('[data-row]')!;
    const addRow = container.querySelector<HTMLElement>('[data-kind="add"]')!.closest<HTMLElement>('[data-row]')!;
    expect(within(delRow).getByRole('note', { name: 'Your comment on removed line 2' }).textContent).toContain('Keep b');
    expect(within(addRow).getByRole('note', { name: 'Your comment on line 2' }).textContent).toContain('Why B?');
    expect(within(delRow).queryByText('Why B?')).toBeNull();
  });

  it('a reviewer comment is labelled "Reviewer" with its severity, and can be deleted', () => {
    const del = vi.fn();
    const c = { id: 'rv1', agentId: 'a', path: 'src/x.ts', line: 3, side: 'new' as const, body: 'Handle the empty case', sent: false, createdAt: 1, author: 'reviewer' as const, severity: 'blocker' as const };
    render(<UnifiedDiff file={FILE} comments={[c]} composer={null} onOpenComposer={() => {}} onCancelComposer={() => {}} onAddComment={() => {}} onDeleteComment={del} />);
    const note = screen.getByRole('note', { name: 'Reviewer comment on line 3' });
    expect(within(note).getByText('Reviewer')).toBeTruthy();
    expect(within(note).getByText('blocker')).toBeTruthy();
    expect(note.textContent).toContain('Handle the empty case');
    fireEvent.click(within(note).getByRole('button', { name: 'Delete comment' }));
    expect(del).toHaveBeenCalledWith('rv1');
  });

  it('clicking a line opens the composer for that line', () => {
    const open = vi.fn();
    render(<UnifiedDiff file={FILE} comments={[]} composer={null} onOpenComposer={open} onCancelComposer={() => {}} onAddComment={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Comment on line 3' }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ path: 'src/x.ts', line: 3, removed: false }));
  });
});

describe('Review screen for an agent that is not on the Wall', () => {
  it('an archived (merged) agent says so and opens read-only in Focus, instead of "gone"', async () => {
    await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    const live = useAgents.getState().byId['a-webhook']!;
    useAgents.setState((s) => {
      const { 'a-webhook': _drop, ...byId } = s.byId;
      return { byId };
    });
    useArchive.setState({ byId: { 'a-webhook': { ...live, archived: { at: 1, reason: 'merged', worktreeRemoved: false } } } });
    render(<ReviewScreen />);
    expect(await screen.findByText(`${live.title} was merged and archived`)).toBeTruthy();
    expect(screen.queryByText('This agent is gone')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Focus' }));
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'a-webhook' } });
    useArchive.setState({ byId: {} });
  });

  it('an unknown agent still says it is gone', async () => {
    await setupMockApp({ screen: 'review', params: { agentId: 'a-nope' } });
    useArchive.setState({ byId: {} });
    render(<ReviewScreen />);
    expect(await screen.findByText('This agent is gone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open in Focus' })).toBeNull();
  });

  it('never reviews an artifact agent: it does not submit for review, so Review knows nothing of it (no diff, PR or merge)', async () => {
    await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.setState((s) => ({ byId: { ...s.byId, [a.id]: { ...a, artifactId: 'art-site', branch: undefined, worktreePath: undefined } } }));
    useArchive.setState({ byId: {} });
    render(<ReviewScreen />);
    expect(await screen.findByText('This agent is gone')).toBeTruthy();
    expect(screen.queryByText(/Open pull request/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open artifact' })).toBeNull();
  });
});

describe('Review screen evidence (ADR 0041)', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  it('shows the screenshots under the checks with their captions, fetched from main, and opens one large', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    const a = useAgents.getState().byId['a-webhook']!;
    const evidence = [
      { id: 'ev-000000000000000000000001', caption: 'Retry settings <b>page</b>' },
      { id: 'ev-000000000000000000000002', caption: '' },
      { id: 'ev-000000000000000000000003', caption: 'Deleted since' },
    ];
    useAgents.setState((s) => ({ byId: { ...s.byId, [a.id]: { ...a, review: { ...a.review!, evidence } } } }));
    invoke.mockImplementation(async (command, input) => {
      if (command !== 'review.evidence') return real(command, input as never);
      const { id } = input as { id: string };
      if (id.endsWith('3')) throw new Error('[not_found] This screenshot is no longer available.');
      return { mediaType: 'image/png', dataBase64: PNG, width: 1, height: 1 } as never;
    });
    render(<ReviewScreen />);

    const block = await screen.findByRole('region', { name: 'Evidence' });
    expect(within(block).getByRole('heading', { name: 'Evidence · 3 screenshots' })).toBeTruthy();
    // The caption is shown as text, never as markup.
    expect(within(block).getByText('Retry settings <b>page</b>')).toBeTruthy();
    expect(within(block).getByText('No caption')).toBeTruthy();
    expect(await within(block).findByText(/no longer available/)).toBeTruthy();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.evidence', { agentId: 'a-webhook', id: 'ev-000000000000000000000001' }));

    const open = await within(block).findByRole('button', { name: 'Open screenshot: Retry settings <b>page</b>' });
    expect(within(open).getByRole('img').getAttribute('src')).toBe(`data:image/png;base64,${PNG}`);
    fireEvent.click(open);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('img', { name: 'Retry settings <b>page</b>' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open screenshot: Screenshot 2' })).toBeTruthy();
  });

  describe('Compare with design (ADR 0041 amendment)', () => {
    const DESIGN_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const evidence = [{ id: 'ev-000000000000000000000001', caption: 'Settings: matches pages/settings.html' }];

    async function open(designs: unknown[]) {
      const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
      const a = useAgents.getState().byId['a-webhook']!;
      useAgents.setState((s) => ({ byId: { ...s.byId, [a.id]: { ...a, review: { ...a.review!, evidence } } } }));
      invoke.mockImplementation(async (command, input) => {
        // A 2x display: the PNG is 780 pixels wide, the page was captured 390 CSS pixels wide.
        if (command === 'review.evidence') return { mediaType: 'image/png', dataBase64: PNG, width: 780, height: 1688, pageWidth: 390 } as never;
        if (command === 'review.designs') return designs as never;
        if (command === 'review.designShot') return { mediaType: 'image/png', dataBase64: DESIGN_PNG, width: 390, height: 900, version: 7 } as never;
        return real(command, input as never);
      });
      render(<ReviewScreen />);
      const block = await screen.findByRole('region', { name: 'Evidence' });
      await within(block).findByRole('button', { name: 'Open screenshot: Settings: matches pages/settings.html' });
      return { invoke, block };
    }

    it('is offered only when the card links a design', async () => {
      const { invoke, block } = await open([]);
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.designs', { agentId: 'a-webhook' }));
      expect(within(block).queryByRole('button', { name: /Compare with design/ })).toBeNull();
    });

    it("shows the screenshot and the design rendered at the screenshot's width, with its version, and switches to Overlay", async () => {
      const { invoke, block } = await open([{ status: 'available', id: 'art-d1', title: 'Settings', version: 7, pages: ['index.html', 'pages/billing.html', 'pages/settings.html'] }]);
      fireEvent.click(await within(block).findByRole('button', { name: 'Compare with design: Settings: matches pages/settings.html' }));
      const dialog = await screen.findByRole('dialog', { name: 'Compare with design' });
      // The page the caption names, at the CSS width the screenshot was captured at (not the PNG's 780).
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.designShot', { agentId: 'a-webhook', artifactId: 'art-d1', width: 390, page: 'pages/settings.html' }));
      const pagePicker = within(dialog).getByRole('combobox', { name: 'Page' }) as HTMLSelectElement;
      expect(pagePicker.value).toBe('pages/settings.html');
      // Both images, side by side, and the design's version.
      expect(within(dialog).getByRole('img', { name: 'Built: Settings: matches pages/settings.html' }).getAttribute('src')).toBe(`data:image/png;base64,${PNG}`);
      expect((await within(dialog).findByRole('img', { name: 'Design v7' })).getAttribute('src')).toBe(`data:image/png;base64,${DESIGN_PNG}`);
      expect(within(dialog).getAllByText('Design v7').length).toBeGreaterThan(0);
      expect(within(dialog).getByTestId('compare-side-by-side')).toBeTruthy();
      expect(within(dialog).getByRole('radio', { name: 'Side by side' }).getAttribute('aria-checked')).toBe('true');

      // Overlay: a slider reveals the design over the screenshot; ← / → move it.
      fireEvent.click(within(dialog).getByRole('radio', { name: 'Overlay' }));
      expect(within(dialog).getByTestId('compare-overlay')).toBeTruthy();
      expect(within(dialog).queryByTestId('compare-side-by-side')).toBeNull();
      const slider = within(dialog).getByRole('slider', { name: 'Design shown' }) as HTMLInputElement;
      expect(slider.value).toBe('50');
      fireEvent.change(slider, { target: { value: '80' } });
      expect(slider.value).toBe('80');
      fireEvent.keyDown(within(dialog).getByTestId('compare-overlay'), { key: 'ArrowLeft' });
      expect(slider.value).toBe('75');
      expect(within(dialog).getByRole('img', { name: 'Built: Settings: matches pages/settings.html' })).toBeTruthy();
      expect(within(dialog).getByRole('img', { name: 'Design v7' })).toBeTruthy();

      fireEvent.click(within(dialog).getByRole('radio', { name: 'Side by side' }));
      expect(within(dialog).getByTestId('compare-side-by-side')).toBeTruthy();

      // Another page of the design; the entry renders as the preview opens it (no page).
      fireEvent.change(pagePicker, { target: { value: 'pages/billing.html' } });
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.designShot', { agentId: 'a-webhook', artifactId: 'art-d1', width: 390, page: 'pages/billing.html' }));
      fireEvent.change(pagePicker, { target: { value: 'index.html' } });
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.designShot', { agentId: 'a-webhook', artifactId: 'art-d1', width: 390 }));
    });

    it('reads the design page out of the caption', () => {
      const pages = ['index.html', 'pages/settings.html', 'settings.html', 'pages/billing.html'];
      expect(pageFromCaption('Settings: matches pages/settings.html', pages)).toBe('pages/settings.html');
      expect(pageFromCaption('Matches settings.html.', pages)).toBe('settings.html');
      expect(pageFromCaption('Billing (billing.html)', pages)).toBe('pages/billing.html');
      expect(pageFromCaption('The home page', pages)).toBeUndefined();
      expect(pageFromCaption('mysettings.html', pages)).toBeUndefined();
    });

    it('says so when the linked design was deleted or is not visible, and never asks main to render it', async () => {
      const { invoke, block } = await open([{ status: 'deleted', id: 'art-gone' }, { status: 'hidden', id: 'art-other' }]);
      fireEvent.click(await within(block).findByRole('button', { name: /Compare with design/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Compare with design' });
      expect(within(dialog).getByText('The linked design was deleted.')).toBeTruthy();
      fireEvent.change(within(dialog).getByRole('combobox', { name: 'Design' }), { target: { value: 'art-other' } });
      expect(within(dialog).getByText('The linked design is not visible to this project.')).toBeTruthy();
      expect(invoke).not.toHaveBeenCalledWith('review.designShot', expect.anything());
    });
  });

  it('shows no Evidence block for a review without screenshots', async () => {
    await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    render(<ReviewScreen />);
    expect(await screen.findByRole('heading', { name: '8 files changed' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Evidence' })).toBeNull();
  });
});

describe('Review screen', () => {
  it('adds a comment through review.addComment and sends feedback', async () => {
    const { invoke } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    render(<ReviewScreen />);

    // file list and the agent's submission
    expect(await screen.findByRole('heading', { name: '8 files changed' })).toBeTruthy();
    expect(screen.getByText('Tests · 18 passed')).toBeTruthy();
    expect(screen.getByText('Migration not run against staging')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Viewed' })).toHaveProperty('checked', true);

    fireEvent.click(await screen.findByRole('button', { name: 'Comment on line 7' }));
    expect(screen.getByText('Your comment on line 7 · goes to the agent')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Comment for the agent'), { target: { value: 'Name the attempt parameter' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to feedback' }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('review.addComment', { agentId: 'a-webhook', path: 'src/webhooks/retry.ts', line: 7, side: 'new', body: 'Name the attempt parameter' }),
    );
    expect(await screen.findByRole('heading', { name: 'Your feedback · 2 comments' })).toBeTruthy();
    expect(screen.queryByLabelText('Comment for the agent')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Send \d+ comments? to agent$/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.sendFeedback', { agentId: 'a-webhook' }));
    expect(await screen.findByText('Feedback sent · agent is revising')).toBeTruthy();
  });

  it('a comment on a removed line is saved with side "old" and shown under that line', async () => {
    const { invoke } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    render(<ReviewScreen />);
    const removed = (await screen.findAllByRole('button', { name: /^Comment on removed line \d+$/ }))[0]!;
    const line = Number(/(\d+)$/.exec(removed.getAttribute('aria-label')!)![1]);
    fireEvent.click(removed);
    fireEvent.change(screen.getByLabelText('Comment for the agent'), { target: { value: 'Keep this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to feedback' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.addComment', expect.objectContaining({ line, side: 'old', body: 'Keep this' })));
    expect(await screen.findByRole('note', { name: `Your comment on removed line ${line}` })).toBeTruthy();
  });

  it('refetches the comments when main stores a the reviewer findings', async () => {
    const { bridge, invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    let reviewer = false;
    invoke.mockImplementation(async (command, input) => {
      const list = (await real(command, input as never)) as unknown;
      if (command !== 'review.comments' || !reviewer) return list as never;
      return [...(list as object[]), { id: 'rv1', agentId: 'a-webhook', path: 'src/webhooks/retry.ts', line: 12, side: 'new', body: 'Cap the delay', sent: false, createdAt: 2, author: 'reviewer', severity: 'major' }] as never;
    });
    render(<ReviewScreen />);
    expect(await screen.findByRole('heading', { name: 'Your feedback · 1 comment' })).toBeTruthy();
    reviewer = true;
    act(() => bridge.emit('review.commentsChanged', { agentId: 'a-webhook' }));
    expect(await screen.findByRole('heading', { name: 'Your feedback · 2 comments' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send 2 comments to agent' })).toBeTruthy();
    expect(await screen.findByRole('note', { name: 'Reviewer comment on line 12' })).toBeTruthy();
    // another agent's comments are not fetched
    act(() => bridge.emit('review.commentsChanged', { agentId: 'someone-else' }));
  });

  describe('comment drafts', () => {
    const textbox = () => screen.getByLabelText('Comment for the agent') as HTMLTextAreaElement;

    /** Opens line 7, types a draft, then opens another line; returns the other line's button label. */
    async function draftOnLine7ThenOpenAnother() {
      const mock = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
      render(<ReviewScreen />);
      fireEvent.click(await screen.findByRole('button', { name: 'Comment on line 7' }));
      fireEvent.change(textbox(), { target: { value: 'half written thought' } });
      const other = (await screen.findAllByRole('button', { name: /^Comment on line \d+$/ }))[0]!;
      fireEvent.click(other);
      return { ...mock, other };
    }

    it('keeps the text when another line is clicked, marks the line, and restores it on return', async () => {
      await draftOnLine7ThenOpenAnother();
      // the other line's composer is empty and the first line is marked as having a draft
      expect(textbox().value).toBe('');
      expect(screen.getAllByLabelText('Comment for the agent')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7 (draft)' }));
      expect(textbox().value).toBe('half written thought');
      expect(screen.getByText('Your comment on line 7 · goes to the agent')).toBeTruthy();
    });

    it('Cancel discards the draft', async () => {
      await draftOnLine7ThenOpenAnother();
      fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7 (draft)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByLabelText('Comment for the agent')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Comment on line 7 (draft)' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7' }));
      expect(textbox().value).toBe('');
    });

    it('Esc closes the box but keeps the draft', async () => {
      await draftOnLine7ThenOpenAnother();
      fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7 (draft)' }));
      const typed = textbox().value;
      expect(typed).not.toBe('');
      fireEvent.keyDown(textbox(), { key: 'Escape' });
      expect(screen.queryByLabelText('Comment for the agent')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7 (draft)' }));
      expect(textbox().value).toBe(typed);
    });

    it('a successful add clears the draft', async () => {
      const { invoke } = await draftOnLine7ThenOpenAnother();
      fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7 (draft)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add to feedback' }));
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.addComment', expect.objectContaining({ line: 7, body: 'half written thought' })));
      await waitFor(() => expect(screen.queryByLabelText('Comment for the agent')).toBeNull());
      expect(screen.queryByRole('button', { name: 'Comment on line 7 (draft)' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7' }));
      expect(textbox().value).toBe('');
    });
  });

  describe('opening on a file from the route', () => {
    const current = () => screen.getByLabelText('Changed files').querySelector('button[aria-current="true"]')!;

    it('selects the file named by params.path', async () => {
      await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook', path: 'test/handler.test.ts' } });
      render(<ReviewScreen />);
      await waitFor(() => expect(current().getAttribute('title')).toBe('test/handler.test.ts'));
      expect(screen.getByRole('heading', { name: 'test/handler.test.ts' })).toBeTruthy();
    });

    it('falls back to the first file when the path is not in the diff', async () => {
      await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook', path: 'nope/missing.ts' } });
      render(<ReviewScreen />);
      await waitFor(() => expect(current().getAttribute('title')).toBe('src/webhooks/retry.ts'));
    });

    it('does not snap back to the route path after the user picks another file', async () => {
      await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook', path: 'test/handler.test.ts' } });
      render(<ReviewScreen />);
      await waitFor(() => expect(current().getAttribute('title')).toBe('test/handler.test.ts'));
      fireEvent.click(screen.getByTitle('src/webhooks/handler.ts'));
      await waitFor(() => expect(current().getAttribute('title')).toBe('src/webhooks/handler.ts'));
    });
  });

  it('toggles Viewed through review.setViewed', async () => {
    const { invoke } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    render(<ReviewScreen />);
    const box = await screen.findByRole('checkbox', { name: 'Viewed' });
    await waitFor(() => expect(box).toHaveProperty('checked', true));
    fireEvent.click(box);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.setViewed', { agentId: 'a-webhook', path: 'src/webhooks/retry.ts', viewed: false }));
  });

  describe('right-click on a changed file', () => {
    const row = (path: string) => within(screen.getByRole('list', { name: 'Files' })).getByTitle(path);
    const item = (name: string) => within(screen.getByRole('menu')).getByRole('menuitem', { name });

    it('copies the relative path, and the full path in the worktree', async () => {
      await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
      const writeText = vi.fn(async (_text: string) => {});
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      render(<ReviewScreen />);
      await screen.findByTitle('src/webhooks/handler.ts');
      fireEvent.contextMenu(row('src/webhooks/handler.ts'));
      expect(screen.getByRole('menu', { name: 'Actions for src/webhooks/handler.ts' })).toBeTruthy();
      fireEvent.click(item('Copy relative path'));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('src/webhooks/handler.ts'));
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.contextMenu(row('src/webhooks/handler.ts'));
      fireEvent.click(item('Copy full path'));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/billing-api[\\/]webhook-retry[\\/]src[\\/]webhooks[\\/]handler\.ts$/)));
    });

    it('Mark as viewed adds the check mark to the row, Mark as not viewed removes it', async () => {
      const { invoke } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
      render(<ReviewScreen />);
      await screen.findByTitle('src/webhooks/handler.ts');
      expect(within(row('src/webhooks/handler.ts')).queryByRole('img', { name: 'Viewed' })).toBeNull();
      // The Menu key opens the same menu from the keyboard.
      fireEvent.keyDown(row('src/webhooks/handler.ts'), { key: 'ContextMenu' });
      fireEvent.click(item('Mark as viewed'));
      expect(within(row('src/webhooks/handler.ts')).getByRole('img', { name: 'Viewed' })).toBeTruthy();
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.setViewed', { agentId: 'a-webhook', path: 'src/webhooks/handler.ts', viewed: true }));
      fireEvent.contextMenu(row('src/webhooks/handler.ts'));
      fireEvent.click(item('Mark as not viewed'));
      expect(within(row('src/webhooks/handler.ts')).queryByRole('img', { name: 'Viewed' })).toBeNull();
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.setViewed', { agentId: 'a-webhook', path: 'src/webhooks/handler.ts', viewed: false }));
    });

    it("Open in Files opens the file from the agent's worktree; a deleted file cannot be opened and says why", async () => {
      const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
      invoke.mockImplementation((async (command: string, input: unknown) => {
        const out = await real(command as never, input as never);
        if (command !== 'git.diff') return out;
        return [...(out as FileDiff[]), { path: 'src/old.ts', status: 'deleted', additions: 0, deletions: 4, binary: false, patch: '' }];
      }) as never);
      render(<ReviewScreen />);
      await screen.findByTitle('src/old.ts');

      fireEvent.contextMenu(row('src/old.ts'));
      const open = item('Open in Files');
      expect(open.getAttribute('aria-disabled') ?? String((open as HTMLButtonElement).disabled)).toBe('true');
      expect(open.getAttribute('title')).toBe('This file was deleted in this change');
      fireEvent.keyDown(open, { key: 'Escape' });

      fireEvent.contextMenu(row('src/webhooks/handler.ts'));
      fireEvent.click(item('Open in Files'));
      expect(useRouter.getState().route).toEqual({
        screen: 'files',
        params: { root: expect.stringMatching(/billing-api[\\/]webhook-retry$/), path: 'src/webhooks/handler.ts' },
      });
    });
  });

  it('with nothing to push, offers Archive session instead of a pull request or a merge', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    invoke.mockImplementation((async (command: string, input: unknown) => {
      if (command === 'git.diff') return [];
      const out = await real(command as never, input as never);
      if (command === 'git.worktrees') return (out as Array<{ agentId?: string }>).map((w) => (w.agentId === 'a-webhook' ? { ...w, ahead: 0, pr: undefined } : w));
      return out;
    }) as never);
    render(<ReviewScreen />);
    const archive = await screen.findByRole('button', { name: 'Archive session' });
    expect(screen.queryByRole('button', { name: /pull request/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Merge into / })).toBeNull();
    expect(screen.getByText(/Nothing to push: this worktree has no changes or commits against main/)).toBeTruthy();
    fireEvent.click(archive);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('agents.archive', { agentId: 'a-webhook' }));
    await waitFor(() => expect(useRouter.getState().route.screen).toBe('wall'));
  });

  it.each([true, false])('with no changes, says why where the person looks first (phone: %s)', async (phone) => {
    if (phone) stubMedia({ phone: true });
    try {
      const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
      invoke.mockImplementation((async (command: string, input: unknown) => (command === 'git.diff' ? [] : real(command as never, input as never))) as never);
      render(<ReviewScreen />);
      // On a phone Files is the part on screen; a wide window has the diff beside it.
      await waitFor(() => expect(screen.getAllByText('No changes yet').filter((e) => !e.closest('main'))).toHaveLength(phone ? 1 : 0));
      const files = screen.getByRole('complementary', { name: 'Changed files' });
      expect(within(files).getByRole('heading', { name: '0 files changed' })).toBeTruthy();
      expect(within(files).queryAllByText('This worktree has no changes against its base.')).toHaveLength(phone ? 1 : 0);
      if (!phone) expect(await within(screen.getByRole('main')).findByText('No changes yet')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('when git.diff fails, shows an error with Try again instead of "No changes yet", and retry reloads', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    let failing = true;
    invoke.mockImplementation((async (command: string, input: unknown) => {
      if (command === 'git.diff' && failing) throw new Error('[git_failed] fatal: bad revision');
      return real(command as never, input as never);
    }) as never);
    render(<ReviewScreen />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText("Couldn't load the changes")).toBeTruthy();
    expect(within(alert).getByText('fatal: bad revision')).toBeTruthy();
    expect(screen.queryByText('No changes yet')).toBeNull();

    failing = false;
    const diffCalls = () => invoke.mock.calls.filter(([c]) => c === 'git.diff').length;
    const before = diffCalls();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: '8 files changed' })).toBeTruthy();
    expect(diffCalls()).toBe(before + 1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText("Couldn't load the changes")).toBeNull();
  });

  /** a-webhook with an open PR #21 and the given push state. */
  async function withOpenPr(push: { unpushed?: number; uncommitted?: number }) {
    const app = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    const pr = { state: 'open', number: 21, url: 'https://github.com/you/billing-api/pull/21' };
    app.invoke.mockImplementation((async (command: string, input: unknown) => {
      if (command === 'git.pushToPr') return { url: pr.url, number: 21, state: 'open', committed: true, pushed: 3 };
      const out = await app.real(command as never, input as never);
      if (command === 'git.worktrees') return (out as Array<{ agentId?: string }>).map((w) => (w.agentId === 'a-webhook' ? { ...w, pr, ...push } : w));
      return out;
    }) as never);
    render(<ReviewScreen />);
    return app;
  }

  it('after the PR is open, offers Push to pull request for new commits and uncommitted files', async () => {
    const { invoke } = await withOpenPr({ unpushed: 2, uncommitted: 1 });
    const push = await screen.findByRole('button', { name: 'Push to pull request #21' });
    expect(screen.getByText('Not on pull request #21 yet: 2 new commits and 1 uncommitted file. oIDE commits the files for the agent first.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View pull request #21' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open pull request' })).toBeNull();
    fireEvent.click(push);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.pushToPr', { agentId: 'a-webhook' }));
  });

  it('a PR that has everything shows only View pull request', async () => {
    await withOpenPr({ unpushed: 0, uncommitted: 0 });
    expect(await screen.findByText('Pull request #21 has everything in this worktree.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View pull request #21' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Push to pull request/ })).toBeNull();
  });

  it('a PR oIDE opened after verification says so under its link (landing, ADR 0038)', async () => {
    await withOpenPr({ unpushed: 0, uncommitted: 0 });
    expect(await screen.findByRole('button', { name: 'View pull request #21' })).toBeTruthy();
    expect(screen.queryByText('Opened by oIDE after verification')).toBeNull();
    const a = useAgents.getState().byId['a-webhook']!;
    act(() => useAgents.getState().applySummary({ ...a, pr: { state: 'open', number: 21, url: 'https://github.com/you/billing-api/pull/21', openedBy: 'oide' }, updatedAt: a.updatedAt + 1 }));
    expect(await screen.findByText('Opened by oIDE after verification')).toBeTruthy();
  });

  it('does not offer Push when the push state is unknown and nothing is uncommitted', async () => {
    await withOpenPr({ unpushed: undefined, uncommitted: 0 });
    expect(await screen.findByRole('button', { name: 'View pull request #21' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Push to pull request/ })).toBeNull();
    expect(screen.queryByText(/has everything in this worktree/)).toBeNull();
  });

  it('keeps Open pull request when the branch has commits to push', async () => {
    await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    render(<ReviewScreen />);
    expect(await screen.findByRole('heading', { name: '8 files changed' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Archive session' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Merge into / })).toBeTruthy();
  });

  it('without the GitHub CLI, Merge into main works and the reason is with Open pull request', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    const reason = 'The GitHub CLI (gh) is not installed or not signed in. Install gh and run gh auth login in a terminal.';
    invoke.mockImplementation((async (command: string, input: unknown) => (command === 'git.prAvailable' ? { available: false, reason } : real(command as never, input as never))) as never);
    // An earlier test gave this agent a pull request.
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.getState().applySummary({ ...a, pr: undefined, updatedAt: a.updatedAt + 1 });
    render(<ReviewScreen />);
    expect(await screen.findByText(reason)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Open pull request' }) as HTMLButtonElement).disabled).toBe(true);
    const merge = screen.getByRole('button', { name: 'Merge into main' }) as HTMLButtonElement;
    expect(merge.disabled).toBe(false);
    expect(merge.classList.contains('bg-accent')).toBe(true);
    fireEvent.click(merge);
    expect(await screen.findByRole('dialog', { name: 'Merge into main?' })).toBeTruthy();
  });
});

describe('Review of an agent that worked in the project folder', () => {
  /** a-webhook as a project-folder agent (no branch; its base is the commit it started from) with the given checkout sync. */
  async function inProjectFolder(sync: { ahead: number; behind: number; dirtyFiles: string[]; upstream?: string }) {
    const app = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    app.invoke.mockImplementation((async (command: string, input: unknown) => {
      if (command === 'git.sync' || command === 'git.push') return { branch: 'main', ...sync };
      return app.real(command as never, input as never);
    }) as never);
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.getState().applySummary({ ...a, workIn: 'project-folder', branch: undefined, baseRef: '49cf52b252960ca9db1bd6970dc4a67047f9d054', pr: undefined });
    render(<ReviewScreen />);
    return app;
  }

  it('offers Push for its commits instead of Merge into <sha> or Open pull request', async () => {
    const { invoke } = await inProjectFolder({ ahead: 2, behind: 0, dirtyFiles: [], upstream: 'origin/main' });
    const push = await screen.findByRole('button', { name: 'Push 2 commits on main' });
    expect(screen.queryByRole('button', { name: /^Merge into / })).toBeNull();
    expect(screen.queryByRole('button', { name: /pull request/ })).toBeNull();
    expect(screen.getByText(/there is no worktree to merge/)).toBeTruthy();
    expect(screen.getByText('project folder')).toBeTruthy();
    fireEvent.click(push);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.push', { projectId: useAgents.getState().byId['a-webhook']!.projectId }));
  });

  it('with uncommitted files, Commit in Source control comes first', async () => {
    await inProjectFolder({ ahead: 0, behind: 0, dirtyFiles: ['src/a.ts'], upstream: 'origin/main' });
    const commit = await screen.findByRole('button', { name: 'Commit in Source control' });
    expect(screen.queryByRole('button', { name: /^Push/ })).toBeNull();
    expect(screen.getByText(/1 uncommitted file \(a\.ts\)/)).toBeTruthy();
    fireEvent.click(commit);
    await waitFor(() => expect(useRouter.getState().route.screen).toBe('source-control'));
  });

  it('when everything is pushed, Archive session is the primary action', async () => {
    await inProjectFolder({ ahead: 0, behind: 0, dirtyFiles: [], upstream: 'origin/main' });
    expect(await screen.findByText(/Nothing uncommitted · Up to date/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Archive session' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Push|^Pull/ })).toBeNull();
  });
});

describe('Review tips: checks, verdict and acceptance criteria', () => {
  /** Every tip seen but `id`, so only that one can show. */
  async function only(id: TipId) {
    const mock = await setupMockApp();
    mock.invoke.mockImplementation(async (command, input) => {
      if (command === 'review.reviewerState') return { canStart: true };
      return mock.real(command, input as never);
    });
    resetTips();
    useSettings.setState({ settings: Settings.parse({ ...structuredClone(settings), ui: { ...settings.ui, tipsSeen: TIP_IDS.filter((t) => t !== id) } }) });
  }
  /** The sample agent in a worktree of its own (earlier tests in this file move it to the project folder). */
  const panel = (patch: Partial<AgentSummary>) =>
    render(
      <SummaryPanel
        agent={{ ...useAgents.getState().byId['a-webhook']!, workIn: 'worktree-from-main', branch: 'billing-api/webhook-retry', worktreePath: '/Users/you/.oide/worktrees/billing-api/webhook-retry', ...patch }}
        comments={[]}
        onSendFeedback={async () => {}}
        onJump={() => {}}
      />,
    );
  /** Longer than any of these tips' delays: a tip that is due has shown by then. */
  const settle = () => act(() => new Promise((r) => setTimeout(r, 1300)));
  const shows = (name: string) => screen.findByRole('dialog', { name }, { timeout: 3000 });
  const seen = (id: TipId) => useSettings.getState().settings!.ui.tipsSeen.includes(id);
  const verdict = (over: Record<string, unknown> = {}) => ({
    result: 'fail' as const,
    summary: 'Retries never stop.',
    findings: 1,
    severities: { blocker: 0, major: 1, minor: 0 },
    reviewerId: 'a-rev',
    provider: 'claude' as const,
    fingerprint: 'fp',
    trigger: 'manual' as const,
    at: 1,
    ...over,
  });

  afterEach(() => useSettings.setState({ settings: null }));

  it('review.checks: shows once a check oIDE ran has a result, not while the run is only queued or running', async () => {
    await only('review.checks');
    const running = panel({ checksRun: { state: 'running', trigger: 'submit', startedAt: 1, checks: [{ id: 'tests', name: 'Tests', status: 'running' }] } });
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Checked by oIDE' })).toBeNull();
    expect(seen('review.checks')).toBe(false);
    running.unmount();

    panel({ checksRun: { state: 'done', trigger: 'submit', startedAt: 1, finishedAt: 2, checks: [{ id: 'tests', name: 'Tests', status: 'failed', exitCode: 1, durationMs: 1_000 }] } });
    const tip = await shows('Checked by oIDE');
    expect(tip.textContent).toContain("oIDE ran your project's check commands on this worktree itself. These are real exit codes, not the agent's report.");
    expect(seen('review.checks')).toBe(true);
  });

  it('review.verdict: shows when Review has a reviewer verdict, not before', async () => {
    await only('review.verdict');
    const none = panel({ reviewVerdict: undefined });
    await settle();
    expect(screen.queryByRole('dialog', { name: 'A second opinion' })).toBeNull();
    none.unmount();

    panel({ reviewVerdict: verdict() });
    const tip = await shows('A second opinion');
    expect(tip.textContent).toContain('A separate agent reviewed this work read-only. Send its findings back to the builder, or dismiss them.');
    expect(seen('review.verdict')).toBe(true);
  });

  it('review.criteria: shows when the verdict has acceptance criteria marked met or not, not for a verdict without them', async () => {
    await only('review.criteria');
    const plain = panel({ reviewVerdict: verdict() });
    await settle();
    expect(screen.queryByRole('dialog', { name: 'From the card' })).toBeNull();
    plain.unmount();

    panel({ reviewVerdict: verdict({ criteria: [{ text: 'Reload keeps the session', met: true }, { text: 'A test covers it', met: false }] }) });
    const tip = await shows('From the card');
    expect(tip.textContent).toContain("Each line comes from the card's acceptance criteria. Not met means the reviewer found no evidence for it.");
    expect(seen('review.criteria')).toBe(true);
  });
});

describe('Review: the design verdict under the reviewer verdict (ADR 0034 amendment)', () => {
  const verdict = (over: Record<string, unknown> = {}) => ({
    result: 'fail' as const,
    summary: 'Works, but not like the design.',
    findings: 0,
    severities: { blocker: 0, major: 0, minor: 0 },
    reviewerId: 'a-rev',
    provider: 'claude' as const,
    fingerprint: 'fp',
    trigger: 'gate' as const,
    at: 1,
    ...over,
  });
  async function panel(patch: Partial<AgentSummary>) {
    const mock = await setupMockApp();
    mock.invoke.mockImplementation(async (command, input) => (command === 'review.reviewerState' ? { canStart: true } : mock.real(command, input as never)));
    useSettings.setState({ settings: Settings.parse({ ...structuredClone(settings), ui: { ...settings.ui, tipsSeen: [...TIP_IDS] } }) });
    render(
      <SummaryPanel
        agent={{ ...useAgents.getState().byId['a-webhook']!, workIn: 'worktree-from-main', branch: 'billing-api/webhook-retry', worktreePath: '/Users/you/.oide/worktrees/billing-api/webhook-retry', ...patch }}
        comments={[]}
        onSendFeedback={async () => {}}
        onJump={() => {}}
      />,
    );
    return mock;
  }
  afterEach(() => useSettings.setState({ settings: null }));

  it('a mismatch shows its findings, and Send feedback offers to send them back', async () => {
    const findings = ['The primary button is outlined in the design, filled in the build.', 'The design has a sidebar; the build has none.'];
    await panel({ reviewVerdict: verdict({ design: { result: 'mismatch', findings, designs: 2 } }) });
    const block = screen.getByRole('group', { name: 'Design check' });
    expect(within(block).getByText('Design: does not match')).toBeTruthy();
    expect(within(block).getByText('Compared with 2 design renders')).toBeTruthy();
    expect(within(block).getAllByRole('listitem').map((li) => li.textContent)).toEqual(findings);
    // Under the reviewer verdict.
    const verdictBox = screen.getByTestId('review-verdict');
    expect(verdictBox.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Send 2 design differences to agent' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  });

  it('sent once: nothing more to send for it', async () => {
    await panel({ reviewVerdict: verdict({ design: { result: 'mismatch', findings: ['x'] }, designSent: true }) });
    expect(screen.getByText('Design: does not match')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send feedback to agent' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('matches, minor differences, and Not checked: no evidence', async () => {
    await panel({ reviewVerdict: verdict({ result: 'pass', design: { result: 'matches', findings: [], designs: 1 } }) });
    expect(screen.getByText('Design: matches')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Design check' })).queryAllByRole('listitem')).toHaveLength(0);
    cleanup();
    await panel({ reviewVerdict: verdict({ result: 'pass', design: { result: 'minor', findings: ['The title is a little larger.'], designs: 1 } }) });
    expect(screen.getByText('Design: minor differences')).toBeTruthy();
    expect(screen.getByText('The title is a little larger.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send feedback to agent' })).toBeTruthy();
    cleanup();
    await panel({ reviewVerdict: verdict({ result: 'pass', design: { result: 'not_checked', reason: 'no_evidence', findings: [] } }) });
    expect(screen.getByText('Design: Not checked: no evidence')).toBeTruthy();
    expect(screen.queryByText(/Compared with/)).toBeNull();
  });

  it('a verdict without a design section shows no design check', async () => {
    await panel({ reviewVerdict: verdict() });
    expect(screen.getByTestId('review-verdict')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Design check' })).toBeNull();
  });
});

describe('Review: the "Changed since verified" tip (ADR 0036)', () => {
  const verified: AgentVerification = { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', fingerprint: 'fp', startedAt: 1, finishedAt: Date.now() };
  async function open(verification: AgentVerification | undefined, changed: boolean) {
    const mock = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    mock.invoke.mockImplementation((async (command: string, input: unknown) =>
      command === 'verification.changed' ? { changed } : mock.real(command as never, input as never)) as never);
    resetTips();
    useSettings.setState({ settings: { ...settings, ui: { ...settings.ui, tipsSeen: TIP_IDS.filter((t) => t !== 'review.changed-since-verified') } } });
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, 'a-webhook': { ...a, status: 'ready-for-review', verification } } });
    render(<ReviewScreen />);
    return mock;
  }
  const tip = () => screen.queryByRole('dialog', { name: 'Changed since verified' });

  it('shows once Review says the work changed since it was verified', async () => {
    await open(verified, true);
    const t = await screen.findByRole('dialog', { name: 'Changed since verified' });
    expect(t.textContent).toMatch(/counts as not verified until it is checked again/);
  });

  it('does not show while the verified work is unchanged', async () => {
    const { invoke } = await open(verified, false);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('verification.changed', { agentId: 'a-webhook' }));
    await new Promise((r) => setTimeout(r, 700));
    expect(tip()).toBeNull();
  });

  it('does not show with the gate off', async () => {
    const { invoke } = await open(undefined, true);
    await new Promise((r) => setTimeout(r, 700));
    expect(tip()).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('verification.changed', expect.anything());
  });
});

describe('Review › Verification says why the gate does not apply (instead of hiding)', () => {
  const branchAgent: Partial<AgentSummary> = { workIn: 'worktree-from-main', branch: 'oide/retry', worktreePath: '/wt/retry', verification: undefined };
  async function open(patch: Partial<AgentSummary>, opts: { trusted?: boolean; steps?: { checks: boolean; reviewer: boolean } } = {}) {
    await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    useProjects.setState({ list: useProjects.getState().list.map((p) => (p.id === 'billing-api' ? { ...p, trusted: opts.trusted ?? true } : p)) });
    const s = useSettings.getState().settings ?? settings;
    useSettings.setState({ settings: { ...s, agents: { ...s.agents, verification: { ...s.agents.verification, ...(opts.steps ?? { checks: true, reviewer: false }) } } } });
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, 'a-webhook': { ...a, ...patch } } });
    render(<ReviewScreen />);
  }
  const block = () => screen.queryByRole('group', { name: 'Verification' });

  it('an untrusted project: says so, and Trust this project… opens Settings › Projects on that project', async () => {
    await open(branchAgent, { trusted: false });
    await waitFor(() => expect(block()).not.toBeNull());
    expect(within(block()!).getByText('Verification runs only in trusted projects: trust this project and oIDE checks the work before review.')).toBeTruthy();
    fireEvent.click(within(block()!).getByRole('button', { name: 'Trust this project…' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project', projectId: 'billing-api' } });
  });

  it('a project-folder agent: says the gate checks branch agents only, with no action', async () => {
    await open({ workIn: 'project-folder', branch: undefined, worktreePath: '/p/billing-api', verification: undefined });
    await waitFor(() => expect(block()).not.toBeNull());
    expect(within(block()!).getByText(/this agent works in the project folder, so nothing is checked before review/)).toBeTruthy();
    expect(within(block()!).queryByRole('button')).toBeNull();
  });

  it('both steps off: says so, and the button opens Settings › Agents', async () => {
    await open(branchAgent, { steps: { checks: false, reviewer: false } });
    await waitFor(() => expect(block()).not.toBeNull());
    expect(within(block()!).getByText(/Verification is off/)).toBeTruthy();
    fireEvent.click(within(block()!).getByRole('button', { name: 'Open Verify work before review…' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'agents' } });
  });

  it('a branch agent in a trusted project with a step on: nothing to explain before it submits', async () => {
    await open(branchAgent);
    await act(async () => undefined);
    expect(block()).toBeNull();
  });
});

describe('gateNotApplying (Review › Verification reasons)', () => {
  const branch = { workIn: 'worktree-from-main' as const, branch: 'oide/x', worktreePath: '/wt/x' };
  const on = { checks: true, reviewer: false };
  it('names the kind of agent the gate never checks, and the fix where there is one', () => {
    expect(gateNotApplying({ ...branch, artifactId: 'art-1' }, { trusted: true }, on)?.reason).toMatch(/this agent edits an artifact/);
    expect(gateNotApplying({ workIn: 'artifact-folder', worktreePath: '/a' }, { trusted: true }, on)?.fix).toBeUndefined();
    expect(gateNotApplying({ workIn: 'project-folder', worktreePath: '/p' }, { trusted: true }, on)?.reason).toMatch(/works in the project folder/);
    expect(gateNotApplying(branch, { trusted: false }, on)?.fix).toBe('trust');
    expect(gateNotApplying(branch, { trusted: true }, { checks: false, reviewer: false })?.fix).toBe('settings');
    // Both off and untrusted: the steps first, as main checks them (trusting alone would not help).
    expect(gateNotApplying(branch, { trusted: false }, { checks: false, reviewer: false })?.fix).toBe('settings');
    // An agent from before `workIn`: no branch but a worktree path is the project folder.
    expect(gateNotApplying({ worktreePath: '/p' }, { trusted: true }, on)?.reason).toMatch(/works in the project folder/);
  });
  it('says nothing when the gate applies, for a reviewer agent, or before the agent has a worktree', () => {
    expect(gateNotApplying(branch, { trusted: true }, on)).toBeUndefined();
    expect(gateNotApplying({ ...branch, reviewOf: 'a-1' }, { trusted: false }, on)).toBeUndefined();
    expect(gateNotApplying({ workIn: 'worktree-from-main', branch: 'oide/x' }, { trusted: true }, on)).toBeUndefined();
    // Trust not known yet: no claim about it.
    expect(gateNotApplying(branch, undefined, on)).toBeUndefined();
  });
});

describe('Review on a phone', () => {
  let phone = true;
  const listeners = new Set<() => void>();
  const turn = (to: boolean) =>
    act(() => {
      phone = to;
      listeners.forEach((fn) => fn());
    });
  beforeEach(() => {
    phone = true;
    // jsdom scrolls nothing.
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return phone;
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }));
  });
  afterEach(() => {
    cleanup();
    listeners.clear();
    vi.unstubAllGlobals();
  });

  const part = (name: 'Files' | 'Diff' | 'Summary') => within(screen.getByRole('radiogroup', { name: 'Part of the review' })).getByRole('radio', { name: new RegExp(`^${name}`) });
  const inList = (path: string) => within(screen.getByRole('list', { name: 'Files' })).getByTitle(path);
  const box = () => screen.getByLabelText('Comment for the agent') as HTMLTextAreaElement;
  const file = () => screen.getByRole('main').querySelector('h2')!.textContent;
  async function open(params: { path?: string } = {}) {
    const app = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook', ...params } });
    render(<ReviewScreen />);
    await screen.findByTitle('src/webhooks/handler.ts');
    return app;
  }

  it('shows one part at a time, with the number of files and comments on the switch; a file opens in Diff', async () => {
    await open();
    expect(part('Files').textContent).toContain('8 files');
    expect(part('Summary').textContent).toContain('1 comment');
    expect(part('Files').getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('main')).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Review summary' })).toBeNull();
    // Nothing to drag, and no split view to pick.
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Split' })).toBeNull();

    fireEvent.click(inList('src/webhooks/handler.ts'));
    expect(part('Diff').getAttribute('aria-checked')).toBe('true');
    expect(file()).toBe('src/webhooks/handler.ts');
    expect(screen.queryByRole('complementary', { name: 'Changed files' })).toBeNull();
    fireEvent.click(part('Summary'));
    expect(screen.getByRole('complementary', { name: 'Review summary' })).toBeTruthy();
    expect(screen.queryByRole('main')).toBeNull();
  });

  it('opens on the diff when the route names a file, and a comment in Summary leads to its line', async () => {
    await open({ path: 'src/webhooks/handler.ts' });
    await waitFor(() => expect(part('Diff').getAttribute('aria-checked')).toBe('true'));
    expect(file()).toBe('src/webhooks/handler.ts');
    fireEvent.click(part('Summary'));
    fireEvent.click(screen.getByRole('button', { name: /^retry\.ts:12/ }));
    expect(part('Diff').getAttribute('aria-checked')).toBe('true');
    expect(file()).toBe('src/webhooks/retry.ts');
  });

  it('keeps the comment that is being written, and the same diff, while the parts are switched', async () => {
    await open();
    fireEvent.click(inList('src/webhooks/retry.ts'));
    fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7' }));
    fireEvent.change(box(), { target: { value: 'half a thought' } });
    const field = box();
    const diff = screen.getByRole('region', { name: 'Changes in src/webhooks/retry.ts' });
    // The box is under the diff, not in it.
    expect(diff.contains(field)).toBe(false);
    fireEvent.click(part('Summary'));
    fireEvent.click(part('Files'));
    // The file that is open already: back to where it was.
    fireEvent.click(inList('src/webhooks/retry.ts'));
    expect(box()).toBe(field);
    expect(box().value).toBe('half a thought');
    expect(screen.getByRole('region', { name: 'Changes in src/webhooks/retry.ts' })).toBe(diff);
    // Turned to a wide window: the text comes along.
    turn(false);
    expect(box().value).toBe('half a thought');
    expect(screen.getByRole('region', { name: 'Changes in src/webhooks/retry.ts' }).contains(box())).toBe(true);
  });

  it('Cancel asks before it throws text away; without text it just closes', async () => {
    await open({ path: 'src/webhooks/retry.ts' });
    fireEvent.click(await screen.findByRole('button', { name: 'Comment on line 7' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Comment for the agent')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Comment on line 7' }));
    fireEvent.change(box(), { target: { value: 'half a thought' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const ask = screen.getByRole('dialog', { name: 'Throw this comment away?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep writing' }));
    expect(box().value).toBe('half a thought');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Throw away' }));
    expect(screen.queryByLabelText('Comment for the agent')).toBeNull();
    expect(screen.getByRole('button', { name: 'Comment on line 7' })).toBeTruthy();
  });

  it('a comment that is not sent can be reworded, and removed', async () => {
    const { invoke } = await open({ path: 'src/webhooks/retry.ts' });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit comment' }));
    expect(box().value).toBe("Add jitter so retries from many events don't line up.");
    // Unchanged text is nothing to lose.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
    fireEvent.change(box(), { target: { value: 'Add jitter' } });
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.getByRole('note', { name: 'Your comment on line 12' }).textContent).toContain('edit not saved');
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment' }));
    expect(box().value).toBe('Add jitter');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.updateComment', { commentId: 'rc-1', body: 'Add jitter' }));
    await waitFor(() => expect(screen.getByRole('note', { name: 'Your comment on line 12' }).textContent).toMatch(/not sent yetAdd jitter$/));
    expect(screen.queryByLabelText('Comment for the agent')).toBeNull();
    expect(part('Summary').textContent).toContain('1 comment');

    fireEvent.click(screen.getByRole('button', { name: 'Delete comment' }));
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
  });

  it('steps through the changes across files, and through the files', async () => {
    const { invoke, real } = await setupMockApp({ screen: 'review', params: { agentId: 'a-webhook' } });
    const patch = (n: number) => Array.from({ length: n }, (_, i) => `@@ -${i * 20 + 1},1 +${i * 20 + 1},1 @@\n-a${i}\n+b${i}`).join('\n') + '\n';
    const diffs: FileDiff[] = [
      { path: 'one.ts', status: 'modified', additions: 2, deletions: 2, binary: false, patch: patch(2) },
      { path: 'logo.png', status: 'added', additions: 0, deletions: 0, binary: true, patch: '' },
      { path: 'two.ts', status: 'modified', additions: 3, deletions: 3, binary: false, patch: patch(3) },
    ];
    invoke.mockImplementation(async (command, input) => (command === 'git.diff' ? (diffs as never) : real(command, input as never)));
    render(<ReviewScreen />);
    fireEvent.click(await within(await screen.findByRole('list', { name: 'Files' })).findByTitle('one.ts'));
    const bar = screen.getByRole('group', { name: 'Go through the changes' });
    const press = (name: string) => fireEvent.click(within(bar).getByRole('button', { name }));
    const at = () => `${file()} ${/Change \d+\/\d+|No changes/.exec(bar.textContent!)![0]}`;
    expect(at()).toBe('one.ts Change 1/2');
    expect(within(bar).getByRole('button', { name: 'Previous change' })).toHaveProperty('disabled', true);
    const seen = [];
    for (let i = 0; i < 5; i++) {
      press('Next change');
      seen.push(at());
    }
    expect(seen).toEqual(['one.ts Change 2/2', 'logo.png (new file) No changes', 'two.ts Change 1/3', 'two.ts Change 2/3', 'two.ts Change 3/3']);
    expect(within(bar).getByRole('button', { name: 'Next change' })).toHaveProperty('disabled', true);
    const back = [];
    for (let i = 0; i < 4; i++) {
      press('Previous change');
      back.push(at());
    }
    expect(back).toEqual(['two.ts Change 2/3', 'two.ts Change 1/3', 'logo.png (new file) No changes', 'one.ts Change 2/2']);
    press('Next file');
    expect(file()).toContain('logo.png');
    press('Previous file');
    expect(file()).toBe('one.ts');
  });

  it("a file's … has its right-click menu", async () => {
    const { invoke } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'More for src/webhooks/handler.ts' }));
    const menu = screen.getByRole('menu', { name: 'Actions for src/webhooks/handler.ts' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Open in Files', 'Copy relative path', 'Copy full path', expect.any(String), 'Mark as viewed']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Mark as viewed' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('review.setViewed', { agentId: 'a-webhook', path: 'src/webhooks/handler.ts', viewed: true }));
  });

  it('shows the unified diff and keeps the split choice for a wide window', async () => {
    phone = false;
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Split' }));
    expect(screen.queryByRole('region', { name: /^Changes in/ })).toBeNull();
    turn(true);
    fireEvent.click(inList('src/webhooks/retry.ts'));
    expect(screen.getByRole('region', { name: 'Changes in src/webhooks/retry.ts' })).toBeTruthy();
    // Going to a comment does not touch the choice either.
    fireEvent.click(part('Summary'));
    fireEvent.click(screen.getByRole('button', { name: /^retry\.ts:12/ }));
    turn(false);
    expect(screen.getByRole('button', { name: 'Split' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('region', { name: /^Changes in/ })).toBeNull();
    // Beside each other again, with their handles.
    expect(screen.queryByRole('radiogroup', { name: 'Part of the review' })).toBeNull();
    expect(screen.getAllByRole('separator')).toHaveLength(2);
    expect(screen.getByRole('complementary', { name: 'Review summary' })).toBeTruthy();
  });
});
