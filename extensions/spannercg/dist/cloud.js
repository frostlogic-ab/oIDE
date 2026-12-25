// Connects spannercg to a team's Google Cloud Spanner (ADR 0065, fifth amendment): the settings and their format, `spannercg connect`,
// the Google sign-in through gcloud, readable errors, and the yes that each project needs before oIDE publishes it there.
// oIDE never reads, stores or logs Google credentials: gcloud writes them, and the CLI uses them.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { errorText, findOnPath, Problem, redact } from './spannercg.js';

export const CONNECT = 'spannercg.cloudConnect';
export const SIGN_IN = 'spannercg.cloudSignIn';
export const CANCEL_SIGN_IN = 'spannercg.cloudCancelSignIn';
export const GET_GCLOUD = 'spannercg.cloudGetGcloud';
export const GUIDE = 'spannercg.cloudGuide';
/** On a project's status. */
export const PUBLISH = 'spannercg.publishProject';

export const GCLOUD_URL = 'https://cloud.google.com/sdk/docs/install';
/** How a platform team makes the instance. oIDE does not: it costs money. */
export const GUIDE_URL = 'https://github.com/cloudspannerecosystem/spannercg#onboard-repos-as-the-platform-team';

export const SETTINGS = Object.freeze({ project: 'spannercg.cloudProject', instance: 'spannercg.cloudInstance', registryDatabase: 'spannercg.registryDatabase' });
/** What spannercg calls its list of repos unless told otherwise. */
export const DEFAULT_REGISTRY = 'codegraph-registry';
export const LOGIN_ARGS = Object.freeze(['auth', 'application-default', 'login']);

