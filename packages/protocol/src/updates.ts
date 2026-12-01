import { z } from 'zod';

/**
 * Auto-update (M7). electron-updater on GitHub Releases, owned by the main process
 * (`apps/desktop/src/main/services/updater.ts`). The renderer only reads this status and asks for a
 * check, a download or an install. A found update downloads in the background and installs when
 * oIDE quits, unless Settings › Updates turns either off (ADR 0018); restarting now is a click.
 */
export const UpdateChannel = z.enum(['stable', 'beta']);
export type UpdateChannel = z.infer<typeof UpdateChannel>;

/** What started an install: the header Update button, Settings › Updates, or quitting oIDE (Install when oIDE closes). */
export const UpdateInstallTrigger = z.enum(['header', 'settings', 'quit']);
export type UpdateInstallTrigger = z.infer<typeof UpdateInstallTrigger>;

export const UpdateState = z.enum([
  /** Updates are off: development build, Linux deb/rpm (package manager), OIDE_DISABLE_UPDATES. */
  'disabled',
  /** Nothing checked yet this session. */
  'idle',
  'checking',
  'not-available',
  /** A newer version exists; downloads by itself (Download automatically) or waits for Download. */
  'available',
  'downloading',
  /** Downloaded and verified; installs on quit (Install when oIDE closes) or on Restart to update. */
  'downloaded',
  'error',
]);
export type UpdateState = z.infer<typeof UpdateState>;

export const UpdateStatus = z.object({
  state: UpdateState,
  currentVersion: z.string(),
  channel: UpdateChannel,
  /** Why updates are off (state `disabled`), in words for the Settings row. */
  disabledReason: z.string().optional(),
  /** The newer version found by the last check (states available / downloading / downloaded). */
  available: z
    .object({
      version: z.string(),
      releaseName: z.string().optional(),
      releaseDate: z.string().optional(),
      /** Release notes as plain text (HTML from GitHub is stripped in main). */
      releaseNotes: z.string().optional(),
    })
    .optional(),
  /** 0..1 while downloading. */
  progress: z.number().min(0).max(1).optional(),
  /** Epoch ms of the last finished check (kept across restarts). */
  lastCheckedAt: z.number().optional(),
  error: z.string().optional(),
  /**
   * False when this build cannot install updates itself (an unsigned macOS build: Squirrel.Mac only
   * installs signed apps). The UI then offers the release page instead of Download.
   */
  canInstall: z.boolean(),
  /** GitHub release page for the available version (or the releases list). */
  releaseUrl: z.string().optional(),
});
export type UpdateStatus = z.infer<typeof UpdateStatus>;

/**
 * "What's new" (docs/wiki/pages/whats-new.md): after an update, the first window shows the
 * changelog of every version since the one the user last ran, read from the CHANGELOG.md that was
 * bundled into this build. `markdown` is release-please's section body (### Added, ### Fixed …) with
 * the commit-hash links removed; the renderer sanitises it like any other Markdown.
 */
export const ReleaseNotes = z.object({
  version: z.string().max(64),
  /** `YYYY-MM-DD` from the changelog heading. */
  date: z.string().max(32).optional(),
  markdown: z.string().max(100_000),
});
export type ReleaseNotes = z.infer<typeof ReleaseNotes>;

export const WhatsNew = z.object({
  /** The version now running. */
  version: z.string().max(64),
  /** The version the user ran before, when oIDE knows it. */
  previousVersion: z.string().max(64).optional(),
  /** Newest first: every version after `previousVersion` up to `version` (at most 20). */
  releases: z.array(ReleaseNotes).max(20),
  /** True when older versions were left out to keep the list short. */
  truncated: z.boolean(),
  /** The full changelog on GitHub, when the changelog names the repository. */
  changelogUrl: z.string().url().optional(),
});
export type WhatsNew = z.infer<typeof WhatsNew>;

/** How the What's new dialog was closed: Got it, Esc / the scrim, or the full-changelog link. */
export const WhatsNewClose = z.enum(['button', 'dismissed', 'changelog']);
export type WhatsNewClose = z.infer<typeof WhatsNewClose>;
