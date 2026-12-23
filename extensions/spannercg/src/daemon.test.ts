import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stopDaemon } from '../dist/spannercg.js';

// Every process here is a child of the test; the notes are in a home folder of its own.
let home: string;
let n = 0;
const children: ChildProcess[] = [];
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'oide-scg-'));
  mkdirSync(path.join(home, '.spannercg', 'daemons'), { recursive: true });
});
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A process that listens and greets as upstream's daemon does; `says` replaces what it says about itself. */
async function listener(says: { pid?: number; spannercg?: string | null } = {}) {
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\oide-scg-test-${process.pid}-${n++}` : path.join(home, `${n++}.sock`);
  const code = `require('node:net').createServer((s) => { s.on('error', () => {}); s.write(JSON.stringify({ spannercg: '0.1.19', pid: process.pid, ...${JSON.stringify(says)} }) + '\\n'); }).listen(${JSON.stringify(socketPath)}, () => console.log('up'))`;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  await new Promise((r) => child.stdout.once('data', r));
  return { pid: child.pid!, socketPath, alive: () => child.exitCode === null && child.signalCode === null };
}
const note = (root: string, pid: number, socketPath: string) => writeFileSync(path.join(home, '.spannercg', 'daemons', `${n++}.json`), JSON.stringify({ root, pid, socketPath, version: '0.1.19', startedAt: 1 }));
const stop = (root: string) => stopDaemon(root, { HOME: home, USERPROFILE: home });
/** Long enough for the end of a process to be noticed. */
const quiet = () => new Promise((r) => setTimeout(r, 200));

describe("spannercg's background process", () => {
  it("is ended for this project, and not another project's", async () => {
    const [mine, other] = [await listener(), await listener()];
    note(path.join(home, 'shop'), mine.pid, mine.socketPath);
    note(path.join(home, 'shop-2'), other.pid, other.socketPath);
    await stop(path.join(home, 'shop'));
    await quiet();
    expect([mine.alive(), other.alive()]).toEqual([false, true]);
  });

  it('leaves a program alone that has the process id of an old note', async () => {
    const program = await listener();
    note(path.join(home, 'shop'), program.pid, process.platform === 'win32' ? '\\\\.\\pipe\\oide-scg-test-gone' : path.join(home, 'gone.sock'));
    await stop(path.join(home, 'shop'));
    await quiet();
    expect(program.alive()).toBe(true);
  });

  it('leaves both alone when the socket answers with another process id, or not as spannercg', async () => {
    const program = await listener();
    for (const answering of [await listener(), await listener({ pid: program.pid, spannercg: null })]) {
      note(path.join(home, 'shop'), program.pid, answering.socketPath);
      await stop(path.join(home, 'shop'));
      await quiet();
      expect([program.alive(), answering.alive()]).toEqual([true, true]);
    }
  });

  it('does nothing without notes, or with one it cannot read', async () => {
    writeFileSync(path.join(home, '.spannercg', 'daemons', 'broken.json'), '{');
    await stop(path.join(home, 'shop'));
    rmSync(path.join(home, '.spannercg'), { recursive: true });
    await stop(path.join(home, 'shop'));
  });
});
