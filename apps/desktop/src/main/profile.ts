import { join } from 'node:path';

/** Folder name, under the OS app-data folder, of the profile that unpackaged runs use (ADR 0029). */
export const DEV_PROFILE_NAME = 'oIDE Dev';

export interface ProfileDirInput {
  packaged: boolean;
  /** `OIDE_USER_DATA`, when set. */
  override?: string;
  /** `app.getPath('appData')`. */
  appData: string;
}

/**
 * The userData folder to use, or `undefined` to keep Electron's default (`<appData>/oIDE`).
 *
 * `OIDE_USER_DATA` always wins (e2e, portable setups). Otherwise unpackaged runs (`pnpm dev`,
 * `electron .`) get their own profile. The single-instance lock is per userData folder, so a dev run
 * on the installed app's profile only asked the installed oIDE for a window and exited: the code in
 * the worktree never ran. Its own profile also keeps a dev build away from the installed app's
 * database, agents and worktrees.
 */
export function profileDir(o: ProfileDirInput): string | undefined {
  if (o.override) return o.override;
  if (!o.packaged) return join(o.appData, DEV_PROFILE_NAME);
  return undefined;
}
