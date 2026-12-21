import {
  DRIVE_PACE,
  type DriveHighlight,
  type DriveNotice,
  type OrchestratorDriveSpeed,
  type OrchestratorDriveState,
  type OrchestratorEvent,
  type OrchestratorPresentation,
  type UiOpenRequest,
} from '@oide/protocol';

/**
 * Drive or background (ADR 0059, wiki orchestrator.md › Drive or background). In drive mode, before each
 * `oide_invoke` or `ui_open` the window goes where the person would act (`drivePlanFor`), rests there for the drive
 * speed, and after the command ran what changed pulses. The person's input wins: their own click, key or scroll in the
 * window (`orchestrator.drive { action: 'pause' }`) pauses the drive, the orchestrator is told so at once, and every
 * drive-mode call that would change something is refused until the person answers (their next request) or presses
 * Go on. Stop (or Esc twice) ends the drive and the running turn. Background mode never moves the window.
 *
 * The mode of a call: its own `mode` ("show me" / "in the background"), else the request's (`set_presentation`, until
 * the person's next request), else Settings › Orchestrator › `presentation`.
 */
export interface DriveDeps {
  settings(): { presentation: OrchestratorPresentation; driveSpeed: OrchestratorDriveSpeed };
  /** Bring the window the user used last forward and route it (`ui.open`); false when no window is open. */
  show(request: UiOpenRequest): boolean;
  /** Bring the window the user used last forward (a native picker opens over it). */
  focus(): void;
  /** `orchestrator.event` to the window: the drive state and highlights. */
  emit(e: OrchestratorEvent): void;
  /** Tell the orchestrator (mid-turn, or wake it): paused or resumed. */
  notify(msg: DriveNotice): void;
  /** End the orchestrator's running turn (Stop, Esc twice). */
  interrupt(): Promise<void>;
  /** Wait for the drive's pace (tests pass a fake). */
  sleep?(ms: number): Promise<void>;
  track?(props: { action: 'pause' | 'resume' | 'stop' }): void;
}

/** What a drive-mode call is told while the person has the window. */
export const DRIVE_PAUSED_REFUSAL = {
  code: 'paused',
  message: 'Paused: the person took over the window, so it did not run. Ask them in one short sentence whether to go on, and wait for their answer.',
} as const;

/** What `ui_open` answers in background mode. */
export const BACKGROUND_UI_OPEN_REASON = 'You work in the background for this request, so the window stays where the person is. Pass mode "drive" when they asked to see it.';

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class OrchestratorDriveService {
  private requestMode: OrchestratorPresentation | undefined;
  private current: OrchestratorDriveState = 'off';

  constructor(private readonly d: DriveDeps) {}

  get state(): OrchestratorDriveState {
    return this.current;
  }

  /** The mode of one call: its own, else the request's, else the default. */
  modeFor(call?: OrchestratorPresentation): OrchestratorPresentation {
    return call ?? this.requestMode ?? this.d.settings().presentation;
  }

  /** `set_presentation`: drive or background for the rest of the person's request. */
  setPresentation(mode: OrchestratorPresentation): void {
    this.requestMode = mode;
    if (mode === 'background' && this.current === 'driving') this.set('off');
  }

  /** The person's next request: the default mode again, and a pause ends (they answered). */
  newRequest(): void {
    this.requestMode = undefined;
    if (this.current === 'paused') this.set('off');
  }

  /** The orchestrator's turn ended: the drive banner goes. A pause stays until the person answers. */
  turnEnded(): void {
    if (this.current === 'driving') this.set('off');
  }

  /**
   * Before a call in `mode`: refused (the reason) while the person has the window, unless it only reads. In drive
   * mode with a route, the window moves there and rests for the drive speed; a pause during the rest refuses it too.
   */
  async before(mode: OrchestratorPresentation, route: UiOpenRequest | undefined, opts: { read?: boolean } = {}): Promise<typeof DRIVE_PAUSED_REFUSAL | undefined> {
    if (mode !== 'drive') return undefined;
    if (this.current === 'paused') return opts.read ? undefined : DRIVE_PAUSED_REFUSAL;
    if (!route) return undefined;
    this.set('driving');
    // No window: nothing to watch; the command still runs as in background.
    if (!this.d.show(route)) return undefined;
    await this.wait(this.pace().route);
    return (this.current as OrchestratorDriveState) === 'paused' ? DRIVE_PAUSED_REFUSAL : undefined;
  }

  /** After a drive-mode command changed something: it pulses, and the drive waits so the person can follow. */
  async after(mode: OrchestratorPresentation, highlight: DriveHighlight | undefined): Promise<void> {
    if (mode !== 'drive' || !highlight || this.current !== 'driving') return;
    const ms = this.pace().highlight;
    this.d.emit({ kind: 'highlight', highlight, ms });
    await this.wait(ms);
  }

  /**
   * A native picker in drive mode (`DRIVE_DIALOG_COMMANDS`): the window comes forward so the person sees it and picks.
   * Refused while paused.
   */
  dialog(): typeof DRIVE_PAUSED_REFUSAL | undefined {
    if (this.current === 'paused') return DRIVE_PAUSED_REFUSAL;
    this.set('driving');
    this.d.focus();
    return undefined;
  }

  /** `ui_open` in `mode`: the reason it is refused (background, or paused), else the window moves. */
  open(mode: OrchestratorPresentation): string | undefined {
    if (mode === 'background') return BACKGROUND_UI_OPEN_REASON;
    if (this.current === 'paused') return DRIVE_PAUSED_REFUSAL.message;
    this.set('driving');
    return undefined;
  }

  /** The person's own click, key or scroll while it drives: paused, and the orchestrator is told at once. */
  pause(): boolean {
    if (this.current !== 'driving') return false;
    this.set('paused');
    this.d.track?.({ action: 'pause' });
    this.d.notify({ kind: 'oide-notice', notice: 'drive', state: 'paused' });
    return true;
  }

  /** Go on: the person hands the window back; the orchestrator carries on. */
  resume(): boolean {
    if (this.current !== 'paused') return false;
    this.set('driving');
    this.d.track?.({ action: 'resume' });
    this.d.notify({ kind: 'oide-notice', notice: 'drive', state: 'resumed' });
    return true;
  }

  /** Stop or Esc twice: the drive ends and the running turn stops. */
  async stop(): Promise<void> {
    const was = this.current;
    this.requestMode = undefined;
    this.set('off');
    if (was !== 'off') this.d.track?.({ action: 'stop' });
    await this.d.interrupt();
  }

  private pace(): { route: number; highlight: number } {
    return DRIVE_PACE[this.d.settings().driveSpeed];
  }

  private wait(ms: number): Promise<void> {
    return (this.d.sleep ?? defaultSleep)(ms);
  }

  private set(state: OrchestratorDriveState): void {
    if (state === this.current) return;
    this.current = state;
    this.d.emit({ kind: 'drive', state });
  }
}
