/**
 * Keymap service. One place for every shortcut so users and extensions can rebind them.
 *
 * - Scoped to the focused view: screens push a scope (`wall`, `focus`, `dialog`, …) with handlers
 *   for the actions they support; the most recently pushed scope wins, and a `modal` scope stops
 *   lower scopes from seeing keys. Listens on the renderer window only; never registers OS-global
 *   shortcuts.
 * - Keystrokes inside inputs, textareas, selects and contenteditable are ignored unless chorded
 *   (Ctrl, Cmd/Meta or Alt held), so typing "j" in the composer never jumps agents. The same goes
 *   for anything inside a Monaco editor (its EditContext input is a plain div), a contenteditable
 *   ancestor, or the Excalidraw whiteboard (its text editor and its own single-key tool shortcuts).
 * - `Mod` means Cmd on macOS and Ctrl elsewhere.
 * - The mouse's back and forward buttons (buttons 3 and 4) run `nav.back` / `nav.forward` through
 *   the same scopes, so they go to the previous screen like Alt+Left / Alt+Right.
 */

import { DEFAULT_KEYBINDINGS } from '@oide/protocol';

export type ActionId =
  | 'agent.next'
  | 'agent.prev'
  | 'agent.nextNeedsYou'
  | 'permission.allow'
  | 'permission.deny'
  | 'view.back'
  | 'commandBar.open'
  | 'composer.send'
  | 'agent.cycleMode'
  | 'nav.back'
  | 'nav.forward'
  | (string & {});

/** Built-in shortcuts; shared with main so the macOS menu bar shows the same keys. */
export const DEFAULT_BINDINGS: Readonly<Record<string, readonly string[]>> = DEFAULT_KEYBINDINGS;

export const ACTION_LABELS: Readonly<Record<string, string>> = {
  'agent.next': 'Next agent',
  'agent.prev': 'Previous agent',
  'agent.nextNeedsYou': 'Next that needs you',
  'permission.allow': 'Allow once',
  'permission.deny': 'Deny',
  'view.back': 'Back / close',
  'commandBar.open': 'Open the command bar',
  'composer.send': 'Send message',
  'agent.cycleMode': 'Switch permission mode',
  'nav.back': 'Go back',
  'nav.forward': 'Go forward',
  'app.newWindow': 'Open a new window',
  'wall.search': 'Wall: search agents',
  'board.search': 'Board: search cards',
  'shortcuts.show': 'Show keyboard shortcuts',
  'files.search': 'Files: search in files',
  'files.terminal': 'Files: show or hide the terminal panel',
  'files.togglePreview': 'Files: switch a Markdown file between preview and edit',
  'focus.find': 'Focus: find in transcript',
  'artifacts.agentHistory': "Artifacts: the Agent panel's conversation history",
  'artifacts.agentPrevConversation': 'Artifacts: previous conversation',
  'artifacts.agentNextConversation': 'Artifacts: next conversation',
  'artifacts.selectTool': 'Artifacts: Select tool on the preview (inspect an element)',
  'artifacts.commentTool': 'Artifacts: Comment tool on the preview',
  'artifacts.layers': "Artifacts: show or hide a design's Layers panel",
  'artifacts.insertFrame': 'Artifacts: insert a frame into a design',
  'artifacts.insertText': 'Artifacts: insert a text into a design',
  'artifacts.sizeFit': "Artifacts: a design's Preview at Fit",
  'artifacts.sizeDesktop': "Artifacts: a design's Preview at Desktop (1440)",
  'artifacts.sizeTablet': "Artifacts: a design's Preview at Tablet (768)",
  'artifacts.sizeMobile': "Artifacts: a design's Preview at Mobile (390)",
  'artifacts.sizeCustom': "Artifacts: a design's Preview at its Custom width",
  'artifacts.sizeLandscape': "Artifacts: turn a design's Preview size to landscape and back",
  'artifacts.olderVersion': 'Artifacts: older version (History; Compare moves both sides)',
  'artifacts.newerVersion': 'Artifacts: newer version (History; Compare moves both sides)',
  'artifacts.compareSwap': "Artifacts: swap Compare's From and To",
  'artifacts.compareFlip': 'Artifacts: hold to show only the From version (Compare › Visual, stacked)',
  'review.nextFile': 'Review: next file',
  'review.prevFile': 'Review: previous file',
  'review.nextHunk': 'Review: next change',
  'review.prevHunk': 'Review: previous change',
};

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  preventDefault(): void;
}

