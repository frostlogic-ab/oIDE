// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupState, applySetupUpdate, type OideBridge, type SetupAnswers, type SetupUpdateInput } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { useRouter } from '../../../stores/router';
import { useSetup } from '../../../stores/setup';
import { useUi } from '../../../stores/ui';
import SetupScreen from '../index';

/** What main keeps, and every command the screen sends. */
let kept: SetupState;
let refuse = false;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command !== 'setup.update') return null;
  if (refuse) throw new Error('[internal] disk full');
  kept = applySetupUpdate(kept, input as SetupUpdateInput);
  return kept;
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' });

const start = (answers: SetupAnswers = {}) => {
  kept = SetupState.parse({ origin: 'fresh', tabShown: true, answers });
  useSetup.setState({ state: kept });
};
const show = () => {
  useRouter.setState({ route: { screen: 'setup', params: { step: 'how' } }, back: [], forward: [] });
  return render(<SetupScreen />);
};
const saved = () => invoke.mock.calls.filter(([command]) => command === 'setup.update').map(([, input]) => input);

const WORK = 'How should agents work for you?';
const LAND = 'How should finished work land?';
const CARE = 'What matters more?';
const ACCOUNTS = 'More than one Claude account, such as work and personal?';
const sub = (name: string) => within(screen.getByRole('group', { name: 'Which subscriptions do you have?' })).getByRole<HTMLInputElement>('checkbox', { name });
const option = (question: string, name: string) => within(screen.getByRole('radiogroup', { name: question })).getByRole<HTMLInputElement>('radio', { name });
const click = (el: HTMLElement) => act(async () => void fireEvent.click(el));
const picked = () => [...document.querySelectorAll<HTMLInputElement>('input:checked')];

beforeEach(() => {
  invoke.mockClear();
  refuse = false;
  useUi.setState({ toasts: [] });
  start();
});
afterEach(cleanup);

describe('How you work', () => {
  it('has nothing chosen at first', () => {
    show();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(screen.getAllByRole('radio')).toHaveLength(9);
    expect(picked()).toEqual([]);
  });

  it.each([
    [WORK, 'On their own, from a board', { work: 'auto' }],
    [WORK, 'Several side by side', { work: 'many' }],
    [WORK, 'One at a time, with me', { work: 'one' }],
    [LAND, 'Pull request', { land: 'pull_request' }],
    [LAND, 'Merge into main', { land: 'merge_main' }],
    [LAND, 'Manual', { land: 'manual' }],
    [CARE, 'Catching mistakes', { care: 'mistakes' }],
    [CARE, 'A balance', { care: 'balance' }],
    [CARE, 'Making my plan last', { care: 'plan' }],
  ])('%s %s is saved at once', async (question, name, answers) => {
    show();
    await click(option(question, name));
    expect(saved()).toEqual([{ answers }]);
    expect(option(question, name).checked).toBe(true);
    expect(picked()).toHaveLength(1);
  });

  it('saves several subscriptions, also when the next is ticked before the first is kept', async () => {
    show();
    await act(async () => {
      fireEvent.click(sub('Google'));
      fireEvent.click(sub('Claude'));
    });
    await waitFor(() => expect(kept.answers.subs).toEqual(['claude', 'antigravity']));
    await click(sub('ChatGPT'));
    await click(sub('Claude'));
    expect(kept.answers.subs).toEqual(['antigravity', 'codex']);
    expect([sub('Claude').checked, sub('ChatGPT').checked, sub('Google').checked]).toEqual([false, true, true]);
  });

  it('asks about Claude accounts only with Claude chosen', async () => {
    show();
    expect(screen.queryByRole('radiogroup', { name: ACCOUNTS })).toBeNull();
    await click(sub('ChatGPT'));
    expect(screen.queryByRole('radiogroup', { name: ACCOUNTS })).toBeNull();
    await click(sub('Claude'));
    expect(option(ACCOUNTS, 'Yes').checked || option(ACCOUNTS, 'No').checked).toBe(false);
    await click(option(ACCOUNTS, 'Yes'));
    expect(kept.answers.multi).toBe(true);
    await click(option(ACCOUNTS, 'No'));
    expect(kept.answers.multi).toBe(false);
    await click(sub('Claude'));
    expect(screen.queryByRole('radiogroup', { name: ACCOUNTS })).toBeNull();
  });

  it('shows the saved answers again after coming back', async () => {
    show();
    await click(sub('Claude'));
    await click(option(ACCOUNTS, 'Yes'));
    await click(option(WORK, 'Several side by side'));
    await click(option(LAND, 'Merge into main'));
    await click(option(CARE, 'Making my plan last'));
    await click(screen.getByRole('button', { name: 'Continue' }));
    expect(picked()).toEqual([]);
    await click(screen.getByRole('button', { name: 'Back' }));
    expect(picked()).toEqual([sub('Claude'), option(ACCOUNTS, 'Yes'), option(WORK, 'Several side by side'), option(LAND, 'Merge into main'), option(CARE, 'Making my plan last')]);
  });

  it('goes on with Continue once a way of working and a subscription are chosen', async () => {
    show();
    const next = () => screen.getByRole('button', { name: /^(Continue|Skip this step)$/ }).textContent;
    expect(next()).toBe('Skip this step');
    await click(option(WORK, 'One at a time, with me'));
    await click(option(LAND, 'Manual'));
    expect(next()).toBe('Skip this step');
    await click(sub('Google'));
    expect(next()).toBe('Continue');
    await click(sub('Google'));
    expect(next()).toBe('Skip this step');
  });

  it('changes no setting', async () => {
    show();
    await click(sub('Claude'));
    for (const radio of screen.getAllByRole('radio')) await click(radio);
    expect(saved()).toHaveLength(12);
    expect(invoke.mock.calls.map(([command]) => command)).not.toContain('settings.update');
    expect(invoke.mock.calls.filter(([command]) => command.startsWith('settings.'))).toEqual([]);
  });

  it('takes an answer back that could not be saved, and says so', async () => {
    start({ work: 'auto' });
    show();
    refuse = true;
    await click(option(WORK, 'Several side by side'));
    expect(option(WORK, 'On their own, from a board').checked).toBe(true);
    expect(useUi.getState().toasts.map((t) => t.message)).toEqual(["Couldn't save your answer: disk full"]);
  });

  it('takes no answer before main said what is kept', () => {
    useSetup.setState({ state: null });
    show();
    expect(sub('Claude').matches(':disabled')).toBe(true);
    expect(option(WORK, 'Several side by side').matches(':disabled')).toBe(true);
  });
});
