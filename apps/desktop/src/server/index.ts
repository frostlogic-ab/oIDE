// Must stay the first import: no bare-name program lookup in the cwd on Windows (SEC-01).
import '../main/security/early-env.js';
// Must stay before the rest: silences the node:sqlite ExperimentalWarning before anything loads it.
import '../main/warnings.js';

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openStore, type Store } from '@oide/store';
import type { MainContext } from '../main/context.js';
import { registerDomainHandlers } from '../main/handlers/domain.js';
import { createAgentEventBatcher, createEmitter } from '../main/ipc/emit.js';
import { IpcRouter, ORCHESTRATOR_SENDER } from '../main/ipc/router.js';
import { CrashReports, LogManager, parseLevel, Redactor, runShutdown } from '../main/reliability/index.js';
import { setConfirmOverride } from '../main/security/confirm.js';
import { AllowedRoots } from '../main/security/roots.js';
import { resolveArtifactRequest } from '../main/services/artifact-preview.js';
import { ARTIFACT_CSP, createCoreServices } from '../main/services/core.js';
import { TerminalService } from '../main/services/terminals.js';
import { VaultPush } from '../main/services/vault/push.js';
import { readWebConfig } from './config.js';
import { WebDialogBroker } from './dialogs.js';
import { registerWebHandlers } from './handlers.js';
import { createDesignRenderer } from './design-render.js';
import { createWebServer } from './http.js';
import { webPageCapturer } from './web-capture.js';
import { webPlatform } from './platform.js';
import { PushService } from './push.js';

/**
 * oIDE in a web browser (ADR 0025, docs/wiki/pages/web-mode.md): the same domain services and IPC
 * contract as the desktop app's main process, in plain Node, served over HTTP to the same React
 * renderer. `pnpm --filter @oide/desktop web` builds and runs it; docker-compose.yml runs it behind
 * nginx with HTTP basic auth. Agents are still the user's own `claude` CLI, spawned on this server.
 */

const serverDir = import.meta.dirname;
const config = readWebConfig(process.env, serverDir);
mkdirSync(config.userDataDir, { recursive: true });

const redactor = new Redactor({ paths: { [config.userDataDir]: '<userData>' } });
const logs = new LogManager({ dir: join(config.userDataDir, 'logs'), level: parseLevel(config.logLevel, 'info'), console: true, redactor });
const log = logs.main;
// Crash reports stay off in web mode (no Settings › Privacy toggle reaches a server); the type needs the object.
const crashReports = new CrashReports({ dir: join(config.userDataDir, 'crash-reports'), userDataDir: config.userDataDir, enabled: false, redactor, appVersion: '0.0.0' });

process.on('uncaughtException', (err) => {
  log.error('uncaught exception in the web server', err);
  logs.flush();
});
process.on('unhandledRejection', (reason) => log.error('unhandled rejection in the web server', reason));

function appVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(serverDir, '..', '..', 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

async function start(): Promise<void> {
  const quitHooks: Array<{ name: string; fn: () => void | Promise<void> }> = [];
  let web: ReturnType<typeof createWebServer> | null = null;
  const emit = createEmitter(() => web?.targets() ?? [], log);
  // Events for one window go to the browser tab used last (http.ts keeps which one that is).
  const emitActive = createEmitter(() => {
    const tab = web?.activeTarget();
    return tab ? [tab] : [];
  }, log);
  const roots = new AllowedRoots();
  roots.add(config.userDataDir, 'app-data');

  const ctx: MainContext = {
    isDev: false,
    platform: process.platform,
    appVersion: appVersion(),
    userDataDir: config.userDataDir,
    emit,
    emitActive,
    activeTab: (prefer) => web?.activeTab(prefer) ?? null,
    agentEvents: createAgentEventBatcher(emit),
    roots,
    getWindow: () => null,
    hasWindow: () => !!web?.activeTarget(),
    log,
    onQuit: (fn, name) => quitHooks.push({ name: name ?? `hook ${quitHooks.length + 1}`, fn }),
    reliability: { logs: { dir: logs.dir, channel: (n) => logs.channel(n), agent: (id) => logs.agent(id), fileLoggingOk: () => !logs.fileLoggingDisabled, redactor }, crashReports },
  };

  const broker = new WebDialogBroker({ emit, hasClients: () => (web?.clientCount() ?? 0) > 0, browseRoot: config.browseRoot, startPath: config.startPath });
  // Every security confirmation of main (security/confirm.ts) is asked in the browser.
  setConfirmOverride((opts) => broker.confirm(opts));
  ctx.onQuit(() => broker.cancelAll(), 'dialogs');

  let store: Store;
  try {
    store = openStore(join(config.userDataDir, 'oide.db'), { backupDir: join(config.userDataDir, 'backups') });
  } catch (err) {
    log.error('the database could not be opened', err);
    logs.close();
    process.exit(1);
  }

  const terminals = new TerminalService({ emit });
  ctx.onQuit(() => terminals.disposeAll(), 'terminals');
  // A design's Export › PNG / PDF renders in the server's headless Chromium, when it has one
  // (design-render.ts); it reads the artifact through the same resolver as the preview frames.
  const late: { services?: Awaited<ReturnType<typeof createCoreServices>> } = {};
  const exportArtifactPage = config.chromiumPath
    ? createDesignRenderer({
        chromiumPath: config.chromiumPath,
        noSandbox: config.chromiumNoSandbox,
        resolve: async (url) => {
          if (!late.services) return null;
          const hit = await resolveArtifactRequest(late.services.artifacts, url, existsSync(config.runtimeFile) ? config.runtimeFile : undefined);
          if (!hit) return null;
          return 'body' in hit ? hit : { body: await readFile(hit.file), mime: hit.mime };
        },
        csp: (id) => late.services?.artifactNetwork.cspFor(id) ?? ARTIFACT_CSP,
        hosts: (id) => late.services?.artifactNetwork.hostsFor(id) ?? [],
        log,
      })
    : undefined;
  if (config.chromiumPath) log.info('design export renders in Chromium', { sandbox: !config.chromiumNoSandbox });
  // A research's web_capture opens public pages in the same Chromium, only with its sandbox on (web-capture.ts).
  const webCapturer = webPageCapturer(config, log);
  if (webCapturer) ctx.onQuit(() => webCapturer.close(), 'web capture');
  log.info(webCapturer ? 'research agents can open web pages in Chromium' : 'research agents cannot open web pages: no Chromium, or its sandbox is off');
  // Before the services: the orchestrator can start inside createCoreServices, and its `oide_invoke`, `cards_approve`
  // and `project_status` (ADR 0059) run commands through this same router.
  const router = new IpcRouter({ log, validateOutput: true });
  ctx.invoke = (request) => router.dispatch(request, ORCHESTRATOR_SENDER);
  const { cpuLoad } = config;
  const services = await createCoreServices({ ctx, platform: webPlatform({ config, broker, emit, terminals, log, ...(exportArtifactPage ? { exportArtifactPage } : {}), ...(webCapturer ? { capturePublicPage: webCapturer.capture } : {}) }), terminals, store, ...(cpuLoad !== undefined ? { cpuLoad: () => cpuLoad } : {}) });
  late.services = services;
  ctx.onQuit(() => services.dispose(), 'services');

  const push = new PushService({ devices: store.pushDevices, secrets: services.secrets, kv: store.ui.kv, notifications: () => store.settings.get().agents.notifications, log });
  const vaultPush = new VaultPush({ push, isOpen: (id) => services.vaultAccess.isOpen(id), log });
  services.vaultAccess.onClosed((id) => vaultPush.closed(id));
  services.agents.followVaultWaits(vaultPush, services.vault.status().state === 'locked');
  registerDomainHandlers(router, services, ctx);
  registerWebHandlers(router, { broker, browseRoot: config.browseRoot, startPath: config.startPath, ctx, push });

  web = createWebServer({
    router,
    rendererDir: config.rendererDir,
    runtimeFile: config.runtimeFile,
    artifacts: () => services.artifacts,
    artifactCsp: (id) => services.artifactNetwork.cspFor(id),
    previewDrafts: () => services.previewDrafts,
    extensionUi: (origin) => services.extensions.uiSite(origin),
    openDialogs: () => broker.open(),
    onTab: (id, connected) => {
      services.vaultPerson.tab(id, connected);
      // A lost network too: the page still open on setup only counts as left early.
      if (!connected) services.setup.windowGone(id);
    },
    platform: process.platform,
    allowedHosts: config.allowedHosts,
    designExport: !!exportArtifactPage,
    log,
  });
  ctx.onQuit(() => web?.closeClients(), 'event streams');

  await new Promise<void>((resolveListen, reject) => {
    web!.server.once('error', reject);
    web!.server.listen(config.port, config.host, () => resolveListen());
  });
  log.info('oIDE web server listening', { host: config.host, port: config.port, version: ctx.appVersion });
  console.log(`oIDE is running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}/`);
  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && config.host !== '::1') {
    console.warn('oIDE web: listening beyond loopback. This server has no login of its own; keep it behind an authenticating proxy (docker-compose.yml).');
  }
  setTimeout(() => services.flushNotices(), 2_000).unref();

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('stopping', { signal });
    web?.server.close();
    void runShutdown(quitHooks, { stepMs: 7000, totalMs: 12_000, log }).finally(() => {
      logs.close();
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

start().catch((err: unknown) => {
  log.error('the web server did not start', err);
  console.error(err);
  logs.close();
  process.exit(1);
});
