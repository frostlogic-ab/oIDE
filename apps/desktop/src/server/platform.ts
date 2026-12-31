import { cp, mkdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { nodeFork } from '@oide/extension-host';
import type { Emit } from '../main/ipc/emit.js';
import type { Logger } from '../main/ipc/router.js';
import { isAllowedExternalUrl } from '../main/security/external.js';
import { TRUST_DETAIL, trustPromptText } from '../main/security/confirm.js';
import type { ExportRenderFn } from '../main/services/artifact-export.js';
import type { CapturePageFn } from '../main/services/page-capture.js';
import type { Platform } from '../main/services/platform.js';
import type { TerminalService } from '../main/services/terminals.js';
import { nodeSttHelper, nodeTtsHelper } from '../main/voice/index.js';
import { nodePdfHelper } from '../main/pdf/pdf-process.js';
import { nodeWatcherHelper } from '../main/watcher/watcher-process.js';
import { fileKeyCipher } from './cipher.js';
import type { WebConfig } from './config.js';
import type { WebDialogBroker } from './dialogs.js';

/**
 * The services' platform in web mode (ADR 0025), the counterpart of main/services/electron-platform.ts:
 * dialogs go to the browser (dialogs.ts), "open in browser" opens a tab there, secrets use a file key
 * (cipher.ts), extension host code, the file watcher and the speech and voice helpers run in a `child_process.fork`. No desktop notifications (the
 * browser already shows oIDE's toasts; messages to a phone are push.ts and send nothing on their own), no file manager, no grid thumbnails. A design's Export › PNG /
 * PDF renders in the server's headless Chromium when it has one (`exportArtifactPage`, design-render.ts)
 * and goes back to the browser as a download (no save dialog or clipboard here). A research's `web_capture` opens its page
 * there too, when that Chromium runs in its own sandbox (`capturePublicPage`, web-capture.ts); `capture_page` stays off.
 */
export function webPlatform(o: { config: WebConfig; broker: WebDialogBroker; emit: Emit; terminals: TerminalService; log: Logger; exportArtifactPage?: ExportRenderFn; capturePublicPage?: CapturePageFn }): Platform {
  const { config, broker, emit, log } = o;
  const trashDir = join(config.userDataDir, 'trash');
  return {
    isOnline: () => true,
    cipher: fileKeyCipher(join(config.userDataDir, 'web-secrets.key')),
    pickFolder: (title) => broker.pickFolder(title ?? 'Choose a folder'),
    pickFile: async (title, filters) => (await broker.pickFiles('pickFile', title ?? 'Choose a file', filters))[0] ?? null,
    pickFiles: (title, filters) => broker.pickFiles('pickFiles', title ?? 'Choose files', filters),
    confirmTrust: ({ name, path }) => broker.confirm({ title: 'Trust this project?', ...trustPromptText(name, path, TRUST_DETAIL), confirmLabel: 'Trust project' }),
    notify: () => {},
    openPath: async () => 'Opening folders in a file manager is not available in the browser.',
    // No system trash on a server: "move to trash" moves into the profile's trash folder.
    trashItem: async (path) => {
      await mkdir(trashDir, { recursive: true });
      const target = join(trashDir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${basename(path)}`);
      try {
        await rename(path, target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
        await cp(path, target, { recursive: true, verbatimSymlinks: true });
        await rm(path, { recursive: true, force: true });
      }
    },
    openExternal: async (url) => {
      if (!isAllowedExternalUrl(url)) return;
      emit('web.openUrl', { url });
    },
    forkHost: nodeFork({ onStderr: (c) => log.debug('[extension host]', c.trimEnd()) }),
    hostEntry: config.hostEntry,
    forkWatcher: nodeWatcherHelper(config.watcherEntry),
    forkPdf: nodePdfHelper(config.pdfEntry),
    // In their own processes: a crash of the native engine must never stop the server and its agents.
    forkStt: nodeSttHelper(config.sttEntry),
    ...(config.scriptedStt ? { scriptedStt: config.scriptedStt } : {}),
    ...(config.openSetup ? { openSetup: config.openSetup } : {}),
    ...(config.setupLeft ? { setupLeft: true } : {}),
    forkTts: nodeTtsHelper(config.ttsEntry),
    builtinExtensionDirs: [config.extensionsDir],
    languageServerDirs: config.languageServerDirs,
    bundledIndexPath: config.bundledIndexPath,
    ...(config.cliPath ? { cliPathOverride: config.cliPath } : {}),
    ...(config.agyPath ? { agyPathOverride: config.agyPath } : {}),
    ...(config.codexPath ? { codexPathOverride: config.codexPath } : {}),
    terminals: o.terminals,
    ...(o.exportArtifactPage ? { exportArtifactPage: o.exportArtifactPage } : {}),
    ...(o.capturePublicPage ? { capturePublicPage: o.capturePublicPage } : {}),
    // No folder dialog of this computer from a server: Export video… is desktop only (ADR 0052).
    web: true,
    background: true,
  };
}
