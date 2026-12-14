import { describe, expect, it } from 'vitest';
import { descendantsOf, endProcessTree, findCommandRoot, isUnder, parsePsOutput, parseWindowsProcesses, ProcessTreeError, type Killer, type ProcInfo } from './process-tree.js';

/**
 * The layout recorded for agy 1.5.30 on Windows (tools/agy-fixtures real-background-kill-tree.jsonl, ADR 0054):
 * agy.exe acp → pwsh.exe -Command <wrapper> <command> → the command's processes. Other processes on the computer
 * (another agent's agy, the user's own node) run the same command line.
 */
const AGY = 1000;
const procs: ProcInfo[] = [
  { pid: 4, ppid: 0, startedAt: 1, commandLine: 'System' },
  { pid: 500, ppid: 4, startedAt: 2, commandLine: 'oide.exe' },
  { pid: AGY, ppid: 500, startedAt: 10_000, commandLine: 'agy.exe acp' },
  { pid: 1100, ppid: AGY, startedAt: 20_000, commandLine: 'pwsh.exe -NoProfile -Command & { node tick.js }' },
  { pid: 1101, ppid: 1100, startedAt: 20_050, commandLine: 'node tick.js' },
  { pid: 1102, ppid: 1101, startedAt: 20_100, commandLine: 'conhost.exe' },
  { pid: 1200, ppid: AGY, startedAt: 21_000, commandLine: 'pwsh.exe -NoProfile -Command & { npm run dev }' },
  // Outside agy's tree: the same command line run by someone else.
  { pid: 2000, ppid: 500, startedAt: 9_000, commandLine: 'agy.exe acp' },
  { pid: 2100, ppid: 2000, startedAt: 20_010, commandLine: 'pwsh.exe -NoProfile -Command & { node tick.js }' },
  { pid: 3000, ppid: 4, startedAt: 5_000, commandLine: 'node tick.js' },
];

function recorder(): Killer & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    taskkillTree: async (pid) => void calls.push(`taskkill ${pid}`),
    signal: (pid, sig) => void calls.push(`${sig} ${pid}`),
  };
}

