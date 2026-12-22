import type { ExtensionHostClient, HostStateChange } from '@oide/extension-host';
import { ExtensionStatusInput, type EventPayload, type ExtensionStatus, type InstalledExtension } from '@oide/protocol';
import { IpcError } from '../ipc/router.js';

/** The action of the status main itself writes when host code failed for good. Extensions cannot offer it. */
export const RESTART_HOST = 'oide.restartHost';

export interface ExtensionStatusDeps {
  extension(name: string): InstalledExtension | undefined;
  isEnabledFor(ext: InstalledExtension, projectId: string): Promise<boolean>;
  project(id: string): { id: string; name: string; path: string } | undefined;
  host(): Pick<ExtensionHostClient, 'runCommand' | 'commands' | 'restart'> | undefined;
  changed(e: EventPayload<'extensions.statusChanged'>): void;
}

interface Entry {
  status: ExtensionStatus;
  /** Main wrote it: the extension's host code failed for good. */
  failedHost: boolean;
}

const keyOf = (extension: string, projectId?: string) => `${extension}\n${projectId ?? ''}`;

/**
 * What extensions report they are doing (`ctx.status`): the latest status per extension and project, in memory
 * only. Every change goes through one queue, so two quick `set` calls keep their order and none can land after
 * the change that turned the extension off.
 */
export class ExtensionStatuses {
  private readonly entries = new Map<string, Entry>();
  private readonly removedProjects = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  /** A window has read the list, so errors from here on reach it as events. */
  private read = false;

  constructor(private readonly d: ExtensionStatusDeps) {}

  list(): ExtensionStatus[] {
    const out = [...this.entries.values()].map((e) => e.status);
    if (!this.read) {
      this.read = true;
      for (const e of this.entries.values()) e.status = { ...e.status, unseen: undefined };
    }
    return out;
  }