/** Long enough to find a phone or a security key. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const CONNECT_TIMEOUT_MS = 3 * 60_000;

/** The formats of Google Cloud. None has a character that a shell, cmd.exe or an option parser reads. */
const FORMATS = Object.freeze({
  // With the domain that old projects of an organisation have: `example.com:my-project`.
  project: /^(?:[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/,
  instance: /^[a-z][a-z0-9-]{0,62}[a-z0-9]$/,
  registryDatabase: /^[a-z][a-z0-9_-]{0,28}[a-z0-9]$/,
});
const RULES = Object.freeze({
  project: 'a Google Cloud project id: 6 to 30 lower-case letters, digits and dashes, such as acme-prod',
  instance: 'a Spanner instance id: 2 to 64 lower-case letters, digits and dashes, such as code-knowledge',
  registryDatabase: 'a database name: 2 to 30 lower-case letters, digits, dashes and underscores',
});

/**
 * @typedef {import('@oide/extension-api').ExtensionContext} ExtensionContext
 * @typedef {import('@oide/extension-api').ProjectInfo} ProjectInfo
 * @typedef {import('@oide/extension-api').StatusAction} StatusAction
 * @typedef {{ instance: string, project?: string, registryDatabase: string }} CloudTarget Without `project` the Google libraries choose
 *   one; only a connection made in a terminal can lack it.
 * @typedef {{ repoId: string, at: string, begun?: boolean, done?: string, withdrawn?: boolean }} Consent The person's yes to publishing one
 *   project to one Cloud Spanner. `begun`: oIDE started to publish under this id when there was no graph with it, so one that is there is oIDE's. A
 *   teammate's oIDE has the same id, so this goes again as soon as `repos` shows that nothing arrived (`isTheirs` in projects.js). `done`: when it was
 *   confirmed there. `withdrawn`: the person removed the index, so nothing more goes there.
 */

// ---- which Cloud Spanner

/** Whether a value has the format of Google Cloud. @param {keyof typeof FORMATS} what @param {unknown} value @returns {value is string} */
export const isValid = (what, value) => typeof value === 'string' && FORMATS[what].test(value);

/**
 * The Cloud Spanner that the settings name, checked before anything runs with it.
 * @param {{ project?: unknown, instance?: unknown, registryDatabase?: unknown }} values
 * @returns {{ target: Required<CloudTarget> } | { problem: string }}
 */
export function targetFrom(values) {
  const { project, instance, registryDatabase } = values;
  const missing = /** @type {const} */ (['project', 'instance']).filter((k) => !values[k]).map((k) => SETTINGS[k]);
  if (missing.length) return { problem: `Fill in ${missing.join(' and ')} below, then choose Connect to Cloud Spanner again. Your platform team knows them.` };
  for (const what of /** @type {const} */ (['project', 'instance', 'registryDatabase'])) {
    if (values[what] && !isValid(what, values[what])) return { problem: `Correct ${SETTINGS[what]}: it has to be ${RULES[what]}. Nothing was started.` };
  }
  return { target: { project: String(project), instance: String(instance), registryDatabase: registryDatabase ? String(registryDatabase) : DEFAULT_REGISTRY } };
}

/** The Cloud Spanner that spannercg's config names, if it names one in the right format. @param {Record<string, unknown> | undefined} c @returns {CloudTarget | undefined} */
export function cloudOf(c) {
  if (!c || c['backend'] === 'omni' || !isValid('instance', c['instance'])) return undefined;
  const { project, registryDatabase = DEFAULT_REGISTRY } = c;
  if ((project !== undefined && !isValid('project', project)) || !isValid('registryDatabase', registryDatabase)) return undefined;
  return { instance: c['instance'], registryDatabase, ...(project ? { project } : {}) };
}

/** One text per database, to compare and to remember a yes by. @param {CloudTarget} t */
export const cloudAddress = (t) => `cloud:${t.project ?? ''}/${t.instance}/${t.registryDatabase}`;

/** @param {CloudTarget} t */
export const cloudName = (t) => `Cloud Spanner instance ${t.instance}${t.project ? ` in project ${t.project}` : ''}`;

/** @param {Required<CloudTarget>} t */
export const connectArgs = (t) => ['connect', '--project', t.project, '--instance', t.instance, '--registry-db', t.registryDatabase];

/** Ties a run to this Cloud Spanner, whatever this computer is connected to by then. @param {CloudTarget} t @returns {Record<string, string | undefined>} */
export function cloudEnv(t) {
  return {
    SPANNERCG_SPANNER_BACKEND: 'cloud',
    SPANNERCG_SPANNER_INSTANCE: t.instance,
    SPANNERCG_SPANNER_PROJECT: t.project,
    SPANNERCG_SPANNER_ENDPOINT: undefined,
    SPANNERCG_REGISTRY_DATABASE: t.registryDatabase,
    // The text of the files stays here. It wins over a `storeSource` in the repo's own spannercg.json.
    SPANNERCG_STORE_SOURCE: '0',
  };
}

// ---- what went wrong

const NO_SIGN_IN = /UNAUTHENTICATED|No active Google Cloud credentials|No Google Cloud credentials|load the default credentials|credentials are missing or expired|sign-in has expired|invalid_grant|invalid_rapt|\breauth\b/i;
/** Around whatever went wrong while the Google libraries got a token: an expired sign-in, but also a network that does not reach Google's sign-in server. */
const NO_TOKEN = /Getting metadata from plugin failed/i;
const API_OFF = /SERVICE_DISABLED|API has not been used|is disabled\. Enable it/i;
const NO_PERMISSION = /PERMISSION_DENIED|Your account can.t read|This account cannot access|missing IAM permission/i;
const NO_CONNECTION = /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|\bUNAVAILABLE\b|DEADLINE_EXCEEDED|timed out|took too long|Could not (?:reach|connect)|unreachable\b(?! right now)/i;
const NO_REGISTRY = /Database not found|No registry database|database '[^']*' does not exist/i;
const NOT_FOUND = /\bNOT_FOUND\b|Instance not found|instance "[^"]*" was not found/i;

