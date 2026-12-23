// Runs a local Spanner Omni in Docker for the person who asks for one (ADR 0065, sections 2 and 3). Nothing is
// downloaded before they accept its licence, a connection they made themselves is never changed, and only containers,
// volumes and networks with oIDE's label are touched.
import { spawn } from 'node:child_process';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRunner } from './run.js';
import { errorText, findOnPath, programCommand } from './spannercg.js';

/** The version upstream names (2026.r4-lts.1), pinned by digest. A new one is a new question to the person. */
export const IMAGE = 'us-docker.pkg.dev/spanner-omni/images/spanner-omni@sha256:22ece4b77a8de04b47d9506b9c09e675d909a184e1cf98a20cc41bf2259aef48';
/** `version` is the date on the page. Change it when Google changes the text: everyone is asked again. */
export const LICENCE = Object.freeze({ name: 'Spanner Omni License Terms', url: 'https://cloud.google.com/terms/spanner-omni-license-terms', version: 'April 22, 2026' });

/** The name of oIDE's container, volume and network. */
export const NAME = 'oide-spanner-omni';
export const LABEL_KEY = 'dev.oide.app';
export const LABEL_VALUE = 'spanner-omni';
/** Not Spanner Omni's own 15000, which the person's own container may use. */
export const PORT = 15010;
const PORT_INSIDE = 15000;

export const USE = 'spannercg.omniUse';
export const CHECK = 'spannercg.omniCheck';
export const REMOVE = 'spannercg.omniRemove';
export const READ_LICENCE = 'spannercg.omniLicence';
export const GET_DOCKER = 'spannercg.omniGetDocker';
const DOCKER_URL = 'https://docs.docker.com/get-started/get-docker/';

/** Docker's own 10 seconds kill the database, which then has to recover (recordings in ADR 0065). */
const STOP_ARGS = Object.freeze(['stop', '-t', '120']);
const PULL_TIMEOUT_MS = 2 * 60 * 60_000;
const STOP_TIMEOUT_MS = 150_000;
/** Waits before each new start of a container that crashed; after the last one it stays stopped. */
export const RESTART_WAITS_MS = Object.freeze([5_000, 20_000, 60_000]);

/** Between two looks at a database of the person's own that is down; longer each time its port answers and it still does not work. */
const LOOK_AGAIN_MS = 30_000;

/** What Spanner Omni logs when something stops it. Its exit code does not tell: Docker's default stop ends in 137, like a crash. */
const TOLD_TO_STOP = 'Start to shutdown due to signal';
const NOT_RUNNING = /failed to connect to the docker API|cannot connect to the docker daemon|error during connect|docker daemon is not running|docker desktop is (?:not running|unable to start|manually paused)/i;
/** `docker network prune` also takes the network of a stopped container. */
const NETWORK_GONE = /network \S+ not found/i;
const PORT_TAKEN = /port is already allocated|address already in use|ports are not available|access permissions/i;

/**
 * @typedef {import('@oide/extension-api').ExtensionContext} ExtensionContext
 * @typedef {import('@oide/extension-api').StatusUpdate} StatusUpdate
 * @typedef {import('@oide/extension-api').StatusAction} StatusAction
 * @typedef {import('./install.js').ReadyCli} ReadyCli
 * @typedef {{ licence: string, version: string, image: string, at: string }} Accepted
 * @typedef {{ accepted?: Accepted, setUp?: boolean, endpoints?: string[], pulled?: string[] }} State
 *   `endpoints`: the addresses oIDE gave to `spannercg setup`, so it knows its own connection again. `pulled`: the images
 *   oIDE downloaded and has not deleted yet, the only ones it deletes.
 * @typedef {{ kind: 'none' } | { kind: 'ours', endpoint: string } | { kind: 'other', where: string, local?: LocalDatabase, problem?: string }} Connection
 *   `local`: a Spanner Omni on this computer that the person runs.
 * @typedef {{ kind: 'local', endpoint: string, registryDatabase?: string }} LocalDatabase
 * @typedef {{ kind: 'none' } | LocalDatabase | { kind: 'shared' }} Database What index jobs may use: no database, one on this
 *   computer, or one that others may read, such as Cloud Spanner.
 * @typedef {{ id: string, running: boolean, exitCode: number, startedAt: string, port: number | undefined, fits: boolean, wasRunning?: boolean }} Container
 */

/** Something the person has to know: a status with a readable line, and what they can do. */
class Problem extends Error {
  /** @param {StatusUpdate['state']} state @param {string} text @param {string} detail @param {StatusAction} action */
  constructor(state, text, detail, action) {
    super(text);
    this.state = state;
    this.detail = detail;
    this.action = action;
  }
}

