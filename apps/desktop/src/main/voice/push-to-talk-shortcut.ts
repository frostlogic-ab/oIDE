import type { OrchestratorSettings, VoiceShortcutState, VoiceShortcutStatus } from '@oide/protocol';

/**
 * Push-to-talk from anywhere on the computer (ADR 0060, wiki voice-in.md). Inside an oIDE window the renderer sees
 * the key go down and up (held: record; tapped: toggle). A global shortcut gives no key-up, so while no oIDE window
 * has focus main registers the shortcut with the operating system and each press is a tap (`voice.event { toggle }`
 * to the window used last). It is unregistered whenever an oIDE window has focus (a global shortcut would swallow
 * the key there, and the window's own hold would never see it) and whenever the orchestrator is off.
 *
 * Another app may hold the shortcut. Then it is tried again each time focus leaves oIDE (never on a timer), the person
 * is warned once per shortcut, and Settings › Orchestrator says so until it works (`report`).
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
  /** The result for the shortcut in settings changed; undefined: not tried yet, or the orchestrator is off. */
  report?(status: VoiceShortcutStatus | undefined): void;
  /** Tell the person, in one window, that another app holds the shortcut. False: no window to say it in. */
  warn?(combo: string): boolean;
  /** Telemetry: a result that differs from the last one, while the orchestrator is on. */
  track?(state: VoiceShortcutState): void;
  log?(message: string, detail?: unknown): void;
  info?(message: string, detail?: unknown): void;
}

/** After a blur, look once more this much later: the first look can still see a focused window. */
export const FOCUS_RECHECK_MS = 300;

export class PushToTalkShortcut {
  private registered: string | undefined;
  /** Refused since focus last left oIDE: not tried again before it leaves again. */
  private refused: string | undefined;
  /** The refusal that was logged, until a shortcut works. */
  private loggedRefusal: string | undefined;
  /** Shortcuts the person was warned about. */
  private readonly warned = new Set<string>();
  /** The last result, kept while an oIDE window has focus (the shortcut is unregistered then on purpose). */
  private status: VoiceShortcutStatus | undefined;
  private tracked: string | undefined;
  private recheck: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly d: PushToTalkShortcutDeps) {}

  /** Register or unregister for the current focus and settings (at start, and on window focus). */
  update(): void {
    this.look(false);
  }

  /** A window lost focus: look now, and once more shortly after. */
  focusLeft(): void {
    if (this.disposed) return;
    this.update();
    clearTimeout(this.recheck);
    this.recheck = setTimeout(() => this.update(), FOCUS_RECHECK_MS);
  }

  /** Settings changed: a shortcut with no result yet is tested at once, also while an oIDE window has focus. */
  settingsChanged(): void {
    this.look(true);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.recheck);
    this.clear();
  }

  private look(test: boolean): void {
    if (this.disposed) return;
    const { enabled, pushToTalk: combo } = this.d.settings();
    const focused = this.d.anyFocused();
    const accelerator = toAccelerator(combo);
    const want = enabled && !focused ? accelerator : undefined;
    if (want !== this.registered) this.clear();
    if (focused || !enabled) this.refused = undefined;

    if (!accelerator) this.result(combo, 'unusable', enabled);
    else if (!enabled) this.setStatus(undefined);
    else if (want) {
      if (want === this.registered) this.result(combo, 'working', enabled);
      else if (want !== this.refused) this.attempt(combo, want, true);
      else this.result(combo, 'taken', enabled);
    } else if (test && this.status?.combo !== combo) this.attempt(combo, accelerator, false);
  }

  /** Ask the system for the shortcut; `keep` false only finds out whether it would work, and releases it at once. */
  private attempt(combo: string, accelerator: string, keep: boolean): void {
    if (this.d.register(accelerator, () => this.d.toggle())) {
      if (keep) this.registered = accelerator;
      else this.d.unregister(accelerator);
      if (this.loggedRefusal === accelerator) this.d.info?.('push-to-talk shortcut works again from other apps', accelerator);
      this.refused = this.loggedRefusal = undefined;
      this.result(combo, 'working', true);
      return;
    }
    if (keep) this.refused = accelerator;
    if (this.loggedRefusal !== accelerator) this.d.log?.('push-to-talk shortcut is taken by another app', accelerator);
    this.loggedRefusal = accelerator;
    this.result(combo, 'taken', true);
    if (!this.warned.has(accelerator) && this.d.warn?.(combo)) this.warned.add(accelerator);
  }

  private result(combo: string, state: VoiceShortcutState, enabled: boolean): void {
    this.setStatus({ combo, state });
    const key = `${combo} ${state}`;
    if (!enabled || key === this.tracked) return;
    this.tracked = key;
    this.d.track?.(state);
  }

  private setStatus(status: VoiceShortcutStatus | undefined): void {
    if (status?.combo === this.status?.combo && status?.state === this.status?.state) return;
    this.status = status;
    this.d.report?.(status);
  }

  private clear(): void {
    if (this.registered) this.d.unregister(this.registered);
    this.registered = undefined;
  }
}