/** @param {string} text */
export const needsSignIn = (text) => NO_SIGN_IN.test(text) || (NO_TOKEN.test(text) && !NO_CONNECTION.test(text));

/** Whether waiting for the network helps. @param {string} text */
export const isOffline = (text) => NO_CONNECTION.test(text) && !needsSignIn(text);

/**
 * What an error of spannercg on Cloud Spanner means, in words, with what to do about it. Undefined: not a known one.
 * @param {string} said @param {CloudTarget} target
 * @param {'read' | 'publish'} [doing]
 * @returns {{ text: string, detail: string, kind: 'sign-in' | 'api' | 'permission' | 'registry' | 'instance' | 'connection' } | undefined}
 */
export function explain(said, target, doing = 'read') {
  const where = cloudName(target);
  if (needsSignIn(said)) return { kind: 'sign-in', text: 'Sign in to Google Cloud: the sign-in is missing or has expired', detail: 'gcloud does it in your browser. oIDE does not see your password or the sign-in it keeps.' };
  if (API_OFF.test(said)) return { kind: 'api', text: 'The Cloud Spanner API is off in this Google Cloud project', detail: `Ask an admin of the project to turn on spanner.googleapis.com, or check ${SETTINGS.project}.` };
  if (NO_PERMISSION.test(said)) {
    return {
      kind: 'permission',
      text: `Your Google account has no permission to ${doing === 'publish' ? 'publish to' : 'read'} Cloud Spanner instance ${target.instance}`,
      detail:
        doing === 'publish'
          ? `Ask your platform team for the role Cloud Spanner Database User (roles/spanner.databaseUser) on ${where}. The first time a project is published it makes a database, which needs Cloud Spanner Database Admin (roles/spanner.databaseAdmin).`
          : `Ask your platform team for the role Cloud Spanner Database Reader (roles/spanner.databaseReader) on ${where}.`,
    };
  }
  // Before the instance: spannercg reports both as NOT_FOUND.
  if (NO_REGISTRY.test(said) && !/Instance not found/i.test(said)) {
    return { kind: 'registry', text: `spannercg is not set up on Cloud Spanner instance ${target.instance}`, detail: `It has no database "${target.registryDatabase}", or there is no such instance. Check the names with your platform team, who can set it up with spannercg setup.` };
  }
  if (NOT_FOUND.test(said)) return { kind: 'instance', text: `There is no Cloud Spanner instance ${target.instance}`, detail: `Check ${SETTINGS.project} and ${SETTINGS.instance} with your platform team. oIDE does not create an instance, because it costs money; the guide says how.` };
  if (NO_CONNECTION.test(said)) return { kind: 'connection', text: 'Google Cloud cannot be reached', detail: 'Check the internet connection, and your VPN or proxy.' };
  return undefined;
}

/** A problem with Cloud Spanner. The connection that was there before still holds. */
export class CloudProblem extends Problem {
  /** @param {import('@oide/extension-api').StatusUpdate['state']} state @param {string} text @param {string} detail @param {StatusAction[]} actions */
  constructor(state, text, detail, actions) {
    super(state, text, detail, /** @type {StatusAction} */ (actions[0]));
    this.actions = actions;
  }
}

const SIGN_IN_ACTION = Object.freeze({ command: SIGN_IN, title: 'Sign in to Google Cloud' });
const GUIDE_ACTION = Object.freeze({ command: GUIDE, title: 'How to set up an instance' });

/** @param {string} said without secrets @param {CloudTarget} target @param {StatusAction} retry */
export function problemOf(said, target, retry) {
  const p = explain(said, target);
  if (!p) return new CloudProblem('error', 'spannercg could not connect to Cloud Spanner', `${cloudName(target)}\n${said}`, [retry]);
  const actions = p.kind === 'sign-in' ? [SIGN_IN_ACTION, retry] : p.kind === 'instance' || p.kind === 'registry' ? [retry, GUIDE_ACTION] : [retry];
  return new CloudProblem(p.kind === 'sign-in' ? 'attention' : 'error', p.text, `${p.detail}\n${said}`, actions);
}

