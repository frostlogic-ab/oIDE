import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename } from 'node:path';
import { processListCommand, type ProcInfo } from '@oide/agent-core';

/**
 * The running `ssh` programs of this computer. The Vault's SSH agent finds with it which one a login is for, so that a
 * revoke can end it: `ssh` needs the agent only for the login, so closing the agent's connection does not.
 */
export interface SshProcess {
  pid: number;
  /** With `pid` it names one process: numbers are used again. In the unit of the platform. */
  startedAt: number;
  /** The processes above it. */
  parents: number[];
  /** Its `SSH_AUTH_SOCK`, where the platform tells (Linux). */
  socket?: string;
  /**
   * What it is connected with (Linux): an `ssh` that goes on in the background is another process with the same ones.
   * Taken at the login, before anything else shares them.
   */
  links: string[];
}

export interface SshProcesses {
  list(): Promise<SshProcess[]>;
  /** At once, for a revoke. */
  listNow(): SshProcess[];
  /**
   * Those connected to the SSH agent of this process at `path`. Where the system does not tell who is at the other end,
   * those that could be: never fewer.
   */
  askingAt(path: string, among: SshProcess[]): Promise<SshProcess[]>;
  kill(pid: number): boolean;
}

export const sameSsh = (a: SshProcess, b: SshProcess): boolean => (a.pid === b.pid && a.startedAt === b.startedAt) || a.links.some((l) => b.links.includes(l));

const OPTIONS = { encoding: 'utf8', windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 * 1024 } as const;

/** Empty when the program is not there. Some, such as `lsof`, end with an error and still have an answer. */
const stdoutOf = (file: string, args: string[]): Promise<string> => new Promise((resolve) => execFile(file, args, OPTIONS, (_error, stdout) => resolve(stdout)));

