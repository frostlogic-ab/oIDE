// Installs the spannercg CLI after asking (ADR 0065, section 1): a pinned private copy in the extension's own
// folder, made by the person's own npm from the lockfile in ./cli. Nothing is downloaded or started for the
// install before the person accepts, and a CLI the person installed is used as it is, never changed.
import { execFile, spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorText, findOnPath, programCommand } from './spannercg.js';

/** The package.json and package-lock.json the install is made from; npm checks every download against the lockfile. */
export const CLI_FILES = fileURLToPath(new URL('./cli/', import.meta.url));
const PACKAGE = '@google-cloud/spannercg';
/** About what 0.1.19 takes on disk (recordings in ADR 0065). */
const SIZE = '230 MB';

/** Install, Retry and Update buttons all run this. */
export const INSTALL = 'spannercg.install';
export const OPEN_NODEJS = 'spannercg.openNodejs';
const NODEJS_URL = 'https://nodejs.org/';

// `http` makes npm print each failed download: without a network, npm 11 otherwise only says "Exit handler never called!".
export const NPM_CI_ARGS = Object.freeze(['ci', '--ignore-scripts', '--engine-strict', '--no-audit', '--no-fund', '--no-update-notifier', '--fetch-retry-mintimeout=2000', '--fetch-retry-maxtimeout=10000', '--loglevel=http']);

const CHECK_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 20 * 60_000;
const OFFLINE = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ETIMEDOUT|EIDLETIMEOUT|ERR_SOCKET_TIMEOUT|FETCH_ERROR)$/;
const DEFAULT_PATH_SETTING = 'spannercg';

/**
 * @typedef {import('@oide/extension-api').ExtensionContext} ExtensionContext
 * @typedef {import('@oide/extension-api').StatusUpdate} StatusUpdate
 * @typedef {{ kind: 'person', program: string, version: string }
 *   | { kind: 'person-broken', program: string, reason: string }
 *   | { kind: 'own', program: string, version: string }
 *   | { kind: 'own-broken', reason: string }
 *   | { kind: 'none' }} Found What `look` found: a CLI of the person, oIDE's own copy, or nothing.
 * @typedef {{ asked?: string, accepted?: boolean }} State The version the person was last asked about, and the answer.
 * @typedef {{ ok: boolean, stdout: string, stderr: string, message: string, code: string | undefined }} RunResult
 */

/** A failure with one readable line, and more about it. */
export class InstallError extends Error {
  /**
   * @param {string} message
   * @param {string} [detail]
   * @param {boolean} [node] the fix is to install Node.js
   */
  constructor(message, detail = '', node = false) {
    super(message);
    this.detail = detail;
    this.node = node;
  }
}

/** Node.js versions spannercg runs on: `^22.16.0 || >=24.0.0`. @param {string} version */
export function nodeIsSupported(version) {
  const m = /^v?(\d+)\.(\d+)\./.exec(version.trim());
  if (!m) return false;
  const major = Number(m[1]);
  return major >= 24 || (major === 22 && Number(m[2]) >= 16);
}

/** @param {string} a @param {string} b @returns {number} above 0 when `a` is newer */
function compareVersions(a, b) {
  return a.localeCompare(b, 'en', { numeric: true });
}

/**
 * The readable reason for a failed npm run or file operation.
 * @param {string} output npm's output, or the error's message
 * @param {string | undefined} code the error code of the process or file operation, if any
 */
export function installFailure(output, code) {
  const c = /npm (?:error|ERR!) code (\S+)/.exec(output)?.[1] ?? /npm http fetch \S+ \S+ attempt \d+ failed with (\S+)/.exec(output)?.[1] ?? code ?? '';
  const detail = errorText(output.replace(/^npm (http|warn) .*$/gm, ''), '', 'No more details.');
  if (c === 'EBADENGINE') return new InstallError('spannercg needs Node.js 22.16 or later (not 23)', detail, true);
  if (c === 'ENOSPC' || /ENOSPC|no space left on device/i.test(output)) return new InstallError(`The disk is full: spannercg needs about ${SIZE}`, 'Free some space, then choose Retry.');
  if (OFFLINE.test(c)) return new InstallError('No connection to the npm registry', `Check the internet connection and npm's proxy settings, then choose Retry. (${c})`);
  if (/^(E401|E403|E451|EACCES|EPERM|UNKNOWN|UNABLE_TO_\w+|SELF_SIGNED_CERT\w*|DEPTH_ZERO_SELF_SIGNED_CERT|CERT_\w+)$/.test(c) || /group policy|blocked by (your|an) (administrator|organi[sz]ation)/i.test(output)) {
    return new InstallError('A policy on this computer or network blocked the install', `Ask whoever manages it, or install spannercg yourself and set its path in spannercg.path.\n${detail}`);
  }
  if (c === 'EINTEGRITY') return new InstallError('A download did not match its checksum, so nothing was installed', detail);
  return new InstallError('spannercg could not be installed', detail);
}

