import { app, type BrowserWindow } from 'electron';

/**
 * E2E only (unpackaged builds): `OIDE_E2E_HIDDEN=1` keeps every oIDE window off the desktop, so a
 * Playwright run never pops up windows, steals focus, flashes the taskbar or shows notifications.
 * Electron has no true headless mode: the windows are real but never shown, and the switches below
 * keep a hidden window rendering (timers, requestAnimationFrame) so Playwright can still drive it.
 * e2e/app.ts turns it on unless `OIDE_E2E_HEADED=1`.
 */
export const windowsHidden = !app.isPackaged && process.env.OIDE_E2E_HIDDEN === '1';

/** Call before `app.whenReady()`: command-line switches are read at startup. */
export function keepHiddenWindowsRendering(): void {
  if (!windowsHidden) return;
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
}

/**
 * Turns off everything on `win` that would put it on screen or take focus (show, focus, restore,
 * maximize: on Windows each of these shows a hidden window), so no caller anywhere in main can.
 */
export function keepWindowHidden(win: BrowserWindow): void {
  if (!windowsHidden) return;
  const noop = () => {};
  for (const method of ['show', 'showInactive', 'focus', 'restore', 'maximize', 'moveTop', 'flashFrame'] as const) win[method] = noop;
}
