#!/usr/bin/env node
// Proves that the packaged desktop app can start its file watcher process. Playwright cannot drive a packaged build and
// its RunAsNode fuse is off (docs/wiki/pages/packaging.md), so this looks at the files and at main.log. The release
// workflow runs it on an unpacked build before the step that uploads.
//
//   node tools/watcher-check/packaged.mjs <folder with the unpacked apps>    e.g. apps/desktop/release/1.2.3
//
// For every unpacked app in the folder (linux-unpacked, win-arm64-unpacked, mac-arm64, …): app.asar holds the watcher's
// entry, and @parcel/watcher and its prebuilt binary for that system and CPU lie outside the archive. On Linux the app of
// this computer's CPU is then started on a temporary profile with one trusted project, and its main.log must say that
// the watcher process watches it. Without a display (no xvfb) it uses Chromium's headless one. Exits 1 with the reason.

import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const DESKTOP = resolve(import.meta.dirname, '..', '..', 'apps', 'desktop');
const START_TIMEOUT_MS = 60_000;
/** The lines of watcher-process.ts and git.ts in main.log. */
const WATCHING = 'file watcher process is watching';
const BROKEN = /file watcher (process lost|failed)/;

/** The unpacked apps electron-builder left in `dir`; it names an x64 folder without the CPU. */
export function findApps(dir) {
  return readdirSync(dir).flatMap((name) => {
    const m = /^(?:(linux|win)(?:-(arm64))?-unpacked|(mac)(?:-(arm64))?)$/.exec(name);
    if (!m) return [];
    const path = join(dir, name);
    const system = m[1] ?? m[3];
    return [{ name, path, system, arch: m[2] ?? m[4] ?? 'x64', resources: system === 'mac' ? join(path, 'oIDE.app', 'Contents', 'Resources') : join(path, 'resources') }];
  });
}

/** The file list of an asar archive: a JSON text whose length is in the fourth 32-bit number. */
function asarEntry(asar, path) {
  const fd = openSync(asar, 'r');
  try {
    const sizes = Buffer.alloc(16);
    readSync(fd, sizes, 0, 16, 0);
    const json = Buffer.alloc(sizes.readUInt32LE(12));
    readSync(fd, json, 0, json.length, 16);
    return path.split('/').reduce((at, part) => at?.files?.[part], JSON.parse(json.toString('utf8')));
  } finally {
    closeSync(fd);
  }
}

/** What the packaged files miss for the watcher process to start. */
export function fileProblems({ system, arch, resources }) {
  const asar = join(resources, 'app.asar');
  if (!existsSync(asar)) return [`${asar} does not exist`];
  const problems = asarEntry(asar, 'out/main/watch-worker.js') ? [] : ['app.asar does not contain out/main/watch-worker.js'];
  const binary = { linux: `watcher-linux-${arch}-glibc`, win: `watcher-win32-${arch}`, mac: `watcher-darwin-${arch}` }[system];
  for (const file of ['node_modules/@parcel/watcher/index.js', `node_modules/@parcel/${binary}/watcher.node`]) {
    // Both: Electron looks outside the archive only for what the archive lists as unpacked.
    if (!asarEntry(asar, file)?.unpacked) problems.push(`app.asar does not list ${file} as unpacked`);
    if (!statSync(join(`${asar}.unpacked`, file), { throwIfNoEntry: false })?.size) problems.push(`app.asar.unpacked does not contain ${file}`);
  }
  return problems;
}

/** What main.log says about the watcher process: undefined while it says nothing yet. */
export function logVerdict(log) {
  const lines = log.split('\n');
  const broken = lines.find((l) => BROKEN.test(l));
  if (broken) return { problem: broken };
  return lines.some((l) => l.includes(WATCHING)) ? {} : undefined;
}

/** A profile whose only project is `project`, already trusted (nothing is watched before that). */
async function makeProfile(profile, project) {
  // The app's own store, so the database is exactly the one it expects. TypeScript source, loaded through Vite.
  const { createServer } = await import(pathToFileURL(createRequire(join(DESKTOP, 'package.json')).resolve('vite')).href);
  const vite = await createServer({
    root: DESKTOP,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { openStore } = await vite.ssrLoadModule('@oide/store');
    const store = openStore(join(profile, 'oide.db'));
    store.projects.open(project, { trusted: true });
    store.close();
  } finally {
    await vite.close();
  }
}

/** Starts the packaged app and waits for main.log to tell about the watcher process. */
async function startProblem(app) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'oide-packaged-check-')));
  const [profile, project, home] = ['profile', 'project', 'home'].map((d) => join(temp, d));
  for (const d of [profile, project, home]) mkdirSync(d);
  let child;
  try {
    execFileSync('git', ['init', '--quiet', project]);
    await makeProfile(profile, project);
    const env = { HOME: home, OIDE_USER_DATA: profile, OIDE_TELEMETRY: '0', OIDE_DISABLE_UPDATES: '1' };
    for (const k of ['PATH', 'LANG', 'DISPLAY', 'XAUTHORITY']) if (process.env[k] !== undefined) env[k] = process.env[k];
    // No sandbox: an unpacked chrome-sandbox is not set-uid root, and CI runners refuse user namespaces.
    const args = ['--no-sandbox', ...(env.DISPLAY ? [] : ['--ozone-platform=headless'])];
    // `detached`: its own process group, so that all of its processes can be ended at once.
    child = spawn(join(app.path, 'oide'), args, { cwd: temp, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (t) => (output = (output + t).slice(-4000)));
    let ended;
    child.on('error', (err) => (ended = err.message));
    child.on('exit', (code, signal) => (ended = `the app exited (${signal ?? `code ${code}`})`));
    const logFile = join(profile, 'logs', 'main.log');
    const readLog = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '');
    for (const until = Date.now() + START_TIMEOUT_MS; Date.now() < until && !ended; await sleep(250)) {
      const verdict = logVerdict(readLog());
      if (verdict) return verdict.problem && `main.log says: ${verdict.problem}`;
    }
    ended ??= `main.log did not say "${WATCHING}" within ${START_TIMEOUT_MS / 1000} s`;
    return `${ended}\n--- main.log\n${readLog().slice(-4000)}\n--- output\n${output}`;
  } finally {
    try {
      if (child?.pid) process.kill(-child.pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

async function main() {
  if (!process.argv[2]) throw new Error('usage: packaged.mjs <folder with the unpacked apps>');
  const dir = resolve(process.argv[2]);
  const apps = findApps(dir);
  if (!apps.length) throw new Error(`no unpacked app in ${dir}`);
  const problems = apps.flatMap((app) => fileProblems(app).map((p) => `${app.name}: ${p}`));
  if (problems.length) throw new Error(problems.join('\n'));
  console.log(`${apps.map((a) => a.name).join(', ')}: the watcher's entry and prebuilt binary are in place.`);
  if (process.platform !== 'linux') return;
  const own = apps.find((a) => a.system === 'linux' && a.arch === process.arch);
  if (!own) throw new Error(`no Linux ${process.arch} app in ${dir} to start`);
  const problem = await startProblem(own);
  if (problem) throw new Error(`${own.name}: ${problem}`);
  console.log(`${own.name}: started, and its watcher process watches the project.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main().catch((err) => {
    console.error(`Packaged watcher check failed: ${err?.message ?? err}`);
    process.exitCode = 1;
  });
}
