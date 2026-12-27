// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentSummary, type AgentVerification } from '@oide/protocol';
import { StepTracker } from './StepTracker';

afterEach(cleanup);

const gate = (state: AgentVerification['state']): AgentVerification => ({ state, round: 1, maxRounds: 3, checks: 'passed', reviewer: 'off', startedAt: 1 });

/** Each step as a screen reader hears it; the current one is marked with `>`. Null when nothing is shown. */
function steps(over: Record<string, unknown>): string[] | null {
  cleanup();
  render(<StepTracker agent={AgentSummary.parse({ id: 'a-1', projectId: 'oide', title: 'Fix it', status: 'running', mode: 'auto', model: 'opus', createdAt: 1, updatedAt: 2, ...over })} />);
  const list = screen.queryByRole('list', { name: 'Where it is in the line' });
  return list && [...list.children].map((li) => `${li.getAttribute('aria-current') === 'step' ? '> ' : ''}${li.textContent}`);
}
const later = (...names: string[]) => names.map((n) => `${n} (not reached yet)`);
const done = (...names: string[]) => names.map((n) => `${n} (done)`);
const archived = (reason: string) => ({ status: 'done', archived: { at: 5, reason, worktreeRemoved: true } });

describe('StepTracker', () => {
  it.each([
    ['queued', { status: 'queued' }, ['> Queued', ...later('Working', 'Checking', 'Ready to merge', 'Landed')]],
    ['working', { status: 'running' }, [...done('Queued'), '> Working', ...later('Checking', 'Ready to merge', 'Landed')]],
    ['checking', { status: 'ready-for-review', verification: gate('checking') }, [...done('Queued', 'Working'), '> Checking', ...later('Ready to merge', 'Landed')]],
    ['ready to merge', { status: 'ready-for-review', verification: gate('verified') }, [...done('Queued', 'Working', 'Checking'), '> Ready to merge', ...later('Landed')]],
    ['landed (archived)', archived('merged'), [...done('Queued', 'Working', 'Checking', 'Ready to merge'), '> Landed']],
  ])('%s', (_name, over, expected) => {
    expect(steps(over)).toEqual(expected);
  });

  it('work sent back by failed checks is in Working again, and Checking is not done', () => {
    const working = [...done('Queued'), '> Working', ...later('Checking', 'Ready to merge', 'Landed')];
    expect(steps({ status: 'running', verification: gate('fixing') })).toEqual(working);
    expect(steps({ status: 'ready-for-review', verification: gate('failed') })).toEqual(working);
    expect(screen.getByText('Working').closest('li')!.style.borderColor).toBe('var(--color-bad)');
  });

  it('a done step has a check, so it is not told apart by colour alone', () => {
    steps({ status: 'ready-for-review', verification: gate('checking') });
    expect(screen.getAllByRole('listitem').map((li) => [li.dataset.state, li.querySelectorAll('svg').length])).toEqual([
      ['done', 1],
      ['done', 1],
      ['current', 0],
      ['later', 0],
      ['later', 0],
    ]);
  });

  it('shows nothing for an agent without a step, nor for a video export', () => {
    expect(steps({ reviewOf: 'b-1' })).toBeNull();
    expect(steps({ artifactId: 'art-1', workIn: 'artifact-folder' })).toBeNull();
    expect(steps(archived('archived-by-user'))).toBeNull();
    expect(steps({ artifactId: 'art-1', purpose: 'video-export' })).toBeNull();
  });
});
