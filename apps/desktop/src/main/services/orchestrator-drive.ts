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
 * speed, and after the command ran what changed pulses. The person's input wins: after their own click, key or scroll in
 * the window (`orchestrator.drive { action: 'pause' }`) the window is theirs. It stops moving at once, the orchestrator is
 * told, and the request goes on in the background, a command that waited for the window included, until they press Show
 * me again (`resume`) or make their next request. Only a native file or folder dialog is refused meanwhile: it would open
 * over what they do. Stop (or Esc twice) ends the drive and the running turn. Background mode never moves the window.
 *
 * In web mode one browser tab is driven for the whole drive (`hold`, drive-window.ts). When it disconnects the drive
 * ends, and the rest of the person's request runs in the background. Each request drives the tab it was asked in.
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
  /** `orchestrator.event` to the window (web mode: the held tab only): the drive state and highlights. */
  emit(e: OrchestratorEvent): void;
  /**
   * Web mode: hold the tab the request was asked in (`asked`; the one used last when it is gone or unknown) for this
   * drive, if none is held yet. True when one was taken now; `onGone`: it disconnected.
   */
  hold?(onGone: () => void, asked: string | undefined): boolean;
  /** Web mode: the drive is over, let the tab go. */
  release?(): void;
  /** Web mode: whether a command from this tab is from the driven one. */
  isDriven?(tab: string | undefined): boolean;
  /** Tell the orchestrator (mid-turn): the person has the window (`paused`), or handed it back (`resumed`). */
  notify(msg: DriveNotice): void;
  /** End the orchestrator's running turn (Stop, Esc twice). */
  interrupt(): Promise<void>;
  /** Wait for the drive's pace (tests pass a fake). */
  sleep?(ms: number): Promise<void>;
  track?(props: { action: 'pause' | 'resume' | 'stop' }): void;
}

/** What a native picker or an export's save dialog is told while the person has the window: the one thing that does not go on in the background. */
export const PICKER_WINDOW_TAKEN_REFUSAL = {
  code: 'window-taken',
  message:
    'It did not run: it opens a file or folder dialog, and the person is using the window. Do the rest of their request, then say what they need to choose. It can open once they press Show me again or make a new request.',
} as const;

/** What an export that asks where to save (`exportOpensDialog`) is told in background mode. */
export const EXPORT_BACKGROUND_REFUSAL = {
  code: 'forbidden',
  message:
    'It did not run: it opens a file or folder dialog, and you work in the background for this request. Ask the person to export it from the artifact in the window (Export), or say what they need to choose and run it again with mode "drive".',
} as const;

/** What `ui_open` answers while the person has the window. */
export const WINDOW_TAKEN_UI_OPEN_REASON =
  'The person is using the window, so it stays where they are until they press Show me again or make a new request. Finish their request in the background, without showing anything.';

/** What `ui_open` answers in background mode. */
export const BACKGROUND_UI_OPEN_REASON = 'You work in the background for this request, so the window stays where the person is. Pass mode "drive" when they asked to see it.';

