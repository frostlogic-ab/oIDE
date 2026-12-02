/**
 * Browser notices that reach `window.onerror` but are not bugs, so they are never reported.
 *
 * "ResizeObserver loop completed with undelivered notifications" (Chromium; older builds said
 * "ResizeObserver loop limit exceeded"): a ResizeObserver callback changed layout, so the browser
 * deferred the remaining notifications to the next frame. Nothing is lost; it fires whenever
 * observed content resizes while it is being measured (the Focus transcript's virtualized rows,
 * xterm's fit). The event carries no Error object and no stack. Sentry and others drop it too.
 */
const BENIGN_WINDOW_ERRORS = [
  /^(?:Uncaught )?(?:Error: )?ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)\.?$/,
];

export function isBenignWindowError(message: string): boolean {
  const m = message.trim();
  return BENIGN_WINDOW_ERRORS.some((re) => re.test(m));
}
