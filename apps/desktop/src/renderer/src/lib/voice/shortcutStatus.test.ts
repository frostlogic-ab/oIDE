import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OideBridge, VoiceEvent, VoiceShortcutStatus } from '@oide/protocol';
import { installFallbackBridge } from '../bridge';
import { useUi } from '../../stores/ui';
import { connectShortcutStatus, useShortcutStatus } from './shortcutStatus';

/** Push to talk from other apps, the window's side: the last result for Settings, and main's one warning as a toast. */

let emit: (e: VoiceEvent) => void;
let answer: (s: { shortcut?: VoiceShortcutStatus }) => void;
let off: () => void;
const flush = () => new Promise((r) => setTimeout(r, 0));
const toasts = () => useUi.getState().toasts.map((t) => t.message);

beforeEach(() => {
  const invoke = vi.fn(() => new Promise((resolve) => (answer = resolve as never)));
  installFallbackBridge({
    invoke: invoke as never,
    on: ((event: string, cb: (e: VoiceEvent) => void) => {
      if (event === 'voice.event') emit = cb;
      return () => {};
    }) as never,
    platform: 'win32',
  } as OideBridge);
  useUi.setState({ toasts: [] });
  useShortcutStatus.setState({ status: null });
  off = connectShortcutStatus();
});
afterEach(() => off());

describe('connectShortcutStatus', () => {
  it('loads the last result, unless a newer one came first', async () => {
    answer({ shortcut: { combo: 'Ctrl+Space', state: 'taken' } });
    await flush();
    expect(useShortcutStatus.getState().status).toEqual({ combo: 'Ctrl+Space', state: 'taken' });
    connectShortcutStatus();
    emit({ kind: 'shortcut', status: { combo: 'Ctrl+Space', state: 'working' } });
    answer({ shortcut: { combo: 'Ctrl+Space', state: 'taken' } });
    await flush();
    expect(useShortcutStatus.getState().status?.state).toBe('working');
    emit({ kind: 'shortcut' });
    expect(useShortcutStatus.getState().status).toBeNull();
  });

  it('warns with the label of the shortcut, only when main says so, until it works or is another one', () => {
    emit({ kind: 'shortcut', status: { combo: 'Ctrl+Space', state: 'taken' } });
    expect(toasts()).toEqual([]);
    emit({ kind: 'shortcut-taken', combo: 'Ctrl+Space' });
    expect(toasts()).toEqual(['Ctrl Space is used by another app, so push to talk works only inside oIDE. Change it in Settings › Orchestrator.']);
    expect(useUi.getState().toasts[0]).toMatchObject({ level: 'warning', duration: 0 });

    emit({ kind: 'shortcut', status: { combo: 'Ctrl+K', state: 'taken' } });
    emit({ kind: 'shortcut-taken', combo: 'Ctrl+K' });
    expect(toasts()).toEqual([expect.stringMatching(/^Ctrl K is used/)]);
    emit({ kind: 'shortcut', status: { combo: 'Ctrl+K', state: 'working' } });
    expect(toasts()).toEqual([]);
  });
});
