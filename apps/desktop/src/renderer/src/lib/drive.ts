import type { DriveHighlight } from '@oide/protocol';
import { settingsAnchorId } from '../stores/router';

/**
 * Drive mode in the window (ADR 0059, wiki orchestrator.md › Drive or background): main routes the window before each
 * orchestrator command (`ui.open`) and then asks for what changed to pulse (`highlight`). This file finds that element
 * and pulses it, and watches for the person's own input while the orchestrator drives: a click, a key press or a
 * scroll takes the window (the request goes on in the background); Esc twice stops the drive.
 */

/** Inside these the person talks to or answers the orchestrator: no take-over (its button, panel, countdown pill, voice pills, banner). */
export const ORCHESTRATOR_UI = '[data-orchestrator-ui]';

/** Web mode's folder, file and confirmation dialogs: native windows on the desktop, so input there is no take-over either. */
export const SERVER_DIALOG = '[data-server-dialog]';

/** Two Esc presses within this long stop the drive (the panel's Esc twice uses the same window). */
export const ESC_TWICE_MS = 800;

/** Pressed alone these do nothing yet: a shortcut, push-to-talk's too, starts with one. */
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph']);

/** How long the window looks for the element to pulse (a screen may draw it after a load). */
const FIND_MS = 1500;
const FIND_STEP_MS = 50;

function attr(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

/** The CSS selector of what a highlight names, or undefined when it names nothing on screen. */
export function driveSelector(h: DriveHighlight): string | undefined {
  switch (h.kind) {
    case 'card':
      return `[data-card-id="${attr(h.cardId)}"]`;
    case 'pin':
      return `[data-pin-id="${attr(h.pinId)}"]`;
    case 'settings':
      if (h.anchor) return `[id="${attr(settingsAnchorId(h.anchor, h.projectId))}"]`;
      return h.section ? `[data-settings-section="${attr(h.section)}"]` : undefined;
    case 'setting':
      return `[data-setting="${attr(h.setting)}"]`;
  }
}

/**
 * Pulse what `h` names for `ms` (looking for it up to 1.5 s while its screen draws). Resolves true when it was found;
 * nothing happens when it is not on screen. The screen may draw the element again while it pulses (a moved card
 * renders in its new column), so the pulse follows whichever element matches until `ms` is over, or until `wanted` says
 * no (the person took the window: nothing may scroll it any more).
 */
export function pulseHighlight(h: DriveHighlight, ms: number, root: ParentNode = document, wanted: () => boolean = () => true): Promise<boolean> {
  const selector = driveSelector(h);
  if (!selector) return Promise.resolve(false);
  const started = Date.now();
  return new Promise((resolve) => {
    let found: number | undefined;
    const marked = new Set<HTMLElement>();
    const look = () => {
      if (!wanted()) {
        for (const m of marked) m.removeAttribute('data-drive-pulse');
        return resolve(found !== undefined);
      }
      const now = Date.now();
      const el = root.querySelector<HTMLElement>(selector);
      if (el && !marked.has(el)) {
        el.setAttribute('data-drive-pulse', '');
        el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        marked.add(el);
      }
      if (el && found === undefined) {
        found = now;
        resolve(true);
      }
      if (found === undefined && now - started >= FIND_MS) return resolve(false);
      if (found !== undefined && now - found >= ms) {
        for (const m of marked) m.removeAttribute('data-drive-pulse');
        return;
      }
      setTimeout(look, found === undefined ? FIND_STEP_MS : Math.min(FIND_STEP_MS, Math.max(0, found + ms - now)));
    };
    look();
  });
}

export interface DriveInputHandlers {
  /** The person's own click, key or scroll in the window. */
  pause(): void;
  /** Esc twice. */
  stop(): void;
  /** Whether a key press is push-to-talk's: talking to the orchestrator is no take-over. */
  talks?(e: KeyboardEvent): boolean;
  now?(): number;
  /** Whether an event is the person's own (default: `isTrusted`; tests stand in for it). */
  trusted?(e: Event): boolean;
}

/**
 * Watch the window for the person's own input while it drives. Only trusted events count (the router's own moves and
 * the highlight make none), and none inside the orchestrator's own UI, nor a modifier key alone or push-to-talk. Returns
 * the function that stops watching.
 */
export function watchPersonInput(target: Window, h: DriveInputHandlers): () => void {
  const now = h.now ?? Date.now;
  const trusted = h.trusted ?? ((e: Event) => e.isTrusted);
  let lastEsc = -Infinity;
  const inside = (e: Event, selector: string) => e.target instanceof Element && e.target.closest(selector) !== null;
  const ours = (e: Event) => inside(e, ORCHESTRATOR_UI) || inside(e, SERVER_DIALOG);
  const onInput = (e: Event) => {
    if (!trusted(e) || ours(e)) return;
    h.pause();
  };
  const onKey = (e: KeyboardEvent) => {
    // Esc in a server dialog only closes it; in the orchestrator's own UI it still counts.
    if (!trusted(e) || inside(e, SERVER_DIALOG)) return;
    if (e.key === 'Escape') {
      const t = now();
      if (t - lastEsc <= ESC_TWICE_MS) {
        lastEsc = -Infinity;
        h.stop();
        return;
      }
      lastEsc = t;
      h.pause();
      return;
    }
    if (ours(e) || MODIFIER_KEYS.has(e.key) || h.talks?.(e)) return;
    h.pause();
  };
  // The document's capture phase: before any screen handles it, after the countdown pill's own Esc (on the window).
  const doc = target.document;
  doc.addEventListener('pointerdown', onInput, true);
  doc.addEventListener('wheel', onInput, { capture: true, passive: true });
  doc.addEventListener('keydown', onKey, true);
  return () => {
    doc.removeEventListener('pointerdown', onInput, true);
    doc.removeEventListener('wheel', onInput, true);
    doc.removeEventListener('keydown', onKey, true);
  };
}
