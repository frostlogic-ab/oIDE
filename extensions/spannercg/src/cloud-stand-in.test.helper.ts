// A stand-in `spannercg` and `gcloud` with a Google Cloud in one JSON file, on a computer that also has the stand-in Docker. No test
// reaches Google. The error texts are spannercg 0.1.19's own (setup/engineer.ts, mcp/repo-router.ts, db/spanner-preflight.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ConfirmOptions, ProjectInfo } from '@oide/extension-api';
import { vi } from 'vitest';
import { activate } from '../dist/host.js';
import { Computer } from './omni-stand-in.test.helper.js';
import { standInContext } from './stand-in.test.helper.js';

/** Looks like Google's; nothing real. */
export const TOKEN = 'ya29.a0AfH6SMBx-stand-in_token.0123456789';
export const ACCOUNT = 'ada.lovelace@acme.example';
export const TARGET = { project: 'acme-prod', instance: 'team-graph', registryDatabase: 'codegraph-registry' };
export const ADDRESS = 'cloud:acme-prod/team-graph/codegraph-registry';

export interface Google {
  /** There is an application-default sign-in that works. */
  signedIn: boolean;
  /** `connect` finds an account with `gcloud auth list`. Not on Windows, whatever is signed in (0.1.19). */
  account: boolean;
  online: boolean;
  /** What the account may do on the instance. */
  role: 'none' | 'read' | 'publish';
  instances: string[];
  /** What `gcloud auth application-default login` does. `hang`: the person never finishes in the browser. */
  login: 'ok' | 'fail' | 'hang';
  /** The repos in each database, by address. */
  databases: Record<string, string[]>;
}

/** One `index`, `sync`, `drop-repo` or `uninit`. */
export interface Job {
  args: string;
  project: string;
  repoId: string;
  /** The database that it writes to; '' when it stays on this computer. */
  into: string;
  storeSource: string | null;
}

