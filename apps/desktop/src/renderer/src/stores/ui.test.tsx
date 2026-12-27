// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Toasts } from '../components/frame/Toasts';
import { MAX_TOASTS, retireStaleToasts, toast, useUi } from './ui';

const messages = () => useUi.getState().toasts.map((t) => t.message);

beforeEach(() => {
  vi.useFakeTimers();
  for (const t of useUi.getState().toasts) useUi.getState().dismissToast(t.id);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('toasts', () => {
  it('info and success leave after 5 s, warnings after 10 s, errors stay until dismissed', () => {
    toast('Saved', 'success');
    toast('Heads up', 'warning');
    toast('Broke', 'error');
    vi.advanceTimersByTime(5_001);
    expect(messages()).toEqual(['Heads up', 'Broke']);
    vi.advanceTimersByTime(5_000);
    expect(messages()).toEqual(['Broke']);
    vi.advanceTimersByTime(60_000);
    expect(messages()).toEqual(['Broke']);
  });

  it('dedupes a repeat (count, timer restarted) and keeps at most 3, dropping the oldest non-error first', () => {
    toast('Same', 'info');
    vi.advanceTimersByTime(4_000);
    toast('Same', 'info');
    expect(useUi.getState().toasts).toHaveLength(1);
    expect(useUi.getState().toasts[0]!.count).toBe(2);
    vi.advanceTimersByTime(4_000);
    expect(messages()).toEqual(['Same']);

    toast('Error A', 'error');
    toast('Two', 'info');
    toast('Three', 'info');
    expect(useUi.getState().toasts).toHaveLength(MAX_TOASTS);
    expect(messages()).toEqual(['Error A', 'Two', 'Three']);
  });

  it('a needs-permission toast is retired when its prompt resolves; a newer prompt replaces it', () => {
    const perm = (requestId: string) =>
      useUi.getState().pushToast({ level: 'warning', message: `Fix needs permission (${requestId})`, agentId: 'a1', kind: 'needs-permission', requestId, key: 'needs-permission:a1' });
    perm('r1');
    retireStaleToasts({ a1: { status: 'needs-permission', pendingPermission: { requestId: 'r1' } } });
    expect(messages()).toEqual(['Fix needs permission (r1)']);
    perm('r2');
    expect(messages()).toEqual(['Fix needs permission (r2)']);
    retireStaleToasts({ a1: { status: 'running' } });
    expect(messages()).toEqual([]);

    perm('r3');
    retireStaleToasts({}, false); // agents not loaded yet: keep it
    expect(messages()).toHaveLength(1);
    retireStaleToasts({}, true); // agent removed
    expect(messages()).toEqual([]);
  });

  it('retires an "ended its turn" toast when the agent works again', () => {
    useUi.getState().pushToast({ level: 'info', message: 'Fix ended its turn', agentId: 'a1', kind: 'turn-ended' });
    retireStaleToasts({ a1: { status: 'turn-ended' } });
    expect(messages()).toEqual(['Fix ended its turn']);
    retireStaleToasts({ a1: { status: 'running' } });
    expect(messages()).toEqual([]);
  });

  it('renders in a polite live region at the bottom left; errors are alerts; hover holds the timer', () => {
    toast('Merged', 'info');
    toast('Push failed', 'error');
    render(<Toasts />);
    const region = screen.getByTestId('toasts');
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.className).toMatch(/left-\[calc\(var\(--spacing-rail\)\+16px\)\]/);
    expect(region.className).toMatch(/bottom-\[calc\(var\(--spacing-status\)\+12px\+var\(--toast-lift,0px\)\)\]/);
    expect(region.className).not.toMatch(/\bright-/);
    expect(screen.getByRole('alert').textContent).toContain('Push failed');
    // Dark cards in the app palette; the level is named, not only coloured.
    expect(screen.getByRole('alert').className).toContain('bg-raised');
    expect(screen.getByRole('alert').className).toContain('border-bad-line');
    expect(within(screen.getByRole('alert')).getByRole('img', { name: 'Error' })).toBeTruthy();
    expect(within(screen.getByRole('status')).queryByRole('img')).toBeNull();

    const info = screen.getByRole('status');
    fireEvent.mouseEnter(info);
    act(() => void vi.advanceTimersByTime(20_000));
    expect(messages()).toContain('Merged');
    fireEvent.mouseLeave(info);
    act(() => void vi.advanceTimersByTime(5_001));
    expect(messages()).toEqual(['Push failed']);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss: Push failed' }));
    expect(messages()).toEqual([]);
  });

  it('a second answer takes Dismiss’s place only on a toast that times out; a sticky one keeps Dismiss after it', () => {
    const run = vi.fn();
    toast('Timed question', 'info', { secondary: { label: 'No', run } });
    toast('Sticky question', 'info', { duration: 0, action: { label: 'Yes', run }, secondary: { label: 'No', run } });
    render(<Toasts />);
    const [timed, sticky] = screen.getAllByRole('status');
    expect(within(timed!).getByRole('button', { name: 'No' })).toBeTruthy();
    expect(within(timed!).queryByRole('button', { name: /^Dismiss/ })).toBeNull();
    expect(within(sticky!).getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['Yes', 'No', 'Dismiss: Sticky question']);
    fireEvent.click(within(sticky!).getByRole('button', { name: 'Dismiss: Sticky question' }));
    expect(run).not.toHaveBeenCalled();
    expect(messages()).toEqual(['Timed question']);
  });
});

describe('needs-permission toasts only when the prompt is not on screen', () => {
  it('promptOnScreen: the tiles in scope and the agent’s own Focus show the prompt already', async () => {
    const { promptOnScreen } = await import('./ui');
    expect(promptOnScreen('a1', { route: { screen: 'wall', params: {} }, tiles: true, scope: 'all', projectId: 'p1' })).toBe(true);
    expect(promptOnScreen('a1', { route: { screen: 'wall', params: {} }, tiles: true, scope: 'p1', projectId: 'p1' })).toBe(true);
    expect(promptOnScreen('a1', { route: { screen: 'wall', params: {} }, tiles: true, scope: 'p2', projectId: 'p1' })).toBe(false);
    // The line and Archived.
    expect(promptOnScreen('a1', { route: { screen: 'wall', params: {} }, tiles: false, scope: 'all', projectId: 'p1' })).toBe(false);
    expect(promptOnScreen('a1', { route: { screen: 'focus', params: { agentId: 'a1' } }, scope: 'all' })).toBe(true);
    expect(promptOnScreen('a1', { route: { screen: 'focus', params: { agentId: 'a2' } }, scope: 'all' })).toBe(false);
    expect(promptOnScreen('a1', { route: { screen: 'review', params: { agentId: 'a1' } }, scope: 'all' })).toBe(false);
  });
});

describe("needs-permission toasts of the orchestrator (ADR 0059: its panel is the only place its prompt shows)", () => {
  it('promptOnScreen: only its open or pinned panel shows the prompt, whatever the screen', async () => {
    const { promptOnScreen } = await import('./ui');
    for (const route of [{ screen: 'wall', params: {} }, { screen: 'focus', params: { agentId: 'o1' } }, { screen: 'settings', params: {} }]) {
      expect(promptOnScreen('o1', { route, scope: 'all', projectId: 'p1', orchestratorPanel: false }), route.screen).toBe(false);
      expect(promptOnScreen('o1', { route, scope: 'all', projectId: 'p1', orchestratorPanel: true }), route.screen).toBe(true);
    }
  });

  it('dismissPromptToasts drops only that agent’s prompt toast', async () => {
    const { dismissPromptToasts } = await import('./ui');
    const push = (agentId: string, kind: 'needs-permission' | 'has-question') => useUi.getState().pushToast({ level: 'warning', message: `${agentId} ${kind}`, agentId, kind });
    push('o1', 'needs-permission');
    push('a1', 'needs-permission');
    push('o1', 'has-question');
    dismissPromptToasts('o1');
    expect(messages()).toEqual(['a1 needs-permission', 'o1 has-question']);
  });
});

describe('ready-for-review toasts of artifact agents', () => {
  it('artifactReportOnScreen: only the open view of that artifact shows the report already', async () => {
    const { artifactReportOnScreen } = await import('./ui');
    expect(artifactReportOnScreen('art-1', { route: { screen: 'artifacts', params: { artifactId: 'art-1' } } })).toBe(true);
    expect(artifactReportOnScreen('art-1', { route: { screen: 'artifacts', params: { artifactId: 'art-2' } } })).toBe(false);
    expect(artifactReportOnScreen('art-1', { route: { screen: 'wall', params: {} } })).toBe(false);
    // Not an artifact agent: its toast always shows.
    expect(artifactReportOnScreen(undefined, { route: { screen: 'artifacts', params: {} } })).toBe(false);
  });
});

describe('needs-you toasts of artifact agents (not on the Wall)', () => {
  it('promptOnScreen: only the open view of its artifact shows the prompt, never the Wall', async () => {
    const { promptOnScreen } = await import('./ui');
    expect(promptOnScreen('a1', { route: { screen: 'wall', params: {} }, tiles: true, scope: 'all', projectId: 'p1', artifactId: 'art-1' })).toBe(false);
    expect(promptOnScreen('a1', { route: { screen: 'artifacts', params: { artifactId: 'art-1' } }, scope: 'all', artifactId: 'art-1' })).toBe(true);
    expect(promptOnScreen('a1', { route: { screen: 'artifacts', params: { artifactId: 'art-2' } }, scope: 'all', artifactId: 'art-1' })).toBe(false);
  });

  it('an agent toast gets Open when `openFor` gives one (an artifact agent), none otherwise', async () => {
    const bridge = await import('../lib/bridge');
    let handler: ((p: { level: 'warning'; message: string; agentId?: string; kind?: 'needs-permission'; requestId?: string }) => void) | undefined;
    const on = vi.spyOn(bridge.oide, 'on').mockImplementation(((_e: string, fn: typeof handler) => {
      handler = fn;
      return () => {};
    }) as never);
    const opened: string[] = [];
    const { connectNotifications } = await import('./ui');
    const off = connectNotifications(
      () => false,
      () => false,
      (agentId) => (agentId === 'a-art' ? () => void opened.push(agentId) : undefined),
    );
    handler!({ level: 'warning', message: 'Edit Site needs permission: Write', agentId: 'a-art', kind: 'needs-permission', requestId: 'r1' });
    handler!({ level: 'warning', message: 'Fix the footer needs permission: Bash', agentId: 'a-work', kind: 'needs-permission', requestId: 'r2' });
    const art = useUi.getState().toasts.find((x) => x.agentId === 'a-art');
    expect(art?.action?.label).toBe('Open');
    art!.action!.run();
    expect(opened).toEqual(['a-art']);
    expect(useUi.getState().toasts.find((x) => x.agentId === 'a-work')?.action).toBeUndefined();
    off();
    on.mockRestore();
  });
});

describe('notify with a pull request page (landing, ADR 0038)', () => {
  it('offers View, which opens the page in the system browser', async () => {
    const bridge = await import('../lib/bridge');
    let handler: ((p: { level: 'info'; message: string; agentId?: string; url?: string }) => void) | undefined;
    const on = vi.spyOn(bridge.oide, 'on').mockImplementation(((_e: string, fn: typeof handler) => {
      handler = fn;
      return () => {};
    }) as never);
    const invoke = vi.spyOn(bridge.oide, 'invoke').mockResolvedValue({ ok: true } as never);
    const { connectNotifications } = await import('./ui');
    const off = connectNotifications();
    handler!({ level: 'info', message: 'Opened PR #7 for Agent a1 (verified)', agentId: 'a1', url: 'https://github.com/o/r/pull/7' });
    const t = useUi.getState().toasts.find((x) => x.message === 'Opened PR #7 for Agent a1 (verified)');
    expect(t?.action?.label).toBe('View');
    t!.action!.run();
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: 'https://github.com/o/r/pull/7' });
    off();
    on.mockRestore();
    invoke.mockRestore();
  });
});

