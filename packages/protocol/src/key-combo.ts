/**
 * Key combos ("Ctrl+Space", "Mod+Shift+K"): the one implementation of their canonical form, for the window's keymap
 * (renderer `lib/keymap.ts`) and for main, which matches push-to-talk while an iframe has the focus.
 */

/** What a combo is read from: a DOM `KeyboardEvent` has these fields. */
export interface KeyComboEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const MODS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
const KEY_ALIASES: Record<string, string> = {
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  space: 'Space',
  ' ': 'Space',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  up: 'ArrowUp',
  down: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  backspace: 'Backspace',
  delete: 'Delete',
};

function normKey(key: string): string {
  if (key.length === 1) return key === ' ' ? 'Space' : key.toLowerCase();
  return KEY_ALIASES[key.toLowerCase()] ?? key;
}

/**
 * A punctuation or symbol character ("/", "?", "[", "`"). Whether Shift is needed to type one
 * depends on the keyboard layout ("?" is Shift+/ on a US keyboard, "/" is Shift+7 on a German one),
 * and `KeyboardEvent.key` already holds the character that was typed, so for these the Shift
 * modifier carries no information and is left out of a combo. Letters, digits, Space and named keys
 * (Tab, Enter, arrows) keep it: Shift+Tab and Ctrl+Shift+N are different shortcuts.
 */
function isSymbolKey(key: string): boolean {
  return key.length === 1 && !/[\p{L}\p{N}\s]/u.test(key);
}

/** Canonical combo string, e.g. "Ctrl+Shift+k". `Mod` resolves per platform. */
export function normalizeCombo(combo: string, isMac: boolean): string {
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  // "Ctrl++" style: a trailing empty part means the key is "+"
  if (combo.endsWith('++')) parts.push('+');
  const mods = new Set<string>();
  let key = '';
  for (const p of parts) {
    const l = p.toLowerCase();
    if (l === 'mod') mods.add(isMac ? 'Meta' : 'Ctrl');
    else if (l === 'ctrl' || l === 'control') mods.add('Ctrl');
    else if (l === 'alt' || l === 'option' || l === 'opt') mods.add('Alt');
    else if (l === 'shift') mods.add('Shift');
    else if (l === 'meta' || l === 'cmd' || l === 'command' || l === 'super') mods.add('Meta');
    else key = normKey(p);
  }
  if (isSymbolKey(key)) mods.delete('Shift');
  return [...MODS.filter((m) => mods.has(m)), key].join('+');
}

/** The canonical combo of a key press, to compare with `normalizeCombo`. */
export function comboFromEvent(e: KeyComboEvent): string {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey && !isSymbolKey(e.key)) mods.push('Shift');
  if (e.metaKey) mods.push('Meta');
  return [...mods, normKey(e.key)].join('+');
}
