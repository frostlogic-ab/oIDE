import type { ForkFn } from '@oide/extension-host';
import type { SetupStep } from '@oide/protocol';
import type { Cipher } from '@oide/store';
import type { ForkDeleteHelper } from '../reliability/tree-deleter.js';
import type { ForkSttHelper } from '../voice/stt-engine.js';
import type { ForkTtsHelper } from '../voice/tts-engine.js';
import type { ForkPdfHelper } from '../pdf/pdf-process.js';
import type { ForkWatcherHelper } from '../watcher/watcher-process.js';
import type { SnapshotPage } from './artifact-thumbnails.js';
import type { CapturePageFn } from './page-capture.js';
import type { ExportRenderFn } from './artifact-export.js';
import type { TerminalService } from './terminals.js';
import type { RenewalLimits } from './orchestrator-context.js';

/**
 * Everything the services layer needs from Electron, injected so the whole layer runs in plain
 * Node (test/integration). `services/electron-platform.ts` is the real implementation.
 */
export interface Platform {
  /** False while the machine is offline (Electron `net.isOnline()`); background PR polling waits. */
  isOnline?: () => boolean;
  /** `safeStorage` (writes refused when `available()` is false). */
  cipher: Cipher;
  /** The computer goes to sleep and wakes (Electron `powerMonitor`); returns an unsubscribe. Absent in plain Node. */
  onPower?(handlers: { suspend: () => void; resume: () => void }): () => void;
  /** Native folder picker; null when cancelled. */
  pickFolder(title?: string): Promise<string | null>;
  /**
   * Native save dialog (artifacts.export): the path the user named, or null when cancelled. The dialog
   * itself asks before replacing a file. None in web mode and plain Node.
   */
  pickSavePath?(o: { title: string; defaultName: string; filters: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  /** Put a PNG on the system clipboard (artifacts.export › Copy as image). None in web mode. */
  copyImage?(png: Buffer): Promise<void>;
  /** The system clipboard, also while no window has the focus (services/vault/clipboard.ts). None in web mode. */
  clipboard?: { readText(): Promise<string>; clear(): void };
  /** Native file picker; null when cancelled. */
  pickFile(title: string | undefined, filters: Array<{ name: string; extensions: string[] }>): Promise<string | null>;
  /** Native multi-file picker (Attach file, Files › Open file…); [] when cancelled. Without it, `pickFile` picks one. */
  pickFiles?(title: string | undefined, filters?: Array<{ name: string; extensions: string[] }>): Promise<string[]>;
  /**
   * First open of a project, or its Trusted switch going on (`projects.trust` with `ask`): ask whether to trust
   * it (native dialog). Resolves true/false; on false the project is, or stays, untrusted.
   */
  confirmTrust(project: { name: string; path: string }): Promise<boolean>;
  /** Desktop notification (Electron `Notification`); `onClick` focuses the window. */
  notify(title: string, body: string, onClick?: () => void): void;
  /**
   * How many agents need you, on the app icon: the dock / launcher badge (macOS, Linux) and, when
   * `flash` is set and the window is not focused, a taskbar flash (Windows). 0 clears the badge.
   */
  setAttention?(count: number, flash: boolean): void;
  /** Show a file or folder in the system file manager (`shell.showItemInFolder`); none in web mode and plain Node. */
  revealPath?(path: string): void;
  /** Open a local folder in the file manager (`shell.openPath`); resolves an error message or ''. */
  openPath?(path: string): Promise<string>;
  /** Move a file or folder to the system trash (`shell.trashItem`); absent in plain-Node tests (they delete). */
  trashItem?(path: string): Promise<void>;
  /** System browser (`shell.openExternal`); callers check the URL first. */
  openExternal(url: string): Promise<void>;
  /** Fork for extension host processes (`utilityProcessFork(utilityProcess)`); none = host code off. */
  forkHost?: ForkFn;
  /** Bundled host-process entry (`out/main/host-process.js`). */
  hostEntry?: string;
  /**
   * Starts the folder-delete helper (a `utilityProcess` running `out/main/tree-delete.js`): worktree
   * folders are deleted there, not in main (reliability/tree-deleter.ts). None = delete in this process.
   */
  forkTreeDelete?: ForkDeleteHelper;
  /**
   * Starts the file watcher process (`watch-worker.js` in a `utilityProcess`, or a Node child process in web mode; ADR 0071): the
   * native watcher runs only there, because it can block its thread forever. None = checkouts are not watched.
   */
  forkWatcher?: ForkWatcherHelper;
  /**
   * Starts the PDF reader process (`pdf-worker.js` in a `utilityProcess`, or a Node child process in web mode; ADR 0072), one for
   * each PDF `web_read` gets: pdf.js runs only there. None = `web_read` reads no PDF.
   */
  forkPdf?: ForkPdfHelper;
  /**
   * Starts the speech helper (`stt-worker.js` in a `utilityProcess`, or a Node child process in web mode; ADR 0060): the on-device Whisper
   * model loads and decodes there, never in main. None = it loads in this process (plain-Node tests).
   */
  forkStt?: ForkSttHelper;
  /**
   * E2E only (unpackaged builds, `OIDE_E2E_STT`): what every utterance with speech in it transcribes to. The speech
   * model counts as installed and no model loads: the e2e plays a WAV fixture through the real microphone path
   * (e2e/orchestrator-design.spec.ts) on a machine that never downloads a model.
   */
  scriptedStt?: string;
  /**
   * E2E only (unpackaged builds and a server from a source checkout, `OIDE_E2E_SETUP`): every window starts on this step
   * of first-run setup (e2e/setup-voice.spec.ts), and none opens it by itself.
   */
  openSetup?: SetupStep;
  /** E2E only, read as `openSetup` is (`OIDE_E2E_SETUP=left`): setup counts as left and its tab as hidden, so neither changes what a test looks at. */
  setupLeft?: boolean;
  /**
   * E2E only (unpackaged builds, `OIDE_E2E_RENEW_AT`): when the orchestrator's session is renewed, so a short run gets
   * one (e2e/orchestrator-long-thread.spec.ts). None = `RENEWAL` (orchestrator-context.ts).
   */
  orchestratorRenewal?: Partial<RenewalLimits>;
  /**
   * Starts the voice helper (`tts-worker.js` in a `utilityProcess`, or a Node child process in web mode; ADR 0061): Kokoro loads once there
   * and speaks the orchestrator's lines, never in main. None = it loads in this process (plain-Node tests).
   */
  forkTts?: ForkTtsHelper;
  /** Folders whose subfolders are built-in extensions. */
  builtinExtensionDirs: string[];
  /** `node_modules` folders holding oIDE's bundled language servers (`@oide/language-servers`, ADR 0020). */
  languageServerDirs?: string[];
  /** `tools/marketplace-index/bundled/index.json` (or the packaged copy). */
  bundledIndexPath?: string;
  /**
   * Tests only: folders `projects.open({ path })` may open without a dialog pick (SEC-08). Set by
   * the integration harness, and by electron-platform from `OIDE_E2E_OPEN_PATHS` in unpackaged
   * builds only; never in a packaged app.
   */
  openablePaths?: string[];
  /** Path override for the CLI (`OIDE_CLAUDE_PATH`, tests); wins over Settings. */
  cliPathOverride?: string;
  /** Path override for the Antigravity CLI (`OIDE_AGY_PATH`, tests); wins over Settings. */
  agyPathOverride?: string;
  /** Path override for the Codex CLI (`OIDE_CODEX_PATH`, tests); wins over Settings. */
  codexPathOverride?: string;
  /** Terminal service (node-pty), for the sign-in terminal. */
  terminals: Pick<TerminalService, 'create'>;
  /** Renders an artifact page in a hidden window for its grid thumbnail; none in plain Node (cards keep their placeholder). */
  snapshotPage?: SnapshotPage;
  /**
   * Renders a loopback page of the agent's dev server in a hidden, sandboxed window with its own
   * session, for `capture_page` (ADR 0041). None in web mode and plain Node: the tool is not offered.
   */
  capturePage?: CapturePageFn;
  /**
   * Renders a page of a design artifact (`oide-artifact://`) in a hidden window with the artifact's own
   * CSP, for `artifact_capture` (ADR 0041, amendment 2026-12-08). None in web mode and plain Node.
   */
  captureArtifactPage?: CapturePageFn;
  /**
   * Renders a public https page for a research agent's `web_capture` (ADR 0062) in the same hidden window,
   * with a session of its own whose every connection goes through the research proxy. In web mode: the
   * server's headless Chromium (server/web-capture.ts), when it has one that runs in its own sandbox; none in plain Node.
   */
  capturePublicPage?: CapturePageFn;
  /**
   * Renders a page of a design (`oide-artifact://`) in the same hidden window as `captureArtifactPage`
   * and returns a PNG or PDF of it (artifacts.export). In web mode: the server's headless Chromium
   * (server/design-render.ts), when it has one; none in plain Node.
   */
  exportArtifactPage?: ExportRenderFn;
  /** Web mode (ADR 0025): oIDE served to a browser, with no native dialogs of this computer. */
  web?: boolean;
  /**
   * The video agent's voice helper (`apps/desktop/resources/video/speak.mjs`, packaged as `video/speak.mjs`):
   * copied into a video export agent's scratch folder (ADR 0052). Unset: the copy in the repository.
   */
  videoSpeakHelperPath?: string;
  /** Start background work (watchers, periodic fetch). Off in most unit tests. */
  background?: boolean;
  /** Fetch for third-party calls (custom model test, marketplace). Default global fetch. */
  fetch?: typeof fetch;
}