  /** `ctx.status.set`. `input` is what host code sent, unchecked. */
  set(extension: string, input: unknown): Promise<void> {
    return this.inOrder(async () => {
      const parsed = ExtensionStatusInput.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(`status ${issue?.path.join('.') || 'value'}: ${issue?.message ?? 'not valid'}`);
      }
      const status = parsed.data;
      const ext = await this.onFor(extension, status.projectId);
      if (this.entries.get(keyOf(extension))?.failedHost) throw new Error(`${extension} host stopped`);
      const own = new Set([
        ...ext.manifest.oide.contributes.commands.map((c) => c.id),
        ...(this.d.host()?.commands() ?? []).filter((c) => c.extension === extension).map((c) => c.commandId),
      ]);
      const foreign = status.actions.find((a) => !own.has(a.command));
      if (foreign) throw new Error(`status actions: ${foreign.command} is not a command of ${extension}`);
      // Whole percents: a download that reports every chunk does not flood the windows.
      if (status.progress !== undefined) status.progress = Math.round(status.progress * 100) / 100;
      this.put({ ...status, extension }, false);
    });
  }

  /** `ctx.status.clear`. */
  clear(extension: string, projectId?: string): Promise<void> {
    return this.inOrder(() => {
      const key = keyOf(extension, projectId);
      if (!this.entries.get(key)?.failedHost) this.drop(key);
    });
  }

  /** Extensions were turned on or off, added or removed: statuses of those that are off go. */
  extensionsChanged(): Promise<void> {
    return this.inOrder(async () => {
      for (const [key, { status }] of [...this.entries]) {
        const on = await this.onFor(status.extension, status.projectId).then(
          () => true,
          () => false,
        );
        if (!on) this.drop(key);
      }
    });
  }

  projectRemoved(projectId: string): Promise<void> {
    // From now on: the removal can take a while, and host code may still report on the project meanwhile.
    this.removedProjects.add(projectId);
    return this.inOrder(() => this.dropWhere((s) => s.projectId === projectId));
  }

  /** Statuses follow the process that set them. A crash ends its work; one that will not come back shows as an error. */
  hostState(change: HostStateChange): Promise<void> {
    return this.inOrder(() => {
      const mine = (s: ExtensionStatus) => s.extension === change.name;
      const failedHost = this.entries.get(keyOf(change.name))?.failedHost;
      if (change.state === 'failed') {
        this.dropWhere((s) => mine(s) && s.projectId !== undefined);
        this.put(
          {
            extension: change.name,
            state: 'error',
            text: 'Stopped after an error',
            ...(change.error ? { detail: change.error.slice(0, 2000) } : {}),
            actions: [{ command: RESTART_HOST, title: 'Restart' }],
          },
          true,
        );
      } else if (change.state === 'stopped' || failedHost) this.dropWhere(mine);
      else if (change.state === 'reloading') this.dropWhere((s) => mine(s) && s.state === 'working');
    });
  }

  /** Run an action the current status offers. The project's path comes from main's project list. */
  async runAction(extension: string, projectId: string | undefined, command: string): Promise<unknown> {
    const entry = this.entries.get(keyOf(extension, projectId));
    if (!entry?.status.actions.some((a) => a.command === command)) throw new IpcError('This action is no longer offered.', 'not_found');
    const host = this.d.host();
    if (!host) throw new IpcError('Extension host code is not available in this build', 'unavailable');
    if (entry.failedHost) {
      // When it fails again, that is its new status.
      await host.restart(extension).catch(() => undefined);
      return undefined;
    }
    await this.onFor(extension, projectId).catch((err: Error) => {
      throw new IpcError(err.message, 'forbidden');
    });
    const project = projectId === undefined ? undefined : this.d.project(projectId);
    if (projectId !== undefined && !project) throw new IpcError(`Unknown project ${projectId}`, 'not_found');
    // The host runs a command by id; refuse when another extension answers to the same id.
    const owner = host.commands().find((c) => c.commandId === command);
    if (owner && owner.extension !== extension) throw new IpcError(`${command} belongs to another extension`, 'forbidden');
    try {
      return await host.runCommand(command, project ? [{ projectId: project.id, projectPath: project.path, projectName: project.name }] : []);
    } catch (err) {
      throw new IpcError((err as Error).message, 'command_failed');
    }
  }

  /** The extension when it is on (for the project, or anywhere without one); throws otherwise. */
  private async onFor(extension: string, projectId: string | undefined): Promise<InstalledExtension> {
    const ext = this.d.extension(extension);
    if (!ext) throw new Error(`unknown extension ${extension}`);
    if (projectId === undefined) {
      if (!ext.enabledGlobally && !ext.enabledProjects.length) throw new Error(`${extension} is off`);
    } else if (this.removedProjects.has(projectId) || !this.d.project(projectId) || !(await this.d.isEnabledFor(ext, projectId))) {
      throw new Error(`${extension} is not on for this project`);
    }
    return ext;
  }

  private put(status: ExtensionStatus, failedHost: boolean): void {
    const key = keyOf(status.extension, status.projectId);
    const last = this.entries.get(key);
    if (last && last.failedHost === failedHost && JSON.stringify({ ...last.status, unseen: undefined }) === JSON.stringify(status)) return;
    this.entries.set(key, { status: !this.read && status.state === 'error' ? { ...status, unseen: true } : status, failedHost });
    this.emit(status.extension, status.projectId, status);
  }

  private drop(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.emit(entry.status.extension, entry.status.projectId, null);
  }

  private dropWhere(match: (s: ExtensionStatus) => boolean): void {
    for (const [key, e] of [...this.entries]) if (match(e.status)) this.drop(key);
  }

  private emit(extension: string, projectId: string | undefined, status: ExtensionStatus | null): void {
    const builtin = this.d.extension(extension)?.source === 'builtin';
    this.d.changed({ extension, ...(projectId !== undefined ? { projectId } : {}), builtin, status });
  }

  private inOrder(job: () => Promise<void> | void): Promise<void> {
    const p = this.queue.then(job);
    this.queue = p.catch(() => undefined);
    return p;
  }
}
