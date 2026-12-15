import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { attrRefusals, hasMarkerLike, keepBothSides, keepBothWouldResolve, KEEP_BOTH_MARKER_SIZE, mergeKeepingBothSides, parseUnmerged, resolvedBaseMerge } from '../src/index.js';
import { cleanup, commitAll, makeRepo, sh, write } from './helpers.js';

afterAll(cleanup);

const TABLE = '| id | name |\n| -- | ---- |\n| 1 | one |\n';

/** A repo on main and a worktree on `feature`; `branch` and `main` edit the files, each committed. */
function setup(files: Record<string, string>, branch: Record<string, string>, main: Record<string, string>) {
  const repo = makeRepo(files);
  const wt = join(repo, '..', 'wt');
  sh(repo, 'worktree', 'add', '-q', '-b', 'feature', wt, 'main');
  for (const [k, v] of Object.entries(branch)) write(wt, k, v);
  commitAll(wt, 'branch work');
  for (const [k, v] of Object.entries(main)) write(repo, k, v);
  commitAll(repo, 'main moves on');
  return { repo, wt, head: sh(wt, 'rev-parse', 'HEAD').trim() };
}

const M = KEEP_BOTH_MARKER_SIZE;
const hunk = (ours: string, base: string, theirs: string) => `${'<'.repeat(M)} branch\n${ours}${'|'.repeat(M)} base\n${base}${'='.repeat(M)}\n${theirs}${'>'.repeat(M)} target\n`;

describe('keepBothSides', () => {
  it('an add/add hunk keeps the target lines first, then the branch lines', () => {
    const r = keepBothSides(`a\n${hunk('X\n', '', 'Y\n')}z\n`);
    expect(r).toEqual({ addAdd: true, text: 'a\nY\nX\nz\n', hunks: [{ base: ['Y'], branch: ['X'] }] });
  });

  it('a hunk with base lines (a side changed or removed one) is not add/add', () => {
    expect(keepBothSides(`a\n${hunk('X\n', 'b\n', 'Y\n')}`)).toEqual({ addAdd: false, hunks: 1 });
    expect(keepBothSides(`${hunk('X\n', '', 'Y\n')}${hunk('P\n', 'q\n', 'R\n')}`)).toEqual({ addAdd: false, hunks: 2 });
  });

  it('CRLF lines and markers', () => {
    const text = `a\r\n${'<'.repeat(M)} branch\r\nX\r\n${'|'.repeat(M)} base\r\n${'='.repeat(M)}\r\nY\r\n${'>'.repeat(M)} target\r\n`;
    const r = keepBothSides(text);
    expect(r.addAdd && r.text).toBe('a\r\nY\r\nX\r\n');
  });

  it('text that is not diff3 output, or an unfinished hunk, is never resolved', () => {
    expect(keepBothSides(`${'<'.repeat(M)} branch\nX\n${'='.repeat(M)}\nY\n${'>'.repeat(M)} target\n`).addAdd).toBe(false);
    expect(keepBothSides(`${'<'.repeat(M)} branch\nX\n${'|'.repeat(M)} base\n`).addAdd).toBe(false);
  });

  it('long sides are cut for Review', () => {
    const many = Array.from({ length: 45 }, (_, i) => `r${i}\n`).join('');
    const r = keepBothSides(hunk(many, '', 'Y\n'));
    expect(r.addAdd && r.hunks[0]).toMatchObject({ base: ['Y'], moreBranch: 5 });
    expect(r.addAdd && r.hunks[0]!.branch).toHaveLength(40);
  });
});

describe('helpers', () => {
  it('hasMarkerLike looks for the long markers only', () => {
    expect(hasMarkerLike('a\n=======\n')).toBe(false);
    expect(hasMarkerLike(`a\n${'='.repeat(M)}\n`)).toBe(true);
  });

  it('parseUnmerged and attrRefusals', () => {
    const oid = 'a'.repeat(40);
    const u = parseUnmerged([`100644 ${oid} 1\tx.md`, `100644 ${oid} 2\tx.md`, `100755 ${oid} 3\tx.md`, ''].join('\0'));
    expect(u.get('x.md')?.get(3)?.mode).toBe('100755');
    expect([...attrRefusals('a\0merge\0unspecified\0a\0text\0unspecified\0b\0merge\0union\0c\0text\0unset\0')]).toEqual(['b', 'c']);
  });
});