/** What `ui_open` answers once the browser tab it drove is gone. */
export const DRIVEN_TAB_GONE_REASON = 'The browser tab you were showing things in was closed, so the rest of this request runs in the background. Go on without showing anything.';

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class OrchestratorDriveService {
  private requestMode: OrchestratorPresentation | undefined;
  private current: OrchestratorDriveState = 'off';
  /** The person took the window during this request. Outlasts the banner: a later turn of the request does not move it either. */
  private taken = false;
  /** The driven tab disconnected during this request. */
  private gone = false;
  /** Web mode: the tab the running request was asked in. */
  private asked: string | undefined;

  constructor(private readonly d: DriveDeps) {}

  get state(): OrchestratorDriveState {
    return this.current;
  }

  /** The person clicked, typed or scrolled while it drove, and has the window until Show me again or their next request. */
  get personHasWindow(): boolean {
    return this.taken;
  }

  /** The mode of one call: its own, else the request's, else the default. Background while the person has the window. */
  modeFor(call?: OrchestratorPresentation): OrchestratorPresentation {
    if (this.taken || this.gone) return 'background';
    return call ?? this.requestMode ?? this.d.settings().presentation;
  }

  /** `set_presentation`: drive or background for the rest of the person's request. */
  setPresentation(mode: OrchestratorPresentation): void {
    this.requestMode = mode;
    if (mode === 'background' && this.current === 'driving') this.set('off');
  }

  /**
   * The person's next request: the default mode again, and the window is no longer theirs alone. It may wait for the
   * running turn, which stays in the background if its tab is gone.
   */
  newRequest(): void {
    this.requestMode = undefined;
    this.handBack();
  }

  /** A request goes to the orchestrator now: its drive goes to the tab it was asked in (web mode). */
  requestStarted(tab: string | undefined): void {
    this.gone = false;
    // Taken from the turn before, while this request waited: it does not carry over.
    this.handBack();
    this.asked = tab;
  }

  /** The orchestrator's turn ended: the banner goes, as nothing goes on. The window stays the person's if they took it. */
  turnEnded(): void {
    this.set('off');
  }

  /**
   * Before a call in `mode`: in drive mode with a route, the window moves there and rests for the drive speed. The call
   * always runs after it, also when the person took the window meanwhile: then as in background.
   */
  async before(mode: OrchestratorPresentation, route: UiOpenRequest | undefined): Promise<void> {
    // Also when the person took the window, or the driven tab went, after this call's mode was read.
    if (mode !== 'drive' || !route || this.taken || this.gone) return;
    this.start();
    // No window: nothing to watch; the command still runs as in background.
    if (this.d.show(route)) await this.wait(this.pace().route);
  }

  /**
   * After a drive-mode command whose answer calls for another place (`driveRouteAfter`): the window goes on there. Not
   * once the drive is over (Stop) or the person has the window.
   */
  async goOn(mode: OrchestratorPresentation, route: UiOpenRequest | undefined): Promise<void> {
    if (this.current === 'driving') await this.before(mode, route);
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
   * Nothing while the person has the window: the caller refuses it (`personHasWindow`).
   */
  dialog(): void {
    if (this.taken) return;
    this.start();
    this.d.focus();
  }

  /** `ui_open` in `mode`: the reason the window stays (its tab is gone, the person has it, or background), else it moves. */
  open(mode: OrchestratorPresentation): string | undefined {
    if (this.gone) return DRIVEN_TAB_GONE_REASON;
    if (this.taken) return WINDOW_TAKEN_UI_OPEN_REASON;
    if (mode === 'background') return BACKGROUND_UI_OPEN_REASON;
    this.start();
    return undefined;
  }

  /** The person's own click, key or scroll while it drives: the window is theirs, and the orchestrator is told at once. `tab`: who sent it, in web mode. */
  pause(tab?: string): boolean {
    if (this.current !== 'driving' || !this.fromDriven(tab)) return false;
    this.taken = true;
    this.set('paused');
    this.d.track?.({ action: 'pause' });
    this.d.notify({ kind: 'oide-notice', notice: 'drive', state: 'paused' });
    return true;
  }

  /** Show me again: the person hands the window back, and the rest of the request drives, whatever mode it was in. */
  resume(tab?: string): boolean {
    if (this.current !== 'paused' || !this.fromDriven(tab)) return false;
    this.taken = false;
    this.requestMode = 'drive';
    this.set('driving');
    this.d.track?.({ action: 'resume' });
    this.d.notify({ kind: 'oide-notice', notice: 'drive', state: 'resumed' });
    return true;
  }

  /** Stop or Esc twice: the drive ends and the running turn stops. */
  async stop(tab?: string): Promise<void> {
    if (!this.fromDriven(tab)) return;
    const was = this.current;
    this.requestMode = undefined;
    this.set('off');
    if (was !== 'off') this.d.track?.({ action: 'stop' });
    await this.d.interrupt();
  }

  private handBack(): void {
    this.taken = false;
    if (this.current === 'paused') this.set('off');
  }

  private fromDriven(tab: string | undefined): boolean {
    return this.d.isDriven?.(tab) ?? true;
  }

  private start(): void {
    if (this.gone) return;
    const taken = this.d.hold?.(() => this.tabGone(), this.asked) ?? false;
    // A tab taken while already driving (none was connected before): it has not heard of the drive yet.
    if (taken && this.current === 'driving') this.d.emit({ kind: 'drive', state: 'driving' });
    this.set('driving');
  }

  private tabGone(): void {
    if (this.current === 'off') return;
    this.gone = true;
    this.set('off');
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
    if (state === 'off') this.d.release?.();
  }
}
