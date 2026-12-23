// A stand-in `docker` and `spannercg` that share one state file. No test starts a container or reaches the network.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ConfirmOptions, SettingValue } from '@oide/extension-api';
import { configFile, createOmni, IMAGE, LABEL_KEY, LABEL_VALUE, NAME } from '../dist/omni.js';
import { StandIn, standInContext, WIN } from './stand-in.test.helper.js';

type Labelled = { labels: Record<string, string> };
export type Container = Labelled & { id: string; image: string; hostIp: string; port: number; running: boolean; exit: number; starts: number; toldToStop?: boolean };
export interface World {
  /** Docker's daemon answers. */
  up: boolean;
  host: string;
  images: string[];
  container?: Container;
  volume?: Labelled;
  network?: Labelled;
  /** Images that a container of the person uses. */
  inUse: string[];
  pull: 'ok' | 'fail';
  ready: boolean;
  /** How many of the next starts end in a crash. */
  crashes: number;
  /** Ports that Docker cannot publish. */
  taken: number[];
  /** Databases the CLI reaches besides the container. */
  reachable: string[];
}

const SHARED = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [file, log] = process.argv.slice(2, 4);
const args = process.argv.slice(4);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Another process may just be replacing the file (Windows).
const again = (fn) => { for (let left = 50; ; left--) { try { return fn(); } catch (e) { if (!left) throw e; pause(10); } } };
const read = () => again(() => JSON.parse(readFileSync(file, 'utf8')));
const write = (w) => { const t = file + '.' + process.pid; writeFileSync(t, JSON.stringify(w)); again(() => renameSync(t, file)); };
const fail = (text) => { console.error(text); process.exit(1); };
const w = read();
`;

const DOCKER = `${SHARED}
appendFileSync(log, args.join(' ') + '\\n');
const [a, b] = args;
const last = args.at(-1);
const c = w.container;
const mine = () => (c && (last === c.id || last === ${JSON.stringify(NAME)}) ? c : fail('Error response from daemon: No such container: ' + last));
if (a === 'context') { console.log(w.host); process.exit(0); }
if (!w.up) fail('failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine; check if the path is correct and if the daemon is running');
const labels = () => { const l = {}; args.forEach((x, i) => { if (x === '--label') { const [k, v] = args[i + 1].split('='); l[k] = v; } }); return l; };
if (a === 'version') console.log('linux');
else if (a === 'image' && b === 'inspect') w.images.includes(last) ? console.log('sha256:1') : fail('Error: No such image: ' + last);
else if (a === 'image' && b === 'rm') { if (!w.images.includes(last)) fail('Error response from daemon: No such image: ' + last); if (w.inUse.includes(last)) fail('Error response from daemon: conflict: unable to delete, image is being used by running container'); w.images = w.images.filter((i) => i !== last); write(w); }
else if (a === 'pull') {
  console.log('sha256:22ec: Pulling from spanner-omni/images/spanner-omni\\nae14a072e71d: Pulling fs layer\\ne16a2b501265: Pulling fs layer\\nae14a072e71d: Pull complete');
  if (w.pull === 'fail') fail('Error response from daemon: Get "https://us-docker.pkg.dev/v2/": dial tcp: lookup us-docker.pkg.dev: no such host');
  pause(50);
  console.log('e16a2b501265: Download complete\\ne16a2b501265: Pull complete');
  w.images.push(last);
  write(w);
} else if (a === 'container') {
  const x = mine();
  console.log(JSON.stringify([{ Id: x.id, State: { Running: x.running, ExitCode: x.exit, StartedAt: '2026-12-23T10:00:0' + x.starts + '.123456789Z' }, Config: { Image: x.image, Labels: x.labels }, HostConfig: { PortBindings: { '15000/tcp': [{ HostIp: x.hostIp, HostPort: String(x.port) }] } } }]));
} else if (a === 'volume' || a === 'network') {
  if (b === 'inspect') w[a] ? console.log(JSON.stringify([{ Name: last, Labels: w[a].labels }])) : fail('Error response from daemon: ' + a + ' ' + last + ' not found');
  else { if (b === 'create') w[a] = { labels: labels() }; else delete w[a]; write(w); }
} else if (a === 'create') {
  if (c) fail('Error response from daemon: Conflict. The container name is already in use');
  const [, hostIp, port] = /^(?:(.+):)?(\\d+):15000$/.exec(args[args.indexOf('-p') + 1]);
  w.container = { id: 'c' + process.pid, labels: labels(), image: args.find((x) => x.includes('@sha256:')), hostIp: hostIp ?? '0.0.0.0', port: Number(port), running: false, exit: 0, starts: 0 };
  write(w);
} else if (a === 'start') {
  const x = mine();
  if (w.taken.includes(x.port)) fail('Error response from daemon: driver failed programming external connectivity: Bind for 127.0.0.1:' + x.port + ' failed: port is already allocated');
  x.starts++;
  x.toldToStop = false;
  x.running = w.crashes < 1;
  x.exit = x.running ? 0 : 139;
  if (w.crashes) w.crashes--;
  write(w);
} else if (a === 'logs') { const x = mine(); console.log('Starting server' + (w.ready ? '\\nSpanner is ready' : '') + (x.toldToStop ? '\\nStart to shutdown due to signal: terminated' : '')); }
else if (a === 'wait') { for (;;) { const now = existsSync(file) ? read().container : undefined; if (!now?.running) { console.log(now?.exit ?? 0); break; } pause(30); } }
else if (a === 'stop') { Object.assign(mine(), { running: false, toldToStop: true, exit: args.includes('120') ? 0 : 137 }); write(w); } // As recorded: the default 10 seconds are too short.
else if (a === 'rm') { if (mine().running && b !== '-f') fail('container is running'); delete w.container; write(w); }
else fail('unknown command ' + args.join(' '));
`;

const SPANNERCG = `${SHARED}
appendFileSync(log, args.join(' ') + '\\n');
const reachable = (e) => w.reachable.includes(e) || (w.container?.running && w.ready && e === 'localhost:' + w.container.port);
const config = process.env.STAND_IN_CONFIG;
if (args[0] === 'repos') {
  if (!existsSync(config)) fail('[ERR] No shared instance is configured on this machine - run \`spannercg setup\`');
  const { endpoint, instance } = JSON.parse(readFileSync(config, 'utf8'));
  if (!reachable(endpoint ?? instance)) fail('[ERR] repos failed: could not connect (' + endpoint + ') (ECONNREFUSED)');
  console.log(existsSync(file + '.repos') ? readFileSync(file + '.repos', 'utf8') : '[]');
} else if (args[0] === '--version') {
  console.log('0.1.19');
} else if (['index', 'sync', 'drop-repo', 'uninit'].includes(args[0])) {
  // Work on a project: with the folder, which the other commands do not depend on.
  appendFileSync(file + '.jobs', path.basename(process.cwd()) + ': ' + args.join(' ') + '\\n');
  const published = () => (existsSync(file + '.repos') ? JSON.parse(readFileSync(file + '.repos', 'utf8')) : []);
  const save = (repos) => writeFileSync(file + '.repos', JSON.stringify(repos));
  while (existsSync(file + '.hold')) pause(20);
  if (existsSync(file + '.fail')) fail('[ERR] Failed to ' + args[0] + ': boom');
  const repoId = process.env.SPANNERCG_REGISTRY_REPO_ID;
  if (args[0] === 'drop-repo') save(published().filter((r) => r.repoId !== args[1]));
  else if (args[0] === 'uninit') { if (args.includes('--force')) rmSync('.spannercg', { recursive: true }); }
  else {
    if (args[0] === 'index' && repoId && published().some((r) => r.repoId === repoId)) fail('[ERR] "' + repoId + '" already has remote codebase knowledge (built from 07696f1db947).');
    if (!args.includes('--no-local-state')) mkdirSync('.spannercg', { recursive: true });
    if (repoId && args[0] === 'index') save([...published(), { repoId }]);
    if (repoId && args[0] === 'sync') console.log('*  Remote codebase knowledge: updated 1 file (3 unchanged) in 1ms');
  }
} else if (args[0] === 'setup') {
  const endpoint = args[args.indexOf('--endpoint') + 1];
  if (!reachable(endpoint)) { console.log('x  Could not connect to local Spanner Omni'); process.exit(1); }
  mkdirSync(path.dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ backend: 'omni', endpoint, registryDatabase: 'codegraph-registry' }));
}
`;

type Omni = ReturnType<typeof createOmni>;

/** A computer with Docker and the CLI, on which oIDE can start more than once. */
export class Computer {
  readonly s = new StandIn();
  readonly config: string;
  private readonly file = path.join(this.s.dir, 'docker.json');
  readonly spannercg: string;
  private readonly running: Omni[] = [];

  constructor(world: Partial<World> = {}) {
    const home = path.join(this.s.dir, 'home');
    Object.assign(this.s.env, { APPDATA: home, XDG_CONFIG_HOME: home, HOME: home, USERPROFILE: home });
    this.config = configFile(this.s.env);
    this.s.env['STAND_IN_CONFIG'] = this.config;
    this.save({ up: true, host: WIN ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock', images: [], inUse: [], pull: 'ok', ready: true, crashes: 0, taken: [], reachable: [], ...world });
    this.program('docker', DOCKER);
    this.spannercg = this.program('spannercg', SPANNERCG);
  }

  private program(name: string, text: string): string {
    const script = path.join(this.s.dir, `${name}.mjs`);
    writeFileSync(script, text);
    const args = `"${script}" "${this.file}" "${path.join(this.s.dir, `${name}.log`)}"`;
    return this.s.program(name, `"${process.execPath}" ${args} %*`, `exec "${process.execPath}" ${args} "$@"`);
  }

  private save(w: World): void {
    writeFileSync(`${this.file}.test`, JSON.stringify(w));
    for (let left = 50; ; left--) {
      try {
        return renameSync(`${this.file}.test`, this.file);
      } catch (err) {
        if (!left) throw err;
      }
    }
  }

  world(): World {
    return JSON.parse(readFileSync(this.file, 'utf8')) as World;
  }

  change(fn: (w: World) => void): void {
    const w = this.world();
    fn(w);
    this.save(w);
  }

  /** The commands `name` was started with so far. */
  runs(name: 'docker' | 'spannercg'): string[] {
    const log = path.join(this.s.dir, `${name}.log`);
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  }

  /** The spannercg commands that worked on a project so far, as "<folder>: <arguments>". */
  jobs(): string[] {
    const log = `${this.file}.jobs`;
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  }

  /** The ids of the projects in the database. */
  published(): string[] {
    const file = `${this.file}.repos`;
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { repoId: string }[]).map((r) => r.repoId) : [];
  }

  /** Someone else publishes these. */
  publish(...repoIds: string[]): void {
    writeFileSync(`${this.file}.repos`, JSON.stringify(repoIds.map((repoId) => ({ repoId }))));
  }

  /** The next jobs `hold` until this is turned off, or `fail`. */
  jobsDo(what: 'hold' | 'fail', on: boolean): void {
    if (on) writeFileSync(`${this.file}.${what}`, '');
    else rmSync(`${this.file}.${what}`, { force: true });
  }

  /** The Docker commands that change something, by their first words. */
  changes(): string[] {
    return this.runs('docker')
      .filter((r) => !/^(context|version|logs|wait|(container|image|volume|network) inspect)/.test(r))
      .map((r) => /^(?:(?:image|volume|network) )?\S+/.exec(r)![0]);
  }

  /** A Docker command of the person, in a terminal. */
  docker(...args: string[]): string {
    return this.s.output(path.join(this.s.bin, WIN ? 'docker.cmd' : 'docker'), args);
  }

  /** A connection the person made. */
  connect(config: Record<string, SettingValue>): string {
    mkdirSync(path.dirname(this.config), { recursive: true });
    writeFileSync(this.config, JSON.stringify(config));
    return readFileSync(this.config, 'utf8');
  }

  /** oIDE starts with the extension on and the CLI installed. */
  async start(answer?: (q: ConfirmOptions) => boolean | Promise<boolean>, opts: Parameters<typeof createOmni>[1] = {}) {
    const c = standInContext(this.s.storagePath, answer);
    const omni = createOmni(c.ctx, { env: this.s.env, pollMs: 10, readyTimeoutMs: 20_000, restartWaitsMs: [10, 20, 30], ...opts });
    this.running.push(omni);
    await omni.cliReady({ program: this.spannercg, status: { state: 'ok', text: 'spannercg 0.1.19 is installed' } });
    return { ...c, omni };
  }

  dispose(): void {
    // Not a stop of the container: only end what still waits for it.
    this.change((w) => delete w.container);
    for (const o of this.running) o.dispose();
    this.s.dispose();
  }
}

export const OURS = { [LABEL_KEY]: LABEL_VALUE };
export const container = (over: Partial<Container> = {}): Container => ({ id: 'theirs', labels: {}, image: IMAGE, hostIp: '127.0.0.1', port: 15010, running: false, exit: 0, starts: 1, ...over });
