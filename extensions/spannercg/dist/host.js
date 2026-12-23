// Host code for the spannercg extension: installs the CLI after asking (install.js), runs a local Spanner Omni for the
// person who wants one (omni.js), and "Set up spannercg" on a project's right-click menu.
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { startInstaller } from './install.js';
import { startOmni } from './omni.js';
import { checkProjectPath, existingSetup, NotInstalledError, runSetup } from './spannercg.js';

/** Command handlers time out after 15 s; answer before that and let a longer setup finish in the background. */
export const ANSWER_WITHIN_MS = 10_000;

export const SETTING_UP = 'Setting up spannercg… This can take a few minutes on a large project; the outcome goes to the extension log.';

/** @param {import('@oide/extension-api').ExtensionContext} ctx */
async function spannercgPath(ctx) {
  const v = await ctx.settings.get('spannercg.path');
  return typeof v === 'string' && v.trim() ? v.trim() : 'spannercg';
}

/** @param {string} bin */
export function notInstalledMessage(bin) {
  return bin === 'spannercg'
    ? 'spannercg is not installed. Choose Install in Settings › Extensions › spannercg, then Set up spannercg again.'
    : `spannercg is not at ${bin}. Correct spannercg.path in Settings › Extensions, or empty it to let oIDE install spannercg.`;
}

/**
 * The success message: what the setup wrote, and that new agents get the tools.
 * @param {string} name
 * @param {string} projectPath
 * @param {string | undefined} jsonBefore spannercg.json before the setup
 * @param {string} stdout
 */
async function successMessage(name, projectPath, jsonBefore, stdout) {
  const wrote = [];
  if (statSync(path.join(projectPath, '.spannercg'), { throwIfNoEntry: false })?.isDirectory()) wrote.push('.spannercg/ (the local index)');
  const jsonAfter = await readFile(path.join(projectPath, 'spannercg.json'), 'utf8').catch(() => undefined);
  if (jsonAfter !== undefined && jsonAfter !== jsonBefore) wrote.push('spannercg.json');
  const what = wrote.length ? `wrote ${wrote.join(' and ')}` : 'indexed the project';
  const local = /No remote backend configured|Repo not bound/.test(stdout)
    ? ' Local index only: run spannercg connect in a terminal to use a shared instance.'
    : '';
  return `spannercg is set up in ${name}: ${what}.${local} New agents in this project get spannercg's tools.`;
}

/**
 * The `spannercg.setupProject` handler. Takes `{ projectId, projectPath, projectName? }` from the project menu.
 * @param {import('@oide/extension-api').ExtensionContext} ctx
 * @param {{ answerWithinMs?: number }} [opts]
 * @returns {import('@oide/extension-api').CommandHandler}
 */
export function setupProjectHandler(ctx, opts = {}) {
  const answerWithin = opts.answerWithinMs ?? ANSWER_WITHIN_MS;
  /** Setups still running, by project folder: a second click reports it instead of starting another. */
  const running = new Set();
  return async (arg) => {
    const a = /** @type {{ projectPath?: unknown, projectName?: unknown }} */ (arg && typeof arg === 'object' ? arg : {});
    const projectPath = checkProjectPath(a.projectPath);
    const name = typeof a.projectName === 'string' && a.projectName ? a.projectName : path.basename(projectPath);
    if (running.has(projectPath)) return { message: `spannercg is still being set up in ${name}.` };
    const found = await existingSetup(projectPath);
    if (found) return { message: `${name} is already set up for spannercg (${found} is there); nothing was changed. Agents in this project get spannercg's tools.` };

    const bin = await spannercgPath(ctx);
    const jsonBefore = await readFile(path.join(projectPath, 'spannercg.json'), 'utf8').catch(() => undefined);
    running.add(projectPath);
    const job = runSetup(bin, projectPath).then(
      (stdout) => successMessage(name, projectPath, jsonBefore, stdout),
      (err) => {
        if (err instanceof NotInstalledError) return notInstalledMessage(bin);
        throw err;
      },
    );
    const done = () => running.delete(projectPath);
    job.then(done, done);

    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const pending = new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), answerWithin);
    });
    try {
      const message = await Promise.race([job, pending]);
      if (message !== undefined) return { message };
    } finally {
      clearTimeout(timer);
    }
    job.then(
      (message) => ctx.log.info(message),
      (err) => ctx.log.error(`spannercg setup failed in ${name}: ${/** @type {Error} */ (err).message}`),
    );
    return { message: SETTING_UP };
  };
}

/** @param {import('@oide/extension-api').ExtensionContext} ctx */
export function activate(ctx) {
  ctx.subscriptions.push(ctx.commands.register('spannercg.setupProject', setupProjectHandler(ctx)));
  // The database waits for the CLI: it is connected with it.
  const omni = startOmni(ctx);
  startInstaller(ctx, omni.cliReady);
}

export function deactivate() {}