const HEAD = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [dir] = process.argv.slice(2, 3);
const args = process.argv.slice(3);
const at = (f) => path.join(dir, f);
const google = () => JSON.parse(readFileSync(at('google.json'), 'utf8'));
const save = (g) => writeFileSync(at('google.json'), JSON.stringify(g));
const TOKEN = ${JSON.stringify(TOKEN)}, ACCOUNT = ${JSON.stringify(ACCOUNT)};
`;

const GCLOUD = `${HEAD}
appendFileSync(at('gcloud.log'), args.join(' ') + '\\n');
const g = google();
if (args.join(' ') !== 'auth application-default login') { console.error('ERROR: (gcloud) Invalid choice'); process.exit(2); }
console.error('Your browser has been opened to visit:\\n\\n    https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=7640.apps.googleusercontent.com&state=s3cretState&code_challenge=abc\\n');
if (g.login === 'hang') setInterval(() => {}, 1000);
else if (g.login === 'fail') { console.error('ERROR: (gcloud.auth.application-default.login) access denied for ' + ACCOUNT + ' {"access_token": "' + TOKEN + '", "refresh_token": "1//0gStandInRefreshToken"}'); process.exit(1); }
else { save({ ...g, signedIn: true }); console.error('Credentials saved to file'); }
`;

const SPANNERCG = `${HEAD}
appendFileSync(at('spannercg.log'), args.join(' ') + '\\n');
const env = process.env;
const file = env.STAND_IN_CONFIG;
const config = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined);
const fail = (text) => { console.error('✗ ' + text); process.exit(1); };
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
// Like upstream: all from the environment, or all from the file.
const target = () => {
  const c = env.SPANNERCG_SPANNER_BACKEND
    ? { backend: env.SPANNERCG_SPANNER_BACKEND, endpoint: env.SPANNERCG_SPANNER_ENDPOINT, project: env.SPANNERCG_SPANNER_PROJECT, instance: env.SPANNERCG_SPANNER_INSTANCE, registryDatabase: env.SPANNERCG_REGISTRY_DATABASE }
    : config();
  if (c?.backend === 'omni' && c.instance || c?.backend === 'cloud' && c.endpoint) fail('conflicting connection');
  return c;
};
const address = (c) => (c.backend === 'omni' ? c.endpoint : 'cloud:' + (c.project ?? '') + '/' + c.instance + '/' + (c.registryDatabase ?? 'codegraph-registry'));
/** The gRPC error that reading or writing there gives, if any. */
const refusal = (c, write) => {
  if (c.backend === 'omni') { const box = JSON.parse(readFileSync(at('docker.json'), 'utf8')); return box.reachable.includes(c.endpoint) || (box.container?.running && c.endpoint === 'localhost:' + box.container.port) ? undefined : 'ECONNREFUSED ' + c.endpoint; }
  const g = google();
  const quoted = ' (account ' + ACCOUNT + ', authorization: Bearer ' + TOKEN + ')';
  if (!g.online) return '14 UNAVAILABLE: Name resolution failed for target dns:spanner.googleapis.com:443: getaddrinfo ENOTFOUND spanner.googleapis.com';
  if (!g.signedIn) return 'Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication/getting-started for more information.';
  if (!g.instances.includes(c.project + '/' + c.instance)) return '5 NOT_FOUND: Instance not found: projects/' + c.project + '/instances/' + c.instance;
  if (g.role === 'none' || (write && g.role !== 'publish')) return '7 PERMISSION_DENIED: Caller is missing IAM permission spanner.sessions.create on resource projects/' + c.project + '/instances/' + c.instance + '.' + quoted;
  return undefined;
};
const rail = (text) => console.log('│\\n■  ' + text + '\\n│\\n');
if (args[0] === '--version') console.log('0.1.19');
else if (args[0] === 'connect') {
  console.log('┌  Connect this machine to your team’s remote codebase knowledge');
  const c = { backend: 'cloud', project: flag('--project'), instance: flag('--instance'), registryDatabase: flag('--registry-db') };
  if (!google().account) { rail('No active Google Cloud credentials. Run both:\\n│    gcloud auth login\\n│    gcloud auth application-default login\\n│  then re-run \`spannercg setup\`.'); process.exit(1); }
  const why = refusal(c, false);
  if (why) {
    rail(/default credentials/.test(why) ? 'Your Google Cloud credentials are missing or expired. Run:\\n│    gcloud auth application-default login'
      : /PERMISSION/.test(why) ? 'Your account can\\'t read "' + c.registryDatabase + '" on instance "' + c.instance + '". Ask your platform team for the Spanner database reader role there.'
      : /NOT_FOUND/.test(why) ? 'No registry database "' + c.registryDatabase + '" exists on instance "' + c.instance + '" — check the instance and registry-database names with your platform team.'
      : 'Could not reach instance "' + c.instance + '" — check your network/VPN.');
    process.exit(1);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(c));
} else if (args[0] === 'setup') {
  const c = { backend: 'omni', endpoint: flag('--endpoint'), registryDatabase: 'codegraph-registry' };
  if (refusal(c)) { console.log('x  Could not connect to local Spanner Omni'); process.exit(1); }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(c));
} else if (args[0] === 'repos') {
  const c = target();
  if (!c) fail('No shared instance is configured on this machine — run \`spannercg setup\`');
  const why = refusal(c, false);
  if (why) fail("repos failed: The shared instance's registry (" + (c.instance ?? c.endpoint) + ') is unreachable right now: ' + why);
  console.log(JSON.stringify((google().databases[address(c)] ?? []).map((repoId) => ({ repoId }))));
} else {
  const c = target();
  const repoId = env.SPANNERCG_REGISTRY_REPO_ID ?? (existsSync('spannercg.json') ? JSON.parse(readFileSync('spannercg.json', 'utf8')).repoId : undefined) ?? '';
  const into = args[0] === 'drop-repo' || (repoId && c && args[0] !== 'uninit') ? address(c) : '';
  appendFileSync(at('jobs.log'), JSON.stringify({ args: args.join(' '), project: path.basename(process.cwd()), repoId, into, storeSource: env.SPANNERCG_STORE_SOURCE ?? null }) + '\\n');
  while (existsSync(at('docker.json.hold'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  const g = google();
  const repos = g.databases[into] ?? [];
  const put = (r) => save({ ...g, databases: { ...g.databases, [into]: r } });
  if (args[0] === 'uninit') rmSync('.spannercg', { recursive: true, force: true });
  else if (args[0] === 'drop-repo') put(repos.filter((r) => r !== args[1]));
  else {
    if (args[0] === 'index' && into && repos.includes(repoId)) fail('"' + repoId + '" already has remote codebase knowledge (built from 07696f1db947).');
    if (!args.includes('--no-local-state')) mkdirSync('.spannercg', { recursive: true });
    const why = into && refusal(c, true);
    if (why && args[0] === 'index') { rail('Publishing failed — the remote codebase knowledge was NOT built: ' + why); process.exit(1); }
    if (why) console.log('▲  Could not update the remote codebase knowledge (your local copy is fine): ' + why);
    else if (into) { if (args[0] === 'index') put([...repos, repoId]); console.log('◆  Remote codebase knowledge: updated 1 file (3 unchanged) in 1ms'); }
  }
}
`;

export class CloudComputer extends Computer {
  readonly projects: ProjectInfo[];
  /** Every line that oIDE logged. */
  readonly log: string[] = [];
  private readonly started: { dispose(): void }[] = [];

  constructor(names: string[], google: Partial<Google> = {}) {
    super();
    const { dir } = this.s;
    writeFileSync(path.join(dir, 'google.json'), JSON.stringify({ signedIn: true, account: true, online: true, role: 'publish', instances: ['acme-prod/team-graph'], login: 'ok', databases: {}, ...google } satisfies Google));
    for (const [name, text] of [['gcloud', GCLOUD], ['spannercg', SPANNERCG]] as const) {
      const script = path.join(dir, `cloud-${name}.mjs`);
      writeFileSync(script, text);
      const run = `"${process.execPath}" "${script}" "${dir}"`;
      this.s.program(name, `${run} %*`, `exec ${run} "$@"`);
    }
    this.projects = names.map((name): ProjectInfo => ({ id: `id-${name}`, name, path: path.join(dir, name), trusted: true }));
    for (const p of this.projects) mkdirSync(p.path);
  }

  google(): Google {
    return JSON.parse(readFileSync(path.join(this.s.dir, 'google.json'), 'utf8')) as Google;
  }

  changeGoogle(change: Partial<Google>): void {
    writeFileSync(path.join(this.s.dir, 'google.json'), JSON.stringify({ ...this.google(), ...change }));
  }

  /** Every project is a clone of this repo. */
  origin(url: string): void {
    this.s.program('git', `@if "%1"=="config" echo ${url}`, `[ "$1" = config ] && echo ${url}; exit 0`);
  }

  /** What `gcloud` was started with. */
  gcloudRuns(): string[] {
    const log = path.join(this.s.dir, 'gcloud.log');
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  }

  /** The work on projects so far. */
  work(): Job[] {
    const log = path.join(this.s.dir, 'jobs.log');
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Job) : [];
  }

  /** What spannercg is connected to. */
  connection(): Record<string, string> | undefined {
    return existsSync(this.config) ? (JSON.parse(readFileSync(this.config, 'utf8')) as Record<string, string>) : undefined;
  }

  /** oIDE starts with the extension on, and with the settings of the team's Cloud Spanner unless `settings` says otherwise. */
  oide(answer: (q: ConfirmOptions) => boolean = () => true, settings: Record<string, string | boolean> = { 'spannercg.cloudProject': TARGET.project, 'spannercg.cloudInstance': TARGET.instance }) {
    for (const key of Object.keys(process.env)) if (/^path$/i.test(key) && key !== 'PATH') vi.stubEnv(key, undefined);
    for (const [key, value] of Object.entries(this.s.env)) vi.stubEnv(key, value);
    this.stop();
    const c = standInContext(this.s.storagePath, answer);
    for (const [key, value] of Object.entries(settings)) c.settings.set(key, value);
    c.projects.push(...this.projects);
    const write = (...args: unknown[]) => void this.log.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(' '));
    Object.assign(c.ctx.log, { debug: write, info: write, warn: write, error: write });
    activate(c.ctx);
    this.started.push(...c.ctx.subscriptions);
    const press = async (command: string, p?: ProjectInfo) => (await c.commands.get(command)!(...(p ? [{ projectId: p.id }] : []))) as { message?: string; openSettings?: boolean } | undefined;
    return { ...c, press, of: (p: ProjectInfo) => c.projectStatus.get(p.id) };
  }

  stop(): void {
    for (const d of this.started.splice(0)) d.dispose();
  }

  override dispose(): void {
    this.stop();
    super.dispose();
  }
}
