import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { ExtensionInstructions, ExtensionToolRef, McpServerEntry } from '@oide/agent-core';
import {
  CustomTools,
  DevModeWatcher,
  ExtensionHostClient,
  ExtensionRegistry,
  MarketplaceInstaller,
  McpProxy,
  capabilityList,
  commandSettingValue,
  createHostServices,
  effectiveMcpCommand,
  effectiveToolRisk,
  extensionSecretKey,
  extensionSettingKey,
  ExtensionConflictError,
  loadFromFolder,
  mcpToolName,
  resolveAgentMcpConfig,
  upstreamFrom,
  usesStoredSecret,
  type ConfirmRequest,
  type HostExtension,
  type HostServices,
  type LoadedExtension,
  type ProjectRef,
  type SecretStore as HostSecretStore,
} from '@oide/extension-host';
import { isInside, samePath } from '@oide/git';
import { z } from 'zod';
import { NO_PROJECT_STATE, ProjectStateName, type AgentSpec, type AgentSummary, type ExtensionProjectState, type ExtensionSettingField, type ExtensionSettingValue, type ExtensionUpdate, type InstalledExtension, type MarketplaceEntry, type Technique } from '@oide/protocol';
import { readOideFile, type SecretStore, type Store } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcError } from '../ipc/router.js';
import { confirmNative, confirmOwed, safeDialogText as q } from '../security/confirm.js';
import type { McpTokens } from '../security/mcp-tokens.js';
import { ExtensionDialogs } from './extension-dialogs.js';
import { ExtensionStatuses } from './extension-status.js';
import { clonePanelMessage, extensionOrigin, extensionUrl, panelFrameSrc, type ExtensionUiSite } from './extension-ui.js';
import type { Platform } from './platform.js';
import type { ProjectsService } from './projects.js';

/**
 * The extension host package writes keys like `extension/<name>/<key>` and `custom/<id>/…`; the
 * store's SecretStore only accepts its own namespaces (`ext:`, `mcp:`). This maps one onto the other.
 * What MCP servers need goes to `mcp`, which knows whether it is in the Vault; the secrets of extensions stay in `s`.
 */