/**
 * How the copy is started. Not npm's own shim: this one also turns off the update check, because oIDE pins the version.
 * @param {NodeJS.Platform} platform
 */
function launcher(platform) {
  const entry = ['node_modules', '@google-cloud', 'spannercg', 'dist', 'bin', 'codegraph.js'];
  return platform === 'win32'
    ? { name: 'spannercg.cmd', text: `@echo off\r\nsetlocal\r\nset "SPANNERCG_NO_UPDATE_CHECK=1"\r\nnode "%~dp0..\\${entry.join('\\')}" %*\r\n` }
    : { name: 'spannercg', text: `#!/bin/sh\nexport SPANNERCG_NO_UPDATE_CHECK=1\nexec node "\${0%/*}/../${entry.join('/')}" "$@"\n` };
}

/**
 * @param {ExtensionContext} ctx
 * @param {{ env?: Record<string, string | undefined>, cliFiles?: string }} [opts] for tests
 */
export function createInstaller(ctx, opts = {}) {
  const env = opts.env ?? process.env;
  const cliFiles = opts.cliFiles ?? CLI_FILES;
  const { platform } = process;
  const { storagePath } = ctx.extension;
  /** One folder per version, so an update never touches the copy that running agents use. */
  const root = path.join(storagePath, 'cli');
  const stateFile = path.join(storagePath, 'install.json');
  const launch = launcher(platform);
  /** @type {Set<import('node:child_process').ChildProcess>} */
  const children = new Set();
  let disposed = false;
  /** @type {Promise<void> | undefined} */
  let busy;

  /** @returns {Promise<string>} */
  async function pinnedVersion() {
    return JSON.parse(await readFile(path.join(cliFiles, 'package.json'), 'utf8')).dependencies[PACKAGE];
  }

  /** @returns {Promise<State>} */
  async function readState() {
    try {
      const s = JSON.parse(await readFile(stateFile, 'utf8'));
      return s && typeof s === 'object' ? s : {};
    } catch {
      return {};
    }
  }

  /** @param {StatusUpdate} status */
  async function show(status) {
    if (disposed) return;
    // A person's path or npm's output can be long; a status that is too long is refused.
    await ctx.status.set({ ...status, text: status.text.slice(0, 200), ...(status.detail ? { detail: status.detail.slice(0, 2000) } : {}) });
  }

  /**
   * @param {string} program
   * @param {readonly string[]} args fixed
   * @param {{ cwd?: string, timeout?: number }} [o]
   * @returns {Promise<RunResult>}
   */
  function run(program, args, { cwd = storagePath, timeout = CHECK_TIMEOUT_MS } = {}) {
    const failed = (/** @type {unknown} */ e) => {
      const err = /** @type {NodeJS.ErrnoException} */ (e);
      return { ok: false, stdout: '', stderr: '', message: err.message, code: typeof err.code === 'string' ? err.code : undefined };
    };
    return new Promise((resolve) => {
      if (disposed) return resolve(failed(new Error('stopped')));
      try {
        const cmd = programCommand(program, args, platform, env);
        const child = execFile(
          cmd.file,
          cmd.args,
          { cwd, timeout, windowsHide: true, windowsVerbatimArguments: cmd.verbatim, maxBuffer: 16 * 1024 * 1024, env: { ...env, CI: '1', SPANNERCG_NO_UPDATE_CHECK: '1' } },
          (err, stdout, stderr) => {
            children.delete(child);
            const out = { stdout: String(stdout), stderr: String(stderr) };
            resolve(err ? { ...failed(err), ...out, ...(err.killed ? { message: 'It took too long and was stopped.' } : {}) } : { ok: true, ...out, message: '', code: undefined });
          },
        );
        children.add(child);
      } catch (err) {
        resolve(failed(err));
      }
    });
  }

  /** `<program> --version`. @param {string} program */
  async function checkCli(program) {
    const r = await run(program, ['--version']);
    if (!r.ok) return { ok: /** @type {const} */ (false), reason: errorText(r.stderr, r.stdout, r.message) };
    return { ok: /** @type {const} */ (true), version: /\d+\.\d+\.\d+(?:-[\w.]+)?/.exec(r.stdout)?.[0] ?? '' };
  }

  /** The `spannercg.path` setting; '' when it is empty or the default, which means PATH. */
  async function pathSetting() {
    const v = await ctx.settings.get('spannercg.path');
    const s = typeof v === 'string' ? v.trim() : '';
    return s === DEFAULT_PATH_SETTING ? '' : s;
  }

  /** @param {string} file */
  function isOwn(file) {
    const rel = path.relative(root, file);
    return path.isAbsolute(file) && rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  /** @param {string} version */
  const ownProgram = (version) => path.join(root, version, 'bin', launch.name);

  /** Finished copies, newest first. Unfinished ones have names that start with a dot. */
  async function ownVersions() {
    const names = await readdir(root).catch(() => /** @type {string[]} */ ([]));
    return names.filter((n) => /^\d+\.\d+\.\d+/.test(n)).sort((a, b) => compareVersions(b, a));
  }

  /**
   * A usable CLI, checked with `--version`: the setting, then PATH, then oIDE's own copy. It starts nothing when there
   * is nothing to check. For oIDE's own copy it makes sure that agents start it, unless the person set a path.
   * @returns {Promise<Found>}
   */
  async function look() {
    const setting = await pathSetting();
    if (setting && !isOwn(setting)) {
      const program = /[\\/]/.test(setting) ? (path.isAbsolute(setting) && statSync(setting, { throwIfNoEntry: false })?.isFile() ? setting : undefined) : findOnPath(setting, env, platform);
      if (!program) return { kind: 'person-broken', program: setting, reason: 'There is no such program.' };
      const r = await checkCli(program);
      return r.ok ? { kind: 'person', program, version: r.version } : { kind: 'person-broken', program, reason: r.reason };
    }

    const own = await ownVersions();
    let reason = '';
    const findOwn = async () => {
      for (const v of own) {
        const r = await checkCli(ownProgram(v));
        if (r.ok) return { kind: /** @type {const} */ ('own'), program: ownProgram(v), version: r.version || v };
        reason ||= r.reason;
      }
      return undefined;
    };
    const findPerson = async () => {
      const program = findOnPath(DEFAULT_PATH_SETTING, env, platform);
      const r = program && (await checkCli(program));
      return program && r && r.ok ? { kind: /** @type {const} */ ('person'), program, version: r.version } : undefined;
    };
    const found = setting ? ((await findOwn()) ?? (await findPerson())) : ((await findPerson()) ?? (await findOwn()));
    if (disposed) return { kind: 'none' };
    if (found) {
      const want = found.kind === 'own' ? found.program : '';
      // Read it again: the person may have set a path while the checks or an install ran.
      const now = await pathSetting();
      if (now && !isOwn(now)) return look();
      if (now !== want) await ctx.settings.set('spannercg.path', want || null);
      return found;
    }
    return own.length ? { kind: 'own-broken', reason } : { kind: 'none' };
  }

  /** @param {string} title */
  const action = (title) => ({ command: INSTALL, title });

  /** @param {Found} found @param {string} pinned @param {State} state */
  async function report(found, pinned, state) {
    switch (found.kind) {
      case 'person':
        return show({ state: 'ok', text: `Using your own spannercg${found.version ? ` ${found.version}` : ''}`, detail: `${found.program}\noIDE does not change or update it.` });
      case 'person-broken':
        return show({
          state: 'error',
          text: 'The program in spannercg.path does not start',
          detail: `${found.program}\n${found.reason}\nCorrect the setting, or empty it to let oIDE find or install spannercg.`,
          actions: [action('Retry')],
        });
      case 'own': {
        const older = compareVersions(pinned, found.version) > 0;
        return show({
          state: 'ok',
          text: `spannercg ${found.version} is installed${older ? `; version ${pinned} is available` : ''}`,
          detail: `oIDE's own copy: ${found.program}\nNew agents start it.`,
          ...(older ? { actions: [action('Update')] } : {}),
        });
      }
      case 'own-broken': {
        const node = await nodeProblem();
        return node ? showFailure(node) : show({ state: 'error', text: "oIDE's copy of spannercg does not start", detail: `${found.reason}\nRetry installs it again.`, actions: [action('Retry')] });
      }
      case 'none':
        return state.accepted
          ? show({ state: 'attention', text: 'The install of spannercg did not finish', detail: 'Nothing was left half installed.', actions: [action('Retry')] })
          : show({ state: 'attention', text: 'spannercg is not installed', detail: "Agents get spannercg's tools once it is.", actions: [action('Install')] });
    }
  }

  /** @param {InstallError} err @param {string} [using] the version that agents keep using */
  function showFailure(err, using) {
    return show({
      state: 'error',
      text: err.message,
      detail: [err.detail, using ? `Agents keep using spannercg ${using}.` : ''].filter(Boolean).join('\n'),
      actions: [action('Retry'), ...(err.node ? [{ command: OPEN_NODEJS, title: 'Open nodejs.org' }] : [])],
    });
  }

  /** What is wrong with the person's Node.js and npm, if anything. */
  async function nodeProblem() {
    const again = 'Install Node.js from nodejs.org and choose Retry. If it is still not found, restart oIDE first.';
    const node = findOnPath('node', env, platform);
    if (!node) return new InstallError('spannercg needs Node.js, which was not found', again, true);
    const r = await run(node, ['--version']);
    if (!r.ok) return installFailure(r.stderr || r.message, r.code);
    if (!nodeIsSupported(r.stdout)) return new InstallError(`spannercg needs Node.js 22.16 or later (not 23); this computer has ${r.stdout.trim().slice(0, 40)}`, again, true);
    if (!findOnPath('npm', env, platform)) return new InstallError('npm was not found; it comes with Node.js', again, true);
    return undefined;
  }

  /** @param {string} pinned @param {string | undefined} from the version an update replaces */
  async function ask(pinned, from) {
    const accepted = await ctx.ui.confirm({
      title: from ? 'Update spannercg' : 'Install spannercg',
      message: from ? `Update the spannercg command line program from ${from} to ${pinned}?` : `Install the spannercg command line program, version ${pinned}?`,
      detail: [
        `What: ${PACKAGE} ${pinned} and the packages it needs, without running their install scripts.`,
        'From: the npm registry (registry.npmjs.org, or the one your npm is set to), with your own npm.',
        `To: ${path.join(root, pinned)}`,
        `Size: about ${SIZE} on disk.`,
        '',
        'New agents will start it, in projects where this extension is on, to answer questions about your code.',
        'It needs Node.js 22.16 or later. Nothing else on this computer is changed.',
      ].join('\n'),
      confirmLabel: from ? 'Update' : 'Install',
    });
    /** @type {State} */
    const state = { asked: pinned, accepted };
    if (!disposed) await writeFile(stateFile, `${JSON.stringify(state)}\n`).catch((err) => ctx.log.warn('could not save the answer:', err));
    return state;
  }

  /** Rename, waiting out a virus scanner that still reads the new files (Windows). @param {string} from @param {string} to */
  async function move(from, to) {
    for (let left = 20; ; left--) {
      try {
        return await rename(from, to);
      } catch (err) {
        if (!left || !['EPERM', 'EBUSY', 'EACCES'].includes(String(/** @type {NodeJS.ErrnoException} */ (err).code))) throw err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  /** @param {string} dir */
  const remove = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch((err) => ctx.log.debug('left for the next start:', dir, err));

  /** Take a finished copy out of use in one step, then delete it. @param {string} dir */
  async function discard(dir) {
    const old = path.join(root, `.old-${Date.now()}-${path.basename(dir)}`);
    await move(dir, old);
    await remove(old);
  }

  /** Install into a temporary folder, check it, then swap it in. @param {string} pinned */
  async function install(pinned) {
    const text = `Installing spannercg ${pinned}…`;
    await show({ state: 'working', text, detail: 'Checking Node.js and npm.' });
    const problem = await nodeProblem();
    if (problem) throw problem;
    const npm = /** @type {string} */ (findOnPath('npm', env, platform));
    await mkdir(root, { recursive: true });
    const staging = await mkdtemp(path.join(root, '.staging-'));
    try {
      for (const f of ['package.json', 'package-lock.json']) await copyFile(path.join(cliFiles, f), path.join(staging, f));
      await show({ state: 'working', text, detail: `npm downloads about ${SIZE}. This can take a few minutes.` });
      const r = await run(npm, NPM_CI_ARGS, { cwd: staging, timeout: INSTALL_TIMEOUT_MS });
      if (!r.ok) throw installFailure([r.stderr.trim(), r.stdout.trim()].filter(Boolean).join('\n') || r.message, r.code);
      await show({ state: 'working', text, detail: 'Checking that it starts.' });
      const bin = path.join(staging, 'bin');
      await mkdir(bin);
      await writeFile(path.join(bin, launch.name), launch.text);
      await chmod(path.join(bin, launch.name), 0o755);
      const check = await checkCli(path.join(bin, launch.name));
      if (!check.ok || check.version !== pinned) throw new InstallError('spannercg was downloaded but does not start', check.ok ? `It says it is version ${check.version || 'unknown'}, not ${pinned}.` : check.reason);
      if (disposed) return;
      const target = path.join(root, pinned);
      if (statSync(target, { throwIfNoEntry: false })) await discard(target);
      await move(staging, target);
    } finally {
      await remove(staging);
    }
  }

  /** @param {boolean} clicked a button started this, not a start of the extension */
  async function go(clicked) {
    const pinned = await pinnedVersion();
    let state = await readState();
    const found = await look();
    if (disposed) return;
    await report(found, pinned, state);
    const from = found.kind === 'own' && compareVersions(pinned, found.version) > 0 ? found.version : undefined;
    if (!from && found.kind !== 'none' && !(clicked && found.kind === 'own-broken')) return;

    // By itself it asks once: about the first install, and about each version that replaces oIDE's own copy.
    if (!clicked && (from ? state.asked === pinned : state.asked !== undefined)) return;
    if (!(clicked && state.accepted && state.asked === pinned)) {
      state = await ask(pinned, from);
      if (!state.accepted || disposed) return report(found, pinned, state);
    }
    try {
      await install(pinned);
    } catch (err) {
      if (disposed) return;
      const e = err instanceof InstallError ? err : installFailure(/** @type {Error} */ (err).message, /** @type {NodeJS.ErrnoException} */ (err).code);
      ctx.log.warn(`installing spannercg ${pinned} failed: ${e.message}. ${e.detail}`);
      return showFailure(e, from);
    }
    if (!disposed) await report(await look(), pinned, state);
  }

  /** Remove what an interrupted install left, and copies that a newer one replaced. */
  async function tidy() {
    const names = await readdir(root).catch(() => /** @type {string[]} */ ([]));
    for (const n of names) if (/^\.(staging|old)-/.test(n)) await remove(path.join(root, n));
    const setting = await pathSetting();
    const inUse = (await ownVersions()).find((v) => setting === ownProgram(v));
    for (const v of await ownVersions()) if (inUse && compareVersions(inUse, v) > 0) await discard(path.join(root, v)).catch((err) => ctx.log.debug('an old copy is still in use:', err));
  }

  /** One at a time: a click while a question is open or an install runs changes nothing. @param {() => Promise<void>} job */
  function once(job) {
    busy ??= job()
      .catch(async (err) => {
        if (disposed) return;
        ctx.log.error('spannercg install:', err);
        await showFailure(new InstallError('spannercg could not be checked', /** @type {Error} */ (err).message)).catch(() => undefined);
      })
      .finally(() => {
        busy = undefined;
      });
    return busy;
  }

  return {
    /** The extension started: use what is there, or ask when it was never asked. */
    start: () =>
      once(async () => {
        await tidy();
        await go(false);
      }),
    /** The Install, Retry or Update button. */
    install: () => once(() => go(true)),
    /** The extension stops: end a running npm, whose unfinished folder the next start removes. */
    dispose() {
      disposed = true;
      for (const child of children) {
        // npm on Windows is a grandchild (cmd.exe starts node.exe), which kill() would leave running.
        if (platform === 'win32' && child.pid) spawnSync(path.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 1500 });
        else child.kill();
      }
    },
  };
}

/** Register the buttons and look for the CLI, without making the activation wait for an answer. @param {ExtensionContext} ctx */
export function startInstaller(ctx) {
  const installer = createInstaller(ctx);
  ctx.subscriptions.push(
    installer,
    // A button answers at once; what happens next shows as the status.
    ctx.commands.register(INSTALL, () => void installer.install()),
    ctx.commands.register(OPEN_NODEJS, () => ctx.ui.openExternal(NODEJS_URL)),
  );
  void installer.start();
}
