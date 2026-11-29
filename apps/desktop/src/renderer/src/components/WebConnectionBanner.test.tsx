// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  expect(installWebBridge()).toBe(true);
});

afterAll(() => {
  cleanup();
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
});
