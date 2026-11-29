import { describe, expect, it, vi } from 'vitest';
import { comboFromEvent, comboLabel, isEditableTarget, Keymap, normalizeCombo, portableCombo, type KeyEventLike } from './keymap';

function key(k: string, mods: Partial<Pick<KeyEventLike, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>> = {}, target: unknown = null): KeyEventLike & { prevented: boolean } {
  const e = {
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
    target: target as EventTarget | null,
    prevented: false,
    defaultPrevented: false,
    preventDefault() {
      this.prevented = true;
      this.defaultPrevented = true;
    },
  };
  return e;
}

const input = { tagName: 'INPUT', type: 'text', isContentEditable: false, getAttribute: () => null };
const checkbox = { tagName: 'INPUT', type: 'checkbox', isContentEditable: false, getAttribute: () => null };

describe('combo normalization', () => {
  it('normalizes bindings and events to the same string', () => {
    expect(normalizeCombo('Mod+K', false)).toBe('Ctrl+k');
    expect(normalizeCombo('Mod+K', true)).toBe('Meta+k');
    expect(normalizeCombo('shift+tab', false)).toBe('Shift+Tab');
    expect(normalizeCombo('Esc', false)).toBe('Escape');
    expect(comboFromEvent(key('K', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+k');
    expect(comboFromEvent(key('Tab', { shiftKey: true }))).toBe('Shift+Tab');
  });

  it('formats labels per platform', () => {
    expect(comboLabel('Mod+K', false)).toBe('Ctrl K');
    expect(comboLabel('Mod+K', true)).toBe('⌘ K');
    expect(comboLabel('Escape', false)).toBe('Esc');
  });

  it('detects editable targets', () => {
    expect(isEditableTarget(input as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(checkbox as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true, getAttribute: () => null } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe('Keymap', () => {
  it('dispatches default bindings to the active scope', () => {
    const km = new Keymap();
    const next = vi.fn();
    km.pushScope('focus', { 'agent.next': next });
    const e = key('j');
    expect(km.handleKeyDown(e)).toBe(true);
    expect(next).toHaveBeenCalledTimes(1);
    expect(e.prevented).toBe(true);
    expect(km.handleKeyDown(key('x'))).toBe(false);
  });

  it('the most recent scope wins; returning false falls through', () => {
    const km = new Keymap();
    const app = vi.fn();
    const screen = vi.fn(() => false as const);
    km.pushScope('app', { 'view.back': app });
    const pop = km.pushScope('screen', { 'view.back': screen });
    km.handleKeyDown(key('Escape'));
    expect(screen).toHaveBeenCalled();
    expect(app).toHaveBeenCalledTimes(1);
    pop();
    expect(km.activeScopes()).toEqual(['app']);
  });

  it('modal scopes block lower scopes', () => {
    const km = new Keymap();
    const lower = vi.fn();
    km.pushScope('wall', { 'agent.nextNeedsYou': lower });
    km.pushScope('dialog', {}, { modal: true });
    expect(km.handleKeyDown(key('n'))).toBe(false);
    expect(lower).not.toHaveBeenCalled();
  });

  it('keeps single keys typed inside a modal dialog from reaching the screen behind it', () => {
    const km = new Keymap();
    const lower = vi.fn();
    const open = vi.fn();
    km.pushScope('wall', { 'agent.next': lower, 'commandBar.open': open });
    const inDialog = { tagName: 'BUTTON', isContentEditable: false, getAttribute: () => null, closest: (sel: string) => (sel === '[aria-modal="true"]' ? {} : null) };
    expect(km.handleKeyDown(key('j', {}, inDialog))).toBe(false);
    expect(lower).not.toHaveBeenCalled();
    // Chorded shortcuts still work, and a dialog with its own modal scope still gets its keys.
    expect(km.handleKeyDown(key('k', { ctrlKey: true }, inDialog))).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    const own = vi.fn();
    km.pushScope('dialog', { 'agent.next': own }, { modal: true });
    expect(km.handleKeyDown(key('j', {}, inDialog))).toBe(true);
    expect(own).toHaveBeenCalledTimes(1);
  });

  it('ignores unchorded keys inside inputs but not chorded ones', () => {
    const km = new Keymap();
    const next = vi.fn();
    const open = vi.fn();
    const back = vi.fn();
    km.pushScope('app', { 'agent.next': next, 'commandBar.open': open, 'view.back': back });
    expect(km.handleKeyDown(key('j', {}, input))).toBe(false);
    expect(km.handleKeyDown(key('Escape', {}, input))).toBe(false);
    expect(km.handleKeyDown(key('k', { ctrlKey: true }, input))).toBe(true);
    expect(next).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
    // Checkboxes are not text inputs.
    expect(km.handleKeyDown(key('j', {}, checkbox))).toBe(true);
  });

  it('Mod follows the platform', () => {
    const mac = new Keymap({ isMac: true });
    const open = vi.fn();
    mac.pushScope('app', { 'commandBar.open': open });
    expect(mac.handleKeyDown(key('k', { ctrlKey: true }))).toBe(false);
    expect(mac.handleKeyDown(key('k', { metaKey: true }))).toBe(true);
    expect(mac.label('commandBar.open')).toBe('⌘ K');
  });

  it('covers every brief shortcut by default', () => {
    const km = new Keymap();
    const b = km.getBindings();
    for (const action of ['agent.next', 'agent.prev', 'agent.nextNeedsYou', 'permission.allow', 'permission.deny', 'view.back', 'commandBar.open', 'composer.send', 'agent.cycleMode']) {
      expect(b[action]?.length, action).toBeGreaterThan(0);
    }
    const send = vi.fn();
    const mode = vi.fn();
    km.pushScope('focus', { 'composer.send': send, 'agent.cycleMode': mode });
    km.handleKeyDown(key('Enter', { ctrlKey: true }, input));
    km.handleKeyDown(key('Tab', { shiftKey: true }));
    expect(send).toHaveBeenCalled();
    expect(mode).toHaveBeenCalled();
  });

  it('matches "/" and "?" by the typed character on any layout (Shift is not part of a symbol key)', () => {
    const km = new Keymap();
    const search = vi.fn();
    const help = vi.fn();
    km.pushScope('wall', { 'wall.search': search, 'shortcuts.show': help });
    // QWERTZ: "/" is Shift+7; e.key is already "/".
    expect(km.handleKeyDown(key('/', { shiftKey: true }))).toBe(true);
    expect(search).toHaveBeenCalledTimes(1);
    // US: "/" is plain, "?" is Shift+/.
    expect(km.handleKeyDown(key('/'))).toBe(true);
    expect(search).toHaveBeenCalledTimes(2);
    expect(km.handleKeyDown(key('?', { shiftKey: true }))).toBe(true);
    // QWERTZ "?" is Shift+ß and arrives as "?" with Shift, AZERTY "?" as "?" too.
    expect(km.handleKeyDown(key('?'))).toBe(true);
    expect(help).toHaveBeenCalledTimes(2);
  });

  it('still tells Shift apart for letters, digits and named keys', () => {
    expect(comboFromEvent(key('/', { shiftKey: true }))).toBe('/');
    expect(comboFromEvent(key('?', { shiftKey: true }))).toBe('?');
    expect(comboFromEvent(key('N', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+n');
    expect(comboFromEvent(key('1', { shiftKey: true }))).toBe('Shift+1');
    expect(comboFromEvent(key(' ', { shiftKey: true }))).toBe('Shift+Space');
    expect(normalizeCombo('Shift+?', false)).toBe('?');
    expect(normalizeCombo('Mod+Shift+/', false)).toBe('Ctrl+/');
    expect(normalizeCombo('Mod+Shift+N', false)).toBe('Ctrl+Shift+n');
  });

  it('keeps a saved Shift+? rebind working and labels it as the character', () => {
    const km = new Keymap();
    km.setOverrides({ 'shortcuts.show': ['Shift+?'] });
    const help = vi.fn();
    km.pushScope('app', { 'shortcuts.show': help });
    expect(km.handleKeyDown(key('?', { shiftKey: true }))).toBe(true);
    expect(comboLabel('Shift+?', false)).toBe('?');
    expect(comboLabel('?', false)).toBe('?');
    expect(km.conflicts('Shift+?')).toEqual(['shortcuts.show']);
  });

  it('rebinds, persists patches and resets', () => {
    const patches: unknown[] = [];
    const km = new Keymap({ persist: (p) => void patches.push(p) });
    const next = vi.fn();
    km.pushScope('focus', { 'agent.next': next });
    km.rebind('agent.next', ['ArrowDown']);
    expect(km.handleKeyDown(key('j'))).toBe(false);
    expect(km.handleKeyDown(key('ArrowDown'))).toBe(true);
    expect(km.isCustom('agent.next')).toBe(true);
    expect(patches).toEqual([{ 'agent.next': ['ArrowDown'] }]);

    // Saved rebinds come back from Settings without being saved again.
    const restored = new Keymap({ persist: (p) => void patches.push(p) });
    restored.setOverrides({ 'agent.next': ['ArrowDown'] });
    expect(restored.getBindings()['agent.next']).toEqual(['ArrowDown']);
    expect(patches).toHaveLength(1);
    restored.resetBinding('agent.next');
    expect(restored.getBindings()['agent.next']).toEqual(['J']);
    expect(patches.at(-1)).toEqual({ 'agent.next': null });
    restored.resetBinding();
    expect(patches.at(-1)).toBeNull();
  });

  it('finds conflicts and assign() moves a combo from the action that had it', () => {
    const patches: unknown[] = [];
    const km = new Keymap({ persist: (p) => void patches.push(p) });
    expect(km.conflicts('Ctrl+K')).toEqual(['commandBar.open']);
    expect(km.conflicts('Mod+K', 'commandBar.open')).toEqual([]);
    expect(km.conflicts('Shift+J')).toEqual([]);
    km.assign('agent.next', 'Mod+K');
    expect(km.getBindings()['agent.next']).toEqual(['Mod+K']);
    expect(km.getBindings()['commandBar.open']).toEqual([]);
    expect(patches).toEqual([{ 'commandBar.open': [], 'agent.next': ['Mod+K'] }]);
  });

  it('portableCombo stores the platform modifier as Mod', () => {
    expect(portableCombo('Ctrl+k', false)).toBe('Mod+K');
    expect(portableCombo('Meta+Shift+p', true)).toBe('Mod+Shift+P');
    expect(portableCombo('Ctrl+k', true)).toBe('Ctrl+K');
    expect(portableCombo('ArrowDown', false)).toBe('ArrowDown');
  });

  it('skips events already handled or composing', () => {
    const km = new Keymap();
    const next = vi.fn();
    km.pushScope('focus', { 'agent.next': next });
    const e = key('j');
    e.defaultPrevented = true;
    expect(km.handleKeyDown(e)).toBe(false);
    expect(km.handleKeyDown({ ...key('j'), isComposing: true })).toBe(false);
    expect(next).not.toHaveBeenCalled();
  });
});

function mouse(button: number, target: unknown = null) {
  const e = new Event('mouseup', { cancelable: true }) as Event & { button: number } & Pick<KeyEventLike, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;
  Object.assign(e, { button, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false });
  if (target) Object.defineProperty(e, 'target', { value: target });
  return e;
}

describe('mouse back / forward buttons', () => {
  it('run nav.back (button 3) and nav.forward (button 4) and prevent the default', () => {
    const km = new Keymap();
    const back = vi.fn();
    const forward = vi.fn();
    km.pushScope('app', { 'nav.back': back, 'nav.forward': forward });
    const e = mouse(3);
    expect(km.handleMouseButton(e)).toBe(true);
    expect(back).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
    expect(km.handleMouseButton(mouse(4))).toBe(true);
    expect(forward).toHaveBeenCalledTimes(1);
  });

  it('ignore the primary, middle and secondary buttons', () => {
    const km = new Keymap();
    const back = vi.fn();
    km.pushScope('app', { 'nav.back': back, 'nav.forward': back });
    for (const b of [0, 1, 2]) expect(km.handleMouseButton(mouse(b))).toBe(false);
    expect(back).not.toHaveBeenCalled();
  });

  it('work inside inputs and editors, unlike unchorded keys', () => {
    const km = new Keymap();
    const back = vi.fn();
    km.pushScope('app', { 'nav.back': back });
    expect(km.handleMouseButton(mouse(3, input))).toBe(true);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('are blocked by a modal scope, like the keyboard shortcut', () => {
    const km = new Keymap();
    const back = vi.fn();
    km.pushScope('app', { 'nav.back': back });
    km.pushScope('dialog', {}, { modal: true });
    expect(km.handleMouseButton(mouse(3))).toBe(false);
    expect(back).not.toHaveBeenCalled();
  });

  it('attach listens for mouseup and swallows the side-button mousedown; detach stops it', () => {
    const km = new Keymap();
    const back = vi.fn();
    km.pushScope('app', { 'nav.back': back });
    const target = new EventTarget() as unknown as Window;
    const detach = km.attach(target);
    const down = Object.assign(new Event('mousedown', { cancelable: true }), { button: 3 });
    target.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    const left = Object.assign(new Event('mousedown', { cancelable: true }), { button: 0 });
    target.dispatchEvent(left);
    expect(left.defaultPrevented).toBe(false);
    target.dispatchEvent(mouse(3));
    expect(back).toHaveBeenCalledTimes(1);
    detach();
    target.dispatchEvent(mouse(3));
    expect(back).toHaveBeenCalledTimes(1);
  });
});

describe('trigger (the macOS menu bar)', () => {
  it('runs an action through the active scopes, top first', () => {
    const km = new Keymap();
    const low = vi.fn();
    const high = vi.fn(() => false as const);
    km.pushScope('app', { 'nav.back': low });
    km.pushScope('focus', { 'nav.back': high });
    expect(km.trigger('nav.back')).toBe(true);
    expect(high).toHaveBeenCalledOnce();
    expect(low).toHaveBeenCalledOnce();
  });

  it('returns false when no scope handles the action, and stops at a modal scope', () => {
    const km = new Keymap();
    const app = vi.fn();
    expect(km.trigger('files.terminal')).toBe(false);
    km.pushScope('app', { 'agent.next': app });
    km.pushScope('dialog', {}, { modal: true });
    expect(km.trigger('agent.next')).toBe(false);
    expect(app).not.toHaveBeenCalled();
  });
});
