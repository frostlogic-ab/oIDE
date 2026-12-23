// spannercg CLI helpers: what marks a project as indexed, how big its index is, what holds it open, how a program is found
// and started, and its error text without secrets.
import { statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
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
 * How many files and symbols the project's local index holds, counted as spannercg does. Read from its SQLite file: no command
 * of 0.1.19 prints them for one project.
 * @param {string} projectPath
 * @returns {Promise<{ files: number, symbols: number } | undefined>} undefined: it cannot be read
 */
export async function indexSize(projectPath) {
  const file = path.join(projectPath, '.spannercg', 'spannercg.db');
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return undefined;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const count = (/** @type {string} */ table) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.['n']);
      return { files: count('files'), symbols: count('nodes') };
    } finally {
      db.close();
    }
  } catch {
    // Being written, or another version's.
    return undefined;
  }
}

/** The process id that a spannercg background process gives itself when something connects to it. @param {string} socketPath @returns {Promise<number | undefined>} */
function daemonAt(socketPath) {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath);
    let said = '';
    /** @param {number} [pid] */
    const end = (pid) => {
      socket.destroy();
      resolve(pid);
    };
    socket.setTimeout(3000, () => end());
    socket.on('error', () => end()).on('close', () => end());
    socket.setEncoding('utf8').on('data', (/** @type {string} */ chunk) => {
      said += chunk;
      if (!said.includes('\n') && said.length < 4096) return;
      try {
        const hello = JSON.parse(said.split('\n')[0] ?? '');
        end(typeof hello.spannercg === 'string' ? hello.pid : undefined);
      } catch {
        end();
      }
    });
  });
}

/**
 * End spannercg's background process for this project, if there is one. It keeps the index open: Windows then refuses to rebuild or
 * delete it, and elsewhere agents would go on with the old one (ADR 0065, section 5). Agents' servers answer by themselves after that.
 * @param {string} projectPath
 * @param {Record<string, string | undefined>} [env]
 */
export async function stopDaemon(projectPath, env = process.env) {
  const same = (/** @type {string} */ p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const notes = path.join(env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || os.homedir(), '.spannercg', 'daemons');
  for (const name of await readdir(notes).catch(() => [])) {
    try {
      const { root, pid, socketPath } = JSON.parse(await readFile(path.join(notes, name), 'utf8'));
      if (typeof root !== 'string' || typeof socketPath !== 'string' || same(root) !== same(projectPath)) continue;
      // The note can be old, and its process id another program's by now.
      if (!Number.isInteger(pid) || (await daemonAt(socketPath)) !== pid) continue;
      process.kill(pid);
      // Until the system says that it is gone.
      for (let left = 50; left; left--) {
        await new Promise((r) => setTimeout(r, 100));
        process.kill(pid, 0);
      }
    } catch {
      // Gone, or not a note.
    }
  }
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
 * @param {readonly string[]} args without spaces or characters cmd.exe reads: with one, a shim is not started
 * @param {NodeJS.Platform} [platform]
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ file: string, args: string[], verbatim: boolean }}
 */
export function programCommand(bin, args, platform = process.platform, env = process.env) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    if (/["%^&|<>\r\n]/.test(bin)) throw new Error(`The program's path has characters cmd.exe cannot run safely: ${bin}`);
    const unsafe = args.find((a) => !/^[\w./:@=,{}+-]+$/.test(a));
    if (unsafe !== undefined) throw new Error(`cmd.exe cannot pass this argument safely: ${JSON.stringify(unsafe)}`);
    return { file: env['ComSpec'] || 'cmd.exe', args: ['/d', '/s', '/c', `""${bin}" ${args.join(' ')}"`], verbatim: true };
  }
  return { file: bin, args: [...args], verbatim: false };
}

/** What takes the place of a secret or an account name. */
const HIDDEN = '[hidden]';

/**
 * A program's output without what could sign someone in, and without account names. For everything that is shown or logged: the
 * Google libraries inside spannercg, and gcloud, may quote a request or name the account.
 * @param {string} text
 */
export function redact(text) {
  return (
    text
      // Colour codes first: one in the middle would hide a token from the patterns below.
      .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN)
      // The address of a sign-in page carries a one-time code or state; one of a repo or proxy, a password.
      .replace(/https?:\/\/(?:accounts\.google\.com|oauth2\.googleapis\.com|localhost:\d+\/\?)[^\s"']*/gi, HIDDEN)
      .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, `$1${HIDDEN}@`)
      .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`)
      .replace(/\bya29\.[\w.-]+|\b1\/\/[\w-]{10,}|\b4\/0[\w-]{10,}|\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?|\bAIza[\w-]{20,}|\bGOCSPX-[\w-]+/g, HIDDEN)
      .replace(/((?:access|refresh|id|auth|bearer)[_-]?token|client[_-]?secret|private[_-]?key(?:[_-]?id)?|password|code[_-]?verifier|assertion)(["']?\s*[:=]\s*["']?)[^\s"',&}]+/gi, `$1$2${HIDDEN}`)
      // Not a package with its version, such as spannercg@0.1.19.
      .replace(/[\w.+%-]+@(?:[\w-]+\.)+[a-z]{2,}\b/gi, '[account]')
  );
}

/** Something the person has to know: a status with a readable line, and what they can do. */
export class Problem extends Error {
  /**
   * @param {import('@oide/extension-api').StatusUpdate['state']} state @param {string} text @param {string} detail
   * @param {import('@oide/extension-api').StatusAction} action
   */
  constructor(state, text, detail, action) {
    super(text);
    this.state = state;
    this.detail = detail;
    this.action = action;
  }
}

/**
 * spannercg's own error text: stderr, else the end of stdout, trimmed to a toast, without secrets and account names (`redact`).
 * @param {string} stderr
 * @param {string} stdout
 * @param {string} fallback
 */
export function errorText(stderr, stdout, fallback) {
  // Without the lines that only draw the rail beside its output.
  const clean = (/** @type {string} */ s) => redact(s).replace(/^[ \t]*[|│][ \t]*$\r?\n?/gm, '').trim();
  const text = clean(stderr) || clean(stdout).split('\n').slice(-3).join('\n') || redact(fallback);
  return text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-4).join(' ').slice(0, 500);
}