describe('notify after a local merge (local landing, ADR 0038)', () => {
  it('offers Revert this merge, which asks main to revert that merge and says how it went', async () => {
    const bridge = await import('../lib/bridge');
    let handler: ((p: { level: 'info'; message: string; agentId?: string; revert?: { mergeId: string } }) => void) | undefined;
    const on = vi.spyOn(bridge.oide, 'on').mockImplementation(((_e: string, fn: typeof handler) => {
      handler = fn;
      return () => {};
    }) as never);
    const invoke = vi.spyOn(bridge.oide, 'invoke').mockResolvedValue({ sha: 'f'.repeat(40), pushed: true } as never);
    const { connectNotifications } = await import('./ui');
    const off = connectNotifications();
    handler!({ level: 'info', message: 'Merged Agent a1 into main and pushed it (verified).', agentId: 'a1', revert: { mergeId: 'merge-0001' } });
    const t = useUi.getState().toasts.find((x) => x.message === 'Merged Agent a1 into main and pushed it (verified).');
    expect(t?.action?.label).toBe('Revert this merge');
    t!.action!.run();
    expect(invoke).toHaveBeenCalledWith('landing.revert', { mergeId: 'merge-0001' });
    await vi.waitFor(() => expect(useUi.getState().toasts.some((x) => x.message === 'Reverted the merge and pushed the revert.')).toBe(true));
    off();
    on.mockRestore();
    invoke.mockRestore();
  });
});

describe('notify about cards that wait too long (autopilot.md)', () => {
  it('offers Open board, which opens that board; a newer notice of the board replaces it', async () => {
    const bridge = await import('../lib/bridge');
    const { useRouter } = await import('./router');
    let handler: ((p: { level: 'warning'; message: string; openArtifact?: { id: string } }) => void) | undefined;
    const on = vi.spyOn(bridge.oide, 'on').mockImplementation(((_e: string, fn: typeof handler) => {
      handler = fn;
      return () => {};
    }) as never);
    const { connectNotifications } = await import('./ui');
    const off = connectNotifications();
    handler!({ level: 'warning', message: 'Paused.', openArtifact: { id: 'board-1' } });
    handler!({ level: 'warning', message: 'Signed out.', openArtifact: { id: 'board-1' } });
    expect(messages()).toEqual(['Signed out.']);
    const t = useUi.getState().toasts[0]!;
    expect(t.level).toBe('warning');
    expect(t.action?.label).toBe('Open board');
    act(() => t.action!.run());
    expect(useRouter.getState().route).toMatchObject({ screen: 'artifacts', params: { artifactId: 'board-1', open: true } });
    off();
    on.mockRestore();
  });
});
