import { describe, expect, it } from 'vitest';
import { liveCheckout } from './liveCheckout';

const project = { path: 'C:\\repo\\oide' };
const wt = 'C:\\Users\\me\\AppData\\Roaming\\oIDE\\worktrees\\p1\\fix-terminal';
const gone = 'C:\\Users\\me\\AppData\\Roaming\\oIDE\\worktrees\\p1\\update-website';

describe('liveCheckout', () => {
  it('uses the project folder when no checkout was picked', () => {
    expect(liveCheckout(project, undefined, [])).toBe(project.path);
  });

  it('keeps the project folder and a worktree git still lists', () => {
    expect(liveCheckout(project, project.path, [])).toBe(project.path);
    expect(liveCheckout(project, wt, [{ path: wt, orphaned: false }])).toBe(wt);
  });

  it('compares paths without regard to case, separators or a trailing slash', () => {
    expect(liveCheckout(project, `${wt.toLowerCase().replace(/\\/g, '/')}/`, [{ path: wt, orphaned: false }])).toBe(`${wt.toLowerCase().replace(/\\/g, '/')}/`);
  });

  it('falls back to the project folder when the worktree is gone (its agent merged or discarded)', () => {
    expect(liveCheckout(project, gone, [{ path: wt, orphaned: false }])).toBe(project.path);
  });

  it('falls back when git lists the worktree as orphaned (its folder is missing)', () => {
    expect(liveCheckout(project, gone, [{ path: gone, orphaned: true }])).toBe(project.path);
  });

  it('trusts the checkout until git has listed the worktrees', () => {
    expect(liveCheckout(project, wt, undefined)).toBe(wt);
  });
});
