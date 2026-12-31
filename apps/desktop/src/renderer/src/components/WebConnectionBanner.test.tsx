// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { installWebBridge } from '../lib/web/bridge';
import { INTERRUPTED_GRACE_MS, WebConnectionBanner } from './WebConnectionBanner';

type Handler = (e: { data: string }) => void;

class FakeEventSource {
  static last: FakeEventSource | null = null;
  readonly handlers = new Map<string, Handler[]>();
  readyState = 1;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: Handler): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  fire(type: string, data = ''): void {
    act(() => {
      for (const fn of this.handlers.get(type) ?? []) fn({ data });
    });
  }
}

beforeAll(() => {
  document.head.innerHTML = '<meta name="oide-web" content="tok" data-platform="linux" />';
  vi.stubGlobal('EventSource', FakeEventSource);
  // The health check, which the bridge asks while the stream is closed for good.
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200 }));
  expect(installWebBridge()).toBe(true);
});

afterEach(cleanup);

afterAll(() => {
  vi.unstubAllGlobals();
  delete window.oide;
});

describe('WebConnectionBanner', () => {
  it('stays hidden while live, shows a short drop only after the grace period, and offers Reload after a resume', () => {
    vi.useFakeTimers();
    render(<WebConnectionBanner />);
    const es = FakeEventSource.last!;
    es.fire('hello', '{}');
    expect(screen.queryByRole('status')).toBeNull();

    es.fire('error');
    expect(screen.queryByRole('status')).toBeNull();
    act(() => void vi.advanceTimersByTime(INTERRUPTED_GRACE_MS));
    expect(screen.getByRole('status').textContent).toContain('Reconnecting');
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();

    es.fire('hello', '{}');
    expect(screen.getByRole('status').textContent).toContain('Reconnected');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();

    // A later drop shows the notice again.
    es.fire('error');
    es.fire('hello', '{}');
    expect(screen.getByRole('status').textContent).toContain('Reconnected');
    vi.useRealTimers();
  });

  it('says that the server restarted, with a Reload button and nothing that dismisses it', async () => {
    vi.useFakeTimers();
    render(<WebConnectionBanner />);
    const es = FakeEventSource.last!;
    es.fire('hello', '{}');
    // The browser gave the stream up: the restarted server does not know the page's token.
    es.readyState = 2;
    es.fire('error');
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('The oIDE server restarted. Reload to reconnect (save or copy unsaved work first).');
    expect(within(banner).getAllByRole('button').map((b) => b.textContent)).toEqual(['Reload']);
    // On a phone it stands in the column above the bottom bar, not at a place of its own.
    expect(banner.className).toContain('phone:relative');
    vi.useRealTimers();
  });

  it('is 38 px from the bottom, plus what the screen has there, and in the column of lines on a phone', () => {
    render(<WebConnectionBanner />);
    const es = FakeEventSource.last!;
    es.fire('hello', '{}');
    es.fire('error');
    es.fire('hello', '{}');
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('Reconnected');
    expect(banner.classList).toContain('bottom-[calc(38px+var(--toast-lift,0px))]');
    expect(banner.classList).toContain('phone:relative');
    expect(banner.classList).toContain('phone:bottom-0');
  });
});