export interface MouseEventLike {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
  defaultPrevented?: boolean;
  preventDefault(): void;
}

/** Mouse side buttons (MouseEvent.button) and the action each one runs. */
export const MOUSE_NAV_ACTIONS: Readonly<Record<number, ActionId>> = { 3: 'nav.back', 4: 'nav.forward' };

/** Return `false` to let the key fall through to lower scopes. */
export type ActionHandler = (e: KeyEventLike) => void | boolean;
export type ScopeHandlers = Partial<Record<ActionId, ActionHandler>>;

interface Scope {
  id: string;
  handlers: ScopeHandlers;
  modal: boolean;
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

export function comboFromEvent(e: KeyEventLike): string {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey && !isSymbolKey(e.key)) mods.push('Shift');
  if (e.metaKey) mods.push('Meta');
  return [...mods, normKey(e.key)].join('+');
}

/** Human label for a combo: "Ctrl K", "⌘ K", "Shift Tab", "Esc". */
export function comboLabel(combo: string, isMac: boolean): string {
  const norm = normalizeCombo(combo, isMac);
  return norm
    .split('+')
    .map((p) => {
      if (p === 'Meta') return isMac ? '⌘' : 'Meta';
      if (p === 'Alt') return isMac ? '⌥' : 'Alt';
      if (p === 'Escape') return 'Esc';
      if (p === 'ArrowLeft') return '←';
      if (p === 'ArrowRight') return '→';
      if (p === 'ArrowUp') return '↑';
      if (p === 'ArrowDown') return '↓';
      return p.length === 1 ? p.toUpperCase() : p;
    })
    .join(' ');
}

/**
 * Containers whose keys belong to an embedded editor: Monaco (Files, artifact editors), any
 * contenteditable region, and Excalidraw (`.excalidraw`, with its `.excalidraw-wysiwyg` text editor).
 */
export const EDITOR_CONTAINER_SELECTOR =
  '.monaco-editor, [contenteditable]:not([contenteditable="false"]), .excalidraw, .excalidraw-wysiwyg';

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as { tagName?: unknown }).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  if (el.isContentEditable === true || el.getAttribute?.('contenteditable') === 'true') return true;
  return typeof el.closest === 'function' && el.closest(EDITOR_CONTAINER_SELECTOR) !== null;
}

function isInsideModalDialog(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return typeof el?.closest === 'function' && el.closest('[aria-modal="true"]') !== null;
}

function isChorded(e: KeyEventLike): boolean {
  return e.ctrlKey || e.metaKey || e.altKey;
}

/** A change to the user's rebinds: action → combos, `null` = back to the default; `null` overall = reset all. */
export type KeybindingPatch = Record<string, string[] | null> | null;

export interface KeymapOptions {
  isMac?: boolean;
  /** Persist user rebinds. The app sends them to Settings (`keybindings`); see lib/keybindings.ts. */
  persist?: ((patch: KeybindingPatch) => void) | null;
}

/** "Ctrl+K" on Windows and Linux, "Meta+K" on macOS → "Mod+K", so a rebind travels between machines. */
export function portableCombo(combo: string, isMac: boolean): string {
  const parts = normalizeCombo(combo, isMac).split('+');
  const mod = isMac ? 'Meta' : 'Ctrl';
  const out = parts.map((p) => (p === mod ? 'Mod' : p.length === 1 ? p.toUpperCase() : p));
  return [...out.filter((p) => p === 'Mod'), ...out.filter((p) => p !== 'Mod')].join('+');
}

