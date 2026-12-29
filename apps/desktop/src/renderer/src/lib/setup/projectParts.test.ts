import { describe, expect, it } from 'vitest';
import type { ProjectCheck, ProjectSetupInfo } from '@oide/protocol';
import { projectParts, projectPartsDone, type ProjectPartsInput } from './projectParts';

const check: ProjectCheck = { id: 'test', name: 'Test', command: 'pnpm test', timeoutSec: 900 };
const lockfile: ProjectSetupInfo = { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile' };
const info = (over: Partial<NonNullable<ProjectPartsInput['checks']>> = {}) => ({ trusted: true, checks: [check], accepted: true, setup: lockfile, ...over });
const landing = (mode: Record<string, 'manual' | 'pull_request' | 'merge_main'>) => ({ agents: { landing: { mode } } });

/** Everything done, but for what a test changes. */
const parts = (over: Partial<ProjectPartsInput> = {}) =>
  projectParts({ project: { id: 'p1', trusted: true }, checks: info(), settings: landing({ p1: 'pull_request' }), queueBoards: [{}], ...over });

describe("a project's five parts", () => {
  it('all done', () => {
    expect(parts()).toEqual({ trust: true, dependencies: true, checks: true, landing: true, board: true });
    expect(projectPartsDone(parts())).toBe(5);
  });

  it('trust: untrusted, dependencies and checks are not done either', () => {
    const p = parts({ project: { id: 'p1', trusted: false }, checks: { trusted: false, checks: [], accepted: true }, settings: landing({}), queueBoards: [] });
    expect(p).toEqual({ trust: false, dependencies: false, checks: false, landing: false, board: false });
    expect(projectPartsDone(p)).toBe(0);
  });

  it.each<[string, ProjectSetupInfo, boolean]>([
    ['a setup command', { kind: 'declared', command: 'make deps' }, true],
    ['a lockfile', lockfile, true],
    ['the install turned off', { kind: 'none', reason: 'opted-out' }, true],
    ['no lockfile and no command', { kind: 'none', reason: 'no-lockfile' }, false],
  ])('dependencies: %s', (_name, setup, done) => {
    expect(parts({ checks: info({ setup }) }).dependencies).toBe(done);
  });

  it('checks: declared and accepted on this computer', () => {
    expect(parts().checks).toBe(true);
    expect(parts({ checks: info({ accepted: false }) }).checks).toBe(false);
    // Main calls an empty list accepted.
    expect(parts({ checks: info({ checks: [], accepted: true }) }).checks).toBe(false);
  });

  it('landing: any choice for this project, Manual too', () => {
    expect(parts({ settings: landing({ p1: 'manual' }) }).landing).toBe(true);
    expect(parts({ settings: landing({ p1: 'merge_main' }) }).landing).toBe(true);
    expect(parts({ settings: landing({ other: 'manual' }) }).landing).toBe(false);
  });

  it('board: one with a queue', () => {
    expect(parts({ queueBoards: [{}, {}] }).board).toBe(true);
    expect(parts({ queueBoards: [] }).board).toBe(false);
  });

  it('is undefined, and not counted, while something is not read yet', () => {
    const p = parts({ checks: null, settings: null, queueBoards: undefined });
    expect(p).toEqual({ trust: true, dependencies: undefined, checks: undefined, landing: undefined, board: undefined });
    expect(projectPartsDone(p)).toBe(1);
    // Just trusted: the answer from before the trust.
    expect(parts({ checks: { trusted: false, checks: [], accepted: true } })).toMatchObject({ dependencies: undefined, checks: undefined });
  });
});
