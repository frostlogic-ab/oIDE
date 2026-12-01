import { join } from 'node:path';
import type { Store } from '@oide/store';
import type { MainContext } from '../context.js';
import { createCoreServices, type Services } from './core.js';
import { electronPlatform, handleArtifactScheme, handleExtensionScheme } from './electron-platform.js';
import { setPreviewHosts } from '../security/hardening.js';
import { TerminalService } from './terminals.js';
import { UpdaterService } from './updater.js';

export type { Services } from './core.js';

/**
 * Seam for domain services. The domain layer lives in `core.ts` and runs in plain Node
 * (test/integration); this wrapper injects the Electron pieces (`electron-platform.ts`):
 * safeStorage, dialogs, notifications, utility processes, the artifact preview protocol and the
 * auto-updater (`updater.ts`, off in dev builds).
 * `opts.store` is the database main opened with recovery prompts (reliability/db-recovery.ts).
 */
export async function createServices(ctx: MainContext, opts: { store?: Store } = {}): Promise<Services> {
  const terminals = new TerminalService({ emit: ctx.emit });
  ctx.onQuit(() => terminals.disposeAll(), 'terminals');
  const services = await createCoreServices({ ctx, platform: electronPlatform(ctx, terminals), terminals, ...(opts.store ? { store: opts.store } : {}) });
  handleArtifactScheme(services.artifacts, (id) => services.artifactNetwork.cspFor(id));
  // ADR 0032: the session's no-network proxy lets exactly the allowed preview hosts through.
  const applyHosts = (hosts: string[]) => void setPreviewHosts(hosts).catch((err: unknown) => ctx.log.warn('preview hosts: proxy update failed', { error: (err as Error).message }));
  applyHosts(services.artifactNetwork.allHosts());
  services.artifactNetwork.onChange(applyHosts);
  handleExtensionScheme((origin) => services.extensions.uiSite(origin));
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