export class Keymap {
  private scopes: Scope[] = [];
  private bindings = new Map<string, string[]>();
  private overrides: Record<string, string[]> = {};
  private defaults: Record<string, readonly string[]> = { ...DEFAULT_BINDINGS };
  private listeners = new Set<() => void>();
  private isMac: boolean;
  private persistFn: KeymapOptions['persist'];

  constructor(opts: KeymapOptions = {}) {
    this.isMac = opts.isMac ?? false;
    this.persistFn = opts.persist ?? null;
    this.rebuild();
  }

  get mac(): boolean {
    return this.isMac;
  }

  /** Where rebinds are saved (the app wires Settings in after boot). */
  setPersist(fn: KeymapOptions['persist']): void {
    this.persistFn = fn ?? null;
  }

  /** Replace the user's rebinds with the saved ones (from Settings). Does not persist. */
  setOverrides(overrides: Readonly<Record<string, readonly string[]>>): void {
    const next = Object.fromEntries(Object.entries(overrides).map(([a, c]) => [a, [...c]]));
    if (JSON.stringify(next) === JSON.stringify(this.overrides)) return;
    this.overrides = next;
    this.rebuild();
  }

  setPlatform(isMac: boolean): void {
    this.isMac = isMac;
    this.emit();
  }

  /** Register default bindings for an action (extensions contributing keybindings use this). */
  define(action: ActionId, combos: string[]): void {
    this.defaults[action] ??= combos;
    this.rebuild();
  }

  rebind(action: ActionId, combos: string[]): void {
    this.overrides[action] = [...combos];
    this.persist({ [action]: [...combos] });
    this.rebuild();
  }

  /**
   * Bind `combo` to `action` as its only key, taking it away from every other action that had it
   * (the "Saving removes it there" choice in Settings). One persisted patch.
   */
  assign(action: ActionId, combo: string): void {
    const patch: Record<string, string[]> = {};
    for (const other of this.conflicts(combo, action)) {
      const left = (this.bindings.get(other) ?? []).filter((c) => normalizeCombo(c, this.isMac) !== normalizeCombo(combo, this.isMac));
      this.overrides[other] = left;
      patch[other] = left;
    }
    this.overrides[action] = [combo];
    patch[action] = [combo];
    this.persist(patch);
    this.rebuild();
  }

  resetBinding(action?: ActionId): void {
    if (action) delete this.overrides[action];
    else this.overrides = {};
    this.persist(action ? { [action]: null } : null);
    this.rebuild();
  }

  getBindings(): Record<string, string[]> {
    return Object.fromEntries(this.bindings);
  }

  /** Built-in combos of an action (what Reset goes back to). */
  defaultsFor(action: ActionId): readonly string[] {
    return this.defaults[action] ?? [];
  }

  /** True when the user changed this action's keys. */
  isCustom(action: ActionId): boolean {
    return Object.prototype.hasOwnProperty.call(this.overrides, action);
  }

  /** Other actions that `combo` already triggers (for the conflict warning). */
  conflicts(combo: string, except?: ActionId): string[] {
    const want = normalizeCombo(combo, this.isMac);
    return this.actionsFor(want).filter((a) => a !== except);
  }

  /** First combo of an action, formatted for display ("Ctrl K"). */
  label(action: ActionId): string {
    const combo = this.bindings.get(action)?.[0];
    return combo ? comboLabel(combo, this.isMac) : '';
  }

  /** Activate a scope. Returns a function that removes it. */
  pushScope(id: string, handlers: ScopeHandlers, opts: { modal?: boolean } = {}): () => void {
    const scope: Scope = { id, handlers, modal: opts.modal ?? false };
    this.scopes.push(scope);
    return () => {
      this.scopes = this.scopes.filter((s) => s !== scope);
    };
  }

