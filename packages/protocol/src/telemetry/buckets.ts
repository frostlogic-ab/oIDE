import { z } from 'zod';

export const COUNT_BUCKETS = ['0', '1', '2-5', '6-20', '21-100', '100+'] as const;
export const CountBucket = z.enum(COUNT_BUCKETS);
export type CountBucket = z.infer<typeof CountBucket>;
export function countBucket(n: number): CountBucket {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 2) return '1';
  if (n <= 5) return '2-5';
  if (n <= 20) return '6-20';
  if (n <= 100) return '21-100';
  return '100+';
}

/** Where a Sketch was drawn: the prompt inputs that have Attach (components/SketchDialog.tsx). */
export const SKETCH_SURFACES = ['agent_panel', 'focus', 'plan', 'spawn', 'wall', 'new_artifact'] as const;
export const SketchSurface = z.enum(SKETCH_SURFACES);
export type SketchSurface = z.infer<typeof SketchSurface>;

export const DURATION_BUCKETS = ['<10s', '10s-1m', '1-5m', '5-15m', '15-60m', '1h+'] as const;
export const DurationBucket = z.enum(DURATION_BUCKETS);
export type DurationBucket = z.infer<typeof DurationBucket>;
export function durationBucket(ms: number): DurationBucket {
  const s = Number.isFinite(ms) ? ms / 1000 : 0;
  if (s < 10) return '<10s';
  if (s < 60) return '10s-1m';
  if (s < 300) return '1-5m';
  if (s < 900) return '5-15m';
  if (s < 3600) return '15-60m';
  return '1h+';
}

export const TOKEN_BUCKETS = ['<10k', '10k-100k', '100k-1M', '1M-10M', '10M+'] as const;
export const TokenBucket = z.enum(TOKEN_BUCKETS);
export type TokenBucket = z.infer<typeof TokenBucket>;
export function tokenBucket(n: number): TokenBucket {
  if (!Number.isFinite(n) || n < 10_000) return '<10k';
  if (n < 100_000) return '10k-100k';
  if (n < 1_000_000) return '100k-1M';
  if (n < 10_000_000) return '1M-10M';
  return '10M+';
}

/** How full one conversation's context is: finer than `tokenBucket`, which puts 100k and 900k together. */
export const CONTEXT_BUCKETS = ['<50k', '50k-100k', '100k-150k', '150k-250k', '250k+'] as const;
export const ContextBucket = z.enum(CONTEXT_BUCKETS);
export type ContextBucket = z.infer<typeof ContextBucket>;
export function contextBucket(tokens: number): ContextBucket {
  if (!Number.isFinite(tokens) || tokens < 50_000) return '<50k';
  if (tokens < 100_000) return '50k-100k';
  if (tokens < 150_000) return '100k-150k';
  if (tokens < 250_000) return '150k-250k';
  return '250k+';
}

export const MEMORY_BUCKETS = ['<256MB', '256-512MB', '512MB-1GB', '1-2GB', '2GB+'] as const;
export const MemoryBucket = z.enum(MEMORY_BUCKETS);
export type MemoryBucket = z.infer<typeof MemoryBucket>;
export function memoryBucket(bytes: number): MemoryBucket {
  const mb = Number.isFinite(bytes) ? bytes / (1024 * 1024) : 0;
  if (mb < 256) return '<256MB';
  if (mb < 512) return '256-512MB';
  if (mb < 1024) return '512MB-1GB';
  if (mb < 2048) return '1-2GB';
  return '2GB+';
}

/**
 * How the login shell answered when asked for its PATH at this start (an app opened from the Dock or
 * Finder gets launchd's PATH, without the folders the shell adds): its PATH had folders the
 * inherited one lacked (`added`) or none (`unchanged`), it did not answer in time (`timeout`) or at
 * all (`failed`), or it was not asked (`skipped`: Windows, development builds). With a PATH saved at
 * an earlier start (`shell_path_saved`), `timeout` and `failed` still leave the saved PATH in use.
 */
export const ShellPathOutcome = z.enum(['added', 'unchanged', 'timeout', 'failed', 'skipped']);
export type ShellPathOutcome = z.infer<typeof ShellPathOutcome>;

/** `2.1.325` → `2.1`; anything that is not a version → `unknown`. */
export const CliVersionBucket = z.string().regex(/^(?:\d{1,3}\.\d{1,3}|unknown|none)$/);
export function cliVersionBucket(v: string | undefined | null): string {
  const m = /^(\d{1,3})\.(\d{1,3})(?:\.|$)/.exec((v ?? '').trim());
  return m ? `${m[1]}.${m[2]}` : 'unknown';
}

/** Screen size rounded down to 100 px steps (`1920x1080` → `1900x1000`): enough for layout questions. */
export function screenBucket(width: number, height: number): string {
  const r = (n: number) =>
    Math.max(0, Math.min(99_900, Math.floor((Number.isFinite(n) ? n : 0) / 100) * 100));
  return `${r(width)}x${r(height)}`;
}

/** An app version such as `0.1.0` or `0.2.0-beta.3`. */
export const AppVersion = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.]{1,20})?$/);
/** An app version, or `unknown` when the running build's version string is not one. */
export const AppVersionValue = z.union([AppVersion, z.literal('unknown')]);
/** The running app version as sent on events: `0.5.1` stays `0.5.1`; anything else → `unknown`. */
export function appVersionValue(v: string | undefined | null): string {
  const t = (v ?? '').trim();
  return AppVersion.safeParse(t).success ? t : 'unknown';
}
