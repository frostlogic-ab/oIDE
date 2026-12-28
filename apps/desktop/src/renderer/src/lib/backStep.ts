import { useEffect, useRef } from 'react';

/**
 * The browser's Back button (and the back gesture of a phone) closes what lies over a screen before it leaves oIDE.
 * The router keeps its routes in memory (stores/router.ts), so the browser's history has one entry for the whole app.
 * Each open sheet adds one more, and takes it away again when it is closed another way (docs/wiki/pages/phone.md).
 */

/** In `history.state`: how many steps are open at this entry. */
const KEY = 'oideBackSteps';

interface Step {
  close(): void;
}

/** What is open now, the last opened last. */
let steps: Step[] = [];
/** We asked the browser to go back over entries whose step is closed: the next `popstate` is not the person's. */
let undoing = false;
let queued = false;
let started = false;

function depth(): number {
  const n = (window.history.state as Record<string, unknown> | null)?.[KEY];
  return typeof n === 'number' ? n : 0;
}

/** Makes the history match what is open: an entry per open step, and none for a closed one. */
function settle(): void {
  queued = false;
  // The timer can outlive the page: a test file that ends takes `window` away.
  if (typeof window === 'undefined' || undoing) return;
  const at = depth();
  for (let n = at + 1; n <= steps.length; n++) window.history.pushState({ ...window.history.state, [KEY]: n }, '');
  if (at > steps.length) {
    undoing = true;
    window.history.go(steps.length - at);
  }
}

/** In a task of its own, so one sheet that replaces another, or an effect React runs twice, changes nothing. */
function settleSoon(): void {
  if (queued) return;
  queued = true;
  setTimeout(settle, 0);
}

function onPopState(): void {
  if (undoing) undoing = false;
  else for (const step of steps.slice(depth()).reverse()) step.close();
  // Forward onto the entry of a closed step goes back again; a step that stayed open gets a new entry.
  settleSoon();
}

/** Starts listening, once (main.tsx). A page reloaded while a sheet was open starts on that sheet's entry: it is taken away. */
export function followBackSteps(): void {
  if (started) return;
  started = true;
  window.addEventListener('popstate', onPopState);
  settleSoon();
}

/** While `open`, the browser's Back calls `onBack` (which closes it) and stays on the screen. */
export function useBackStep(open: boolean, onBack: () => void): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!open) return;
    followBackSteps();
    const step: Step = { close: () => latest.current() };
    steps = [...steps, step];
    settleSoon();
    return () => {
      steps = steps.filter((s) => s !== step);
      settleSoon();
    };
  }, [open]);
}
