import { describe, expect, it, vi } from 'vitest';
import { PUSH_MESSAGES } from '@oide/protocol';
import { WEB_APP_FILES } from './web-app.js';

/** The service worker's source with a stand-in for its global scope. */
function worker(pages: Array<{ focused?: boolean; frameType?: string }> = []) {
  const listeners = new Map<string, (event: unknown) => void>();
  const windows = pages.map((p) => ({ frameType: 'top-level', focused: false, ...p, postMessage: vi.fn(), focus: vi.fn(async () => undefined) }));
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    skipWaiting: vi.fn(),
    registration: { showNotification: vi.fn(async () => undefined) },
    clients: { matchAll: vi.fn(async () => windows), openWindow: vi.fn(async () => undefined) },
  };
  new Function('self', String(WEB_APP_FILES['/push-worker.js']!.body))(self);
  const fire = async (type: string, event: object) => {
    let work: unknown;
    listeners.get(type)!({ ...event, waitUntil: (p: unknown) => (work = p) });
    await work;
  };
  return { self, windows, listeners, fire };
}

describe('the service worker', () => {
  it('only shows notifications and opens a screen: it never handles a request', () => {
    expect([...worker().listeners.keys()]).toEqual(['install', 'push', 'notificationclick']);
  });

  it('shows what the server sent, and something for a message it cannot read', async () => {
    const { self, fire } = worker();
    await fire('push', { data: { json: () => ({ kind: 'test', ...PUSH_MESSAGES.test }) } });
    expect(self.registration.showNotification).toHaveBeenLastCalledWith('oIDE', { body: PUSH_MESSAGES.test.body, icon: '/icon-256.png', tag: 'test', data: { open: 'notifications' } });
    await fire('push', { data: null });
    expect(self.registration.showNotification).toHaveBeenLastCalledWith('oIDE', expect.objectContaining({ body: 'Open oIDE to see what is new.' }));
  });

  const tap = () => ({ notification: { close: vi.fn(), data: { open: 'notifications' } } });

  it('a tap brings the page used last forward and tells it the screen', async () => {
    const { self, windows, fire } = worker([{ frameType: 'nested', focused: true }, {}, { focused: true }]);
    await fire('notificationclick', tap());
    expect(windows.map((w) => w.postMessage.mock.calls)).toEqual([[], [], [[{ type: 'oide-open', open: 'notifications' }]]]);
    expect(windows[2]!.focus).toHaveBeenCalled();
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });

  it('a tap with no page open opens one on the screen', async () => {
    const { self, fire } = worker();
    await fire('notificationclick', tap());
    expect(self.clients.openWindow).toHaveBeenCalledWith('/#open=notifications');
  });
});