function kill(pid: number): boolean {
  try {
    // Not SIGTERM: a stopped `ssh` would only get that once it goes on.
    return process.kill(pid, 'SIGKILL');
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- Linux

/** Fields 4 and 22 of `/proc/<pid>/stat`. The name before them can hold spaces and brackets. */
function stat(pid: number): { parent: number; startedAt: number } {
  const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return { parent: Number(fields[1]), startedAt: Number(fields[19]) };
}

function parentsOf(pid: number): number[] {
  const parents: number[] = [];
  try {
    for (let p = stat(pid).parent; p > 1 && !parents.includes(p); p = stat(p).parent) parents.push(p);
  } catch {
    // One of them ended meanwhile.
  }
  return parents;
}

function readLinux(pid: number): SshProcess {
  const links = readdirSync(`/proc/${pid}/fd`)
    // Input, output and errors come from the program that started it.
    .filter((fd) => Number(fd) > 2)
    .flatMap((fd) => {
      try {
        return [readlinkSync(`/proc/${pid}/fd/${fd}`)];
      } catch {
        return []; // closed meanwhile
      }
    })
    .filter((l) => /^(?:socket|pipe):/.test(l));
  const socket = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((e) => e.startsWith('SSH_AUTH_SOCK='))?.slice('SSH_AUTH_SOCK='.length);
  return { pid, startedAt: stat(pid).startedAt, parents: parentsOf(pid), ...(socket ? { socket } : {}), links };
}

function listLinux(): SshProcess[] {
  return readdirSync('/proc').flatMap((name) => {
    try {
      return /^\d+$/.test(name) && readFileSync(`/proc/${name}/comm`, 'utf8') === 'ssh\n' ? [readLinux(Number(name))] : [];
    } catch {
      return []; // it ended meanwhile, or belongs to another user
    }
  });
}

/** The other ends of the connections to `path`, in the output of `ss -xH`: local address, its inode, peer address, its inode. */
export function peersAt(path: string, ss: string): Set<string> {
  const rows = ss.split('\n').flatMap((l) => (l.includes(` ${path} `) ? [l.slice(l.indexOf(` ${path} `) + path.length + 2)] : []));
  return new Set(rows.flatMap((l) => /^\s*\d+\s+\S+\s+(\d+)/.exec(l)?.[1] ?? []).filter((inode) => inode !== '0').map((inode) => `socket:[${inode}]`));
}

async function askingLinux(path: string, among: SshProcess[]): Promise<SshProcess[]> {
  const ss = ['/usr/bin/ss', '/bin/ss', '/usr/sbin/ss', '/sbin/ss'].find((f) => existsSync(f));
  const peers = peersAt(path, (ss && (await stdoutOf(ss, ['-xH']))) || '');
  const asking = among.filter((p) => p.links.some((l) => peers.has(l)));
  if (asking.length) return asking;
  // Without `ss`: any Unix socket could be it. Column 7 is the inode; read through the process, which may have a network namespace of its own.
  return among.filter((p) => {
    try {
      const unix = new Set(readFileSync(`/proc/${p.pid}/net/unix`, 'utf8').split('\n').map((l) => `socket:[${l.trim().split(/\s+/)[6]}]`));
      return p.links.some((l) => unix.has(l));
    } catch {
      return false; // it ended meanwhile
    }
  });
}

// ---------------------------------------------------------------- macOS and Windows

/** The `ssh` programs in a list of all processes. */
export function sshOf(all: ProcInfo[]): SshProcess[] {
  const parent = new Map(all.map((p) => [p.pid, p.ppid]));
  const isSsh = ({ commandLine }: ProcInfo) => {
    const [, quoted, bare] = /^\s*(?:"([^"]+)"|(\S+))/.exec(commandLine) ?? [];
    return /^ssh(?:\.exe)?$/i.test(basename((quoted ?? bare ?? '').replaceAll('\\', '/')));
  };
  return all.filter(isSsh).map((p) => {
    const parents: number[] = [];
    for (let up = p.ppid; up > 1 && !parents.includes(up); up = parent.get(up) ?? 0) parents.push(up);
    return { pid: p.pid, startedAt: p.startedAt, parents, links: [] };
  });
}

interface UnixSocket {
  pid: number;
  /** The address of this end, and what `lsof` calls the socket: `->` and the address of the other end, or a path. */
  at: string;
  name: string;
}

/** Reads `lsof -F pfdn`: one line for each field; `p` begins a process and `f` a file. */
export function readLsof(text: string): UnixSocket[] {
  const found: UnixSocket[] = [];
  let pid = 0;
  for (const line of text.split('\n')) {
    const value = line.slice(1);
    if (line[0] === 'p') pid = Number(value);
    else if (line[0] === 'f') found.push({ pid, at: '', name: '' });
    else if (line[0] === 'd' && found.length) found.at(-1)!.at = value;
    else if (line[0] === 'n' && found.length) found.at(-1)!.name = value;
  }
  return found;
}

/**
 * Of `pids`, those connected to process `own` at the socket `path`: a connection it took there has that path as its name. If
 * there is none, those connected to it anywhere, such as by a pipe of theirs; and if there is none either, those with any Unix socket.
 */
export function connectedTo(own: number, path: string, pids: number[], sockets: UnixSocket[]): Set<number> {
  const theirs = sockets.filter((s) => pids.includes(s.pid));
  const ours = sockets.filter((s) => s.pid === own && s.at);
  const at = (ends: UnixSocket[]) => theirs.filter((s) => ends.some((e) => s.name === `->${e.at}`));
  const found = [at(ours.filter((s) => s.name === path)), at(ours), theirs].find((f) => f.length) ?? [];
  return new Set(found.map((s) => s.pid));
}

function listed(platform: NodeJS.Platform): SshProcesses {
  const { file, args, parse } = processListCommand(platform);
  return {
    list: async () => sshOf(parse(await stdoutOf(file, args))),
    async askingAt(path, among) {
      if (platform !== 'darwin' || !among.length) return among;
      const pids = among.map((p) => p.pid);
      const text = await stdoutOf('/usr/sbin/lsof', ['-nP', '-a', '-U', '-F', 'pfdn', '-p', [process.pid, ...pids].join(',')]);
      if (!text) return among;
      const asking = connectedTo(process.pid, path, pids, readLsof(text));
      return among.filter((p) => asking.has(p.pid));
    },
    listNow: () => sshOf(parse(execFileSync(file, args, { ...OPTIONS, stdio: ['ignore', 'pipe', 'ignore'] }))),
    kill,
  };
}

export const sshProcesses = (platform: NodeJS.Platform = process.platform): SshProcesses =>
  platform === 'linux' ? { list: async () => listLinux(), listNow: listLinux, askingAt: askingLinux, kill } : listed(platform);
