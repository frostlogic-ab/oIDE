// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useSettings } from '../../stores/settings';
import { DesignFrame } from './Preview';

const invoke = vi.fn(async (command: string, _input: unknown): Promise<unknown> => {
  switch (command) {
    case 'artifacts.previewUrl':
      return { url: 'oide-artifact://a1/index.html' };
    case 'artifacts.allowHost':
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

const bar = () => screen.getByRole('alertdialog').textContent ?? '';
const frame = () => document.querySelector('iframe')!;
/** A message as the preview page posts it (`source` is the frame's window). */
const post = (data: unknown, source: Window | null = frame().contentWindow) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, source }));
  });

async function renderFrame(scaled = false) {
  const r = render(<DesignFrame artifactId="a1" title="Page" html="<p>x</p>" scaled={scaled} className="w-full h-full" />);
  await waitFor(() => expect(frame()).toBeTruthy());
  // The iframe is in the DOM once React commits, but the message listener is attached in a passive
  // effect that may still be pending on a slow runner (CI flake: the posted messages were missed).
  // Leaving an act scope flushes pending effects, so the listener is attached before any post.
  await act(async () => {});
  return r;
}

describe('"Allow this site?" in the artifact preview (ADR 0032)', () => {
  it('asks about a host the page was blocked from, and Allow once grants it for this view and reloads the frame', async () => {
    const { unmount } = await renderFrame();
    const before = frame();
    post({ type: 'oide-blocked-host', host: 'fonts.example.com' });
    expect(bar()).toContain('fonts.example.com');

    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.allowHost', { id: 'a1', host: 'fonts.example.com', scope: 'once' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(frame()).not.toBe(before);

    // The once grant ends with the view.
    unmount();
    expect(invoke).toHaveBeenCalledWith('artifacts.forgetOnceHosts', { id: 'a1' });
  });

  it('Always allow stores the host for every artifact', async () => {
    await renderFrame();
    post({ type: 'oide-blocked-host', host: 'cdn.example.org' });
    fireEvent.click(screen.getByRole('button', { name: 'Always allow' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.allowHost', { id: 'a1', host: 'cdn.example.org', scope: 'always' }));
  });

  it('Deny keeps the host blocked and stops asking about it in this view', async () => {
    await renderFrame();
    post({ type: 'oide-blocked-host', host: 'tracker.example.net' });
    post({ type: 'oide-blocked-host', host: 'images.example.com' });
    expect(bar()).toContain('1 more site is waiting');
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(bar()).toContain('images.example.com');
    post({ type: 'oide-blocked-host', host: 'tracker.example.net' });
    expect(bar()).not.toContain('tracker.example.net');
    expect(invoke).not.toHaveBeenCalledWith('artifacts.allowHost', expect.anything());
  });

  it('ignores malformed messages, other windows, and hosts already always allowed', async () => {
    useSettings.setState({ settings: { artifacts: { allowedHosts: ['fonts.example.com'] } } as never });
    await renderFrame();
    post({ type: 'oide-blocked-host', host: 'evil.com; script-src *' });
    post({ type: 'oide-blocked-host', host: '*.example.com' });
    post({ type: 'oide-blocked-host', host: 'fonts.example.com' });
    post({ type: 'oide-blocked-host', host: 'other.example.com' }, window);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('never asks in a scaled-down preview (detail pane, thumbnails)', async () => {
    await renderFrame(true);
    post({ type: 'oide-blocked-host', host: 'fonts.example.com' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
