import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileProblems, findApps, logVerdict } from '../packaged.mjs';
import { checkWorker } from '../run.mjs';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'oide-watcher-check-test-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

/** Writes `text` to `path` inside the test's folder. */
function put(path: string, text: string): string {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

describe('watcher check: only a reported change counts', () => {
  /** A stand-in for watch-worker.js that answers `subscribe` with `answer`. */
  const worker = (answer: string) =>
    put('worker.mjs', `import { watch } from 'node:fs'; import { join } from 'node:path';\nprocess.on('message', (m) => { if (m.type === 'subscribe') { ${answer} } });`);
  const say = (m: string) => `process.send(${m});`;

  it('passes when the new file is reported', async () => {
    await checkWorker(worker(`watch(m.dir, (_e, name) => process.send({ type: 'changed', id: m.id, paths: [join(m.dir, name)] })); ${say("{ type: 'ready', id: m.id }")}`));
  });

  it('fails with the reason of the worker', async () => {
    await expect(checkWorker(worker(say(`{ type: 'failed', id: m.id, error: 'Cannot find the package' }`)))).rejects.toThrow('Cannot find the package');
  });

  it('fails with the error output of a worker that ends', async () => {
    await expect(checkWorker(put('broken.mjs', `throw new Error('no such export');`))).rejects.toThrow(/exited \(code 1\)[^]*no such export/);
  });

  it('fails when the change never arrives, and when there is no worker', async () => {
    await expect(checkWorker(worker(say("{ type: 'ready', id: m.id }")), { timeoutMs: 1500 })).rejects.toThrow('did not report the new file');
    await expect(checkWorker(join(dir, 'missing.js'))).rejects.toThrow('does not exist');
  });
});

describe('packaged watcher check', () => {
  /** An unpacked app whose app.asar lists `files`; those with `unpacked` also lie next to it. */
  function app(resources: string, files: Record<string, { unpacked?: true }>) {
    const root = { files: {} as Record<string, unknown> };
    for (const [path, entry] of Object.entries(files)) {
      const parts = path.split('/');
      let at = root;
      for (const p of parts.slice(0, -1)) at = (at.files[p] ??= { files: {} }) as typeof root;
      at.files[parts.at(-1)!] = { size: 1, ...entry };
      if (entry.unpacked) put(join(resources, 'app.asar.unpacked', path), 'x');
    }
    const json = Buffer.from(JSON.stringify(root));
    const sizes = Buffer.alloc(16);
    [4, json.length + 8, json.length + 4, json.length].forEach((n, i) => sizes.writeUInt32LE(n, i * 4));
    put(join(resources, 'app.asar'), '');
    writeFileSync(join(dir, resources, 'app.asar'), Buffer.concat([sizes, json]));
  }
  const entry = { 'out/main/watch-worker.js': {}, 'node_modules/@parcel/watcher/index.js': { unpacked: true } } as const;
  const binary = (name: string) => ({ [`node_modules/@parcel/watcher-${name}/watcher.node`]: { unpacked: true } as const });

  it('finds the apps of every system and CPU, and wants the binary of each', () => {
    app('linux-unpacked/resources', { ...entry, ...binary('linux-x64-glibc') });
    app('win-arm64-unpacked/resources', { ...entry, ...binary('win32-arm64') });
    app('mac/oIDE.app/Contents/Resources', { ...entry, ...binary('darwin-x64') });
    app('mac-arm64/oIDE.app/Contents/Resources', { ...entry, ...binary('darwin-x64') });
    put('builder-debug.yml', '');
    const found = Object.fromEntries(findApps(dir).map((a) => [a.name, fileProblems(a)]));
    const missing = 'node_modules/@parcel/watcher-darwin-arm64/watcher.node';
    expect(found).toEqual({
      'linux-unpacked': [],
      'win-arm64-unpacked': [],
      mac: [],
      'mac-arm64': [`app.asar does not list ${missing} as unpacked`, `app.asar.unpacked does not contain ${missing}`],
    });
  });

  it('misses the entry of the watcher process, and the archive itself', () => {
    app('linux-unpacked/resources', { 'node_modules/@parcel/watcher/index.js': { unpacked: true }, ...binary('linux-x64-glibc') });
    mkdirSync(join(dir, 'linux-arm64-unpacked'));
    const [arm64, x64] = findApps(dir).sort((a, b) => a.name.localeCompare(b.name)).map(fileProblems);
    expect(x64).toEqual(['app.asar does not contain out/main/watch-worker.js']);
    expect(arm64).toEqual([expect.stringMatching(/app\.asar does not exist$/)]);
  });

  it('waits for the line that says a folder is watched, and fails on a lost or failed watcher', () => {
    const started = 'INFO  [main] file watcher process started {"pid":7}\n';
    expect(logVerdict(started)).toBeUndefined();
    expect(logVerdict(`${started}INFO  [main] file watcher process is watching {"pid":7}\n`)).toEqual({});
    expect(logVerdict(`${started}WARN  [main] file watcher failed /p Error: file too short\n`)?.problem).toMatch('file too short');
    expect(logVerdict(`${started}WARN  [main] file watcher process lost {"reason":"exited"}\n`)?.problem).toMatch('exited');
  });
});

describe('where the checks run', () => {
  const read = (path: string) => readFileSync(resolve(import.meta.dirname, '../../..', path), 'utf8');

  it('the release checks the packaged app before the step that uploads', () => {
    const yml = read('.github/workflows/release.yml');
    const [check, upload] = [yml.indexOf('tools/watcher-check/packaged.mjs'), yml.indexOf('--publish "$PUBLISH"')];
    expect(check).toBeGreaterThan(0);
    expect(upload).toBeGreaterThan(check);
  });

  it('the image is checked in the stage that builds it', () => {
    const [build] = read('docker/Dockerfile').split('AS runtime');
    expect(build).toContain('RUN node tools/watcher-check/run.mjs /app/apps/desktop/out/server/watch-worker.js');
  });
});
