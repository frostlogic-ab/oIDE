import { statSync } from 'node:fs';
import { delimiter, isAbsolute, join, win32 } from 'node:path';

/**
 * Resolve a bare program name (`git`, `gh`, `node`) to an absolute path from PATH, never from the
 * current or child working directory (review-security SEC-01).
 *
 * On Windows, libuv (and so `execFile`/`spawn`) looks for a bare name in the child's `cwd` before
 * PATH unless `NoDefaultCurrentDirectoryInExePath` is set, so a repository that ships `git.exe` at
 * its root would run as the user. Every spawn of a well-known tool with a repo as cwd therefore uses
 * the absolute path from here. Relative and empty PATH entries (`.`, `bin`, `""`) are skipped: they
 * would resolve against whatever folder the process happens to be in.
 */
export interface FindOptions {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  /** Windows extensions to try, in order. Default `.exe`, `.com` (what libuv itself runs). */
  exts?: string[];
}

function pathDirs(env: Record<string, string | undefined>, platform: NodeJS.Platform): string[] {
  const raw = env.PATH ?? env.Path ?? env.path ?? Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  return raw
    .split(platform === 'win32' ? ';' : delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter((d) => d.length > 0 && (platform === 'win32' ? isAbsoluteWin(d) : isAbsolute(d)));
}

/** `C:\x` or `\\server\share` (a bare `\x` is drive-relative, so it is refused too). */
function isAbsoluteWin(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p);
}

export function findExecutable(name: string, opts: FindOptions = {}): string | undefined {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const exts = platform === 'win32' ? (opts.exts ?? ['.exe', '.com']) : [''];
  for (const dir of pathDirs(env, platform)) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      try {
        const st = statSync(candidate);
        if (st.isFile() && (platform === 'win32' || (st.mode & 0o111) !== 0)) return candidate;
      } catch {
        /* not here */
      }
    }
  }
  return undefined;
}

const cache = new Map<string, string>();

/**
 * Absolute path of a well-known tool, cached per PATH value. Falls back to the bare name only when
 * the tool is not on PATH at all (the spawn then fails with ENOENT, or, on Windows, finds nothing
 * in the cwd because main sets `NoDefaultCurrentDirectoryInExePath`).
 */
export function resolveTool(name: 'git' | 'gh' | 'node' | string, env: Record<string, string | undefined> = process.env): string {
  const key = `${name}\0${env.PATH ?? env.Path ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const found = findExecutable(name, { env });
  if (found) cache.set(key, found);
  return found ?? name;
}

/** The folder of each tool's Windows installer, under Program Files or the person's Programs folder. */
const WINDOWS_FOLDERS = { git: ['Git', 'cmd'], gh: ['GitHub CLI'] } as const;
export type InstallableTool = keyof typeof WINDOWS_FOLDERS;

/**
 * Where a tool's installers put it when this process's PATH may not say so. Windows: the installer
 * adds its folder to PATH, but a running program keeps the PATH it started with. macOS: Homebrew and
 * MacPorts folders come from the shell's startup files. Linux packages install into folders already on PATH.
 */
export function toolInstallDirs(tool: InstallableTool, env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'darwin') return ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'];
  if (platform !== 'win32') return [];
  const roots = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Programs')];
  return [...new Set(roots.filter((r): r is string => !!r && isAbsoluteWin(r)).map((r) => win32.join(r, ...WINDOWS_FOLDERS[tool])))];
}

/** The first of `dirs` that has the tool, or undefined. */
export function installedToolDir(tool: InstallableTool, dirs: readonly string[] = toolInstallDirs(tool)): string | undefined {
  return dirs.find((d) => findExecutable(tool, { env: { PATH: d } }));
}

/**
 * Put `dir` on `env.PATH`, so oIDE, its terminals and its agents all find the tool in it. git's folder goes
 * first, because macOS's placeholder `/usr/bin/git` or an older git would win otherwise; gh's goes last, so that
 * nothing else on PATH changes. False when it is there already.
 */
export function adoptToolDir(tool: InstallableTool, dir: string, env: Record<string, string | undefined> = process.env): boolean {
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  if (tool === 'git' ? dirs[0] === dir : dirs.includes(dir)) return false;
  env.PATH = (tool === 'git' ? [dir, ...dirs] : [...dirs, dir]).join(delimiter);
  return true;
}

/**
 * git was not found: look in `dirs` for one installed since this process started, and put its folder
 * first on `env.PATH`. False when there is none, or PATH already starts with it.
 */
export function adoptInstalledGit(dirs?: readonly string[], env: Record<string, string | undefined> = process.env): boolean {
  const dir = installedToolDir('git', dirs);
  return dir !== undefined && adoptToolDir('git', dir, env);
}
