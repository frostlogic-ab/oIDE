import type { OrchestratorSettings } from '@oide/protocol';

/**
 * Push-to-talk from anywhere on the computer (ADR 0060, wiki voice-in.md). Inside an oIDE window the renderer sees
 * the key go down and up (held: record; tapped: toggle). A global shortcut gives no key-up, so while no oIDE window
 * has focus main registers the shortcut with the operating system and each press is a tap (`voice.event { toggle }`
 * to the window used last). It is unregistered whenever an oIDE window has focus (a global shortcut would swallow
 * the key there, and the window's own hold would never see it) and whenever the orchestrator is off.
 */

/** "Ctrl+Space" / "Mod+Shift+K" (the keymap's format) as an Electron accelerator; undefined when it is not one. */
export function toAccelerator(combo: string): string | undefined {
  const parts = combo.split('+').map((p) => p.trim());
  if (parts.length === 0 || parts.some((p) => !p)) return undefined;
  const key = parts.pop()!;
  const mods: string[] = [];
  for (const p of parts) {
    const m = MODIFIERS[p.toLowerCase()];
    if (!m || mods.includes(m)) return undefined;
    mods.push(m);
  }
  const k = KEYS[key.toLowerCase()] ?? (/^[a-z0-9]$/i.test(key) ? key.toUpperCase() : /^f([1-9]|1[0-9]|2[0-4])$/i.test(key) ? key.toUpperCase() : undefined);
  if (!k) return undefined;
  // A bare key (no modifier) would take that key away from every other app.
  if (mods.length === 0) return undefined;
  return [...mods, k].join('+');
}

const MODIFIERS: Record<string, string> = {
  mod: 'CommandOrControl',
  ctrl: 'Control',
  control: 'Control',
  cmd: 'Command',
  meta: 'Super',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
};

const KEYS: Record<string, string> = {
  space: 'Space',
  ' ': 'Space',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  escape: 'Escape',
  esc: 'Escape',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  '`': '`',
  '.': '.',
  ',': ',',
  '/': '/',
  ';': ';',
  "'": "'",
  '[': '[',
  ']': ']',
  '-': '-',
  '=': '=',
};

export interface PushToTalkShortcutDeps {
  register(accelerator: string, cb: () => void): boolean;
  unregister(accelerator: string): void;
  /** An oIDE window has focus. */
  anyFocused(): boolean;
  settings(): OrchestratorSettings;
  /** A press while no oIDE window has focus: toggle listening. */
  toggle(): void;
  log?(message: string, detail?: unknown): void;
}

export class PushToTalkShortcut {
  private registered: string | undefined;
  private failed: string | undefined;

  constructor(private readonly d: PushToTalkShortcutDeps) {}

  /** Register or unregister for the current focus and settings (window focus, blur, settings change). */
  update(): void {
    const o = this.d.settings();
    const want = o.enabled && !this.d.anyFocused() ? toAccelerator(o.pushToTalk) : undefined;
    if (want === this.registered) return;
    this.clear();
    if (!want || want === this.failed) return;
    if (this.d.register(want, () => this.d.toggle())) {
      this.registered = want;
      this.failed = undefined;
    } else {
      // Another app holds it: say so once, try again only after the shortcut changes.
      this.failed = want;
      this.d.log?.('push-to-talk shortcut is taken by another app', want);
    }
  }

  dispose(): void {
    this.clear();
  }

  private clear(): void {
    if (this.registered) this.d.unregister(this.registered);
    this.registered = undefined;
  }
}
