#!/usr/bin/env node
// Proves that a built file watcher process can load @parcel/watcher where it lies and reports a change: starts the given
// watch-worker.js as oIDE's web server does (apps/desktop/src/main/voice/node-helper.ts), watches a temporary folder and
// writes a file into it. docker/Dockerfile runs it on the image's files, so a broken image does not build
// (docs/wiki/pages/web-mode.md). The packaged desktop app has its own check: packaged.mjs.
//
//   node tools/watcher-check/run.mjs <path to watch-worker.js>
//
// Exits 0 only when the change arrived, else 1 with the reason. Plain Node, no packages: the image has none to spare.

import { fork } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Resolves when the worker reports a new file; rejects with the reason when it cannot. */
export async function checkWorker(entry, { timeoutMs = 20_000 } = {}) {
  if (!existsSync(entry)) throw new Error(`${entry} does not exist. Build it first.`);
  // The real path: macOS's temporary folder is a link, and the watcher reports what it points to.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oide-watcher-check-')));
  const env = Object.fromEntries(['SystemRoot', 'LD_LIBRARY_PATH'].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])));
  const child = fork(entry, [], { cwd: dirname(entry), env, execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced' });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (t) => (stderr = (stderr + t).slice(-4000)));
  let timer;
  try {
    await new Promise((done, fail) => {
      let state = 'did not say that it watches the folder';
      timer = setTimeout(() => fail(new Error(`it ${state} within ${timeoutMs / 1000} s.`)), timeoutMs);
      child.on('error', fail);
      // `close`, not `exit`: by then all of its error output is here.
      child.on('close', (code, signal) => fail(new Error(`it exited (${signal ?? `code ${code}`}).\n${stderr.trim()}`)));
      child.on('message', (m) => {
        if (m.type === 'ready') {
          state = 'did not report the new file';
          writeFileSync(join(dir, 'changed.txt'), 'x');
        } else if (m.type === 'changed') {
          if (m.paths.some((p) => basename(p) === 'changed.txt')) done();
        } else if (m.type === 'failed' || m.type === 'watch-error') fail(new Error(m.error));
      });
      // A failed send means that it is gone: `close` tells why.
      const send = (m) => child.send(m, () => {});
      send({ type: 'start', mainPid: process.pid });
      send({ type: 'subscribe', id: 1, dir });
    });
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const entry = process.argv[2] && resolve(process.argv[2]);
  try {
    if (!entry) throw new Error('usage: run.mjs <path to watch-worker.js>');
    await checkWorker(entry);
    console.log(`The file watcher process works: ${entry} reported a new file.`);
  } catch (err) {
    console.error(`Watcher check failed${entry ? ` for ${entry}` : ''}: ${err?.message ?? err}`);
    process.exitCode = 1;
  }
}
