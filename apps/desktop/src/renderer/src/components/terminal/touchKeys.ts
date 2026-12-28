/**
 * What the key bar (KeyBar.tsx) sends for the keys a phone's keyboard does not have: the bytes xterm sends for the same
 * key of a real keyboard.
 */
export type BarKey = 'esc' | 'tab' | 'up' | 'down' | 'left' | 'right' | 'enter' | 'interrupt';

const ARROWS: Partial<Record<BarKey, string>> = { up: 'A', down: 'B', right: 'C', left: 'D' };

/** `appCursor`: the program asked for application cursor keys (DECCKM). With Ctrl an arrow is the same in both modes. */
export function barKeyBytes(key: BarKey, { ctrl, appCursor }: { ctrl: boolean; appCursor: boolean }): string {
  const arrow = ARROWS[key];
  if (arrow) return ctrl ? `\x1b[1;5${arrow}` : `\x1b${appCursor ? 'O' : '['}${arrow}`;
  return key === 'esc' ? '\x1b' : key === 'tab' ? '\t' : key === 'enter' ? '\r' : '\x03';
}

/** Ctrl with a digit, or with a character that has no control code of its own. */
const CTRL_OTHER: Record<string, string> = {
  ' ': '\0', '2': '\0', '3': '\x1b', '4': '\x1c', '5': '\x1d', '6': '\x1e', '7': '\x1f', '8': '\x7f', '/': '\x1f', '-': '\x1f', '?': '\x7f', '\x7f': '\b',
};

/** The control character of Ctrl with `char` (`c` → ^C); a character that has none stays itself. */
export function controlChar(char: string): string {
  if (/^[a-z@[\\\]^_]$/i.test(char)) return String.fromCharCode(char.charCodeAt(0) & 0x1f);
  return CTRL_OTHER[char] ?? char;
}