const RETRY = Object.freeze({ command: USE, title: 'Retry' });
const REMOVE_ACTION = Object.freeze({ command: REMOVE, title: 'Remove local Spanner Omni' });
const LICENCE_ACTION = Object.freeze({ command: READ_LICENCE, title: 'Read the licence' });

/** The container, on `127.0.0.1` only, in a network of its own because the database has no sign-in. @param {number} port */
export function createArgs(port) {
  return [
    'create',
    '--name', NAME,
    '--label', `${LABEL_KEY}=${LABEL_VALUE}`,
    '--network', NAME,
    // Not more: the free edition expires on a larger server.
    '--cpus=4',
    '--memory=8g',
    '-p', `127.0.0.1:${port}:${PORT_INSIDE}`,
    '-v', `${NAME}:/spanner`,
    IMAGE,
    // Inside the container, where Docker can reach it; -p above decides who else can.
    'start-single-server', '--listen-addresses', '0.0.0.0',
  ];
}

/** Where spannercg keeps its connection (upstream setup/global-config.ts, 0.1.19). @param {Record<string, string | undefined>} env */
export function configFile(env) {
  if (process.platform === 'win32') return path.join(env['APPDATA'] || path.join(env['USERPROFILE'] || os.homedir(), 'AppData', 'Roaming'), 'spannercg', 'config.json');
  return path.join(env['XDG_CONFIG_HOME'] || path.join(env['HOME'] || os.homedir(), '.config'), 'spannercg', 'config.json');
}

/** The database on this computer that spannercg's config names, if it names one. @param {Record<string, unknown> | undefined} c @returns {LocalDatabase | undefined} */
function localDatabase(c) {
  if (c?.['backend'] !== 'omni' || typeof c['endpoint'] !== 'string' || !/^(localhost|127(\.\d{1,3}){3}|\[::1\]):\d+$/i.test(c['endpoint'])) return undefined;
  return { kind: 'local', endpoint: c['endpoint'], ...(typeof c['registryDatabase'] === 'string' ? { registryDatabase: c['registryDatabase'] } : {}) };
}

/** How much of a `docker pull` is done, 0 to 1, from the lines it prints without a terminal. @param {string} output */
export function pullProgress(output) {
  /** @type {Map<string, number>} */
  const layers = new Map();
  for (const [, id, what] of output.matchAll(/^([0-9a-f]{12}): (.+?)\s*$/gm)) {
    if (!id || !what || what.startsWith('Pulling from')) continue;
    layers.set(id, /^(Pull complete|Already exists)/.test(what) ? 1 : /^Download complete/.test(what) ? 0.5 : (layers.get(id) ?? 0));
  }
  return layers.size ? [...layers.values()].reduce((a, b) => a + b, 0) / layers.size : 0;
}

/** Whether something listens at an address on this computer. @param {string} endpoint as `localDatabase` accepts it @returns {Promise<boolean>} */
function answers(endpoint) {
  const at = endpoint.lastIndexOf(':');
  return new Promise((resolve) => {
    const socket = net.connect({ host: endpoint.slice(0, at).replace(/^\[|\]$/g, ''), port: Number(endpoint.slice(at + 1)) });
    /** @param {boolean} yes */
    const end = (yes) => {
      socket.destroy();
      resolve(yes);
    };
    socket.setTimeout(5_000, () => end(false));
    socket.once('connect', () => end(true)).once('error', () => end(false));
  });
}

/** Whether nothing listens on `127.0.0.1:port` (0: any); the port if so. @param {number} port @returns {Promise<number | undefined>} */
function freePort(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(undefined));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      const { port: got } = /** @type {net.AddressInfo} */ (server.address());
      server.close(() => resolve(got));
    });
  });
}

/**
 * @param {ExtensionContext} ctx
 * @param {{ onDatabase?: (db: Database | undefined) => void, env?: Record<string, string | undefined>, port?: number, pollMs?: number, readyTimeoutMs?: number, restartWaitsMs?: readonly number[], lookAgainMs?: number }} [opts]
 *   `onDatabase`: what there is to index into, undefined while that is not settled or the database is down. The others are for tests.
 */