// ---- connecting

/**
 * @param {ExtensionContext} ctx
 * @param {{ env: Record<string, string | undefined>, runner: ReturnType<typeof import('./run.js').createRunner>, configFile: string, working: (text: string, detail: string, actions?: StatusAction[]) => Promise<void> }} o
 *   `configFile`: where spannercg keeps its connection.
 */
export function createCloud(ctx, { env, runner, configFile, working }) {
  const RETRY = Object.freeze({ command: CONNECT, title: 'Try again' });
  /** The sign-in that runs. @type {AbortController | undefined} */
  let signingIn;

  /** @param {StatusAction} [retry] */
  function gcloud(retry = RETRY) {
    const program = findOnPath('gcloud', env);
    if (program) return program;
    throw new CloudProblem('attention', 'Connecting to Cloud Spanner needs the Google Cloud CLI (gcloud), which was not found', 'oIDE does not install it. Get it, then choose Try again. If it is still not found, restart oIDE first.', [{ command: GET_GCLOUD, title: 'Get the Google Cloud CLI' }, retry]);
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async function rawConfig() {
    try {
      const c = JSON.parse(await readFile(configFile, 'utf8'));
      return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
    } catch {
      return {};
    }
  }

  /** Whether spannercg is connected to it. @param {CloudTarget} target */
  async function isSaved(target) {
    const now = cloudOf(await rawConfig());
    return now !== undefined && cloudAddress(now) === cloudAddress(target);
  }

  /**
   * Save the connection as `connect` does. Only for when `connect` does not get that far although the sign-in works: it asks
   * `gcloud auth list` first, which it cannot start on Windows (gcloud is a .cmd there), and which knows nothing of an
   * application-default sign-in alone (0.1.19).
   * @param {Required<CloudTarget>} target
   */
  async function save(target) {
    const { endpoint: _, ...rest } = await rawConfig();
    await mkdir(path.dirname(configFile), { recursive: true });
    await writeFile(`${configFile}.oide`, `${JSON.stringify({ ...rest, backend: 'cloud', ...target }, null, 2)}\n`, { mode: 0o600 });
    await rename(`${configFile}.oide`, configFile);
  }

  /** Ask, then let gcloud sign the person in through their browser. @returns {Promise<boolean>} false: they did not want to after all */
  async function signIn() {
    const program = gcloud();
    const yes = await ctx.ui.confirm({
      title: 'Sign in to Google Cloud',
      message: 'Sign in to Google Cloud now? gcloud opens your browser for it.',
      detail: [
        'oIDE starts: gcloud auth application-default login',
        'Google asks you which account to use. gcloud keeps the sign-in on this computer, for every program that uses Google Cloud, and replaces an earlier one.',
        'oIDE does not see your password, and does not read, store or log the sign-in.',
      ].join('\n'),
      confirmLabel: 'Sign in',
    });
    if (!yes) return false;
    const stop = new AbortController();
    signingIn = stop;
    try {
      await working('Waiting for you to sign in to Google Cloud…', 'Go on in your browser.', [{ command: CANCEL_SIGN_IN, title: 'Cancel' }]);
      const r = await runner.run(program, LOGIN_ARGS, { timeout: SIGN_IN_TIMEOUT_MS, signal: stop.signal });
      if (stop.signal.aborted) return false;
      if (!r.ok) throw new CloudProblem('error', 'Signing in to Google Cloud did not work', errorText(r.stderr, r.stdout, r.message), [{ ...SIGN_IN_ACTION, title: 'Sign in again' }, RETRY]);
      return true;
    } finally {
      signingIn = undefined;
    }
  }

  return {
    /** Whether the person wants a Cloud Spanner at all: they filled in which one. */
    async isNamed() {
      const values = await Promise.all([SETTINGS.project, SETTINGS.instance].map((key) => ctx.settings.get(key)));
      return values.some(Boolean);
    },
    /** What the settings name now. */
    async target() {
      const [project, instance, registryDatabase] = await Promise.all([SETTINGS.project, SETTINGS.instance, SETTINGS.registryDatabase].map((key) => ctx.settings.get(key)));
      return targetFrom({ project, instance, registryDatabase });
    },
    /** Throws when there is no gcloud. */
    needGcloud: () => void gcloud(),
    signIn,
    cancelSignIn: () => signingIn?.abort(),
    /**
     * `spannercg connect`, and the sign-in before it when that is missing. Throws a CloudProblem; the connection of before then holds.
     * @param {string} program the CLI @param {Required<CloudTarget>} target
     */
    async connect(program, target) {
      gcloud();
      for (let signedIn = false; ; signedIn = true) {
        await working('Connecting spannercg to Cloud Spanner…', cloudName(target));
        const r = await runner.run(program, connectArgs(target), { timeout: CONNECT_TIMEOUT_MS });
        // Its own words say too little about what is not found, and nothing about a sign-in that works after all.
        const check = await runner.run(program, ['repos', '--json'], { env: cloudEnv(target) });
        if (check.ok && !(await isSaved(target)) && (r.ok || /No active Google Cloud credentials/i.test(r.stdout + r.stderr))) await save(target);
        if (check.ok && (await isSaved(target))) return;
        const first = r.ok ? '' : errorText(r.stderr, r.stdout, r.message);
        const then = check.ok ? '' : errorText(check.stderr, check.stdout, check.message);
        // `repos` tells the exact reason; `connect` may only know that it did not find an account.
        const said = then && explain(then, target) ? then : first || then;
        if (!signedIn && needsSignIn(said)) {
          if (await signIn()) continue;
        }
        throw problemOf(said, target, RETRY);
      }
    },
  };
}

// ---- publishing, which needs its own yes for each project

/** @param {string} storagePath */
export function createConsents(storagePath) {
  const file = path.join(storagePath, 'published.json');
  /** By project id, then by database. @type {Promise<Record<string, Record<string, Consent>>> | undefined} */
  let all;
  /** @type {Promise<unknown>} */
  let saving = Promise.resolve();
  const read = () =>
    (all ??= readFile(file, 'utf8')
      .then((text) => {
        const c = JSON.parse(text);
        return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
      })
      .catch(() => ({})));

  return {
    /** @param {string} projectId @param {CloudTarget} target @returns {Promise<Consent | undefined>} */
    async of(projectId, target) {
      const c = (await read())[projectId]?.[cloudAddress(target)];
      return typeof c?.repoId === 'string' ? c : undefined;
    },
    /** @param {string} projectId @param {CloudTarget} target @param {Consent | undefined} consent undefined: it never was */
    async set(projectId, target, consent) {
      const c = await read();
      const { [cloudAddress(target)]: _, ...rest } = c[projectId] ?? {};
      c[projectId] = { ...rest, ...(consent ? { [cloudAddress(target)]: consent } : {}) };
      const text = `${JSON.stringify(c, null, 2)}\n`;
      const save = saving.then(async () => {
        // Through a second file: a half written one would forget what the person said.
        await writeFile(`${file}.new`, text);
        await rename(`${file}.new`, file);
      });
      saving = save.catch(() => undefined);
      await save;
    },
    /** The person removed the project's index: nothing more goes to any Cloud Spanner before a new yes. @param {string} projectId */
    async withdraw(projectId) {
      for (const [address, consent] of Object.entries((await read())[projectId] ?? {})) {
        const [, project, instance, registryDatabase] = /^cloud:([^/]*)\/([^/]*)\/(.*)$/.exec(address) ?? [];
        if (instance && registryDatabase) await this.set(projectId, { instance, registryDatabase, ...(project ? { project } : {}) }, { ...consent, withdrawn: true });
      }
    },
  };
}

/**
 * The ids a repo may have on a shared instance. Everyone who has the repo gets the same ones, whatever their folder is called.
 * @param {string | undefined} origin the address of the git remote `origin` @param {string} prefix the project's folder inside the repo, '' for the whole repo
 * @returns {{ ours: string, upstream?: string } | undefined} `ours`: what oIDE publishes it as. `upstream`: what spannercg suggests in a terminal.
 */
export function sharedIds(origin, prefix) {
  // Without a user name or token in it, and the same for ssh and https.
  const where = (origin ?? '').trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^/@]*@/, '').replace(/^([^/:]+):(?:\d+\/)?/, '$1/').replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = where.split('/').filter(Boolean);
  // A folder on this computer says nothing about the repo to someone else.
  if (parts.length < 3 || !/\./.test(parts[0] ?? '') || /^[a-z]$/i.test(parts[0] ?? '')) return undefined;
  const inside = prefix.replace(/^\/+|\/+$/g, '');
  const name = (inside ? inside.split('/').at(-1) : parts.at(-1)) ?? '';
  return { ours: idFrom(name, `${where.toLowerCase()}#${inside}`), ...(inside ? {} : { upstream: parts.slice(-2).join('/') }) };
}

