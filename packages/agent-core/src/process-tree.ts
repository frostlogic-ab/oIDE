import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';

/**
 * Ending one background command's process tree under an agent's own CLI process (ADR 0054, agy). Only a strict
 * descendant of that process can ever be targeted: the walk goes down from it (never up from a match), the root
 * itself is never a target (ending the CLI is Stop agent), and the target is checked again (same pid, same start
 * time, still under the root) right before the kill, so a reused pid is never hit.
 */

export interface ProcInfo {
  pid: number;
  ppid: number;
  /** POSIX process group. */
  pgid?: number;
  /** Start time, ms since the epoch (0 when unknown). */
  startedAt: number;
  commandLine: string;
}

export type ListProcesses = () => Promise<ProcInfo[]>;

export class ProcessTreeError extends Error {
  override name = 'ProcessTreeError';
}

/** Every strict descendant of `rootPid`, parents before children. */
export function descendantsOf(procs: readonly ProcInfo[], rootPid: number): ProcInfo[] {
  const children = new Map<number, ProcInfo[]>();
  for (const p of procs) {
    if (p.pid === p.ppid) continue; // pid 0 on Windows is its own parent
    const list = children.get(p.ppid);
    if (list) list.push(p);
    else children.set(p.ppid, [p]);
  }
  const out: ProcInfo[] = [];
  const seen = new Set<number>([rootPid]);
  const queue = [rootPid];
  while (queue.length) {
    const pid = queue.shift()!;
    for (const c of children.get(pid) ?? []) {
      if (seen.has(c.pid)) continue;
      seen.add(c.pid);
      out.push(c);
      queue.push(c.pid);
    }
  }
  return out;
}

/** True when `pid` is a strict descendant of `rootPid` in this list. */
export function isUnder(procs: readonly ProcInfo[], rootPid: number, pid: number): boolean {
  return pid !== rootPid && descendantsOf(procs, rootPid).some((p) => p.pid === pid);
}

/** How far apart two start times must be for the nearer one to count as the call's (ms). */
const START_MARGIN_MS = 1500;

/**
 * The process a command runs as: the top-most descendant of `rootPid` whose command line contains `commandLine`
 * (the shell the CLI started for that call). Two matches are told apart by start time against `startedAt`; when
 * that is still ambiguous, none is returned (`ambiguous`), never a guess.
 */
export function findCommandRoot(procs: readonly ProcInfo[], rootPid: number, commandLine: string, startedAt?: number): { proc: ProcInfo } | { error: 'none' | 'ambiguous' } {
  const needle = commandLine.trim();
  if (!needle) return { error: 'none' };
  const under = descendantsOf(procs, rootPid);
  const matching = new Set(under.filter((p) => p.commandLine.includes(needle)).map((p) => p.pid));
  // Top-most: a match whose parent is not a match too.
  const byPid = new Map(under.map((p) => [p.pid, p]));
  const tops = under.filter((p) => matching.has(p.pid) && !(byPid.has(p.ppid) && matching.has(p.ppid)));
  if (!tops.length) return { error: 'none' };
  if (tops.length === 1) return { proc: tops[0]! };
  if (startedAt === undefined) return { error: 'ambiguous' };
  const ranked = tops
    .filter((p) => p.startedAt > 0)
    .map((p) => ({ p, gap: Math.abs(p.startedAt - startedAt) }))
    .sort((a, b) => a.gap - b.gap);
  if (ranked.length < tops.length || ranked.length < 2) return { error: 'ambiguous' };
  if (ranked[1]!.gap - ranked[0]!.gap < START_MARGIN_MS) return { error: 'ambiguous' };
  return { proc: ranked[0]!.p };
}

// ------------------------------------------------------------------ listing

const systemRoot = (): string => process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';

/** Windows: one CIM query (pid, parent, command line, creation time in ms). */
const WIN_QUERY =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p=[int]$_.ProcessId; q=[int]$_.ParentProcessId; c=[string]$_.CommandLine; t=$(if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) } } | ConvertTo-Json -Compress";

/** Parses the Windows query's JSON (an object when there is one process, else an array). */
export function parseWindowsProcesses(json: string): ProcInfo[] {
  const raw = JSON.parse(json || '[]') as unknown;
  const list = Array.isArray(raw) ? raw : [raw];
  const out: ProcInfo[] = [];
  for (const r of list as Array<{ p?: unknown; q?: unknown; c?: unknown; t?: unknown }>) {
    if (typeof r?.p !== 'number' || typeof r.q !== 'number') continue;
    out.push({ pid: r.p, ppid: r.q, startedAt: typeof r.t === 'number' ? r.t : 0, commandLine: typeof r.c === 'string' ? r.c : '' });
  }
  return out;
}

