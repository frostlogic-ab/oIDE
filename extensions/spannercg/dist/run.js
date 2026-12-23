// Starts the programs that the install (install.js) and the local database (omni.js) need: fixed arguments, no shell
// syntax, and everything ended when the extension stops.
import { execFile, spawnSync } from 'node:child_process';
import path from 'node:path';
import { programCommand } from './spannercg.js';

/**
 * @typedef {{ ok: boolean, stdout: string, stderr: string, message: string, code: string | undefined }} RunResult
 * @typedef {{ cwd?: string, timeout?: number, onOutput?: (text: string) => void, signal?: AbortSignal }} RunOptions `timeout` 0 waits without end.
 */

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * @param {string} defaultCwd
 * @param {Record<string, string | undefined>} env
 */
export function createRunner(defaultCwd, env) {
  const { platform } = process;
  /** @type {Set<import('node:child_process').ChildProcess>} */
  const children = new Set();
  let disposed = false;

  /** @param {import('node:child_process').ChildProcess} child */
  function end(child) {
    // A .cmd program on Windows (npm) is a grandchild (cmd.exe starts node.exe), which kill() would leave running.
    if (platform === 'win32' && child.pid) spawnSync(path.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 1500 });
    else child.kill();
  }

  return {
    /**
     * Run a program to its end. A failure is a result, never an exception.
     * @param {string} program
     * @param {readonly string[]} args fixed
     * @param {RunOptions} [o]
     * @returns {Promise<RunResult>}
     */
    run(program, args, { cwd = defaultCwd, timeout = DEFAULT_TIMEOUT_MS, onOutput, signal } = {}) {
      const failed = (/** @type {unknown} */ e) => {
        const err = /** @type {NodeJS.ErrnoException} */ (e);
        return { ok: false, stdout: '', stderr: '', message: err.message, code: typeof err.code === 'string' ? err.code : undefined };
      };
      return new Promise((resolve) => {
        if (disposed || signal?.aborted) return resolve(failed(new Error('stopped')));
        try {
          const cmd = programCommand(program, args, platform, env);
          const stop = () => end(child);
          const child = execFile(
            cmd.file,
            cmd.args,
            { cwd, timeout, windowsHide: true, windowsVerbatimArguments: cmd.verbatim, maxBuffer: 16 * 1024 * 1024, env: { ...env, CI: '1', SPANNERCG_NO_UPDATE_CHECK: '1' } },
            (err, stdout, stderr) => {
              children.delete(child);
              signal?.removeEventListener('abort', stop);
              const out = { stdout: String(stdout), stderr: String(stderr) };
              resolve(err ? { ...failed(err), ...out, ...(err.killed ? { message: 'It took too long and was stopped.' } : {}) } : { ok: true, ...out, message: '', code: undefined });
            },
          );
          children.add(child);
          signal?.addEventListener('abort', stop, { once: true });
          if (onOutput) child.stdout?.on('data', (chunk) => onOutput(String(chunk)));
        } catch (err) {
          resolve(failed(err));
        }
      });
    },
    /** The extension stops: end what still runs, and start nothing more. */
    dispose() {
      disposed = true;
      for (const child of children) end(child);
    },
  };
}