describe('process tree (ADR 0054)', () => {
  it('walks down from the root only', () => {
    expect(descendantsOf(procs, AGY).map((p) => p.pid)).toEqual([1100, 1200, 1101, 1102]);
    expect(isUnder(procs, AGY, 1101)).toBe(true);
    expect(isUnder(procs, AGY, AGY)).toBe(false);
    expect(isUnder(procs, AGY, 2100)).toBe(false);
    expect(isUnder(procs, AGY, 500)).toBe(false);
  });

  it("finds the top-most process of the command under the agent's own CLI, never one outside it or the CLI itself", () => {
    expect(findCommandRoot(procs, AGY, 'node tick.js')).toEqual({ proc: procs[3] });
    expect(findCommandRoot(procs, AGY, 'npm run dev')).toMatchObject({ proc: { pid: 1200 } });
    expect(findCommandRoot(procs, AGY, 'agy.exe acp')).toEqual({ error: 'none' });
    expect(findCommandRoot(procs, AGY, 'python serve.py')).toEqual({ error: 'none' });
    expect(findCommandRoot(procs, AGY, '   ')).toEqual({ error: 'none' });
  });

  it('tells two runs of the same command apart by start time, and picks none when that is ambiguous', () => {
    const two: ProcInfo[] = [...procs, { pid: 1300, ppid: AGY, startedAt: 40_000, commandLine: 'pwsh.exe -NoProfile -Command & { node tick.js }' }];
    expect(findCommandRoot(two, AGY, 'node tick.js', 19_900)).toMatchObject({ proc: { pid: 1100 } });
    expect(findCommandRoot(two, AGY, 'node tick.js', 39_950)).toMatchObject({ proc: { pid: 1300 } });
    expect(findCommandRoot(two, AGY, 'node tick.js', 30_000)).toEqual({ error: 'ambiguous' });
    expect(findCommandRoot(two, AGY, 'node tick.js')).toEqual({ error: 'ambiguous' });
  });

  for (const platform of ['win32', 'linux'] as const) {
    describe(platform, () => {
      it('refuses a pid outside the agent CLI process tree, and the CLI process itself', async () => {
        const k = recorder();
        const list = async () => procs;
        for (const target of [procs.find((p) => p.pid === 2100)!, procs.find((p) => p.pid === 3000)!, procs.find((p) => p.pid === AGY)!, procs.find((p) => p.pid === 500)!]) {
          await expect(endProcessTree({ rootPid: AGY, target, list, killer: k, platform, graceMs: 0 })).rejects.toBeInstanceOf(ProcessTreeError);
        }
        expect(k.calls).toEqual([]);
      });

      it('refuses a pid that was reused by another process since it was found', async () => {
        const k = recorder();
        const target = procs.find((p) => p.pid === 1100)!;
        const reused = procs.map((p) => (p.pid === 1100 ? { ...p, startedAt: 99_000 } : p));
        await expect(endProcessTree({ rootPid: AGY, target, list: async () => reused, killer: k, platform, graceMs: 0 })).rejects.toBeInstanceOf(ProcessTreeError);
        expect(k.calls).toEqual([]);
      });
    });
  }

  it('Windows: ends the command shell and everything under it with taskkill /T', async () => {
    const k = recorder();
    await endProcessTree({ rootPid: AGY, target: procs[3]!, list: async () => procs, killer: k, platform: 'win32' });
    expect(k.calls).toEqual(['taskkill 1100']);
  });

  it('POSIX: TERM to each descendant from the leaves up, then KILL to what is still there (only inside the tree)', async () => {
    const k = recorder();
    let n = 0;
    const list = async () => (n++ === 0 ? procs : procs.filter((p) => p.pid !== 1100 && p.pid !== 1102));
    await endProcessTree({ rootPid: AGY, target: procs[3]!, list, killer: k, platform: 'linux', graceMs: 1 });
    // 1101 survived TERM (its shell is gone): the same process (pid and start time) gets KILL; nothing else does.
    expect(k.calls).toEqual(['SIGTERM 1102', 'SIGTERM 1101', 'SIGTERM 1100', 'SIGKILL 1101']);
  });

  it('POSIX: a shell that leads its own process group gets TERM on the group, then KILL on survivors still under the root', async () => {
    const k = recorder();
    const posix: ProcInfo[] = [
      { pid: AGY, ppid: 1, pgid: AGY, startedAt: 1, commandLine: 'agy acp' },
      { pid: 1100, ppid: AGY, pgid: 1100, startedAt: 2, commandLine: '/bin/sh -c node tick.js' },
      { pid: 1101, ppid: 1100, pgid: 1100, startedAt: 3, commandLine: 'node tick.js' },
    ];
    await endProcessTree({ rootPid: AGY, target: posix[1]!, list: async () => posix, killer: k, platform: 'darwin', graceMs: 1 });
    expect(k.calls).toEqual(['SIGTERM -1100', 'SIGKILL 1101', 'SIGKILL 1100']);
  });

  it('parses the Windows CIM query and ps output', () => {
    expect(parseWindowsProcesses('{"p":12,"q":4,"c":"node tick.js","t":1797260535146}')).toEqual([{ pid: 12, ppid: 4, startedAt: 1797260535146, commandLine: 'node tick.js' }]);
    expect(parseWindowsProcesses('[{"p":4,"q":0,"c":"","t":0},{"p":"x"}]')).toEqual([{ pid: 4, ppid: 0, startedAt: 0, commandLine: '' }]);
    const ps = parsePsOutput('  812   1   812 Mon Dec 14 15:02:11 2026 agy acp\n  900 812   900 Mon Dec 14 15:02:30 2026 /bin/sh -c node tick.js\n');
    expect(ps.map((p) => [p.pid, p.ppid, p.pgid, p.commandLine])).toEqual([
      [812, 1, 812, 'agy acp'],
      [900, 812, 900, '/bin/sh -c node tick.js'],
    ]);
    expect(ps[1]!.startedAt - ps[0]!.startedAt).toBe(19_000);
  });
});
