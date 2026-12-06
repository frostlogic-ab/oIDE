import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runShellCommand } from '../src/index.js';
import { cleanup, tempDir, write } from './helpers.js';

afterAll(cleanup);

const node = `"${process.execPath}"`;

/**
 * A script that starts a grandchild which holds our stdout/stderr and sleeps for a minute (so only
 * a kill of the whole tree lets the pipes close), writes the grandchild's pid to `pid.txt`, and
 * sleeps itself.
 */
function treeScript(dir: string): string {
  write(
    dir,
    'tree.cjs',
    [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      "const gc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' });",
      "fs.writeFileSync(require('node:path').join(__dirname, 'pid.txt'), String(gc.pid));",
      "console.log('started');",
      'setTimeout(() => {}, 60000);',
    ].join('\n'),
  );
  return `${node} "${join(dir, 'tree.cjs')}"`;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !alive(pid);
}

function grandchildPid(dir: string): number {
  const p = join(dir, 'pid.txt');
  expect(existsSync(p)).toBe(true);
  return Number(readFileSync(p, 'utf8'));
}

async function waitForPid(dir: string): Promise<void> {
  const end = Date.now() + 8000;
  while (!existsSync(join(dir, 'pid.txt')) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
}

describe('runShellCommand', () => {
  it('passes the exit code through and streams output', async () => {
    const dir = tempDir();
    const chunks: string[] = [];
    const r = await runShellCommand(dir, `${node} -e "console.log('hi'); process.exit(3)"`, { onOutput: (c) => chunks.push(c) });
    expect(r.exitCode).toBe(3);
    expect(chunks.join('')).toContain('hi');
    expect((await runShellCommand(dir, `${node} -e "process.exit(0)"`)).exitCode).toBe(0);
  });

  it('ends the whole process tree on timeout, well before the 12 s pipe fallback', async () => {
    const dir = tempDir();
    const started = Date.now();
    const r = await runShellCommand(dir, treeScript(dir), { timeoutMs: 1000 });
    const took = Date.now() - started;
    expect(took).toBeLessThan(8000);
    expect(r.exitCode === 0).toBe(false);
    expect(await waitDead(grandchildPid(dir))).toBe(true);
  }, 20_000);

  it('ends the whole process tree when the signal aborts', async () => {
    const dir = tempDir();
    const ac = new AbortController();
    const started = Date.now();
    const running = runShellCommand(dir, treeScript(dir), { signal: ac.signal });
    await waitForPid(dir);
    ac.abort();
    const r = await running;
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r.exitCode === 0).toBe(false);
    expect(await waitDead(grandchildPid(dir))).toBe(true);
  }, 25_000);

  it('kills at once when the signal is already aborted', async () => {
    const dir = tempDir();
    const ac = new AbortController();
    ac.abort();
    const started = Date.now();
    const r = await runShellCommand(dir, `${node} -e "setTimeout(() => {}, 60000)"`, { signal: ac.signal });
    expect(Date.now() - started).toBeLessThan(8000);
    expect(r.exitCode === 0).toBe(false);
  }, 20_000);

  it('ends when the shell has exited even though a process it left running still holds the pipes', async () => {
    const dir = tempDir();
    // A build that leaves a server behind (inheriting our stdout/stderr) and exits with 2.
    write(
      dir,
      'daemon.cjs',
      [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        "const gc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit', detached: true });",
        'gc.unref();',
        "fs.writeFileSync(require('node:path').join(__dirname, 'pid.txt'), String(gc.pid));",
        "console.log('built');",
        'process.exit(2);',
      ].join('\n'),
    );
    const chunks: string[] = [];
    const started = Date.now();
    const r = await runShellCommand(dir, `${node} "${join(dir, 'daemon.cjs')}"`, { onOutput: (c) => chunks.push(c) });
    try {
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(r.exitCode).toBe(2);
      expect(chunks.join('')).toContain('built');
    } finally {
      try {
        process.kill(grandchildPid(dir));
      } catch {}
    }
  }, 25_000);

  it('does not kill a command that finishes before its timeout', async () => {
    const dir = tempDir();
    const r = await runShellCommand(dir, `${node} -e "process.exit(0)"`, { timeoutMs: 30_000 });
    expect(r.exitCode).toBe(0);
    expect(r.signal).toBeNull();
  });
});
