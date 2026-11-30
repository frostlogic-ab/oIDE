import { describe, expect, it } from 'vitest';
import { permissionAnswer } from './focus';
import { EMPTY_CHOICE, SKIPPED_QUESTIONS, questionAnswer, questionAnswers, setOther, toggleOption } from './questions';

const single = { question: 'Which database?', options: [{ label: 'SQLite' }, { label: 'Postgres' }], multiSelect: false };
const multi = { question: 'Which targets?', options: [{ label: 'macOS' }, { label: 'Windows' }, { label: 'Linux' }], multiSelect: true };

describe('AskUserQuestion answers', () => {
  it('a single choice answers with its label, or the Other text instead', () => {
    expect(questionAnswer(single, { picked: ['Postgres'], other: '' })).toBe('Postgres');
    expect(questionAnswer(single, { picked: [], other: '  DuckDB ' })).toBe('DuckDB');
    expect(questionAnswer(single, EMPTY_CHOICE)).toBe('');
  });

  it('a multi-select joins its labels with ", " and adds Other', () => {
    expect(questionAnswer(multi, { picked: ['Windows', 'macOS'], other: '' })).toBe('Windows, macOS');
    expect(questionAnswer(multi, { picked: ['Linux'], other: 'FreeBSD' })).toBe('Linux, FreeBSD');
  });

  it('ignores labels the question does not offer', () => {
    expect(questionAnswer(single, { picked: ['Oracle'], other: '' })).toBe('');
  });

  it('keys answers by question text, only once every question has one', () => {
    expect(questionAnswers([single, multi], [{ picked: ['SQLite'], other: '' }])).toBeUndefined();
    expect(questionAnswers([single, multi], [{ picked: ['SQLite'], other: '' }, { picked: ['Linux'], other: '' }])).toEqual({ 'Which database?': 'SQLite', 'Which targets?': 'Linux' });
  });

  it('a single choice keeps one pick; typing Other replaces it', () => {
    const c = toggleOption(single, toggleOption(single, EMPTY_CHOICE, 'SQLite'), 'Postgres');
    expect(c).toEqual({ picked: ['Postgres'], other: '' });
    expect(setOther(single, c, 'DuckDB')).toEqual({ picked: [], other: 'DuckDB' });
    expect(toggleOption(single, { picked: [], other: 'DuckDB' }, 'SQLite')).toEqual({ picked: ['SQLite'], other: '' });
  });

  it('a multi-select toggles each option and keeps Other alongside', () => {
    let c = toggleOption(multi, EMPTY_CHOICE, 'macOS');
    c = toggleOption(multi, c, 'Linux');
    c = toggleOption(multi, c, 'macOS');
    expect(setOther(multi, c, 'BSD')).toEqual({ picked: ['Linux'], other: 'BSD' });
  });
});

describe('permissionAnswer for a question (Wall tile, D key)', () => {
  const req = { requestId: 'perm-1', toolName: 'AskUserQuestion' };
  it('a deny is a skip that tells the agent to carry on', () => {
    expect(permissionAnswer(req, 'deny')).toEqual({ requestId: 'perm-1', behavior: 'deny', message: SKIPPED_QUESTIONS });
    expect(permissionAnswer({ ...req, toolName: 'Bash' }, 'deny')).toEqual({ requestId: 'perm-1', behavior: 'deny', message: 'Denied by user' });
  });
  it('never saves an Always rule for a question', () => {
    expect(permissionAnswer(req, 'always')).toEqual({ requestId: 'perm-1', behavior: 'allow', always: false });
  });
});