/** Parses `ps -A -o pid=,ppid=,pgid=,lstart=,args=` (lstart is five words: "Mon Dec 14 15:02:11 2026"). */
export function parsePsOutput(text: string): ProcInfo[] {
  const out: ProcInfo[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s?(.*)$/.exec(line);
    if (!m) continue;
    const t = Date.parse(m[4]!.replace(/^\S+\s+/, ''));
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), startedAt: Number.isFinite(t) ? t : 0, commandLine: m[5] ?? '' });
  }
  return out;
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', timeout: 15_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/** The program that lists this computer's processes, by absolute path (a bare name could resolve to a file in the current folder). */
export function processListCommand(platform: NodeJS.Platform = process.platform): { file: string; args: string[]; parse: (out: string) => ProcInfo[] } {
  if (platform === 'win32') {
    const ps = join(systemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { file: ps, args: ['-NoProfile', '-NonInteractive', '-Command', WIN_QUERY], parse: parseWindowsProcesses };
  }
  return { file: '/bin/ps', args: ['-A', '-o', 'pid=,ppid=,pgid=,lstart=,args='], parse: parsePsOutput };
}

export function systemProcessLister(platform: NodeJS.Platform = process.platform): ListProcesses {
  const { file, args, parse } = processListCommand(platform);
  return async () => parse(await run(file, args));
}

// ------------------------------------------------------------------ ending

/** How the kill is carried out; tests replace it. */
export interface Killer {
  /** Windows: `taskkill /pid <pid> /T /F`. */
  taskkillTree(pid: number): Promise<void>;
  /** POSIX: a signal to one process, or to a process group when `pid` is negative. */
  signal(pid: number, sig: NodeJS.Signals): void;
}

export const systemKiller: Killer = {
  taskkillTree: (pid) =>
    new Promise((resolve) => {
      const tk = spawn(join(systemRoot(), 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      tk.on('error', () => resolve());
      tk.on('exit', () => resolve());
    }),
  signal: (pid, sig) => {
    try {
      process.kill(pid, sig);
    } catch {
      /* already gone */
    }
  },
};

export interface EndTreeOptions {
  /** The agent's own CLI process: the target must be a strict descendant of it. */
  rootPid: number;
  /** The process to end with everything under it (from findCommandRoot). */
  target: ProcInfo;
  list: ListProcesses;
  killer?: Killer;
  platform?: NodeJS.Platform;
  /** POSIX: how long TERM gets before KILL (default 3 s). */
  graceMs?: number;
}

/**
 * End `target` and its descendants, refusing anything that is not (any more) a strict descendant of `rootPid`
 * with the same start time. Windows: `taskkill /T /F` on the target. POSIX: TERM to its process group when it
 * leads its own (and that group is not the root's), else to each descendant from the leaves up; KILL whatever
 * is left after the grace period.
 */
export async function endProcessTree(o: EndTreeOptions): Promise<void> {
  const platform = o.platform ?? process.platform;
  const killer = o.killer ?? systemKiller;
  const procs = await o.list();
  const now = procs.find((p) => p.pid === o.target.pid);
  if (o.target.pid === o.rootPid || !now || !isUnder(procs, o.rootPid, o.target.pid)) {
    throw new ProcessTreeError('That process is not under the agent’s own CLI process; nothing was stopped.');
  }
  if (o.target.startedAt && now.startedAt && now.startedAt !== o.target.startedAt) {
    throw new ProcessTreeError('The command’s process already ended (its id now belongs to another process); nothing was stopped.');
  }
  if (platform === 'win32') {
    await killer.taskkillTree(o.target.pid);
    return;
  }
  const root = procs.find((p) => p.pid === o.rootPid);
  const tree = [now, ...descendantsOf(procs, now.pid)];
  const ownGroup = now.pgid === now.pid && now.pgid !== root?.pgid;
  if (ownGroup) killer.signal(-now.pid, 'SIGTERM');
  else for (const p of [...tree].reverse()) killer.signal(p.pid, 'SIGTERM');
  const grace = o.graceMs ?? 3000;
  await new Promise((r) => setTimeout(r, grace).unref?.());
  const after = await o.list().catch(() => [] as ProcInfo[]);
  for (const p of tree.reverse()) {
    // The same process (pid and start time) as found under the root, even if its shell is gone and it was reparented.
    const still = after.find((a) => a.pid === p.pid && a.startedAt === p.startedAt);
    if (still && (p.startedAt > 0 || isUnder(after, o.rootPid, p.pid))) killer.signal(p.pid, 'SIGKILL');
  }
}
