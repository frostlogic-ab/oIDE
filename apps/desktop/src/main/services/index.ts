import { join } from 'node:path';
import { app } from 'electron';
import type { Store } from '@oide/store';
import type { MainContext } from '../context.js';
import { createCoreServices, type Services } from './core.js';
import { electronPlatform, handleArtifactScheme, handleExtensionScheme, handleVideoScheme } from './electron-platform.js';
import { setPreviewHosts } from '../security/hardening.js';
import { TerminalService } from './terminals.js';
import { UpdaterService } from './updater.js';

export type { Services } from './core.js';

/**
 * E2E only (unpackaged builds): `OIDE_E2E_CPU_LOAD` (0..1) is the CPU load the checks' capacity check
 * reads, so a gate check run never waits on the load of the CI runner ("waiting for the machine": a busy
 * 3-core macOS runner held it past the spec's timeout). The wait itself is unit-tested (checks.test.ts).
 */
function e2eCpuLoad(): (() => number) | undefined {
  const raw = !app.isPackaged ? process.env.OIDE_E2E_CPU_LOAD : undefined;
  if (!raw) return undefined;
  const load = Number(raw);
  return Number.isFinite(load) && load >= 0 && load <= 1 ? () => load : undefined;
}

/**
 * Seam for domain services. The domain layer lives in `core.ts` and runs in plain Node
 * (test/integration); this wrapper injects the Electron pieces (`electron-platform.ts`):
 * safeStorage, dialogs, notifications, utility processes, the artifact preview protocol and the
 * auto-updater (`updater.ts`, off in dev builds).
 * `opts.store` is the database main opened with recovery prompts (reliability/db-recovery.ts).
 * `opts.windowLoaded` settles when the first window has loaded; the first automatic update check
 * waits for it (plus 15 s), so it stays clear of start-up.
 */
export async function createServices(ctx: MainContext, opts: { store?: Store; windowLoaded?: Promise<void> } = {}): Promise<Services> {
  const terminals = new TerminalService({ emit: ctx.emit });
  ctx.onQuit(() => terminals.disposeAll(), 'terminals');
  const cpuLoad = e2eCpuLoad();
  const services = await createCoreServices({ ctx, platform: electronPlatform(ctx, terminals), terminals, ...(opts.store ? { store: opts.store } : {}), ...(cpuLoad ? { cpuLoad } : {}) });
  handleArtifactScheme(services.artifacts, (id) => services.artifactNetwork.cspFor(id), { log: ctx.log, drafts: services.previewDrafts });
  // ADR 0032: the session's no-network proxy lets exactly the allowed preview hosts through.
  const applyHosts = (hosts: string[]) => void setPreviewHosts(hosts).catch((err: unknown) => ctx.log.warn('preview hosts: proxy update failed', { error: (err as Error).message }));
  applyHosts(services.artifactNetwork.allHosts());
  services.artifactNetwork.onChange(applyHosts);
  handleExtensionScheme((origin) => services.extensions.uiSite(origin));
  // Takes of Export video… play in the app window (ADR 0052). CORS only for the app's own origin: the dev server's,
  // or `file://` in a packaged build; never an opaque (`null`) one.
  const devServer = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
  const appOrigin = devServer ? new URL(devServer).origin : 'file://';
  handleVideoScheme((agentId, n) => services.videoExport.takeFile(agentId, n), { allowOrigin: (origin) => origin === appOrigin });
  services.updates = new UpdaterService({
    currentVersion: ctx.appVersion,
    platform: ctx.platform,
    isDev: ctx.isDev,
    settings: services.store.settings,
    emit: (status) => ctx.emit('updates.changed', status),
    log: ctx.log,
    stateFile: join(ctx.userDataDir, 'updates.json'),
    onChecked: (e) => void ctx.telemetry?.service.track('update_checked', e),
    onInstall: (e) => void ctx.telemetry?.service.track('update_install_started', e),
    ...(opts.windowLoaded ? { afterStartup: opts.windowLoaded } : {}),
  });
  services.updates.start();
  // Install when oIDE closes: electron-updater installs on the app's `quit` event, which fires after
  // every quit hook (agents stopped, prompts denied) once main calls app.exit(0).
  ctx.onQuit(() => {
    services.updates?.prepareQuit();
    services.updates?.dispose();
  }, 'updates');
  // In order: deny pending prompts and close the MCP server, stop agents (sessions resumable),
  // git watchers and in-flight git work, extension host, then the database (core.ts dispose()).
  ctx.onQuit(() => services.dispose(), 'services');
  return services;
}
