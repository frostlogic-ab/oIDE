import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, type OrchestratorSettings, type VoiceShortcutStatus } from '@oide/protocol';
import { FOCUS_RECHECK_MS, PushToTalkShortcut, toAccelerator } from './push-to-talk-shortcut.js';

describe('toAccelerator', () => {
  it.each([
    ['Ctrl+Space', 'Control+Space'],
    ['Mod+Shift+K', 'CommandOrControl+Shift+K'],
    ['Alt+`', 'Alt+`'],
    ['Ctrl+F5', 'Control+F5'],
  ])('%s → %s', (combo, acc) => expect(toAccelerator(combo)).toBe(acc));
  it.each(['Space', 'K', 'Ctrl+', 'Ctrl+Ctrl+K', 'Hyper+K', 'Ctrl+NoSuchKey'])('refuses %j', (combo) => expect(toAccelerator(combo)).toBeUndefined());
});

describe('PushToTalkShortcut', () => {
  afterEach(() => vi.useRealTimers());

  function setup(o: Partial<OrchestratorSettings> = {}, focusedAtStart = true) {
    let focused = focusedAtStart;
    let settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, ...o };
    /** Accelerators another app holds. */
    const taken = new Set<string>();
    const registered = new Map<string, () => void>();
    const toggle = vi.fn();
    const register = vi.fn((acc: string, cb: () => void) => {
      if (taken.has(acc)) return false;
      registered.set(acc, cb);
      return true;
    });
    const report = vi.fn<(s: VoiceShortcutStatus | undefined) => void>();
    const warn = vi.fn<(combo: string) => boolean>(() => true);
    const track = vi.fn();
    const log = vi.fn();
    const info = vi.fn();
    const s = new PushToTalkShortcut({
      register,
      unregister: (acc) => registered.delete(acc),
      anyFocused: () => focused,
      settings: () => settings,
      toggle,
      report,
      warn,
      track,
      log,
      info,
    });
    return {
      s,
      registered,
      taken,
      toggle,
      register,
      warn,
      track,
      log,
      info,
      report,
      state: () => report.mock.calls.at(-1)?.[0],
      focus: (f: boolean) => (focused = f),
      /** Focus comes back to oIDE and leaves again. */
      leaveAgain: () => {
        focused = true;
        s.update();
        focused = false;
        s.update();
      },
      set: (p: Partial<OrchestratorSettings>) => {
        settings = { ...settings, ...p };
        s.settingsChanged();
      },
    };
  }

  it('is registered only while no oIDE window has focus, and a press toggles', () => {
    const h = setup();
    h.s.update();
    expect(h.register).not.toHaveBeenCalled();
    h.focus(false);
    h.s.update();
    expect([...h.registered.keys()]).toEqual(['Control+Space']);
    h.registered.get('Control+Space')!();
    expect(h.toggle).toHaveBeenCalledTimes(1);
    h.focus(true);
    h.s.update();
    expect(h.registered.size).toBe(0);
  });

  it('is registered at the first look when oIDE starts without focus', () => {
    const h = setup({}, false);
    h.s.update();
    expect([...h.registered.keys()]).toEqual(['Control+Space']);
    expect(h.state()).toEqual({ combo: 'Ctrl+Space', state: 'working' });
  });

  it('follows the setting, and is off with the orchestrator off', () => {
    const h = setup({}, false);
    h.s.update();
    h.set({ pushToTalk: 'Mod+Shift+K' });
    expect([...h.registered.keys()]).toEqual(['CommandOrControl+Shift+K']);
    h.set({ enabled: false });
    expect(h.registered.size).toBe(0);
    expect(h.state()).toBeUndefined();
  });

  it('looks once more after a blur that still saw a focused window, and not after dispose', () => {
    vi.useFakeTimers();
    const h = setup();
    h.s.focusLeft();
    expect(h.registered.size).toBe(0);
    h.focus(false);
    vi.advanceTimersByTime(FOCUS_RECHECK_MS);
    expect(h.registered.size).toBe(1);
    h.s.focusLeft();
    h.s.dispose();
    vi.advanceTimersByTime(FOCUS_RECHECK_MS);
    h.s.update();
    expect(h.registered.size).toBe(0);
  });

  it('a shortcut another app holds is tried again each time focus leaves oIDE, and only then', () => {
    vi.useFakeTimers();
    const h = setup({}, false);
    h.taken.add('Control+Space');
    h.s.focusLeft();
    // The second look, an unrelated setting and time alone do not try it again.
    vi.advanceTimersByTime(FOCUS_RECHECK_MS);
    h.set({ wakeWord: true });
    vi.advanceTimersByTime(60 * 60_000);
    expect(h.register).toHaveBeenCalledTimes(1);
    h.leaveAgain();
    expect(h.register).toHaveBeenCalledTimes(2);
    expect(h.registered.size).toBe(0);
    h.taken.clear();
    h.leaveAgain();
    expect([...h.registered.keys()]).toEqual(['Control+Space']);
    h.registered.get('Control+Space')!();
    expect(h.toggle).toHaveBeenCalledTimes(1);
  });

  it('reports taken, then working, and keeps the last result while an oIDE window has focus', () => {
    const h = setup({}, false);
    h.taken.add('Control+Space');
    h.s.update();
    h.leaveAgain();
    h.focus(true);
    h.s.update();
    expect(h.report.mock.calls).toEqual([[{ combo: 'Ctrl+Space', state: 'taken' }]]);
    h.taken.clear();
    h.leaveAgain();
    h.focus(true);
    h.s.update();
    expect(h.registered.size).toBe(0);
    expect(h.report.mock.calls.slice(1)).toEqual([[{ combo: 'Ctrl+Space', state: 'working' }]]);
    // Telemetry: one per result that differs.
    expect(h.track.mock.calls).toEqual([['taken'], ['working']]);
  });

  it('reports a shortcut that cannot be a global one, without trying or warning', () => {
    const h = setup({ pushToTalk: 'F5' }, false);
    h.s.update();
    expect(h.state()).toEqual({ combo: 'F5', state: 'unusable' });
    expect(h.register).not.toHaveBeenCalled();
    expect(h.warn).not.toHaveBeenCalled();
    h.set({ pushToTalk: 'Ctrl+F5' });
    expect(h.state()).toEqual({ combo: 'Ctrl+F5', state: 'working' });
  });

  it('warns once per shortcut, again for another refused one, and later when no window could say it', () => {
    const h = setup({}, false);
    h.taken.add('Control+Space').add('Control+K');
    h.warn.mockReturnValueOnce(false);
    h.s.update();
    h.leaveAgain();
    h.leaveAgain();
    h.leaveAgain();
    // The first one reached no window.
    expect(h.warn.mock.calls).toEqual([['Ctrl+Space'], ['Ctrl+Space']]);
    h.set({ pushToTalk: 'Ctrl+K' });
    h.leaveAgain();
    expect(h.warn.mock.calls.slice(2)).toEqual([['Ctrl+K']]);
  });

  it('tests a saved shortcut at once while an oIDE window has focus, and releases it', () => {
    const h = setup();
    h.s.update();
    h.taken.add('Control+K');
    h.set({ pushToTalk: 'Ctrl+K' });
    expect(h.state()).toEqual({ combo: 'Ctrl+K', state: 'taken' });
    expect(h.warn.mock.calls).toEqual([['Ctrl+K']]);
    h.set({ pushToTalk: 'Ctrl+J' });
    expect(h.state()).toEqual({ combo: 'Ctrl+J', state: 'working' });
    expect(h.registered.size).toBe(0);
    // Any other setting: it has a result already.
    h.set({ wakeWord: true });
    expect(h.register).toHaveBeenCalledTimes(2);
  });

  it('logs a refusal once and the later success once', () => {
    const h = setup({}, false);
    h.taken.add('Control+Space');
    h.s.update();
    h.leaveAgain();
    h.leaveAgain();
    expect(h.log.mock.calls).toEqual([['push-to-talk shortcut is taken by another app', 'Control+Space']]);
    expect(h.info).not.toHaveBeenCalled();
    h.taken.clear();
    h.leaveAgain();
    h.leaveAgain();
    expect(h.log).toHaveBeenCalledTimes(1);
    expect(h.info.mock.calls).toEqual([['push-to-talk shortcut works again from other apps', 'Control+Space']]);
  });
});
