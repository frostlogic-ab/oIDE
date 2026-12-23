// Starts the programs that the install (install.js), the local database (omni.js) and the index jobs (projects.js) need:
// fixed arguments, no shell syntax, and everything ended when the extension stops.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { programCommand } from './spannercg.js';

/**
 * @typedef {{ ok: boolean, stdout: string, stderr: string, message: string, code: string | undefined }} RunResult
 * @typedef {{ cwd?: string, timeout?: number, onOutput?: (text: string) => void, signal?: AbortSignal, env?: Record<string, string | undefined> }} RunOptions
 *   `timeout` 0 waits without end. `env` is added to the runner's own.
 */

const DEFAULT_TIMEOUT_MS = 60_000;
/** Of each output, the end is kept. */
const MAX_OUTPUT = 16 * 1024 * 1024;

/**
 * @param {string} defaultCwd
 * @param {Record<string, string | undefined>} env
 */
export function createRunner(defaultCwd, env) {
  const { platform } = process;
  /** @type {Set<import('node:child_process').ChildProcess>} */
  const children = new Set();
  let disposed = false;

  /** End a program and everything it started. @param {import('node:child_process').ChildProcess} child */
  function end(child) {
    // Once: its process id may belong to something else afterwards.
    if (!children.delete(child) || !child.pid) return;
    // A .cmd program on Windows (npm) is a grandchild (cmd.exe starts node.exe), which kill() would leave running.
    if (platform === 'win32') {
      spawnSync(path.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 1500 });
      return;
    }
    try {
      // Its process group, see `detached` below.
      process.kill(-child.pid);
    } catch {
      child.kill();
    }
  }

  return {
    /**
     * Run a program to its end. A failure is a result, never an exception.
     * @param {string} program
     * @param {readonly string[]} args fixed
     * @param {RunOptions} [o]
     * @returns {Promise<RunResult>}
     */
    run(program, args, { cwd = defaultCwd, timeout = DEFAULT_TIMEOUT_MS, onOutput, signal, env: more } = {}) {
      const failed = (/** @type {unknown} */ e) => {
        const err = /** @type {NodeJS.ErrnoException} */ (e);
        return { ok: false, stdout: '', stderr: '', message: err.message, code: typeof err.code === 'string' ? err.code : undefined };
      };
      return new Promise((resolve) => {
        if (disposed || signal?.aborted) return resolve(failed(new Error('stopped')));
        try {
          const cmd = programCommand(program, args, platform, env);
          const child = spawn(cmd.file, cmd.args, {
            cwd,
            windowsHide: true,
            windowsVerbatimArguments: cmd.verbatim,
            // Nothing to read: a program that asks a question gets no answer instead of waiting for one.
            stdio: ['ignore', 'pipe', 'pipe'],
            // A process group of its own, so that `end` reaches what it starts. Windows ends the tree instead.
            detached: platform !== 'win32',
            env: { ...env, CI: '1', SPANNERCG_NO_UPDATE_CHECK: '1', ...more },
          });
          children.add(child);
          const out = { stdout: '', stderr: '' };
          let message = '';
          const stop = () => {
            message ||= 'stopped';
            end(child);
          };
          const timer = timeout
            ? setTimeout(() => {
                message ||= 'It took too long and was stopped.';
                end(child);
              }, timeout)
            : undefined;
          const finish = (/** @type {RunResult} */ r) => {
            clearTimeout(timer);
            children.delete(child);
            signal?.removeEventListener('abort', stop);
            resolve(r);
          };
          signal?.addEventListener('abort', stop, { once: true });
          for (const from of /** @type {const} */ (['stdout', 'stderr'])) {
            child[from].setEncoding('utf8').on('data', (/** @type {string} */ chunk) => {
              out[from] = (out[from] + chunk).slice(-MAX_OUTPUT);
              if (from === 'stdout') onOutput?.(chunk);
            });
          }
          child.on('error', (err) => finish({ ...failed(err), ...out }));
          child.on('close', (code, by) => {
            const ok = code === 0 && !message;
            finish({ ok, ...out, message: ok ? '' : message || `${path.basename(program)} ended with ${by ?? `exit code ${code}`}.`, code: undefined });
          });
        } catch (err) {
          resolve(failed(err));
        }
      });
    },
    /** The extension stops: end what still runs, and start nothing more. */
    dispose() {
      disposed = true;
      for (const child of [...children]) end(child);
    },
  };
}