export function createOmni(ctx, opts = {}) {
  const env = opts.env ?? process.env;
  const pollMs = opts.pollMs ?? 1000;
  const readyTimeoutMs = opts.readyTimeoutMs ?? 5 * 60_000;
  const restartWaits = opts.restartWaitsMs ?? RESTART_WAITS_MS;
  const stateFile = path.join(ctx.extension.storagePath, 'omni.json');
  const runner = createRunner(ctx.extension.storagePath, env);
  const stopping = new AbortController();
  /** @type {ReadyCli | undefined} */
  let cli;
  /** An install or update of the CLI failed, and the person has not turned to Spanner Omni since: that stays the headline. */
  let installFailed = false;
  /** @type {Promise<void> | undefined} */
  let busy;
  /** oIDE's container while it may be running: what is stopped when the extension stops. @type {string | undefined} */
  let started;
  /** Ends the wait for the running container to exit. @type {AbortController | undefined} */
  let watching;
  let restarts = 0;
  /** Until the next look at a database of the person's own that is down. @type {ReturnType<typeof setTimeout> | undefined} */
  let lookingAgain;
  /** Looks in a row that found its port open and the database still not working. */
  let vainLooks = 0;
  /** What there is to index into, told to `onDatabase` when a step ends. @type {Database | undefined} */
  let database;

  // ---- what is remembered

  /** @returns {Promise<State>} */
  async function readState() {
    try {
      const s = JSON.parse(await readFile(stateFile, 'utf8'));
      return s && typeof s === 'object' ? s : {};
    } catch {
      return {};
    }
  }

  /** @param {State} change */
  async function remember(change) {
    const next = { ...(await readState()), ...change };
    // Through a second file: a half written one would forget the licence the person accepted.
    await writeFile(`${stateFile}.new`, `${JSON.stringify(next)}\n`);
    await rename(`${stateFile}.new`, stateFile);
  }

  /** Only for this licence text and this image. @param {State} s */
  const isAccepted = (s) => s.accepted?.licence === LICENCE.url && s.accepted.version === LICENCE.version && s.accepted.image === IMAGE;

  // ---- what is shown

  /** The one status of the extension: this module's part first, then what the install said; a failed install goes first. @param {StatusUpdate} status */
  async function show(status) {
    if (stopping.signal.aborted) return;
    const install = cli?.status;
    // "Retry" alone would not say what it retries.
    const installActions = (install?.actions ?? []).map((a) => (a.title === 'Retry' ? { ...a, title: 'Retry the install' } : a));
    const both = (/** @type {StatusUpdate} */ first, /** @type {StatusUpdate | undefined} */ then) => [first.detail, then && [then.text, then.detail].filter(Boolean).join('\n')].filter(Boolean).join('\n\n').slice(0, 2000);
    if (install && installFailed && status.state !== 'error') {
      return ctx.status.set({ state: install.state, text: install.text, detail: both(install, status), actions: [...installActions, ...(status.actions ?? [])].slice(0, 3) });
    }
    const actions = [...(status.actions ?? []), ...(status.state === 'working' ? [] : installActions)].slice(0, 3);
    await ctx.status.set({ ...status, text: status.text.slice(0, 200), detail: both(status, install), ...(actions.length ? { actions } : {}) });
  }

  /** @param {string} text @param {string} detail @param {number} [progress] */
  const working = (text, detail, progress) => show({ state: 'working', text, detail, ...(progress === undefined ? {} : { progress }) });

  // ---- Docker

  /** @param {readonly string[]} args @param {import('./run.js').RunOptions} [o] */
  async function docker(args, o) {
    const program = findOnPath('docker', env);
    if (!program) {
      throw new Problem('attention', 'Local Spanner Omni needs Docker, which was not found', 'oIDE does not install it. Get Docker, start it, and choose Retry. If it is still not found, restart oIDE first.', { command: GET_DOCKER, title: 'Get Docker' });
    }
    const r = await runner.run(program, args, o);
    if (!r.ok && NOT_RUNNING.test(r.stderr)) throw notRunning(r);
    return r;
  }

  /** @param {import('./run.js').RunResult} r */
  const reason = (r) => errorText(r.stderr, r.stdout, r.message);

  /** @param {import('./run.js').RunResult} r */
  const notRunning = (r) => new Problem('attention', 'Docker is not running', `Start Docker, wait until it is ready, and choose Retry.\n${reason(r)}`, RETRY);

  /** A Docker command that has to work. @param {string} otherwise what to tell the person @param {readonly string[]} args @param {import('./run.js').RunOptions} [o] */
  async function must(otherwise, args, o) {
    const r = await docker(args, o);
    if (!r.ok) throw new Problem('error', otherwise, reason(r), RETRY);
    return r.stdout.trim();
  }

  /** Docker answers, on this computer, and runs Linux containers. */
  async function checkDocker() {
    // The person's Docker may be set to another computer, where neither "only on this computer" nor 127.0.0.1 would be true.
    const host = await must("Docker's settings could not be read", ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
    if (!/^(unix|npipe):/.test(host)) throw new Problem('error', 'Docker is set to use another computer', `It uses ${host}. Local Spanner Omni runs on this computer only: switch with docker context use, then choose Retry.`, RETRY);
    const r = await docker(['version', '--format', '{{.Server.Os}}']);
    if (!r.ok) {
      if (/permission denied/i.test(r.stderr)) throw new Problem('error', 'You have no permission to use Docker', reason(r), RETRY);
      throw notRunning(r);
    }
    if (r.stdout.trim() === 'windows') throw new Problem('error', 'Docker is set to Windows containers', 'Spanner Omni is a Linux container. Switch Docker Desktop to Linux containers, then choose Retry.', RETRY);
  }

  /**
   * The container, volume or network with oIDE's name, or undefined. Someone else's with that name is a problem, never touched.
   * @param {'container' | 'volume' | 'network'} kind
   * @returns {Promise<any>}
   */
  async function find(kind) {
    const r = await docker([kind, 'inspect', NAME]);
    if (!r.ok) {
      if (/no such|not found/i.test(r.stderr)) return undefined;
      throw new Problem('error', `Docker could not look up oIDE's ${kind}`, reason(r), RETRY);
    }
    const [it] = JSON.parse(r.stdout);
    const labels = kind === 'container' ? it.Config?.Labels : it.Labels;
    if (labels?.[LABEL_KEY] !== LABEL_VALUE) throw new Problem('error', `A Docker ${kind} that is not oIDE's is named ${NAME}`, "It does not have oIDE's label, so oIDE leaves it alone. Rename or remove it, then choose Retry.", RETRY);
    return it;
  }

  /** @returns {Promise<Container | undefined>} */
  async function findContainer() {
    const c = await find('container');
    if (!c) return undefined;
    const bound = c.HostConfig?.PortBindings?.[`${PORT_INSIDE}/tcp`] ?? [];
    const port = Number(bound[0]?.HostPort) || undefined;
    return {
      id: c.Id,
      running: c.State.Running === true,
      exitCode: c.State.ExitCode,
      startedAt: c.State.StartedAt,
      port,
      fits: c.Config.Image === IMAGE && bound.length === 1 && bound[0].HostIp === '127.0.0.1' && port !== undefined,
    };
  }

  /** @param {string} id */
  async function removeContainer(id) {
    // Stopped first, so that the volume needs no recovery.
    await must("oIDE's old container could not be stopped", [...STOP_ARGS, id], { timeout: STOP_TIMEOUT_MS });
    await must("oIDE's old container could not be removed", ['rm', id]);
    if (started === id) started = undefined;
  }

  async function download() {
    if ((await docker(['image', 'inspect', '--format', '{{.Id}}', IMAGE])).ok) return removeImages(IMAGE);
    const before = ((await readState()).pulled ?? []).filter((i) => i !== IMAGE);
    const text = 'Downloading Spanner Omni…';
    const detail = 'About 463 MB. This can take a few minutes.';
    await working(text, detail, 0);
    // Before the download, so that one that oIDE's end interrupts is still known as oIDE's.
    await remember({ pulled: [...before, IMAGE] });
    let output = '';
    let shown = 0;
    const r = await docker(['pull', IMAGE], {
      timeout: PULL_TIMEOUT_MS,
      onOutput: (chunk) => {
        output += chunk;
        const p = pullProgress(output);
        if (p <= shown) return;
        shown = p;
        void working(text, detail, p).catch(() => undefined);
      },
    });
    if (!r.ok) {
      // Nothing of oIDE's came; an image the person gets later is theirs.
      await remember({ pulled: before });
      const why = reason(r);
      if (/no space left/i.test(why)) throw new Problem('error', 'The disk is full: Spanner Omni needs about 1.2 GB', `Free some space, then choose Retry.\n${why}`, RETRY);
      const offline = /no such host|timeout|timed out|unreachable|connection refused|lookup /i.test(why);
      throw new Problem('error', 'The download of Spanner Omni failed', `${offline ? "Check the internet connection and Docker's proxy settings, then choose Retry.\n" : ''}${why}`, RETRY);
    }
    await removeImages(IMAGE);
  }

  /** Delete the images that oIDE downloaded, and remember those that Docker does not let go yet. @param {string} [except] */
  async function removeImages(except) {
    const kept = [];
    for (const image of (await readState()).pulled ?? []) {
      const r = image === except ? undefined : await docker(['image', 'rm', image]);
      if (r?.ok || (r && /no such image/i.test(r.stderr))) continue;
      kept.push(image);
      // Another container of the person may use the same image.
      if (r) ctx.log.warn('a Spanner Omni image was kept:', reason(r));
    }
    await remember({ pulled: kept });
    return undefined;
  }

  /** @param {number} port */
  async function create(port) {
    for (const kind of /** @type {const} */ (['network', 'volume'])) {
      if (!(await find(kind))) await must(`Docker could not create a ${kind} for Spanner Omni`, [kind, 'create', '--label', `${LABEL_KEY}=${LABEL_VALUE}`, NAME]);
    }
    await must('Docker could not create the container for Spanner Omni', createArgs(port));
  }

  /** oIDE's container, started. It makes one when there is none, or when it cannot start as it is. @returns {Promise<Container>} */
  async function startContainer() {
    let c = await findContainer();
    if (c?.running && c.fits) {
      started = c.id;
      return { ...c, wasRunning: true };
    }
    if (c && !c.fits) {
      await removeContainer(c.id);
      c = undefined;
    }
    let why = '';
    for (let left = 3; left; left--) {
      if (!c) {
        await download();
        await working('Creating the container for Spanner Omni…', '');
        const port = (PORT_TAKEN.test(why) ? undefined : await freePort(opts.port ?? PORT)) ?? (await freePort(0));
        if (!port) break;
        await create(port);
        c = await findContainer();
        if (!c) throw new Problem('error', 'The container for Spanner Omni is gone', 'Something else removed it just after oIDE made it.', RETRY);
      }
      await working('Starting local Spanner Omni…', 'The first start can take a minute.');
      started = c.id;
      const r = await docker(['start', c.id]);
      const now = r.ok ? await findContainer() : undefined;
      if (now) return now;
      why = `${r.stderr}\n${r.message}`;
      if (!PORT_TAKEN.test(why) && !NETWORK_GONE.test(why)) throw new Problem('error', 'Docker could not start Spanner Omni', reason(r), RETRY);
      // Port and network are part of the container; the data is in the volume, so a new container keeps it.
      await removeContainer(c.id);
      c = undefined;
    }
    throw new Problem('error', 'Docker could not start Spanner Omni', why.trim() || 'No free port was found.', RETRY);
  }

  /** @param {number} ms */
  const sleep = (ms) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stopping.signal.removeEventListener('abort', done);
        resolve(undefined);
      };
      const timer = setTimeout(done, ms);
      stopping.signal.addEventListener('abort', done);
      if (stopping.signal.aborted) done();
    });

  /** What the container logged since its last start. @param {Container} c */
  async function logOf(c) {
    const r = await docker(['logs', '--since', c.startedAt, c.id]);
    return `${r.stdout}\n${r.stderr}`;
  }

  /**
   * Wait for this start's "Spanner is ready"; the image has no health check.
   * @param {Container} c
   * @returns {Promise<'ready' | 'exited' | 'stopped'>} `stopped`: something told it to stop; `exited`: it crashed.
   */
  async function untilReady(c) {
    const end = Date.now() + readyTimeoutMs;
    for (;;) {
      const log = await logOf(c);
      const down = log.includes(TOLD_TO_STOP);
      const now = await findContainer();
      if (!now?.running || now.id !== c.id) return down ? 'stopped' : 'exited';
      if (!down && log.includes('Spanner is ready')) return 'ready';
      if (stopping.signal.aborted) throw new Error('stopped');
      if (Date.now() > end) {
        throw new Problem('error', 'Local Spanner Omni was not ready in time', `It may still be starting; Retry waits for it again. Its last lines:\n${log.trim().split('\n').slice(-5).join('\n').slice(-800)}`, RETRY);
      }
      await sleep(pollMs);
    }
  }

  // ---- the CLI's connection

  /** @returns {Promise<Record<string, unknown> | undefined>} undefined: there is none; throws when it cannot be read */
  async function readConfig() {
    let text;
    try {
      text = await readFile(configFile(env), 'utf8');
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return undefined;
      throw err;
    }
    const c = JSON.parse(text);
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('not an object');
    return c;
  }

  /** @param {readonly string[]} args @param {number} [timeout] */
  const spannercg = (args, timeout) => runner.run(/** @type {ReadyCli} */ (cli).program, args, timeout ? { timeout } : {});

  /** @returns {Promise<Connection>} */
  async function connection() {
    const { endpoints = [] } = await readState();
    let where = 'the connection that is set on this computer';
    /** @type {LocalDatabase | undefined} */
    let local;
    try {
      const c = await readConfig();
      if (c?.backend === 'omni' && typeof c.endpoint === 'string') {
        if (endpoints.includes(c.endpoint)) return { kind: 'ours', endpoint: c.endpoint };
        where = `Spanner Omni at ${c.endpoint}`;
        local = localDatabase(c);
      } else if (typeof c?.instance === 'string') where = `Google Cloud Spanner, instance ${c.instance}`;
    } catch (err) {
      return { kind: 'other', where: configFile(env), problem: `The file could not be read: ${/** @type {Error} */ (err).message}` };
    }
    const r = await spannercg(['repos', '--json']);
    if (r.ok) return { kind: 'other', where, ...(local ? { local } : {}) };
    if (/No shared instance is configured/i.test(r.stderr + r.stdout)) return { kind: 'none' };
    return { kind: 'other', where, ...(local ? { local } : {}), problem: reason(r) };
  }

  /** Point the CLI at the container, unless it is already. Its config is written only when it had none, or oIDE's own. @param {number} port */
  async function connect(port) {
    const endpoint = `localhost:${port}`;
    const before = await connection();
    if (before.kind === 'other') return before;
    if (before.kind === 'none' || before.endpoint !== endpoint || !(await spannercg(['repos', '--json'])).ok) {
      await working('Connecting spannercg to local Spanner Omni…', '');
      const { endpoints = [] } = await readState();
      await remember({ endpoints: [...new Set([...endpoints, endpoint])] });
      const r = await spannercg(['setup', '--backend', 'omni', '--endpoint', endpoint], 3 * 60_000);
      const after = await connection();
      // Its exit code alone says too little (ADR 0065, section 5).
      const check = r.ok ? await spannercg(['repos', '--json']) : r;
      if (!check.ok || after.kind !== 'ours' || after.endpoint !== endpoint) throw new Problem('error', 'spannercg could not connect to local Spanner Omni', reason(check), RETRY);
    }
    await remember({ endpoints: [endpoint], setUp: true });
    return undefined;
  }

  // ---- the steps together

  /**
   * The person's own Spanner Omni on this computer is down, and no one says when it is back: look at the connection anew once its
   * port answers. Starts no program until then.
   * @param {string} endpoint
   */
  function lookAgain(endpoint) {
    clearTimeout(lookingAgain);
    if (stopping.signal.aborted) return;
    lookingAgain = setTimeout(async () => {
      const open = await answers(endpoint);
      if (stopping.signal.aborted || busy) return;
      if (!open) {
        vainLooks = 0;
        return lookAgain(endpoint);
      }
      vainLooks++;
      void exclusively(check);
    }, (opts.lookAgainMs ?? LOOK_AGAIN_MS) * 2 ** Math.min(vainLooks, 4));
  }

  /** A connection oIDE did not make: use it as it is. @param {Extract<Connection, { kind: 'other' }>} c @param {State} state */
  function leaveAlone(c, state) {
    const actions = state.accepted ? [REMOVE_ACTION] : [];
    database = !c.local ? { kind: 'shared' } : c.problem ? undefined : c.local;
    if (c.local && c.problem) lookAgain(c.local.endpoint);
    else vainLooks = 0;
    if (c.problem) return show({ state: 'attention', text: "spannercg's database cannot be reached", detail: `${c.where}\n${c.problem}\noIDE did not make this connection and does not change it.`, actions: [{ command: CHECK, title: 'Check again' }, ...actions] });
    return show({ state: 'ok', text: 'spannercg is connected to a database', detail: `${c.where}\noIDE did not make this connection and does not change it.`, actions });
  }

  function offer() {
    database = { kind: 'none' };
    return show({
      state: 'ok',
      text: 'spannercg is ready; no database is connected',
      detail: 'Each project can have an index of its own without one. A database adds questions across projects. Spanner Omni is one that runs on this computer; its licence allows only non-production and non-commercial use.',
      actions: [{ command: USE, title: 'Use local Spanner Omni' }, LICENCE_ACTION],
    });
  }

  async function ask() {
    const yes = await ctx.ui.confirm({
      title: 'Use local Spanner Omni',
      message: 'Download Spanner Omni and run it on this computer? By continuing you accept its licence.',
      detail: [
        `Licence: ${LICENCE.name} (${LICENCE.version})`,
        LICENCE.url,
        'Spanner Omni may NOT be used in production or for commercial purposes. This free edition is for non-production and non-commercial use only. If you are not sure that your use is allowed, choose Cancel and read the licence first.',
        '',
        `What: Google's Spanner Omni 2026.r4-lts.1, a database, from us-docker.pkg.dev, with your own Docker.`,
        'Download: about 463 MB.',
        'Disk: about 1.2 GB, plus the indexes of your projects.',
        'Memory: up to 8 GB, and up to 4 processors, while oIDE runs. Google recommends 16 GB for larger use.',
        'It runs only on this computer: other computers on your network cannot reach it.',
        '',
        `oIDE makes a Docker container, volume and network named ${NAME}, starts them with oIDE, and connects spannercg to them.`,
      ].join('\n'),
      confirmLabel: 'Accept and download',
    });
    if (yes) await remember({ accepted: { licence: LICENCE.url, version: LICENCE.version, image: IMAGE, at: new Date().toISOString() } });
    return yes;
  }

  /** From whatever is there to a running database that spannercg uses. */
  async function bringUp() {
    database = undefined;
    unwatch();
    await working('Starting local Spanner Omni…', 'Checking Docker.');
    await checkDocker();
    for (;;) {
      const c = await startContainer();
      await working('Starting local Spanner Omni…', 'Waiting until it is ready.');
      const how = await untilReady(c);
      if (how === 'ready') {
        const other = await connect(/** @type {number} */ (c.port));
        if (other) {
          // The person connected spannercg themselves meanwhile.
          await docker([...STOP_ARGS, c.id], { timeout: STOP_TIMEOUT_MS });
          started = undefined;
          return leaveAlone(other, await readState());
        }
        await show({
          state: 'ok',
          text: 'Local Spanner Omni is running',
          detail: `On this computer only, at localhost:${c.port}. oIDE stops it when oIDE closes. For non-production and non-commercial use only.`,
          actions: [REMOVE_ACTION, LICENCE_ACTION],
        });
        watch(c.id);
        database = localDatabase(await readConfig());
        return;
      }
      if (how === 'exited') await beforeRestart();
      // Found running but on its way down: the stop of the last oIDE, which does not wait for it. Just start it again.
      else if (!c.wasRunning) throw stopped();
    }
  }

  function stopped() {
    started = undefined;
    return new Problem('attention', 'Local Spanner Omni was stopped', 'Something other than oIDE stopped it. Your indexes are kept.', { command: USE, title: 'Start again' });
  }

  /** Wait before a crashed container starts again; throws when it crashed too often. */
  async function beforeRestart() {
    const wait = restartWaits[restarts];
    const last = (await docker(['logs', '--tail', '5', NAME]).catch(() => undefined)) ?? { stdout: '', stderr: '' };
    const lines = `${last.stdout}\n${last.stderr}`.trim().slice(-800);
    if (wait === undefined) {
      started = undefined;
      throw new Problem('error', 'Local Spanner Omni keeps stopping by itself', `oIDE started it again ${restarts} times and now leaves it stopped. Your indexes are kept. Its last lines:\n${lines}`, { command: USE, title: 'Start again' });
    }
    restarts++;
    await show({ state: 'attention', text: `Local Spanner Omni stopped by itself; starting it again (${restarts} of ${restartWaits.length})`, detail: `In ${Math.ceil(wait / 1000)} seconds. Its last lines:\n${lines}` });
    await sleep(wait);
  }

  function unwatch() {
    watching?.abort();
    watching = undefined;
  }

  /** Until the container exits, then see why. @param {string} id */
  function watch(id) {
    const mine = new AbortController();
    watching = mine;
    void (async () => {
      const program = findOnPath('docker', env);
      const waited = program && (await runner.run(program, ['wait', id], { timeout: 0, signal: mine.signal }));
      while (busy) await busy;
      if (watching !== mine || stopping.signal.aborted) return;
      await exclusively(async () => {
        await checkDocker();
        const c = await findContainer();
        // Started again by someone else; or Docker cannot wait for it, and asking on and on would not end.
        if (c?.running) return waited && waited.ok ? bringUp() : ctx.log.warn('oIDE will not notice when local Spanner Omni stops:', waited ? reason(waited) : 'no docker');
        if (!c || c.exitCode === 0 || (await logOf(c)).includes(TOLD_TO_STOP)) throw stopped();
        await beforeRestart();
        await bringUp();
      });
    })();
  }

  /** What the extension does by itself: go on with what the person set up, else offer it. */
  async function check() {
    const state = await readState();
    const conn = await connection();
    if (conn.kind === 'other') return leaveAlone(conn, state);
    if (!state.accepted) return offer();
    database = undefined;
    if (!isAccepted(state)) {
      return show({ state: 'attention', text: 'Spanner Omni has a new version or licence', detail: 'Local Spanner Omni stays stopped until you accept it. Your indexes are kept.', actions: [{ command: USE, title: 'Continue' }, LICENCE_ACTION, REMOVE_ACTION] });
    }
    if (!state.setUp) {
      if (conn.kind === 'none') database = { kind: 'none' };
      return show({ state: 'attention', text: 'Local Spanner Omni is not set up yet', detail: 'The last setup did not finish.', actions: [{ command: USE, title: 'Continue' }, LICENCE_ACTION, REMOVE_ACTION] });
    }
    await bringUp();
  }

  async function use() {
    const state = await readState();
    const conn = await connection();
    if (conn.kind === 'other') return leaveAlone(conn, state);
    // Before the question: no one should accept a licence for something that cannot run.
    await checkDocker();
    if (!isAccepted(state) && !(await ask())) return check();
    await bringUp();
  }

  async function remove() {
    const yes = await ctx.ui.confirm({
      title: 'Remove local Spanner Omni',
      message: 'Remove local Spanner Omni and everything in it? Every local index stored in it is lost.',
      detail: [
        `This deletes oIDE's Docker container, volume and network (${NAME}), the Spanner Omni image that oIDE downloaded, and spannercg's connection to them.`,
        'It cannot be undone. The .spannercg folders in your projects, and any Spanner Omni you run yourself, are not touched.',
      ].join('\n'),
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!yes) return;
    unwatch();
    try {
      await working('Removing local Spanner Omni…', '');
      await checkDocker();
      const c = await findContainer();
      // Its data goes too, so there is nothing to shut down cleanly for.
      if (c) await must("oIDE's container could not be removed", ['rm', '-f', c.id]);
      started = undefined;
      for (const kind of /** @type {const} */ (['volume', 'network'])) {
        if (await find(kind)) await must(`oIDE's ${kind} could not be removed`, [kind, 'rm', NAME]);
      }
      await removeImages();
      if ((await connection()).kind === 'ours') await rm(configFile(env), { force: true });
      const { pulled } = await readState();
      await rm(stateFile, { force: true });
      if (pulled?.length) await remember({ pulled });
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      // Retry would set it up again.
      throw new Problem(err.state, err.message, err.detail, err.action.command === GET_DOCKER ? err.action : REMOVE_ACTION);
    }
    await check();
  }

  /** @param {unknown} err */
  async function failed(err) {
    if (stopping.signal.aborted) return;
    const p = err instanceof Problem ? err : new Problem('error', 'Local Spanner Omni could not be checked', /** @type {Error} */ (err).message, RETRY);
    ctx.log.warn(`local Spanner Omni: ${p.message}. ${p.detail}`);
    const { accepted, setUp } = await readState();
    // Without one that ever worked, nothing waits for it: projects get an index of their own.
    database = !setUp && (await connection()).kind === 'none' ? { kind: 'none' } : undefined;
    const more = [...(p.action.command === GET_DOCKER ? [RETRY] : []), ...(accepted && p.action !== REMOVE_ACTION ? [REMOVE_ACTION] : []), LICENCE_ACTION];
    await show({ state: p.state, text: p.message, detail: p.detail, actions: [p.action, ...more] });
  }

  /** One at a time: a click while something runs changes nothing. @param {() => Promise<void>} job */
  function exclusively(job) {
    if (busy) return busy;
    // What this step finds decides whether to look again.
    clearTimeout(lookingAgain);
    opts.onDatabase?.(undefined);
    busy = job()
      .catch(failed)
      .catch((err) => ctx.log.error('local Spanner Omni:', err))
      .finally(() => {
        busy = undefined;
        if (!stopping.signal.aborted) opts.onDatabase?.(database);
      });
    return busy;
  }

  /** A person's click, or a new start of the extension, starts counting crashes again. @param {() => Promise<void>} job */
  function exclusivelyAfresh(job) {
    if (!cli || busy) return busy ?? Promise.resolve();
    restarts = 0;
    return exclusively(job);
  }

  /** @param {() => Promise<void>} job */
  function click(job) {
    if (!busy) installFailed = false;
    return exclusivelyAfresh(job);
  }

  return {
    /** The CLI is there, or was installed or checked again. @param {ReadyCli} ready */
    cliReady(ready) {
      cli = ready;
      installFailed = ready.status.state === 'error';
      return exclusivelyAfresh(check);
    },
    /**
     * Whether spannercg is still connected to this database. The person can connect it to another one in a terminal at any
     * time; then this looks at the connection anew, and `onDatabase` tells.
     * @param {LocalDatabase} db
     */
    async isConnected(db) {
      const now = localDatabase(await readConfig().catch(() => undefined));
      if (now?.endpoint === db.endpoint && now.registryDatabase === db.registryDatabase) return true;
      void exclusivelyAfresh(check);
      return false;
    },
    use: () => click(use),
    check: () => click(check),
    remove: () => click(remove),
    /** The extension stops: tell Docker to stop the container, and do not wait the minutes that may take. */
    dispose() {
      stopping.abort();
      clearTimeout(lookingAgain);
      const program = findOnPath('docker', env);
      if (started && program) {
        const cmd = programCommand(program, [...STOP_ARGS, started], process.platform, env);
        const child = spawn(cmd.file, cmd.args, { cwd: os.tmpdir(), env, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: cmd.verbatim });
        child.on('error', () => undefined);
        child.unref();
      }
      runner.dispose();
    },
  };
}

/** Register the buttons. Nothing starts until the CLI is there (`cliReady`). @param {ExtensionContext} ctx @param {(db: Database | undefined) => void} [onDatabase] */
export function startOmni(ctx, onDatabase) {
  const omni = createOmni(ctx, onDatabase ? { onDatabase } : {});
  ctx.subscriptions.push(
    omni,
    // A button answers at once; what happens next shows as the status.
    ctx.commands.register(USE, () => void omni.use()),
    ctx.commands.register(CHECK, () => void omni.check()),
    ctx.commands.register(REMOVE, () => void omni.remove()),
    ctx.commands.register(READ_LICENCE, () => ctx.ui.openExternal(LICENCE.url)),
    ctx.commands.register(GET_DOCKER, () => ctx.ui.openExternal(DOCKER_URL)),
  );
  return omni;
}