/**
 * An id for spannercg, which names the repo's database after its first 27 characters: the part that makes it unique has to be within them.
 * @param {string} name @param {string} unique
 */
export function idFrom(name, unique) {
  const short = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16).replace(/-+$/, '');
  return `${short || 'project'}-${createHash('sha256').update(unique).digest('hex').slice(0, 10)}`;
}

/** @param {ProjectInfo} project @param {CloudTarget} target @param {string} repoId @returns {import('@oide/extension-api').ConfirmOptions} */
export function publishQuestion(project, target, repoId) {
  const name = project.name.length > 80 ? `${project.name.slice(0, 79)}…` : project.name;
  return {
    title: 'Publish to Cloud Spanner',
    message: `Publish ${name} to the Cloud Spanner instance ${target.instance}?`,
    detail: [
      `Where: ${cloudName(target)}, as "${repoId}". Everyone who can read this instance can then see it.`,
      '',
      'What is uploaded, for every file that spannercg indexes, also changes that you have not committed:',
      '- the paths of the files, with their size and a checksum',
      '- the names of functions, classes and variables, their signatures and their doc comments',
      '- which code calls or uses which, with line numbers, and the id of the last commit',
      'Not uploaded: the text of the files.',
      '',
      'From then on oIDE sends the changes in the main checkout by itself, until you choose Remove spannercg index, turn the extension off for this project, or turn off spannercg.autoSync.',
      'oIDE does not delete anything there. The storage is charged to that Google Cloud project.',
    ].join('\n'),
    confirmLabel: 'Publish',
  };
}

/**
 * The Publish button of a project's status.
 * @param {ExtensionContext} ctx
 * @param {Pick<ReturnType<typeof import('./projects.js').startProjects>, 'publishable' | 'publish'>} projects
 */
export function startPublish(ctx, projects) {
  ctx.subscriptions.push(
    ctx.commands.register(PUBLISH, async (arg) => {
      const { projectId } = /** @type {{ projectId?: unknown }} */ (arg ?? {});
      if (typeof projectId !== 'string') throw new Error('Choose Publish on a project.');
      const plan = await projects.publishable(projectId);
      if ('problem' in plan) return { message: `Nothing was published. ${plan.problem}`.slice(0, 300) };
      if (!(await ctx.ui.confirm(publishQuestion(plan.project, plan.target, plan.repoId)))) return { message: 'Nothing was published.' };
      // The dialog can be open for long.
      const problem = await projects.publish(projectId, plan);
      return { message: redact(problem ? `Nothing was published. ${problem}` : `Publishing ${plan.project.name} to ${plan.target.instance}. Its status says how it goes.`).slice(0, 300) };
    }),
  );
}
