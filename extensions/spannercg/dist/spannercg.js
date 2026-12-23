// spannercg CLI helpers: what marks a project as indexed, how a program is found and started, and its error text.
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The `repoId` of a committed `spannercg.json`, which binds the project to a published repo (the engineer case in README.md).
 * @param {string} projectPath
 * @returns {Promise<string | undefined>}
 */
export async function committedRepoId(projectPath) {
  const text = await readFile(path.join(projectPath, 'spannercg.json'), 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const json = JSON.parse(text);
    if (json && typeof json === 'object' && typeof json.repoId === 'string' && json.repoId) return json.repoId;
  } catch {
    // Not JSON: let spannercg itself report it.
  }
  return undefined;
}

/** Whether the project has a local index folder. @param {string} projectPath */
export function hasLocalIndex(projectPath) {
  return statSync(path.join(projectPath, '.spannercg'), { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * What already marks the project as set up: its local index folder, or a `spannercg.json` with a `repoId`. One with only
 * exclude patterns (from `spannercg census`) is not set up yet.
 * @param {string} projectPath
 * @returns {Promise<string | undefined>} the file or folder that shows it, or undefined
 */
export async function existingSetup(projectPath) {
  if (hasLocalIndex(projectPath)) return '.spannercg/';
  return (await committedRepoId(projectPath)) ? 'spannercg.json' : undefined;
}

/**
 * Find a bare program name on PATH the way Windows does (PATHEXT), so an npm `spannercg.cmd` shim is found.
 * Anything with a folder in it is used as given.
 * @param {string} bin
 * @param {Record<string, string | undefined>} env
 * @param {NodeJS.Platform} platform
 */
export function resolveBinary(bin, env = process.env, platform = process.platform) {
  if (platform !== 'win32' || /[\\/]/.test(bin)) return bin;
  const exts = path.extname(bin) ? [''] : (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of (env['PATH'] ?? env['Path'] ?? '').split(';').filter(Boolean)) {
    for (const e of exts) {
      const file = path.join(dir, bin + e.toLowerCase());
      if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
  return bin;
}

/**
 * The full path of a program on PATH, or undefined. Unlike `resolveBinary` it also looks on Linux and macOS, so a
 * missing program is known without starting anything.
 * @param {string} bin a bare name
 * @param {Record<string, string | undefined>} [env]
 * @param {NodeJS.Platform} [platform]
 * @returns {string | undefined}
 */
export function findOnPath(bin, env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const file = resolveBinary(bin, env, platform);
    return file === bin ? undefined : file;
  }
  for (const dir of (env['PATH'] ?? '').split(':').filter(Boolean)) {
    const file = path.join(dir, bin);
    const st = statSync(file, { throwIfNoEntry: false });
    if (st?.isFile() && st.mode & 0o111) return file;
  }
  return undefined;
}

/**
 * The program and arguments to start. A Windows `.cmd`/`.bat` shim (what `npm i -g` installs) only runs
 * through cmd.exe; it gets the fixed arguments and the quoted shim path, never shell syntax from anywhere else.
 * @param {string} bin the resolved program
 * @param {readonly string[]} args fixed arguments, without spaces or characters cmd.exe reads
 * @param {NodeJS.Platform} [platform]
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ file: string, args: string[], verbatim: boolean }}
 */
export function programCommand(bin, args, platform = process.platform, env = process.env) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    if (/["%^&|<>\r\n]/.test(bin)) throw new Error(`The program's path has characters cmd.exe cannot run safely: ${bin}`);
    return { file: env['ComSpec'] || 'cmd.exe', args: ['/d', '/s', '/c', `""${bin}" ${args.join(' ')}"`], verbatim: true };
  }
  return { file: bin, args: [...args], verbatim: false };
}

/**
 * spannercg's own error text: stderr, else the end of stdout, trimmed to a toast.
 * @param {string} stderr
 * @param {string} stdout
 * @param {string} fallback
 */
export function errorText(stderr, stdout, fallback) {
  // Without ANSI colour codes, and without the lines that only draw the rail beside its output.
  const clean = (/** @type {string} */ s) => s.replace(/\u001b\[[0-9;]*m/g, '').replace(/^[ \t]*[|│][ \t]*$\r?\n?/gm, '').trim();
  const text = clean(stderr) || clean(stdout).split('\n').slice(-3).join('\n') || fallback;
  return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-4).join(' ').slice(0, 500);
}
