// The stand-in `npm`, `docker` and `spannercg` of e2e/spannercg.spec.ts. They say what the recordings in docs/wiki/raw/spannercg/ say,
// keep one small world in a folder of the test, log every call there, and never use the network.
//
//   node spannercg-stand-in.mjs <the test's folder> npm|docker|spannercg <arguments>
//
// In that folder: `calls.log` (one JSON line when a program starts and one when it ends by itself), `world/` (what the programs changed),
// `hold-<step>` (that step waits until the test deletes it) and `database-down` (nothing can be published).
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const RECORDINGS = fileURLToPath(new URL('../../../docs/wiki/raw/spannercg/', import.meta.url));
const [root, program, ...args] = process.argv.slice(2);
const at = (...p) => path.join(root, ...p);
const log = (entry) => appendFileSync(at('calls.log'), `${JSON.stringify({ pid: process.pid, ...entry })}\n`);

log({ ppid: process.ppid, call: [program, ...args].join(' '), cwd: process.cwd(), repoId: process.env.SPANNERCG_REGISTRY_REPO_ID });
process.on('exit', (code) => existsSync(root) && log({ ended: code }));
// Whatever goes wrong in the test, nothing stays behind.
setTimeout(() => process.exit(99), 5 * 60_000).unref();
setInterval(() => existsSync(root) || process.exit(99), 500).unref();

// ---- the world

/** Another process may be replacing or reading the file (Windows). */
async function again(fn) {
  for (let left = 100; ; left--) {
    try {
      return fn();
    } catch (err) {
      if (!left || err.code === 'ENOENT') throw err;
      await sleep(20);
    }
  }
}
const read = async (name, otherwise) => (existsSync(at('world', name)) ? JSON.parse(await again(() => readFileSync(at('world', name), 'utf8'))) : otherwise);
async function write(name, value) {
  const next = at('world', `${name}.${process.pid}`);
  writeFileSync(next, JSON.stringify(value));
  await again(() => renameSync(next, at('world', name)));
}
const forget = (name) => rmSync(at('world', name), { force: true });
async function held(step) {
  while (existsSync(at(`hold-${step}`))) await sleep(50);
}

// ---- what the programs say

function fail(text) {
  console.error(text);
  process.exitCode = 1;
}

/** Say what a recording says, with this run's folder and address, and end as it did. */
function replay(file, address = '') {
  const text = readFileSync(path.join(RECORDINGS, file), 'utf8').replace(/\r\n/g, '\n');
  const part = (from) => new RegExp(`^--- ${from}\\n([\\s\\S]*?)(?=^--- |(?![\\s\\S]))`, 'm').exec(text)?.[1].trimEnd() ?? '';
  const here = (s) => s.replace(/<work>[\\/]repos[\\/][\w-]+/g, () => process.cwd()).replace(/localhost:\d+/g, address || '$&').replace(/(?<=for port )\d+/g, address.split(':')[1] || '$&');
  const [out, err] = [part('stdout'), part('stderr')].map(here);
  if (out) console.log(out);
  if (err) console.error(err);
  process.exitCode = Number(/^(?:container )?exit code.*?: (\d+)$/m.exec(text)[1]);
}

// ---- npm

async function npm() {
  if (args[0] !== 'ci') return fail(`npm error Unknown command: "${args[0]}"`);
  await held('npm');
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  if (lock.packages['node_modules/@google-cloud/spannercg'].version !== '0.1.19') return fail('npm error the recordings are of 0.1.19: make new ones (ADR 0065)');
  const bin = path.join('node_modules', '@google-cloud', 'spannercg', 'dist', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'codegraph.js'), `process.argv.splice(2, 0, ${JSON.stringify(root)}, 'spannercg');\nimport(${JSON.stringify(import.meta.url)});\n`);
  replay('install/npm-ci-ignore-scripts.txt');
}

// ---- docker