  activeScopes(): string[] {
    return this.scopes.map((s) => s.id);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Returns true when an action handled the key (and the default was prevented). */
  handleKeyDown(e: KeyEventLike): boolean {
    if (e.defaultPrevented || e.isComposing) return false;
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return false;
    if (isEditableTarget(e.target) && !isChorded(e)) return false;
    // A single key typed inside a modal dialog belongs to that dialog: it must not reach the screen
    // behind it (Y would answer a permission the user cannot see). A dialog that pushed its own
    // modal scope still gets its keys.
    if (!isChorded(e) && isInsideModalDialog(e.target) && !this.scopes[this.scopes.length - 1]?.modal) return false;
    const combo = comboFromEvent(e);
    return this.dispatch(this.actionsFor(combo), e);
  }

  /**
   * Run an action as if its key was pressed, through the same scopes (the macOS menu bar uses this,
   * lib/appMenu.ts). Returns false when no active scope handles it.
   */
  trigger(action: ActionId): boolean {
    return this.dispatch([action], { key: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null, preventDefault: () => {} });
  }

  /**
   * Mouse back / forward buttons. Returns true when `nav.back` / `nav.forward` handled the press.
   * Chromium reports them as buttons 3 and 4 on every platform.
   */
  handleMouseButton(e: MouseEventLike): boolean {
    const action = MOUSE_NAV_ACTIONS[e.button];
    if (!action || e.defaultPrevented) return false;
    return this.dispatch([action], { key: '', ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, target: e.target, preventDefault: () => e.preventDefault() });
  }

  private dispatch(actions: string[], e: KeyEventLike): boolean {
    if (!actions.length) return false;
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const scope = this.scopes[i]!;
      for (const action of actions) {
        const handler = scope.handlers[action];
        if (!handler) continue;
        if (handler(e) === false) continue;
        e.preventDefault();
        return true;
      }
      if (scope.modal) return false;
    }
    return false;
  }

  attach(target: Pick<Window, 'addEventListener' | 'removeEventListener'>): () => void {
    const listener = (e: Event) => {
      this.handleKeyDown(e as KeyboardEvent);
    };
    // Act on mouseup (the press completes, like a browser) and swallow the matching mousedown and
    // auxclick so nothing underneath also reacts to the side button. Capture phase, so a view that
    // stops propagation (a terminal, an editor) still lets the button navigate.
    const onMouseUp = (e: Event) => {
      this.handleMouseButton(e as MouseEvent);
    };
    const CAPTURE = { capture: true } as const;
    const swallow = (e: Event) => {
      if (MOUSE_NAV_ACTIONS[(e as MouseEvent).button]) e.preventDefault();
    };
    target.addEventListener('keydown', listener);
    target.addEventListener('mouseup', onMouseUp, CAPTURE);
    target.addEventListener('mousedown', swallow, CAPTURE);
    target.addEventListener('auxclick', swallow, CAPTURE);
    return () => {
      target.removeEventListener('keydown', listener);
      target.removeEventListener('mouseup', onMouseUp, CAPTURE);
      target.removeEventListener('mousedown', swallow, CAPTURE);
      target.removeEventListener('auxclick', swallow, CAPTURE);
    };
  }

  private actionsFor(combo: string): string[] {
    const out: string[] = [];
    for (const [action, combos] of this.bindings) {
      if (combos.some((c) => normalizeCombo(c, this.isMac) === combo)) out.push(action);
    }
    return out;
  }

  private rebuild(): void {
    this.bindings = new Map(Object.entries(this.defaults).map(([a, c]) => [a, [...c]]));
    for (const [a, c] of Object.entries(this.overrides)) this.bindings.set(a, [...c]);
    this.emit();
  }

  private persist(patch: KeybindingPatch): void {
    try {
      this.persistFn?.(patch);
    } catch {
      /* saving failed; the rebind still applies until the next start */
    }
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

/**
 * The app-wide keymap. main.tsx attaches it to `window` and sets the platform; lib/keybindings.ts
 * loads the user's rebinds from Settings and saves changes back there.
 */
export const keymap = new Keymap();
