import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, type OrchestratorSettings } from '@oide/protocol';
import { PushToTalkShortcut, toAccelerator } from './push-to-talk-shortcut.js';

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
  function setup(o: Partial<OrchestratorSettings> = {}, registerOk = true) {
    let focused = true;
    let settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, ...o };
    const registered = new Map<string, () => void>();
    const toggle = vi.fn();
    const register = vi.fn((acc: string, cb: () => void) => {
      if (!registerOk) return false;
      registered.set(acc, cb);
      return true;
    });
    const s = new PushToTalkShortcut({
      register,
      unregister: (acc) => registered.delete(acc),
      anyFocused: () => focused,
      settings: () => settings,
      toggle,
    });
    return { s, registered, toggle, register, focus: (f: boolean) => (focused = f), set: (p: Partial<OrchestratorSettings>) => (settings = { ...settings, ...p }) };
  }

  it('is registered only while no oIDE window has focus, and a press toggles', () => {
    const h = setup();
    h.s.update();
    expect(h.registered.size).toBe(0);
    h.focus(false);
    h.s.update();
    expect([...h.registered.keys()]).toEqual(['Control+Space']);
    h.registered.get('Control+Space')!();
    expect(h.toggle).toHaveBeenCalledTimes(1);
    h.focus(true);
    h.s.update();
    expect(h.registered.size).toBe(0);
  });

  it('follows the setting, and is off with the orchestrator off', () => {
    const h = setup();
    h.focus(false);
    h.s.update();
    h.set({ pushToTalk: 'Mod+Shift+K' });
    h.s.update();
    expect([...h.registered.keys()]).toEqual(['CommandOrControl+Shift+K']);
    h.set({ enabled: false });
    h.s.update();
    expect(h.registered.size).toBe(0);
  });

  it('a shortcut another app holds is tried once, not on every focus change', () => {
    const h = setup({}, false);
    h.focus(false);
    h.s.update();
    h.focus(true);
    h.s.update();
    h.focus(false);
    h.s.update();
    expect(h.register).toHaveBeenCalledTimes(1);
  });
});
