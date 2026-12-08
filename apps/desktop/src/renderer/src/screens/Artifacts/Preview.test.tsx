// @vitest-environment jsdom
/**
 * DesignFrame's live preview of unsaved edits (Preview.tsx): the draft URL, a reload per new draft,
 * and the page's scroll put back on the reloaded frame (`useKeptScroll`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useSettings } from '../../stores/settings';
import { DesignFrame } from './Preview';

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'artifacts.previewUrl':
      return { url: `oide-artifact://a1/${(input as { draft?: boolean }).draft ? '__oide/draft/' : ''}index.html` };
    case 'artifacts.forgetOnceHosts':
      return { ok: true };
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: (() => () => undefined) as OideBridge['on'], platform: 'win32' };

beforeEach(() => {
  invoke.mockClear();
  installFallbackBridge(bridge);
  useSettings.setState({ settings: null });
});
afterEach(cleanup);

const frame = () => document.querySelector('iframe')!;
/** A message as the preview page posts it (`source` is the frame's window). */
const post = (data: unknown, source: Window | null = frame().contentWindow) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, source }));
  });
const view = (draft: number | undefined) => <DesignFrame artifactId="a1" title="Page" html="<p>x</p>" draft={draft} className="w-full h-full" />;

async function settle(src: string) {
  await waitFor(() => expect(frame()?.getAttribute('src')).toBe(src));
  // The message listeners attach in passive effects: leaving an act scope flushes them.
  await act(async () => {});
}

/** Spy on what the parent posts to the frame that is in the DOM now. */
const spyFrame = () => vi.spyOn(frame().contentWindow!, 'postMessage');

describe('DesignFrame: live preview of unsaved edits', () => {
  it('loads the draft URL and, on each new draft, reloads the frame and scrolls it back to where the page was', async () => {
    const r = render(view(1));
    await settle('oide-artifact://a1/__oide/draft/index.html');
    expect(invoke).toHaveBeenCalledWith('artifacts.previewUrl', { id: 'a1', draft: true });
    post({ type: 'oide-picker-ready', page: 'index.html' });
    post({ type: 'oide-scroll', x: 0, y: 640 });
    const first = frame();

    r.rerender(view(2));
    await waitFor(() => expect(frame()).not.toBe(first));
    await act(async () => {});
    const sent = spyFrame();
    // The old page's last report, arriving late, is not the new page's.
    post({ type: 'oide-scroll', x: 0, y: 9999 }, first.contentWindow);
    post({ type: 'oide-picker-ready', page: 'index.html' });
    expect(sent).toHaveBeenCalledWith({ type: 'oide-scroll-to', x: 0, y: 640 }, '*');
    expect(sent).toHaveBeenCalledTimes(1);
    // The draft URL was asked for once: a new draft reloads, it does not ask again.
    expect(invoke.mock.calls.filter((c) => c[0] === 'artifacts.previewUrl')).toHaveLength(1);
  });

  it('does not scroll a page the user opened in the frame, a page at the top, or for another window', async () => {
    const r = render(view(1));
    await settle('oide-artifact://a1/__oide/draft/index.html');
    const sent = spyFrame();
    post({ type: 'oide-picker-ready', page: 'index.html' });
    post({ type: 'oide-scroll', x: 0, y: 300 });
    // A link inside the frame: a new page loads with no reload from us; it keeps its own position.
    post({ type: 'oide-picker-ready', page: 'about.html' });
    expect(sent).not.toHaveBeenCalled();

    // Scrolled to the top, then a new draft: nothing to put back.
    post({ type: 'oide-scroll', x: 0, y: 0 });
    const first = frame();
    r.rerender(view(2));
    await waitFor(() => expect(frame()).not.toBe(first));
    await act(async () => {});
    const next = spyFrame();
    // Another window's messages count for nothing.
    post({ type: 'oide-scroll', x: 0, y: 500 }, window);
    post({ type: 'oide-picker-ready', page: 'index.html' });
    expect(next).not.toHaveBeenCalled();
  });

  it('goes back to the saved URL when the draft is gone', async () => {
    const r = render(view(3));
    await settle('oide-artifact://a1/__oide/draft/index.html');
    r.rerender(view(undefined));
    await settle('oide-artifact://a1/index.html');
    expect(invoke).toHaveBeenLastCalledWith('artifacts.previewUrl', { id: 'a1' });
  });
});