describe('mergeKeepingBothSides', () => {
  it('two branches that each add a row at the end of the same table: resolved, both rows kept, main first', async () => {
    const { wt, head } = setup({ 'docs/table.md': TABLE }, { 'docs/table.md': `${TABLE}| 2 | from the branch |\n` }, { 'docs/table.md': `${TABLE}| 3 | from main |\n` });
    const r = await mergeKeepingBothSides(wt, 'main', { message: 'Merge main into feature', trailers: ['Oide-Agent: Table work'] });
    expect(r.outcome).toBe('resolved');
    if (r.outcome !== 'resolved') return;
    expect(r.hunks).toBe(1);
    expect(r.files).toEqual([{ path: 'docs/table.md', hunks: 1, shown: [{ base: ['| 3 | from main |'], branch: ['| 2 | from the branch |'] }] }]);
    expect(readFileSync(join(wt, 'docs/table.md'), 'utf8')).toBe(`${TABLE}| 3 | from main |\n| 2 | from the branch |\n`);
    // A real merge commit, parents the branch and main, with the trailer; nothing left uncommitted.
    expect(sh(wt, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')).toEqual([r.sha, head, sh(wt, 'rev-parse', 'main').trim()]);
    expect(sh(wt, 'log', '-1', '--format=%B')).toContain('Oide-Agent: Table work');
    expect(sh(wt, 'status', '--porcelain')).toBe('');
  });

  it('the merge oIDE resolved is a resolution of conflicted hunks only, so the gate reviewer gets a resolution review', async () => {
    const branchRow = '| 2 | from the branch |\n';
    const mainRow = '| 3 | from main |\n';
    const { wt, head } = setup({ 'docs/table.md': TABLE }, { 'docs/table.md': TABLE + branchRow }, { 'docs/table.md': TABLE + mainRow });
    const r = await mergeKeepingBothSides(wt, 'main', { message: 'Merge main' });
    expect(r.outcome).toBe('resolved');
    const res = await resolvedBaseMerge(wt, { reviewed: head, current: sh(wt, 'rev-parse', 'HEAD').trim(), base: 'main' });
    expect(res?.files).toEqual([{ path: 'docs/table.md', hunks: [{ line: 4, ours: branchRow, ancestor: '', theirs: mainRow, result: mainRow + branchRow }] }]);
  });

  it('a list where both sides added entries in two files, next to clean changes: all resolved', async () => {
    const reg = "import { a } from './a.js';\nimport { b } from './b.js';\n\nexport const all = [a, b];\n";
    const { wt } = setup(
      { 'src/reg.ts': reg, 'CHANGELOG.md': '# Changes\n\n- one\n', 'other.txt': 'x\n' },
      { 'src/reg.ts': reg.replace("b.js';\n", "b.js';\nimport { c } from './c.js';\n"), 'CHANGELOG.md': '# Changes\n\n- one\n- two (branch)\n' },
      { 'src/reg.ts': reg.replace("b.js';\n", "b.js';\nimport { d } from './d.js';\n"), 'CHANGELOG.md': '# Changes\n\n- one\n- three (main)\n', 'other.txt': 'y\n' },
    );
    const r = await mergeKeepingBothSides(wt, 'main', { message: 'Merge main' });
    expect(r.outcome).toBe('resolved');
    if (r.outcome !== 'resolved') return;
    expect(r.files.map((f) => f.path)).toEqual(['CHANGELOG.md', 'src/reg.ts']);
    expect(readFileSync(join(wt, 'src/reg.ts'), 'utf8')).toContain("import { d } from './d.js';\nimport { c } from './c.js';\n");
    expect(readFileSync(join(wt, 'other.txt'), 'utf8')).toBe('y\n');
  });

  it('one side changed a line: needs the agent, the merge is aborted and nothing changes', async () => {
    const { wt, head } = setup({ 't.md': TABLE }, { 't.md': TABLE.replace('one', 'uno') }, { 't.md': TABLE.replace('one', 'eins') });
    const r = await mergeKeepingBothSides(wt, 'main', { message: 'Merge main' });
    expect(r).toMatchObject({ outcome: 'needs_agent', reason: 'changed', conflicts: ['t.md'], hunks: 1 });
    expect(sh(wt, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(sh(wt, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(wt, 't.md'), 'utf8')).toBe(TABLE.replace('one', 'uno'));
  });

  it('one file add/add, another changed: nothing is resolved', async () => {
    const { wt, head } = setup(
      { 'a.md': TABLE, 'b.md': TABLE },
      { 'a.md': `${TABLE}| 2 | b |\n`, 'b.md': TABLE.replace('one', 'uno') },
      { 'a.md': `${TABLE}| 3 | m |\n`, 'b.md': TABLE.replace('one', 'eins') },
    );
    const r = await mergeKeepingBothSides(wt, 'main', { message: 'Merge main' });
    expect(r).toMatchObject({ outcome: 'needs_agent', reason: 'changed', conflicts: ['a.md', 'b.md'] });
    expect(sh(wt, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(readFileSync(join(wt, 'a.md'), 'utf8')).toBe(`${TABLE}| 2 | b |\n`);
  });

  it('one side removed the line the other added next to: needs the agent', async () => {
    const { wt } = setup({ 'l.txt': 'a\nb\nc\n' }, { 'l.txt': 'a\nb\nX\nc\n' }, { 'l.txt': 'a\nc\n' });
    expect(await mergeKeepingBothSides(wt, 'main', { message: 'Merge main' })).toMatchObject({ outcome: 'needs_agent', reason: 'changed' });
  });

  it('a file added on both sides, or deleted on one: not a text conflict', async () => {
    const added = setup({ 'r.md': 'r\n' }, { 'new.md': 'branch\n' }, { 'new.md': 'main\n' });
    expect(await mergeKeepingBothSides(added.wt, 'main', { message: 'Merge main' })).toMatchObject({ outcome: 'needs_agent', reason: 'not_text' });
    const repo = makeRepo({ 'd.md': TABLE });
    const wt = join(repo, '..', 'wt');
    sh(repo, 'worktree', 'add', '-q', '-b', 'feature', wt, 'main');
    write(wt, 'd.md', `${TABLE}| 2 | b |\n`);
    commitAll(wt, 'edit');
    sh(repo, 'rm', '-q', 'd.md');
    commitAll(repo, 'delete');
    expect(await mergeKeepingBothSides(wt, 'main', { message: 'Merge main' })).toMatchObject({ outcome: 'needs_agent', reason: 'not_text' });
    expect(sh(wt, 'status', '--porcelain')).toBe('');
  });

  it('a project merge driver or a file without a newline at the end: left to the agent', async () => {
    const attrs = setup({ '.gitattributes': '*.lock merge=binary\n', 'x.lock': 'a\n' }, { 'x.lock': 'a\nb\n' }, { 'x.lock': 'a\nc\n' });
    expect(await mergeKeepingBothSides(attrs.wt, 'main', { message: 'Merge main' })).toMatchObject({ outcome: 'needs_agent' });
    const eol = setup({ 'n.txt': 'a\n' }, { 'n.txt': 'a\nb' }, { 'n.txt': 'a\nc' });
    expect(await mergeKeepingBothSides(eol.wt, 'main', { message: 'Merge main' })).toMatchObject({ outcome: 'needs_agent', reason: 'unsupported' });
    expect(sh(eol.wt, 'status', '--porcelain')).toBe('');
  });

  it('a merge without conflicts is committed as it is', async () => {
    const { wt } = setup({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { 'a.txt': 'A\n' }, { 'b.txt': 'B\n' });
    const r = await mergeKeepingBothSides(wt, 'main', { message: 'Merge main' });
    expect(r.outcome).toBe('clean');
    expect(readFileSync(join(wt, 'b.txt'), 'utf8')).toBe('B\n');
  });
});

describe('keepBothWouldResolve', () => {
  it('says whether keeping both sides would resolve the merge, touching nothing', async () => {
    const addAdd = setup({ 'docs/table.md': TABLE }, { 'docs/table.md': `${TABLE}| 2 | from the branch |\n` }, { 'docs/table.md': `${TABLE}| 3 | from main |\n` });
    const status = sh(addAdd.wt, 'status', '--porcelain');
    expect(await keepBothWouldResolve(addAdd.wt, addAdd.head, 'main')).toBe(true);
    // Read-only: HEAD, the index and the files are as they were, and no merge is in progress.
    expect(sh(addAdd.wt, 'rev-parse', 'HEAD').trim()).toBe(addAdd.head);
    expect(sh(addAdd.wt, 'status', '--porcelain')).toBe(status);
    expect(readFileSync(join(addAdd.wt, 'docs/table.md'), 'utf8')).toBe(`${TABLE}| 2 | from the branch |\n`);

    // A line both sides changed: the agent's to resolve.
    const changed = setup({ 'a.txt': 'one\ntwo\n' }, { 'a.txt': 'one\nTWO (branch)\n' }, { 'a.txt': 'one\nTWO (main)\n' });
    expect(await keepBothWouldResolve(changed.wt, changed.head, 'main')).toBe(false);

    // A clean merge: nothing to keep both of.
    const clean = setup({ 'a.txt': 'A\n', 'b.txt': 'b\n' }, { 'a.txt': 'A2\n' }, { 'b.txt': 'B\n' });
    expect(await keepBothWouldResolve(clean.wt, clean.head, 'main')).toBe(false);
  });
});