const labels = () => Object.fromEntries(args.flatMap((a, i) => (a === '--label' ? [args[i + 1].split('=')] : [])));

async function docker() {
  const [a, b] = args;
  const last = args.at(-1);
  const container = await read('container');
  const mine = container && (last === container.id || last === container.name) ? container : undefined;
  const missing = () => fail(`Error response from daemon: No such container: ${last}`);
  if (a === 'context') return console.log(process.platform === 'win32' ? 'npipe:////./pipe/dockerDesktopLinuxEngine' : 'unix:///var/run/docker.sock');
  if (a === 'version') return console.log('linux');
  if (a === 'image') {
    const images = await read('images', []);
    if (!images.includes(last)) return fail(`Error response from daemon: No such image: ${last}`);
    if (b === 'inspect') return console.log(last.slice(last.indexOf('sha256:')));
    return write('images', images.filter((i) => i !== last));
  }
  if (a === 'pull') {
    // Not recorded: the lines that Docker prints without a terminal.
    console.log('ae14a072e71d: Pulling fs layer\ne16a2b501265: Pulling fs layer\nae14a072e71d: Download complete\nae14a072e71d: Pull complete');
    await held('pull');
    console.log('e16a2b501265: Download complete\ne16a2b501265: Pull complete');
    return write('images', [...(await read('images', [])), last]);
  }
  if (a === 'volume' || a === 'network') {
    if (b === 'create') return write(a, { Name: last, Labels: labels() });
    const it = await read(a);
    if (!it) return fail(`Error response from daemon: ${a} ${last} not found`);
    return b === 'inspect' ? console.log(JSON.stringify([it])) : forget(a);
  }
  if (a === 'create') {
    const [HostIp, HostPort] = args[args.indexOf('-p') + 1].split(':');
    const id = 'c678c34fd8f1288d';
    await write('container', { id, name: args[args.indexOf('--name') + 1], labels: labels(), image: args.find((x) => x.includes('@sha256:')), HostIp, HostPort, running: false, exit: 0 });
    return console.log(id);
  }
  if (a === 'container') {
    if (!mine) return missing();
    const { id, labels: Labels, image, HostIp, HostPort, running, exit } = mine;
    return console.log(
      JSON.stringify([{ Id: id, State: { Running: running, ExitCode: exit, StartedAt: '2026-12-22T10:00:00.000000000Z' }, Config: { Image: image, Labels }, HostConfig: { PortBindings: { '15000/tcp': [{ HostIp, HostPort }] } } }]),
    );
  }
  if (a === 'wait') {
    for (let now = mine; now?.running; now = await read('container')) await sleep(100);
    return console.log((await read('container'))?.exit ?? 137);
  }
  if (!mine) return missing();
  if (a === 'start') return write('container', { ...mine, running: true, stopped: false });
  if (a === 'logs') return replay(mine.stopped ? 'container/stop-with-long-grace-logs.txt' : 'container/run-listen-all-own-network-logs.txt');
  // As recorded: Docker's default of 10 seconds is too short, and ends in 137.
  if (a === 'stop') return write('container', { ...mine, running: false, stopped: true, exit: args.includes('120') ? 0 : 137 });
  if (a === 'rm') return mine.running && !args.includes('-f') ? fail('Error response from daemon: container is running: stop the container before removing') : forget('container');
  return fail(`docker: '${a}' is not a docker command.`);
}

// ---- spannercg

const CONFIG = at('config', 'spannercg', 'config.json');

/** The names that the project's code declares, by file. */
function scan() {
  const files = readdirSync('src').filter((f) => f.endsWith('.ts'));
  return { files, symbols: files.flatMap((f) => [...readFileSync(path.join('src', f), 'utf8').matchAll(/(?:function|class|const) (\w+)/g)].map((m) => m[1])) };
}

