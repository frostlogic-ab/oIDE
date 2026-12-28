import type { CustomServer, InstalledExtension, ProjectExtensions } from '@oide/protocol';

/**
 * Interfaces the app (main process) injects into the extension host package. The store package
 * implements the repositories on SQLite; main implements the rest with Electron APIs.
 */

export type MaybePromise<T> = T | Promise<T>;

/** Installed extensions table (`<app-data>/oide.db`). Builtins are stored too, only for their enable state. */
export interface ExtensionRepository {
  list(): MaybePromise<InstalledExtension[]>;
  upsert(ext: InstalledExtension): MaybePromise<void>;
  remove(id: string): MaybePromise<void>;
}

/** Custom MCP servers saved to "My settings (all my projects)". */
export interface CustomServerRepository {
  list(): MaybePromise<CustomServer[]>;
  upsert(server: CustomServer): MaybePromise<void>;
  remove(id: string): MaybePromise<void>;
}

/**
 * OS keychain (Electron `safeStorage`). Keys are namespaced by this package
 * (`extension/<name>/<key>`, `custom/<id>/…`). Never used for Claude credentials.
 */
export interface SecretStore {
  /** Throws a `SecretsLockedError` when there is a value that cannot be read now. */
  get(key: string): MaybePromise<string | undefined>;
  /**
   * While locked: what a sign-in or a token refresh saves (`custom/<id>/oauth/…` and `…/origin`) is taken and stored later,
   * since the server gives it only once. Anything else throws a `SecretsLockedError`.
   */
  set(key: string, value: string): MaybePromise<void>;
  /** Throws a `SecretsLockedError` when the value cannot be taken out now. */
  delete(key: string): MaybePromise<void>;
  /** Everything kept for one custom server, also while locked. */
  deleteServer?(serverId: string): MaybePromise<void>;
}

/** The secret is there, but the person has to unlock the place it is kept in first. The message says so. */
export class SecretsLockedError extends Error {
  readonly code = 'locked';
  constructor(message = 'The secret is locked.') {
    super(message);
    this.name = 'SecretsLockedError';
  }
}

/** Plain (non-secret) per-extension settings storage. */
export interface SettingsStore {
  get(key: string): MaybePromise<unknown>;
  set(key: string, value: unknown): MaybePromise<void>;
}

/** A project as this package needs to see it. */
export interface ProjectRef {
  id: string;
  name: string;
  root: string;
  trusted: boolean;
}

/** Reads `<repo>/.oide/extensions.json` (already Zod-parsed; `null` when absent or invalid). */
export interface ProjectExtensionsReader {
  project(projectId: string): MaybePromise<ProjectRef | undefined>;
  read(projectId: string): MaybePromise<ProjectExtensions | null>;
}

/** Opens a URL in the system browser (Electron `shell.openExternal`). */
export type OpenExternal = (url: string) => MaybePromise<void>;

export type FetchFn = typeof fetch;