export function hostSecretAdapter(s: SecretStore, mcp: HostSecretStore): HostSecretStore {
  const plain: HostSecretStore = {
    get: (k) => s.get(k),
    set: (k, v) => s.set(k, v),
    delete: (k) => void s.delete(k),
  };
  const at = (k: string): [HostSecretStore, string] => (k.startsWith('custom/') ? [mcp, k.replace(/^custom\//, 'mcp:')] : [plain, k.replace(/^extension\//, 'ext:')]);
  return {
    get: (k) => {
      const [store, key] = at(k);
      return store.get(key);
    },
    set: (k, v) => {
      const [store, key] = at(k);
      return store.set(key, v);
    },
    delete: (k) => {
      const [store, key] = at(k);
      return store.delete(key);
    },
    deleteServer: (id) => mcp.deleteServer?.(id),
  };
}

/** Carries a main checkout path that itself contains `${…}` to an extension's MCP server (`computeConfig`). */
const PROJECT_PATH_ENV = 'OIDE_PROJECT_PATH';

/** The built-in code index: its extension, its MCP server and the tool oIDE asks agents to start with. */
const CODE_INDEX = { extension: '@oide/ext-spannercg', server: 'spannercg', tool: 'spannercg_explore' } as const;
/** The project states it sets (`contributes.menus[].when`) in which agents can query the project. */
const CODE_INDEX_READY: ReadonlySet<string | undefined> = new Set(['ready', 'shared']);

export interface AgentExtensionConfig {
  servers: Record<string, McpServerEntry>;
  tools: ExtensionToolRef[];
  env: Record<string, string>;
  /** System prompt text from built-in extensions about their servers above. */
  instructions: ExtensionInstructions[];
  warnings: string[];
}

/** How long changed paths are collected before host code gets them (`ctx.projects.onFilesChanged`). */
export const FILES_BATCH_MS = 500;
/** More changed paths than this in one batch are sent as `paths: null`. */
export const MAX_CHANGED_PATHS = 1000;
/** Turns extensions on for a trusted project (team file). */
const TEAM_FILE = '.oide/extensions.json';

/**
 * Extension registry + marketplace installer + Add custom + loopback MCP proxy + host processes,
 * and the per-agent MCP configuration (`agentConfig`) the supervisor's SettingsProvider uses.
 */
export class ExtensionsService {
  readonly registry: ExtensionRegistry;
  readonly installer: MarketplaceInstaller;
  readonly custom: CustomTools;
  readonly proxy: McpProxy;
  readonly host: ExtensionHostClient | undefined;
  readonly hostSecrets: HostSecretStore;
  /** The extension API as main implements it (also used by Settings › Extensions without host code). */
  readonly hostServices: HostServices;
  /** What extensions report they are doing (`ctx.status`). */
  readonly statuses: ExtensionStatuses;
  private readonly dev: DevModeWatcher;
  private readonly agentSecrets = new Map<string, string>();
  /** Paths changed per project since its last batch; null = too many. */
  private readonly changedFiles = new Map<string, { paths: Set<string> | null; timer: NodeJS.Timeout }>();
  private readonly memo = new Map<string, { at: number; p: Promise<AgentExtensionConfig> }>();

  constructor(
    private readonly o: {
      ctx: MainContext;
      store: Store;
      secrets: SecretStore;
      /** Where the tokens and secret variables of MCP servers are: `SecretStore` or the Vault. */
      mcpTokens: McpTokens;
      /** A custom server was saved or removed: an agent that waited for its token may start now. */
      serversChanged?: () => void;
      platform: Platform;
      projects: ProjectsService;
      agents: { list(): AgentSummary[]; send(agentId: string, text: string): void };
      /** `projectId` lets the host check the extension is on for the artifact's project (SEC-23). */
      readArtifact(id: string): Promise<{ id: string; title: string; kind: string; content: string; version?: number; projectId?: string | undefined }>;
    },
  ) {
    const { ctx, store, platform } = o;
    this.hostSecrets = hostSecretAdapter(o.secrets, o.mcpTokens);
    const projectRef = (id: string): ProjectRef | undefined => {
      const p = o.projects.get(id);
      return p ? { id: p.id, name: p.name, root: p.path, trusted: p.trusted } : undefined;
    };
    this.registry = new ExtensionRegistry({
      repo: { list: () => store.extensions.list(), upsert: (e) => void store.extensions.upsert(e), remove: (id) => void store.extensions.remove(id) },
      projects: {
        project: projectRef,
        read: async (id) => {
          const p = o.projects.get(id);
          if (!p) return null;
          const f = await readOideFile(p.path, 'extensions');
          return f.exists && !f.errors.length ? f.value : null;
        },
      },
      builtinDirs: platform.builtinExtensionDirs,
      onLoadError: (dir, err) => ctx.log.warn('extension failed to load', dir, err.message),
    });
    this.installer = new MarketplaceInstaller({
      extensionsDir: join(ctx.userDataDir, 'extensions'),
      cacheDir: join(ctx.userDataDir, 'marketplace'),
      // Empty by default: the bundled index only, nothing fetched (packages/protocol/src/distribution.ts).
      indexUrl: () => store.settings.get().marketplace.indexUrl,
      ...(platform.bundledIndexPath ? { bundledIndexPath: platform.bundledIndexPath } : {}),
      ...(platform.fetch ? { fetch: platform.fetch } : {}),
    });
    this.custom = new CustomTools({
      repo: { list: () => store.customServers.list(), upsert: (c) => (store.customServers.upsert(c), o.serversChanged?.()), remove: (id) => (store.customServers.remove(id), o.serversChanged?.()) },
      secrets: this.hostSecrets,
      openExternal: (url) => platform.openExternal(url),
      project: projectRef,
      openProjects: () => o.projects.list().map((p) => ({ id: p.id, name: p.name, root: p.path, trusted: p.trusted })),
      confirm: (req) => this.confirmCustom(req),
      confirmOwed,
      ...(platform.fetch ? { fetch: platform.fetch } : {}),
    });
    this.proxy = new McpProxy({
      resolve: async (server) => {
        const s = store.customServers.list().find((x) => x.name === server);
        if (!s || s.transport.kind !== 'http') return undefined;
        return upstreamFrom(s.transport.url, this.custom.tokenSource(s));
      },
      ...(platform.fetch ? { fetch: platform.fetch } : {}),
    });
    this.statuses = new ExtensionStatuses({
      extension: (name) => this.registry.getByName(name),
      isEnabledFor: (ext, projectId) => this.registry.isEnabledFor(ext, projectId),
      project: (id) => o.projects.get(id),
      host: () => this.host,
      changed: (e) => ctx.emit('extensions.statusChanged', e),
    });
    const settingsKv = store.ui.kv;
    const dialogs = new ExtensionDialogs({ ctx, extension: (name) => this.registry.getByName(name), openExternal: (url) => platform.openExternal(url), web: platform.web === true });
    const base = createHostServices({
      extension: (name) => this.registry.getByName(name),
      isEnabledFor: (ext, projectId) => this.registry.isEnabledFor(ext, projectId),
      settings: { get: (k) => settingsKv.get(`ext-setting:${k}`), set: (k, v) => settingsKv.set(`ext-setting:${k}`, v) },
      secrets: this.hostSecrets,
      listAgents: () =>
        o.agents.list().map((a) => ({
          id: a.id,
          projectId: a.projectId,
          title: a.title,
          status: a.status,
          model: a.model,
          ...(a.branch ? { branch: a.branch } : {}),
          ...(a.worktreePath ? { worktreePath: a.worktreePath } : {}),
        })),
      listProjects: () => o.projects.list().map((p) => ({ id: p.id, name: p.name, path: p.path, trusted: p.trusted })),
      postMessage: (agentId, text) => o.agents.send(agentId, text),
      openPanel: (ext, panelId, opts) => this.openPanel(ext, panelId, opts),
      postPanelMessage: (ext, panelId, data) => this.postPanelMessage(ext, panelId, data),
      setProjectState: (ext, projectId, state) => this.setProjectState(ext, projectId, state),
      readArtifact: (id) => o.readArtifact(id),
      confirm: (ext, options, signal) => dialogs.confirm(ext, options, signal),
      openExternal: (url) => dialogs.openExternal(url),
      setStatus: (ext, status) => this.statuses.set(ext, status),
      clearStatus: (ext, projectId) => this.statuses.clear(ext, projectId),
      log: (ext, level, message) => (level === 'error' ? ctx.log.error : level === 'warn' ? ctx.log.warn : ctx.log.debug)(`[ext ${ext}]`, message),
    });
    this.hostServices = {
      ...base,
      settingsSet: async (name, key, value) => {
        await base.settingsSet(name, key, value);
        const rec = this.registry.getByName(name);
        if (rec) ctx.emit('extensions.settingChanged', { id: rec.id, key });
      },
    };
    this.host = platform.forkHost
      ? new ExtensionHostClient({
          fork: platform.forkHost,
          ...(platform.hostEntry ? { entry: platform.hostEntry } : {}),
          services: this.hostServices,
        })
      : undefined;
    this.dev = new DevModeWatcher({
      onReload: async ({ extension }) => {
        await this.host?.restart(extension.name, this.hostExtension(extension));
        ctx.emit('notify', { level: 'info', message: `Reloaded ${extension.displayName}. New agents get its changed tools.` });
      },
    });
  }

  async start(): Promise<void> {
    await this.registry.load();
    await this.proxy.start();
    this.registry.onChange((list) => {
      this.memo.clear();
      this.o.ctx.emit('extensions.changed', list);
      this.syncHost();
      this.projectsChanged();
      void this.statuses.extensionsChanged();
    });
    this.o.projects.onListChanged(() => this.projectsChanged());
    this.host?.onState((s) => void this.statuses.hostState(s));
    this.host?.onState((s) => this.o.ctx.emit('extensions.hostState', { name: s.name, state: s.state, panelIds: s.panelIds, ...(s.error ? { error: s.error } : {}) }));
    this.syncHost();
    for (const e of this.registry.list()) if (e.source === 'folder' && e.devMode) this.tryWatch(e);
  }

  private tryWatch(e: InstalledExtension): void {
    try {
      this.dev.watch(e);
    } catch (err) {
      this.o.ctx.log.warn('developer mode watch failed', e.name, err);
    }
  }

  private hostExtension(e: InstalledExtension): HostExtension | undefined {
    const l = this.registry.resolved(e.id);
    if (!l?.main) return undefined;
    return {
      name: e.name,
      version: e.version,
      dir: l.dir,
      storagePath: this.storagePath(e.name),
      main: l.main,
      activation: l.activation,
      panelIds: l.panels.map((p) => p.id),
      commandIds: l.manifest.oide.contributes.commands.map((c) => c.id),
      deployTargetIds: l.manifest.oide.contributes.deployTargets.map((d) => d.id),
    };
  }

  /** `ctx.extension.storagePath`: one folder per extension name (hashed, so no two names share one on any file system). */
  private storagePath(name: string): string {
    const label = name.replace(/^@/, '').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 60);
    return join(this.o.ctx.userDataDir, 'extension-data', `${label}-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`);
  }

  private projectsChanged(): void {
    void this.host?.dispatchProjectsChanged();
  }

  /**
   * The checkout watcher saw a change (`GitService.onCheckoutChange`). Only the main checkout of a trusted
   * project counts (SEC-03); paths go to host code in batches, relative to the project folder.
   */
  checkoutChanged(path: string, projectId: string, paths: string[] | null): void {
    if (!this.host) return;
    const project = this.o.projects.get(projectId);
    if (!project?.trusted || !samePath(project.path, path)) return;
    let batch = this.changedFiles.get(projectId);
    if (batch?.paths === null) return;
    const changed = paths && this.relativePaths(project.path, projectId, paths);
    if (changed?.length === 0) return;
    if (!batch) {
      batch = { paths: new Set(), timer: setTimeout(() => this.flushFiles(projectId), FILES_BATCH_MS) };
      this.changedFiles.set(projectId, batch);
    }
    for (const p of changed ?? []) batch.paths?.add(p);
    if (!changed || (batch.paths?.size ?? 0) > MAX_CHANGED_PATHS) batch.paths = null;
  }

  private flushFiles(projectId: string): void {
    const batch = this.changedFiles.get(projectId);
    this.changedFiles.delete(projectId);
    // Trust may have been taken back, or the project removed, since the change.
    if (!batch || !this.o.projects.get(projectId)?.trusted) return;
    // The team file turns extensions on and off for the project.
    if (!batch.paths || batch.paths.has(TEAM_FILE)) this.projectsChanged();
    void this.host?.dispatchFilesChanged({ projectId, paths: batch.paths && [...batch.paths] }).catch((err: unknown) => this.o.ctx.log.warn('file changes did not reach extensions', err));
  }

  /**
   * `paths` relative to the project folder with `/`; null when one cannot be placed in it. Paths of another
   * project, an agent's worktree or oIDE's own data that sit inside this folder are not this project's files.
   */
  private relativePaths(root: string, projectId: string, paths: string[]): string[] | null {
    const foreign = [this.o.ctx.userDataDir, ...this.o.projects.list().flatMap((p) => (p.id === projectId ? [] : [p.path])), ...this.o.agents.list().flatMap((a) => (a.worktreePath ? [a.worktreePath] : []))].filter((dir) => isInside(root, dir) && !samePath(root, dir));
    let real: string | undefined;
    const out: string[] = [];
    for (const p of paths) {
      let rel = within(root, p);
      // macOS reports the real path of a project opened through a link.
      if (rel === null) rel = within((real ??= realPath(root)), p);
      if (rel === null) return null;
      if (rel && !foreign.some((dir) => isInside(dir, join(root, rel)))) out.push(rel);
    }
    return out;
  }

  /** Host code runs only for extensions that are on somewhere (globally or in a project). */
  private syncHost(): void {
    if (!this.host) return;
    const list = this.registry
      .list()
      .filter((e) => e.enabledGlobally || e.enabledProjects.length > 0)
      .map((e) => this.hostExtension(e))
      .filter((x): x is HostExtension => !!x);
    this.host.setExtensions(list);
    // One turned on just now does not wait for the next start of oIDE.
    void this.host.activateStopped('onStartup');
  }

  installed(): InstalledExtension[] {
    return this.registry.list();
  }

  /** Ids of the extensions on for a project, the same ones `agentConfig` starts from. */
  async enabledFor(projectId: string): Promise<string[]> {
    return (await this.registry.enabledFor(projectId)).map((e) => e.id);
  }

  async index(refresh: boolean): Promise<MarketplaceEntry[]> {
    return (await this.installer.getIndex({ refresh })).index.extensions;
  }

  async install(name: string, version?: string): Promise<InstalledExtension> {
    const r = await this.installer.install(name, version).catch((err: Error) => {
      throw new IpcError(err.message, 'install_failed');
    });
    for (const w of r.warnings) this.o.ctx.emit('notify', { level: 'warning', message: `${r.record.displayName}: ${w}` });
    return this.addRecord(r.record, r.loaded);
  }

  /** registry.add, with a name taken by another source refused as a conflict (SEC-13). */
  private async addRecord(record: InstalledExtension, loaded: LoadedExtension): Promise<InstalledExtension> {
    try {
      return await this.registry.add(record, loaded);
    } catch (err) {
      if (err instanceof ExtensionConflictError) throw new IpcError(err.message, 'conflict');
      throw err;
    }
  }

  async uninstall(id: string): Promise<void> {
    const prev = this.registry.get(id);
    if (!prev) throw new IpcError(`Unknown extension ${id}`, 'not_found');
    if (prev.source === 'builtin') throw new IpcError(`${prev.displayName} is built in; turn it off instead.`, 'forbidden');
    this.dev.unwatch(id);
    await this.host?.stop(prev.name);
    await this.registry.remove(id);
    await this.installer.removeFiles(prev);
    // Its own files go too: another extension of this name must not inherit them (SEC-13).
    await rm(this.storagePath(prev.name), { recursive: true, force: true, maxRetries: 3 }).catch((err: unknown) => this.o.ctx.log.warn("could not delete an extension's data folder", err));
    // `ext:<name>/` with the slash: removing `foo` must not delete `foo-bar`'s secrets.
    for (const k of this.o.secrets.keys(`ext:${prev.name}/`)) this.o.secrets.delete(k);
    this.o.store.ui.kv.delete(runConfirmedKey(id));
    this.o.store.ui.kv.delete(projectStatesKey(prev.name));
  }

  async setEnabled(id: string, enabled: boolean, projectId?: string): Promise<InstalledExtension> {
    const ext = this.registry.get(id);
    if (!ext) throw new IpcError(`Unknown extension ${id}`, 'not_found');
    if (enabled) await this.confirmFirstRun(ext);
    return this.registry.setEnabled(id, enabled, projectId);
  }

  /** Unreviewed (folder or git), and not turned on from this folder before: turning it on asks. */
  private firstRun(ext: InstalledExtension): boolean {
    return (ext.source === 'folder' || ext.source === 'git') && this.o.store.ui.kv.get<string>(runConfirmedKey(ext.id)) !== ext.path;
  }

  /** `setEnabled` opens its question for this extension. */
  setEnabledAsks(id: string, enabled: boolean): boolean {
    const ext = this.registry.get(id);
    return !!ext && enabled && this.firstRun(ext);
  }

  /**
   * SEC-06 / SEC-07: the first time an unreviewed (folder or git) extension is turned on, main asks
   * natively and shows what will run. The answer is remembered for that extension and folder.
   */
  private async confirmFirstRun(ext: InstalledExtension): Promise<void> {
    if (!this.firstRun(ext) && !confirmOwed()) return;
    const l = this.registry.resolved(ext.id);
    const runs: string[] = [];
    // SEC-31: every value from the extension is escaped, so it cannot add or hide lines in the dialog.
    if (l?.main) runs.push(`Host code: ${q(relative(l.dir, l.main))} (runs in oIDE as soon as it is on)`);
    for (const [name, s] of Object.entries(l?.mcpServers ?? {})) {
      // `${setting:<key>}`: show the program that would run now (stored value, else the default) and where it comes from.
      const cmd = s.commandSetting === undefined ? s.command : effectiveMcpCommand(s, this.storedSetting(ext.name, s.commandSetting));
      const from = s.commandSetting === undefined ? '' : `; the program comes from its setting ${q(s.commandSetting, { max: 80 })}`;
      const line = cmd === undefined ? `the program in its setting, which is empty, with ${q(commandLine('…', s.args))}` : q(commandLine(cmd, s.args));
      runs.push(`MCP server "${q(name, { max: 80 })}": ${line} (agents start it${from})`);
    }
    for (const lang of l?.languages ?? []) runs.push(`Language server for ${q(lang.id, { max: 80 })}: ${q(commandLine(lang.command, lang.args))}`);
    const caps = l ? capabilityList(l.manifest).map((c) => q(c)) : [];
    const ok = await confirmNative(this.o.ctx, {
      title: 'Turn on unreviewed extension?',
      message: `Turn on ${q(ext.displayName, { max: 80 })}? Its code has not been reviewed.`,
      detail: [
        `${q(ext.name)} ${q(ext.version)}, from ${ext.source === 'git' ? 'a git repository' : 'a folder'}: ${q(ext.path)}`,
        '',
        runs.length ? 'It will run as you, with full access to your files, network and programs:' : 'It has no host code or servers; only its panels load.',
        ...runs.map((r) => `- ${r}`),
        '',
        caps.length ? `Declared capabilities (not enforced): ${caps.join(', ')}` : 'Declared capabilities: none (not enforced either way).',
        'Its tools always ask before they run.',
      ].join('\n'),
      confirmLabel: 'Turn on',
      danger: true,
    });
    if (!ok) throw new IpcError(`${ext.displayName} was not turned on.`, 'forbidden');
    this.o.store.ui.kv.set(runConfirmedKey(ext.id), ext.path);
  }

  /** The native confirmation behind CustomTools (probe, stdio save, import, pre-allowed tools). */
  private async confirmCustom(req: ConfirmRequest): Promise<boolean> {
    const stdio = req.servers.filter((s) => s.command !== undefined);
    const lines: string[] = [];
    for (const s of req.servers) {
      if (s.command !== undefined) {
        lines.push(`${q(s.name, { max: 80 })}: ${q(commandLine(s.command, s.args ?? []))}`);
        if (s.envKeys?.length) lines.push(`  Environment variables: ${s.envKeys.map((k) => q(k)).join(', ')}`);
      } else if (s.url) lines.push(`${q(s.name, { max: 80 })}: ${q(s.url)}`);
      if (s.preAllowed.length) lines.push(`  Runs without asking: ${s.preAllowed.map((t) => q(t)).join(', ')}`);
    }
    const what =
      req.kind === 'probe'
        ? 'oIDE starts it once now, as you, to list its tools.'
        : stdio.length
          ? 'Every new agent in the chosen projects starts it, as you, with full access to your files and network.'
          : 'Agents will call these tools without a permission prompt.';
    const message =
      req.kind === 'probe'
        ? 'Run this command to list its tools?'
        : stdio.length
          ? `Let agents run ${stdio.length === 1 ? 'this command' : `these ${stdio.length} commands`}?`
          : 'Let agents call these tools without asking?';
    return confirmNative(this.o.ctx, {
      title: req.kind === 'probe' ? 'Run a local command?' : 'Add custom tools?',
      message,
      detail: [...lines, '', what, 'Only continue if you entered or chose this yourself.'].join('\n'),
      confirmLabel: req.kind === 'probe' ? 'Run' : 'Add',
      danger: stdio.length > 0,
    });
  }

  /** Per-tool on/off. Off tools go to `--disallowedTools` for new agents. */
  async setToolEnabled(id: string, tool: string, enabled: boolean, server?: string): Promise<InstalledExtension> {
    if (!this.registry.get(id)) throw new IpcError(`Unknown extension ${id}`, 'not_found');
    let full = tool.startsWith('mcp__') ? tool : undefined;
    if (!full) {
      const hit = this.registry.resolved(id)?.tools.find((t) => t.tool === tool && (!server || t.server === server));
      if (!hit) throw new IpcError(`${id} has no tool ${tool}`, 'not_found');
      full = mcpToolName(hit.server, hit.tool);
    }
    return this.registry.setToolEnabled(id, full, enabled);
  }

  async addFromFolder(dir: string, devMode: boolean): Promise<InstalledExtension> {
    let r;
    try {
      r = loadFromFolder(dir, { devMode });
    } catch (err) {
      throw new IpcError((err as Error).message, 'invalid_extension');
    }
    const rec = await this.addRecord(r.record, r.loaded);
    if (rec.devMode) this.tryWatch(rec);
    return rec;
  }

  /** SEC-06: nothing is cloned until the user confirms this URL natively. */
  async addFromGit(url: string): Promise<InstalledExtension> {
    const ok = await confirmNative(this.o.ctx, {
      title: 'Add an extension from git?',
      message: 'Download this unreviewed extension?',
      detail: `${q(url)}\n\noIDE clones the repository without running anything. Its code has not been reviewed; oIDE asks again before any of it runs, when you turn it on.`,
      confirmLabel: 'Download',
    });
    if (!ok) throw new IpcError('Cancelled: nothing was downloaded.', 'forbidden');
    const r = await this.installer.installFromGit(url).catch((err: Error) => {
      throw new IpcError(err.message, 'install_failed');
    });
    return this.addRecord(r.record, r.loaded);
  }

  updates(): Promise<ExtensionUpdate[]> {
    return this.installer.checkUpdates(this.registry.list());
  }

  /** Update one marketplace extension; refused without consent when it adds tools or capabilities. */
  async update(id: string, consent: boolean): Promise<InstalledExtension> {
    const cur = this.registry.get(id);
    if (!cur) throw new IpcError(`Unknown extension ${id}`, 'not_found');
    const [u] = await this.installer.checkUpdates([cur]);
    if (!u) throw new IpcError(`${cur.displayName} is up to date`, 'not_found');
    if (u.needsConsent && !consent) throw new IpcError(`Updating ${cur.displayName} adds tools or capabilities; confirm to continue.`, 'consent_required');
    const r = await this.installer.install(cur.name, u.to).catch((err: Error) => {
      throw new IpcError(err.message, 'install_failed');
    });
    const next: InstalledExtension = {
      ...r.record,
      enabledGlobally: cur.enabledGlobally,
      enabledProjects: cur.enabledProjects,
      disabledProjects: cur.disabledProjects,
      disabledTools: cur.disabledTools,
    };
    await this.host?.stop(cur.name);
    const saved = await this.registry.add(next, r.loaded);
    if (cur.path !== next.path) await this.installer.removeFiles(cur);
    return saved;
  }

  async runCommand(commandId: string, args: unknown[]): Promise<unknown> {
    if (!this.host) throw new IpcError('Extension host code is not available in this build', 'unavailable');
    try {
      return await this.host.runCommand(commandId, args);
    } catch (err) {
      throw new IpcError((err as Error).message, 'command_failed');
    }
  }

  // ---------------------------------------------------------------- per-agent MCP config

  /**
   * Extension and custom MCP servers for one agent: the servers for its mcp.json, the tool refs
   * (risk labels → --allowedTools / --disallowedTools) and the env secrets for `${VAR}` placeholders.
   * `spec.extensions` narrows the extensions on for the project to those ids. Empty means all of them, or
   * none when `spec.extensionsOnly` is set. Custom servers are not extensions: neither field narrows them.
   */
  agentConfig(spec: AgentSpec, agentId: string): Promise<AgentExtensionConfig> {
    const hit = this.memo.get(agentId);
    if (hit && Date.now() - hit.at < 5_000) return hit.p;
    const p = this.computeConfig(spec, agentId);
    this.memo.set(agentId, { at: Date.now(), p });
    // The Vault was locked, say: the next try must not get this failure again.
    p.catch(() => this.memo.get(agentId)?.p === p && this.memo.delete(agentId));
    return p;
  }

  /** A token or a secret variable of an MCP server that this agent gets is in the locked Vault. */
  secretIsLocked(spec: AgentSpec): boolean {
    const trusted = this.o.projects.get(spec.projectId)?.trusted ?? false;
    return this.o.store.customServers.list().some((s) => usesStoredSecret(s, spec.projectId, trusted) && this.o.mcpTokens.isLocked(s.id));
  }

  private async computeConfig(spec: AgentSpec, agentId: string): Promise<AgentExtensionConfig> {
    const project = this.o.projects.get(spec.projectId);
    let enabled = await this.registry.enabledFor(spec.projectId);
    if (spec.extensionsOnly || spec.extensions.length) enabled = enabled.filter((e) => spec.extensions.includes(e.id));
    const extensions = enabled.flatMap((record) => {
      const loaded = this.registry.resolved(record.id);
      return loaded ? [{ record, loaded }] : [];
    });
    const customServers = this.o.store.customServers.list();
    let secret = this.agentSecrets.get(agentId);
    if (!secret) {
      secret = this.proxy.issueAgentSecret(agentId, []);
      this.agentSecrets.set(agentId, secret);
    }
    // `${project.path}`: always the main checkout from oIDE's own project list, also for an agent in a worktree. The
    // CLIs expand `${…}` in their MCP config, so a folder with that in its name goes in through a variable instead.
    const viaEnv = project?.path.includes('${') ?? false;
    // Before anything is read: what cannot be logged is not used. The proxy's requests later are not logged one by one.
    const agent = { id: agentId, name: this.o.agents.list().find((a) => a.id === agentId)?.title ?? spec.title };
    for (const s of customServers) if (usesStoredSecret(s, spec.projectId, project?.trusted ?? false)) this.o.mcpTokens.startedWith(s.id, agent);
    const cfg = await resolveAgentMcpConfig({
      projectId: spec.projectId,
      ...(project ? { projectPath: viaEnv ? `\${${PROJECT_PATH_ENV}}` : project.path } : {}),
      extensions,
      customServers,
      projectTrusted: project?.trusted ?? false,
      proxy: this.proxy.routeFor(secret),
      secretStore: this.hostSecrets,
      // `"command": "${setting:<key>}"`: the value from Settings › Extensions, else the declared default.
      settingsGet: (name, key) => this.storedSetting(name, key),
    });
    // SEC-10: this agent's proxy secret opens only the remote servers in its own config.
    const proxied = Object.entries(cfg.mcpServers)
      .filter(([name, s]) => s.type === 'http' && s.url === this.proxy.urlFor(name))
      .map(([name]) => name);
    this.proxy.setAgentServers(agentId, proxied);
    const servers: Record<string, McpServerEntry> = {};
    for (const [name, s] of Object.entries(cfg.mcpServers)) {
      servers[name] = s.type === 'stdio' ? { type: 'stdio', command: s.command, args: s.args, ...(s.env ? { env: s.env } : {}), ...(s.alwaysLoad ? { alwaysLoad: true } : {}) } : { type: 'http', url: s.url, ...(s.headers ? { headers: s.headers } : {}) };
    }
    const tools: ExtensionToolRef[] = [];
    for (const { record, loaded } of extensions) {
      const off = new Set(record.disabledTools);
      // SEC-15: folder and git extensions cannot pre-allow their own tools by labelling them `read`.
      for (const t of loaded.tools) tools.push({ server: t.server, tool: t.tool, risk: effectiveToolRisk(record, t.risk), enabled: !off.has(mcpToolName(t.server, t.tool)) });
    }
    for (const s of customServers) {
      if (!(s.name in servers) && !(s.savedTo === 'project-mcp-json' && project?.trusted)) continue;
      for (const t of s.tools) tools.push({ server: s.name, tool: t.name, risk: t.risk, enabled: t.enabled });
    }
    for (const w of cfg.warnings) this.o.ctx.log.warn('[mcp config]', w);
    // SpannerCG's text says the index is ready and to start with its explore tool: only where both are true.
    const codeIndex = enabled.some((e) => this.canExplore(e, spec.projectId));
    const instructions = cfg.instructions.filter((i) => i.server !== CODE_INDEX.server || codeIndex);
    const env = project && viaEnv ? { ...cfg.env, [PROJECT_PATH_ENV]: project.path } : cfg.env;
    return { servers, tools, env, instructions, warnings: cfg.warnings };
  }

  /** `e` is SpannerCG, its explore tool is not turned off, and the project's index can be queried now (not while it is `busy`). */
  private canExplore(e: InstalledExtension, projectId: string): boolean {
    return e.name === CODE_INDEX.extension && !e.disabledTools.includes(mcpToolName(CODE_INDEX.server, CODE_INDEX.tool)) && CODE_INDEX_READY.has(this.statesOf(e.name)[projectId]);
  }

  /**
   * Whether an agent of the project gets `spannercg_explore` and can query the project with it. `allowed`: the only
   * extension ids the agent may use (Autopilot's own list), undefined for every one that is on.
   */
  async codeIndexReady(projectId: string, allowed?: readonly string[]): Promise<boolean> {
    return (await this.registry.enabledFor(projectId)).some((e) => (!allowed || allowed.includes(e.id)) && this.canExplore(e, projectId));
  }

  // ---------------------------------------------------------------- extension UI contributions

  /** Same rule as host code (`syncHost`): UI loads only for extensions that are on somewhere. */
  private onSomewhere(e: InstalledExtension): boolean {
    return e.enabledGlobally || e.enabledProjects.length > 0;
  }

  private uiExtension(name: string): { record: InstalledExtension; loaded: LoadedExtension } {
    const record = this.registry.getByName(name);
    const loaded = record && this.onSomewhere(record) ? this.registry.resolved(record.id) : undefined;
    if (!record || !loaded) throw new IpcError(`Extension ${name} is not installed or not on`, 'not_found');
    return { record, loaded };
  }

  /** `oide-ext://` lookup for the protocol handler. */
  uiSite(origin: string): ExtensionUiSite | undefined {
    for (const e of this.registry.list()) {
      if (!this.onSomewhere(e) || extensionOrigin(e.name) !== origin) continue;
      const l = this.registry.resolved(e.id);
      return l ? { name: e.name, dir: l.dir, frameSrc: panelFrameSrc(l.manifest.oide.capabilities.network) } : undefined;
    }
    return undefined;
  }

  /** URL of a panel or artifact viewer entry. */
  uiUrl(extension: string, kind: 'panel' | 'artifactType', id: string): { url: string } {
    const { loaded } = this.uiExtension(extension);
    const entry = kind === 'panel' ? loaded.panels.find((p) => p.id === id)?.entry : loaded.artifactTypes.find((a) => a.id === id)?.entry;
    const url = entry ? extensionUrl(extension, loaded.dir, entry) : null;
    if (!url) throw new IpcError(`${extension} has no ${kind === 'panel' ? 'panel' : 'artifact type'} ${id}`, 'not_found');
    return { url };
  }

  /** A panel iframe posted data (through the renderer's bridge): forward it to that extension's host code only. */
  async panelMessage(extension: string, panelId: string, data: unknown): Promise<void> {
    const { loaded } = this.uiExtension(extension);
    if (!loaded.panels.some((p) => p.id === panelId)) throw new IpcError(`${extension} has no panel ${panelId}`, 'not_found');
    const c = clonePanelMessage(data);
    if (!c.ok) throw new IpcError(c.error, 'invalid_input');
    await this.host?.sendPanelMessage(extension, panelId, c.value);
  }

  /** `ctx.panels.open` from host code. An agent id is kept only for agents in projects where the extension is on. */
  private async openPanel(extension: string, panelId: string, opts: { agentId?: string; projectId?: string }): Promise<void> {
    const record = this.registry.getByName(extension);
    if (!record) return;
    const out: { extension: string; panelId: string; agentId?: string; projectId?: string } = { extension, panelId };
    const agent = opts.agentId ? this.o.agents.list().find((a) => a.id === opts.agentId) : undefined;
    if (agent && (await this.registry.isEnabledFor(record, agent.projectId))) {
      out.agentId = agent.id;
      out.projectId = agent.projectId;
    } else if (opts.projectId && (await this.registry.isEnabledFor(record, opts.projectId))) out.projectId = opts.projectId;
    // Opens in one window (the one the user used last), not in every open window.
    (this.o.ctx.emitActive ?? this.o.ctx.emit)('extensions.panelOpen', out);
  }

  /** `ctx.panels.postMessage` from host code: to the renderer, which posts it into that panel's iframes. */
  private postPanelMessage(extension: string, panelId: string, data: unknown): void {
    const c = clonePanelMessage(data);
    if (!c.ok) throw new Error(c.error);
    this.o.ctx.emit('extensions.panelMessage', { extension, panelId, data: c.value });
  }

  /** Settings › Extensions fields. Secret values stay in the keychain; only `hasValue` crosses IPC. */
  async settingsFor(id: string): Promise<ExtensionSettingField[]> {
    const rec = this.registry.get(id);
    if (!rec) throw new IpcError(`Unknown extension ${id}`, 'not_found');
    const kv = this.o.store.ui.kv;
    const out: ExtensionSettingField[] = [];
    for (const [key, decl] of Object.entries(rec.manifest.oide.contributes.settings)) {
      const def = ['string', 'number', 'boolean'].includes(typeof decl.default) ? (decl.default as string | number | boolean) : undefined;
      const field: ExtensionSettingField = { key, type: decl.type, secret: decl.secret, hasValue: false, ...(decl.description ? { description: decl.description } : {}), ...(def !== undefined ? { default: def } : {}) };
      if (decl.secret) {
        field.hasValue = (await this.hostSecrets.get(extensionSecretKey(rec.name, key))) !== undefined;
      } else {
        const v = kv.get<unknown>(`ext-setting:${extensionSettingKey(rec.name, key)}`);
        if (v !== undefined && v !== null && typeof v === decl.type) {
          field.value = v as string | number | boolean;
          field.hasValue = true;
        }
      }
      out.push(field);
    }
    return out;
  }

  /** A non-secret extension setting as a person stored it (Settings › Extensions), without the declared default. */
  private storedSetting(name: string, key: string): unknown {
    return this.o.store.ui.kv.get<unknown>(`ext-setting:${extensionSettingKey(name, key)}`) ?? undefined;
  }

  /** The extension and the declared setting a value is for; throws when the value cannot be saved. */
  private settingFor(id: string, key: string, value: ExtensionSettingValue) {
    const rec = this.registry.get(id);
    if (!rec) throw new IpcError(`Unknown extension ${id}`, 'not_found');
    const decl = rec.manifest.oide.contributes.settings[key];
    if (!decl) throw new IpcError(`${rec.displayName} has no setting ${key}`, 'not_found');
    if (value !== null && typeof value !== decl.type) throw new IpcError(`${key} must be a ${decl.type}`, 'invalid_input');
    if (typeof value === 'string' && value.length > 10_000) throw new IpcError(`${key} is too long`, 'invalid_input');
    return { rec, decl };
  }

  /** `setSetting` opens its question for this value (it names an MCP server's program). Throws when it cannot be saved. */
  setSettingAsks(id: string, key: string, value: ExtensionSettingValue): boolean {
    const { rec } = this.settingFor(id, key, value);
    return typeof value === 'string' && value.trim() !== '' && this.newProgram(rec, key, value) !== undefined;
  }

  async setSetting(id: string, key: string, value: ExtensionSettingValue): Promise<void> {
    const { rec, decl } = this.settingFor(id, key, value);
    if (typeof value === 'string' && value.trim()) await this.confirmCommandSetting(rec, key, value);
    try {
      await this.hostServices.settingsSet(rec.name, key, value);
    } catch (err) {
      throw new IpcError((err as Error).message, decl.secret ? 'secure_storage_unavailable' : 'invalid_input');
    }
  }

  /** The program a changed value makes agents start and the MCP servers that start it; undefined when it changes none. */
  private newProgram(rec: InstalledExtension, key: string, value: string) {
    const servers = Object.entries(this.registry.resolved(rec.id)?.mcpServers ?? {}).filter(([, s]) => s.commandSetting === key);
    if (!servers.length) return undefined;
    const cmd = commandSettingValue(value);
    if (cmd === undefined) throw new IpcError(`${key} must be a program name or an absolute path`, 'invalid_input');
    const cur = this.storedSetting(rec.name, key);
    return typeof cur === 'string' && cur.trim() === cmd ? undefined : { servers, cmd };
  }

  /**
   * SEC-07: a setting that names an MCP server's program (`"command": "${setting:<key>}"`) decides what every
   * new agent starts, like the CLI path. A changed, non-empty value needs a native confirmation showing it;
   * a relative path is refused (it would resolve in the agent's worktree).
   */
  private async confirmCommandSetting(rec: InstalledExtension, key: string, value: string): Promise<void> {
    const program = this.newProgram(rec, key, value);
    if (!program) return;
    const { servers, cmd } = program;
    const ok = await confirmNative(this.o.ctx, {
      title: 'Use this program for agents?',
      message: `Every new agent in a project where ${q(rec.displayName, { max: 80 })} is on will start this program as its MCP server ${servers.map(([n]) => `"${q(n, { max: 80 })}"`).join(', ')}.`,
      detail: `${q(cmd)}\n\nSetting ${q(key, { max: 80 })}. Only continue if you typed or chose this path yourself.`,
      confirmLabel: 'Use this program',
      danger: true,
    });
    if (!ok) throw new IpcError(`${key} was not changed.`, 'forbidden');
  }

  /** `contributes.techniques` of extensions on for `projectId` (or on anywhere), as read-only techniques. */
  async techniques(projectId?: string): Promise<Technique[]> {
    const list = projectId ? await this.registry.enabledFor(projectId) : this.registry.list().filter((e) => this.onSomewhere(e));
    return list.flatMap((e) =>
      e.manifest.oide.contributes.techniques.map((t) => ({
        id: extensionTechniqueId(e.name, t.id),
        name: t.name,
        description: `From ${e.displayName}`,
        text: t.text,
        placement: t.placement,
        builtIn: false,
        enabledByDefault: false,
        scope: 'global' as const,
        extension: e.displayName,
      })),
    );
  }

  /** Review: run a deploy target's host code with the agent and its worktree. */
  async runDeployTarget(extension: string, targetId: string, agentId: string): Promise<unknown> {
    const agent = this.o.agents.list().find((a) => a.id === agentId);
    if (!agent) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    const rec = this.registry.getByName(extension);
    if (!rec || !(await this.registry.isEnabledFor(rec, agent.projectId))) throw new IpcError(`${extension} is not on for this project`, 'forbidden');
    const target = rec.manifest.oide.contributes.deployTargets.find((d) => d.id === targetId);
    if (!target) throw new IpcError(`${rec.displayName} has no deploy target ${targetId}`, 'not_found');
    if (!this.host) throw new IpcError('Extension host code is not available in this build', 'unavailable');
    try {
      return await this.host.runDeployTarget(rec.name, targetId, {
        agentId: agent.id,
        projectId: agent.projectId,
        title: agent.title,
        ...(agent.branch ? { branch: agent.branch } : {}),
        ...(agent.baseRef ? { baseRef: agent.baseRef } : {}),
        ...(agent.worktreePath ? { worktreePath: agent.worktreePath } : {}),
      });
    } catch (err) {
      throw new IpcError((err as Error).message, 'command_failed');
    }
  }

  /** Projects sidebar right-click menu: run a `contributes.menus` project command for one project (see `runProjectMenuCommand`). */
  runProjectCommand(commandId: string, projectId: string, report?: ProjectCommandReport): Promise<unknown> {
    return runProjectMenuCommand(
      {
        extensions: () => this.registry.list(),
        isEnabledFor: (ext, id) => this.registry.isEnabledFor(ext, id),
        project: (id) => this.o.projects.get(id),
        host: this.host,
        ...(report ? { report } : {}),
      },
      commandId,
      projectId,
    );
  }

  /** The state extensions gave projects (`contributes.menus[].when`), stored so the menu is right before host code starts. */
  projectStates(): ExtensionProjectState[] {
    return this.registry.list().flatMap((e) => Object.entries(this.statesOf(e.name)).map(([projectId, state]) => ({ extension: e.name, projectId, state })));
  }

  private statesOf(extension: string): Record<string, string> {
    return this.o.store.ui.kv.get(projectStatesKey(extension), ProjectStates) ?? {};
  }

  /** `ctx.menus.setProjectState`, after the host services checked the name and that the extension is on. `none` is stored as no state. */
  private setProjectState(extension: string, projectId: string, state: string): void {
    if (!this.o.projects.get(projectId)) throw new Error(`${extension} is not on for this project`);
    const { [projectId]: prev = NO_PROJECT_STATE, ...rest } = this.statesOf(extension);
    if (prev === state) return;
    this.o.store.ui.kv.set(projectStatesKey(extension), state === NO_PROJECT_STATE ? rest : { ...rest, [projectId]: state });
    this.o.ctx.emit('extensions.projectStateChanged', { extension, projectId, state });
  }

  /** The project is being removed from oIDE: its states go with it. */
  projectRemoved(projectId: string): void {
    for (const s of this.projectStates()) {
      if (s.projectId !== projectId) continue;
      const { [projectId]: _gone, ...rest } = this.statesOf(s.extension);
      this.o.store.ui.kv.set(projectStatesKey(s.extension), rest);
      this.o.ctx.emit('extensions.projectStateChanged', { ...s, state: NO_PROJECT_STATE });
    }
  }

  revokeAgent(agentId: string): void {
    this.agentSecrets.delete(agentId);
    this.memo.delete(agentId);
    this.proxy.revokeAgent(agentId);
  }

  async dispose(): Promise<void> {
    this.dev.dispose();
    for (const b of this.changedFiles.values()) clearTimeout(b.timer);
    this.changedFiles.clear();
    await this.host?.dispose().catch(() => undefined);
    await this.proxy.stop().catch(() => undefined);
  }
}

/** How a project-menu command ended, for telemetry: whether its extension is built in, and ok or error. Never its id. */
export type ProjectCommandReport = (r: { builtin: boolean; outcome: 'ok' | 'error' }) => void;

export interface ProjectMenuCommandDeps {
  extensions(): readonly InstalledExtension[];
  isEnabledFor(ext: InstalledExtension, projectId: string): Promise<boolean>;
  project(id: string): { id: string; name: string; path: string } | undefined;
  host: Pick<ExtensionHostClient, 'runCommand' | 'commands'> | undefined;
  report?: ProjectCommandReport;
}

/**
 * Run a command an extension put on the project right-click menu (`contributes.menus`, `context: 'project'`).
 * The extension must be on for the project; the path comes from main's project list, never the renderer.
 * The host code gets one argument: `{ projectId, projectPath, projectName }`.
 */
export async function runProjectMenuCommand(d: ProjectMenuCommandDeps, commandId: string, projectId: string): Promise<unknown> {
  const ext = d.extensions().find((e) => e.manifest.oide.contributes.menus.some((m) => m.context === 'project' && m.command === commandId));
  // One answer for "no such command" and "not on here", so the renderer learns nothing about other projects.
  const refused = () => new IpcError(`No project command ${commandId} for this project`, 'not_found');
  if (!ext || !(await d.isEnabledFor(ext, projectId))) throw refused();
  const project = d.project(projectId);
  if (!project) throw new IpcError(`Unknown project ${projectId}`, 'not_found');
  if (!d.host) throw new IpcError('Extension host code is not available in this build', 'unavailable');
  // The host runs a command by id; refuse when another extension answers to the same id.
  const owner = d.host.commands().find((c) => c.commandId === commandId);
  if (owner && owner.extension !== ext.name) throw refused();
  const builtin = ext.source === 'builtin';
  try {
    const result = await d.host.runCommand(commandId, [{ projectId: project.id, projectPath: project.path, projectName: project.name }]);
    d.report?.({ builtin, outcome: 'ok' });
    return result;
  } catch (err) {
    d.report?.({ builtin, outcome: 'error' });
    throw new IpcError((err as Error).message, 'command_failed');
  }
}

/** Technique id of an extension's `contributes.techniques` entry. Package names cannot contain `:`. */
export function extensionTechniqueId(ext: string, id: string): string {
  return `ext:${ext}:${id}`.slice(0, 128);
}

/** `path` relative to `root` with `/` separators ('' for `root` itself), or null when it is not inside. */
function within(root: string, path: string): string | null {
  const rel = relative(root, path);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(sep).join('/');
}

function realPath(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/** ui kv value under `projectStatesKey`: the state per project id. */
const ProjectStates = z.record(z.string(), ProjectStateName);

/** ui kv key: the states an extension gave projects. */
function projectStatesKey(name: string): string {
  return `ext-project-states:${name}`;
}

/** ui kv key: the folder the user confirmed running this unreviewed extension from. */
function runConfirmedKey(id: string): string {
  return `ext-run-confirmed:${id}`;
}

/** A command line as it will be spawned, quoting arguments with spaces. */
function commandLine(command: string, args: string[]): string {
  return [command, ...args].map((a) => (/[\s"]/.test(a) || a === '' ? JSON.stringify(a) : a)).join(' ');
}
