import type { AgentInfo, ArtifactContent, ConfirmOptions, ProjectInfo, SettingValue } from '@oide/extension-api';
import { ProjectStateName, type InstalledExtension } from '@oide/protocol';
import type { HostServices } from './host-client.js';
import type { MaybePromise, SecretStore, SettingsStore } from './interfaces.js';

export interface HostServicesDeps {
  /** Look up an installed extension by name (for its manifest's settings and enable state). */
  extension(name: string): InstalledExtension | undefined;
  isEnabledFor(ext: InstalledExtension, projectId: string): MaybePromise<boolean>;
  settings: SettingsStore;
  secrets: SecretStore;
  /** All agents; filtered here to projects where the extension is enabled. */
  listAgents(): MaybePromise<AgentInfo[]>;
  /** Every open project; filtered here to those where the extension is enabled. */
  listProjects(): MaybePromise<ProjectInfo[]>;
  postMessage(agentId: string, text: string): MaybePromise<void>;
  openPanel(ext: string, panelId: string, opts: { agentId?: string; projectId?: string }): MaybePromise<void>;
  postPanelMessage(ext: string, panelId: string, data: unknown): MaybePromise<void>;
  /** Called with a valid state name, for a project the extension is on for. */
  setProjectState(ext: string, projectId: string, state: string): MaybePromise<void>;
  /** `projectId` is the artifact's project, if any; it is checked here and not passed on. */
  readArtifact(id: string): MaybePromise<ArtifactContent & { projectId?: string | undefined }>;
  confirm(ext: string, options: ConfirmOptions, signal: AbortSignal): MaybePromise<boolean>;
  openExternal(url: string): MaybePromise<void>;
  setStatus(ext: string, status: unknown): MaybePromise<void>;
  clearStatus(ext: string, projectId?: string): MaybePromise<void>;
  log(ext: string, level: 'debug' | 'info' | 'warn' | 'error', message: string): void;
}

/** Keychain key of an extension's secret setting. Scoped per extension. */
export function extensionSecretKey(ext: string, key: string): string {
  return `extension/${ext}/${key}`;
}

/**
 * Settings key of an extension's plain setting. Package names cannot contain `:`, so the first `:`
 * after the name ends it: `foo` + `bar.x` and `foo.bar` + `x` stay apart (SEC-23).
 */
export function extensionSettingKey(ext: string, key: string): string {
  return `extensions:${ext}:${key}`;
}

/**
 * Default HostServices: settings namespaced per extension (secret ones in the keychain), agents
 * and events limited to projects where the extension is enabled.
 */
export function createHostServices(d: HostServicesDeps): HostServices {
  const ext = (name: string) => {
    const e = d.extension(name);
    if (!e) throw new Error(`unknown extension ${name}`);
    return e;
  };
  const isSecret = (e: InstalledExtension, key: string) => e.manifest.oide.contributes.settings[key]?.secret === true;
  const agentProjectAllowed = async (e: InstalledExtension, agentId: string) => {
    const a = (await d.listAgents()).find((x) => x.id === agentId);
    return a ? d.isEnabledFor(e, a.projectId) : false;
  };
  return {
    async settingsGet(name, key) {
      const e = ext(name);
      if (isSecret(e, key)) return d.secrets.get(extensionSecretKey(name, key));
      const v = await d.settings.get(extensionSettingKey(name, key));
      if (v !== undefined) return v as SettingValue;
      return e.manifest.oide.contributes.settings[key]?.default as SettingValue | undefined;
    },
    async settingsSet(name, key, value) {
      const e = ext(name);
      const decl = e.manifest.oide.contributes.settings[key];
      if (decl && value !== null && typeof value !== decl.type) throw new Error(`${key} must be a ${decl.type}`);
      if (isSecret(e, key)) {
        if (value === null) await d.secrets.delete(extensionSecretKey(name, key));
        else await d.secrets.set(extensionSecretKey(name, key), String(value));
        return;
      }
      await d.settings.set(extensionSettingKey(name, key), value);
    },
    async listAgents(name, filter) {
      const e = ext(name);
      const out: AgentInfo[] = [];
      for (const a of await d.listAgents()) {
        if (filter.projectId && a.projectId !== filter.projectId) continue;
        if (await d.isEnabledFor(e, a.projectId)) out.push(a);
      }
      return out;
    },
    async listProjects(name) {
      const e = ext(name);
      const out: ProjectInfo[] = [];
      for (const p of await d.listProjects()) if (await d.isEnabledFor(e, p.id)) out.push({ id: p.id, name: p.name, path: p.path, trusted: p.trusted });
      return out;
    },
    async postMessage(name, agentId, text) {
      if (!(await agentProjectAllowed(ext(name), agentId))) throw new Error('agent not found');
      await d.postMessage(agentId, text);
    },
    openPanel: (name, panelId, opts) => d.openPanel(name, panelId, opts),
    postPanelMessage: (name, panelId, data) => d.postPanelMessage(name, panelId, data),
    async setProjectState(name, projectId, state) {
      const parsed = ProjectStateName.safeParse(state);
      if (!parsed.success) throw new Error(`bad project state: ${parsed.error.issues[0]?.message}`);
      if (!(await d.isEnabledFor(ext(name), projectId))) throw new Error(`${name} is not on for this project`);
      await d.setProjectState(name, projectId, parsed.data);
    },
    // Only artifacts of projects the extension is on for, plus project-less ones (SEC-23).
    async readArtifact(name, id) {
      const e = ext(name);
      const { projectId, ...content } = await d.readArtifact(id);
      if (projectId && !(await d.isEnabledFor(e, projectId))) throw new Error('artifact not found');
      return content;
    },
    setStatus: (name, status) => d.setStatus(name, status),
    clearStatus: (name, projectId) => d.clearStatus(name, projectId),
    canSeeProject: (name, projectId) => d.isEnabledFor(ext(name), projectId),
    confirm: (name, options, signal) => d.confirm(name, options, signal),
    openExternal: (_name, url) => d.openExternal(url),
    log: d.log,
  };
}
