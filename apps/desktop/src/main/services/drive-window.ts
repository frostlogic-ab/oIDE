import type { OrchestratorEvent, UiOpenRequest } from '@oide/protocol';
import type { BrowserTab, MainContext } from '../context.js';

/**
 * Where drive mode shows its work (wiki orchestrator.md › Drive or background). On the desktop: the window used last
 * comes forward and routes, and every window hears the drive's events. On the web server (`ctx.activeTab`) one browser
 * tab is held for the whole drive, and only it routes, shows the banner and pulses; a browser tab cannot be brought to
 * the front, so one in the background routes there.
 */
export class DriveWindow {
  private held: BrowserTab | undefined;
  private unwatch: (() => void) | undefined;

  constructor(private readonly ctx: Pick<MainContext, 'emit' | 'emitActive' | 'activeTab' | 'getWindow' | 'hasWindow'>) {}

  /**
   * Hold the tab `asked` (else the one used last) unless one is held. True when one was taken now; `onGone`: it
   * disconnected.
   */
  hold(onGone: () => void, asked?: string): boolean {
    if (this.held) return false;
    const tab = this.ctx.activeTab?.(asked);
    if (!tab) return false;
    this.held = tab;
    this.unwatch = tab.onGone(() => {
      this.release();
      onGone();
    });
    return true;
  }

  release(): void {
    this.unwatch?.();
    this.unwatch = undefined;
    this.held = undefined;
  }

  /** Whether a command from this tab is from the driven one (always, while none is held). */
  isDriven(tab: string | undefined): boolean {
    return !this.held || this.held.id === tab;
  }

  /** Route the window (`ui.open`); false when none is open. */
  show(request: UiOpenRequest): boolean {
    if (!this.ctx.hasWindow()) return false;
    this.focus();
    return (this.held?.emit ?? this.ctx.emitActive ?? this.ctx.emit)('ui.open', request);
  }

  /** Bring the desktop window used last forward. */
  focus(): void {
    const w = this.ctx.getWindow();
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.focus();
  }

  /** The drive's state and highlights. On the web server they go to the held tab or nowhere. */
  emit(e: OrchestratorEvent): void {
    if (this.held) this.held.emit('orchestrator.event', e);
    else if (!this.ctx.activeTab) this.ctx.emit('orchestrator.event', e);
  }
}
