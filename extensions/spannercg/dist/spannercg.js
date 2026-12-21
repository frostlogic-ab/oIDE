// spannercg CLI helpers for the spannercg extension: per-project setup (`spannercg index`, see README.md).
// No shell for the arguments: they are fixed, and nothing from the project goes into them.
import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const INSTALL_COMMAND = 'npm i -g @google-cloud/spannercg';

/** The per-project setup: `spannercg index` builds the project's graph (local `.spannercg/`, published when the machine is connected). */
export const SETUP_ARGS = Object.freeze(['index']);

/** Long enough for a large repo; the command answers the menu long before this (see `startSetup`). */
export const SETUP_TIMEOUT_MS = 30 * 60_000;

/** @param {unknown} p */
export function checkProjectPath(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('An absolute project folder is needed');
  if (!statSync(p, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Not a folder: ${p}`);
  return p;
}

/**
 * What already marks the project as set up: its local index folder, or a committed `spannercg.json` that binds it
 * to a published repo (the engineer case in README.md). A `spannercg.json` with only exclude patterns (from
 * `spannercg census`) is not set up yet.
 * @param {string} projectPath
 * @returns {Promise<string | undefined>} the file or folder that shows it, or undefined
 */
export async function existingSetup(projectPath) {
  if (statSync(path.join(projectPath, '.spannercg'), { throwIfNoEntry: false })?.isDirectory()) return '.spannercg/';
  const text = await readFile(path.join(projectPath, 'spannercg.json'), 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const json = JSON.parse(text);
    if (json && typeof json === 'object' && typeof json.repoId === 'string' && json.repoId) return 'spannercg.json';
  } catch {
    // Not JSON: let spannercg itself report it.
  }
  return undefined;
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
      const file = path.win32.join(dir, bin + e.toLowerCase());
      if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
  return bin;
}

/**
 * The program and arguments for the setup. A Windows `.cmd`/`.bat` shim (what `npm i -g` installs) only runs
 * through cmd.exe; it gets the fixed arguments and the quoted shim path, never shell syntax from anywhere else.
 * @param {string} bin the resolved program
 * @param {NodeJS.Platform} [platform]
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ file: string, args: string[], verbatim: boolean }}
 */
export function setupCommand(bin, platform = process.platform, env = process.env) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    if (/["%^&|<>\r\n]/.test(bin)) throw new Error(`spannercg.path has characters cmd.exe cannot run safely: ${bin}`);
    return { file: env['ComSpec'] || 'cmd.exe', args: ['/d', '/s', '/c', `""${bin}" ${SETUP_ARGS.join(' ')}"`], verbatim: true };
  }
  return { file: bin, args: [...SETUP_ARGS], verbatim: false };
}

/** Thrown when the spannercg program is missing. */
export class NotInstalledError extends Error {}

/**
 * Run the setup in the project folder.
 * @param {string} bin the `spannercg.path` setting
 * @param {string} cwd the project folder
 * @returns {Promise<string>} spannercg's stdout
 */
export function runSetup(bin, cwd) {
  /** @type {{ file: string, args: string[], verbatim: boolean }} */
  let cmd;
  try {
    const resolved = resolveBinary(bin);
    // A path to nothing: cmd.exe would only say "not recognized", so answer before spawning.
    if (/[\\/]/.test(resolved) && !statSync(resolved, { throwIfNoEntry: false })?.isFile()) throw new NotInstalledError(bin);
    cmd = setupCommand(resolved);
  } catch (err) {
    return Promise.reject(err);
  }
  const { file, args, verbatim } = cmd;
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, timeout: SETUP_TIMEOUT_MS, windowsHide: true, windowsVerbatimArguments: verbatim, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, CI: '1' } }, (err, stdout, stderr) => {
      if (err) {
        const code = /** @type {NodeJS.ErrnoException} */ (err).code;
        if (code === 'ENOENT') reject(new NotInstalledError(bin));
        else reject(new Error(errorText(String(stderr), String(stdout), err.message)));
        return;
      }
      resolve(String(stdout));
    });
  });
}

/**
 * spannercg's own error text: stderr, else the end of stdout, trimmed to a toast.
 * @param {string} stderr
 * @param {string} stdout
 * @param {string} fallback
 */
export function errorText(stderr, stdout, fallback) {
  // Strip ANSI colour codes.
  const clean = (/** @type {string} */ s) => s.replace(/\u001b\[[0-9;]*m/g, '').trim();
  const text = clean(stderr) || clean(stdout).split('\n').slice(-3).join('\n') || fallback;
  return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-4).join(' ').slice(0, 500);
}
