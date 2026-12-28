import type { BrowserTab, MainContext } from '../context.js';
import type { AskedIn } from './orchestrator.js';

/**
 * The one window what the person said goes back to when a stop drops it (wiki orchestrator.md › The top bar button): the
 * browser tab or desktop window it came from. One that is gone, or a request with neither (voice on the desktop): the
 * one used last. The same object each time for the same window; null while none is open.
 */
export function windowFor(ctx: Pick<MainContext, 'activeTab' | 'windowOf' | 'getWindow'>, { tab, sender }: AskedIn): BrowserTab | null {
  if (ctx.activeTab) return ctx.activeTab(tab);
  const own = sender === undefined ? null : ctx.windowOf?.(sender);
  if (own) return own;
  const last = ctx.getWindow();
  return last && !last.isDestroyed() ? (ctx.windowOf?.(last.webContents.id) ?? null) : null;
}
