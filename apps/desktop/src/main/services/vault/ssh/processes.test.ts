import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { openssh } from './openssh.fixtures.js';
import { connectedTo, peersAt, readLsof, sshOf, sshProcesses } from './processes.js';

const cleanups: Array<() => unknown> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

it('finds ssh in a list of processes by its program, with the processes above it', () => {
  const p = (pid: number, ppid: number, commandLine: string) => ({ pid, ppid, startedAt: pid, commandLine });
  const all = [p(1, 0, 'init'), p(10, 1, 'claude'), p(11, 10, 'git push'), p(12, 11, '/usr/bin/ssh git@github.com'), p(13, 10, 'vim ssh'), p(14, 1, 'ssh-agent'), p(15, 10, '"C:\\Windows\\System32\\OpenSSH\\ssh.exe" host'), p(16, 1, 'sshd: x')];
  expect(sshOf(all).map((s) => [s.pid, s.parents])).toEqual([[12, [11, 10]], [15, [10]]]);
});

describe('a running ssh', () => {
  /** One that waits for a server that says nothing. */
  async function waiting() {
    const server = createServer(() => {}).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const connected = once(server, 'connection');
    const child = spawn(openssh.ssh!, ['-F', '/dev/null', '-p', String((server.address() as AddressInfo).port), '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, SSH_AUTH_SOCK: '/tmp/its-socket' } });
    cleanups.push(() => child.kill('SIGKILL'), () => server.close());
    await connected;
    return child;
  }

  // `ps` is what macOS uses, and works on Linux too.
  it.each([process.platform, 'darwin' as const])('is found and ended (%s)', async (platform) => {
    if (process.platform === 'win32' || !openssh.ssh) return;
    const child = await waiting();
    const processes = sshProcesses(platform);
    const found = processes.listNow().find((p) => p.pid === child.pid);
    expect(found).toMatchObject({ pid: child.pid, parents: expect.arrayContaining([process.pid]) });
    expect(found!.startedAt).toBeGreaterThan(0);
    if (platform === 'linux') expect(found).toMatchObject({ socket: '/tmp/its-socket', links: [expect.stringMatching(/^socket:/)] });
    const exited = once(child, 'exit');
    expect(processes.kill(child.pid!)).toBe(true);
    expect((await exited)[1]).toBe('SIGKILL');
  });

  it('is one that asks at a socket only while it is connected there', async (ctx) => {
    ctx.skip(process.platform !== 'linux' || !openssh.ssh, 'only Linux, with ssh');
    const child = await waiting();
    const processes = sshProcesses();
    const mine = (await processes.list()).filter((p) => p.pid === child.pid);
    expect(mine).toHaveLength(1);
    expect(await processes.askingAt('/tmp/its-socket', mine)).toEqual([]);
  });
});

it('reads who is at the other end from ss', () => {
  const text = ['u_str ESTAB 0 0 /tmp/oide-ssh-a/agent 101 * 202', 'u_str LISTEN 0 511 /tmp/oide-ssh-a/agent 100 * 0', 'u_str ESTAB 0 0 /tmp/oide-ssh-b/agent 103 * 204', 'u_str ESTAB 0 0 * 202 * 101'].join('\n');
  expect(peersAt('/tmp/oide-ssh-a/agent', text)).toEqual(new Set(['socket:[202]']));
});

it('reads who is at the other end from lsof, and takes any with a socket when it does not tell', () => {
  // Process 1 took the connection of 2 at the socket, and started 3 with a pipe, which is a pair of sockets on macOS.
  const sockets = readLsof(['p1', 'f20', 'd0xaa', 'n/tmp/oide-ssh-a/agent', 'f21', 'd0xee', 'n->0xcc', 'p2', 'f4', 'd0xbb', 'n->0xaa', 'p3', 'f1', 'd0xcc', 'n->0xee', 'p4', 'f5', 'd0xff', 'n->0xdd', ''].join('\n'));
  const pids = [2, 3, 4, 5];
  expect(connectedTo(1, '/tmp/oide-ssh-a/agent', pids, sockets)).toEqual(new Set([2]));
  expect(connectedTo(1, '/tmp/oide-ssh-b/agent', pids, sockets)).toEqual(new Set([2, 3]));
  expect(connectedTo(9, '/tmp/oide-ssh-a/agent', pids, sockets)).toEqual(new Set([2, 3, 4]));
});
