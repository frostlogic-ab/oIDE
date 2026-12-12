import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { quietGateEnd, showAgentFromNotification } from './agents.js';

describe('quietGateEnd (the "ready for review" notice after the gate)', () => {
  it('a merge-only re-verify, on a submit or on its own, says nothing; a failure or a feature change speaks', () => {
    expect(quietGateEnd({ outcome: 'verified', mergeOnly: true })).toBe(true);
    expect(quietGateEnd({ outcome: 'verified', again: true })).toBe(true);
    expect(quietGateEnd({ outcome: 'skipped', again: true })).toBe(true);
    expect(quietGateEnd({ outcome: 'verified' })).toBe(false);
    expect(quietGateEnd({ outcome: 'failed', mergeOnly: true })).toBe(false);
    expect(quietGateEnd({ outcome: 'failed', again: true })).toBe(false);
    expect(quietGateEnd({ outcome: 'needs-person', again: true })).toBe(false);
  });
});

describe('showAgentFromNotification (a desktop notification was clicked)', () => {
  const setup = (minimized = false) => {
    const win = { isDestroyed: () => false, isMinimized: () => minimized, restore: vi.fn(), focus: vi.fn() };
    const emit = vi.fn();
    const emitActive = vi.fn();
    return { win, emit, emitActive, ctx: { getWindow: () => win as unknown as BrowserWindow, emit, emitActive } };
  };

  it("an artifact agent: the window comes forward and opens the artifact with its Agent panel (not Focus, not the Wall)", () => {
    const { win, emit, emitActive, ctx } = setup(true);
    showAgentFromNotification(ctx, { id: 'a-art', artifactId: 'art-site' });
    expect(win.restore).toHaveBeenCalled();
    expect(win.focus).toHaveBeenCalled();
    // Only the window the user used last opens it.
    expect(emitActive).toHaveBeenCalledWith('artifacts.openRequested', { id: 'art-site', agentId: 'a-art' });
    expect(emit).not.toHaveBeenCalled();
  });

  it('a worktree agent (also one an artifact agent started): the window comes forward, nothing else', () => {
    const { win, emit, emitActive, ctx } = setup();
    showAgentFromNotification(ctx, { id: 'a-work' });
    expect(win.focus).toHaveBeenCalled();
    expect(win.restore).not.toHaveBeenCalled();
    expect(emitActive).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('a video export session (ADR 0052): a Wall session, so the window comes forward and its design does not open', () => {
    const { win, emit, emitActive, ctx } = setup();
    showAgentFromNotification(ctx, { id: 'a-video', artifactId: 'art-site', purpose: 'video-export' });
    expect(win.focus).toHaveBeenCalled();
    expect(emitActive).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('no window open: nothing to show it in', () => {
    const emit = vi.fn();
    showAgentFromNotification({ getWindow: () => null, emit }, { id: 'a-art', artifactId: 'art-site' });
    expect(emit).not.toHaveBeenCalled();
  });
});