/** `.spannercg/` as upstream leaves it, as far as oIDE reads it: which files and symbols there are. */
async function writeIndex() {
  const { files, symbols } = scan();
  mkdirSync('.spannercg', { recursive: true });
  writeFileSync(path.join('.spannercg', '.gitignore'), '*\n!.gitignore\n');
  // Node.js warns on stderr that it is experimental, where oIDE looks for spannercg's own words.
  process.removeAllListeners('warning');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join('.spannercg', 'spannercg.db'));
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE; DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS nodes; CREATE TABLE files (path TEXT); CREATE TABLE nodes (name TEXT);');
  for (const f of files) db.prepare('INSERT INTO files VALUES (?)').run(f);
  for (const s of symbols) db.prepare('INSERT INTO nodes VALUES (?)').run(s);
  db.exec('COMMIT');
  db.close();
}

async function spannercg() {
  const [a] = args;
  if (a === '--version') return replay('commands/version.txt');
  const config = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, 'utf8')) : undefined;
  const reachable = async (address) => {
    const c = await read('container');
    return !existsSync(at('database-down')) && (address === (await read('own-omni')) || (c?.running && address === `localhost:${c.HostPort}`));
  };
  if (a === 'setup') {
    const endpoint = args[args.indexOf('--endpoint') + 1];
    if (!(await reachable(endpoint))) return replay('commands/setup-omni-nothing-listening.txt', endpoint);
    mkdirSync(path.dirname(CONFIG), { recursive: true });
    writeFileSync(CONFIG, JSON.stringify({ backend: 'omni', endpoint, registryDatabase: 'codegraph-registry' }));
    return replay('spanner-omni/setup.txt', endpoint);
  }
  // Like upstream: the environment first, then what this computer is connected to.
  const address = process.env.SPANNERCG_SPANNER_BACKEND === 'omni' ? process.env.SPANNERCG_SPANNER_ENDPOINT : config?.endpoint;
  const repos = await read('repos', {});
  if (a === 'repos') {
    if (!address) return replay('commands/repos-not-connected.txt');
    if (!(await reachable(address))) return replay('spanner-omni/database-stopped-repos.txt', address);
    return console.log(JSON.stringify(Object.keys(repos).map((repoId) => ({ repoId, graphDatabase: `cg-${repoId}`, headSha: null, languages: null, updatedAt: '2026-12-22T21:54:39.856855000Z' })), null, 2));
  }
  const repoId = address ? process.env.SPANNERCG_REGISTRY_REPO_ID : undefined;
  if (a === 'index') {
    await held('index');
    if (repoId && repos[repoId]) return replay('spanner-omni/index-again-refused.txt', address);
    if (!args.includes('--no-local-state')) await writeIndex();
    if (!repoId) return replay('local-index/index.txt');
    if (!(await reachable(address))) return replay('spanner-omni/database-stopped-index.txt', address);
    await write('repos', { ...repos, [repoId]: scan().symbols });
    return replay(args.includes('--no-local-state') ? 'spanner-omni/index-no-local-state.txt' : 'spanner-omni/index-repo-id-from-env.txt', address);
  }
  if (a === 'sync') {
    if (!existsSync('.spannercg')) return replay('commands/sync-not-indexed.txt');
    await writeIndex();
    if (!repoId) return replay('local-index/sync-uncommitted-change.txt');
    if (!(await reachable(address))) return replay('spanner-omni/database-stopped-sync.txt', address);
    await write('repos', { ...repos, [repoId]: scan().symbols });
    return replay('spanner-omni/sync-uncommitted-with-repo-id.txt', address);
  }
  if (a === 'drop-repo') {
    const { [args[1]]: _, ...rest } = repos;
    await write('repos', rest);
    return replay('spanner-omni/drop-repo.txt', address);
  }
  if (a === 'uninit') {
    if (!args.includes('--force')) return replay('local-index/uninit-no-force.txt');
    rmSync('.spannercg', { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    return replay('local-index/daemon-uninit-force.txt');
  }
  return fail(`error: unknown command '${a}'`);
}

await { npm, docker, spannercg }[program]();
