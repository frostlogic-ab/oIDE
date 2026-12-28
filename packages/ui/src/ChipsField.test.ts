// @vitest-environment jsdom
import { createElement, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChipsField, chipsOf, type ChipsFieldProps } from './ChipsField.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let value: readonly string[];
let text: string;
const submitted = vi.fn((e: Event) => e.preventDefault());

function Form({ start = [], ...props }: { start?: string[] } & Partial<ChipsFieldProps>) {
  const [chips, setChips] = useState<readonly string[]>(start);
  const [typed, setTyped] = useState('');
  [value, text] = [chips, typed];
  return createElement(
    'form',
    { onSubmit: submitted as never },
    createElement(ChipsField, { label: 'Hosts', value: chips, onChange: setChips, text: typed, onTextChange: setTyped, ...props }),
    createElement('button', { type: 'submit' }, 'Save'),
  );
}
const show = (props: Parameters<typeof Form>[0] = {}) => render(createElement(Form, props));
const input = () => screen.getByLabelText('Hosts') as HTMLInputElement;
const type = (t: string) => fireEvent.change(input(), { target: { value: t } });
const chip = (name: string) => screen.getByRole('button', { name: `Remove ${name}` });
const key = (el: Element, k: string) => fireEvent.keyDown(el, { key: k });
const focused = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.id;

describe('ChipsField', () => {
  it('Enter makes a chip and does not send the form; with nothing typed it may', () => {
    show();
    type(' npm publish ');
    // `false`: the default, sending the form, was prevented.
    expect(key(input(), 'Enter')).toBe(false);
    expect([value, text]).toEqual([['npm publish'], '']);
    expect(screen.getByRole('listitem').textContent).toBe('npm publish');
    expect(screen.getByRole('status').textContent).toBe('npm publish added');
    expect(key(input(), 'Enter')).toBe(true);
  });

  it('a separator ends a chip, and what follows it stays typed; the same text is there once', () => {
    show({ separator: /[\s,]+/ });
    type('a.example,b.example, c.ex');
    expect([value, text]).toEqual([['a.example', 'b.example'], 'c.ex']);
    type('a.example ');
    expect([value, text]).toEqual([['a.example', 'b.example'], '']);
  });

  it('without a separator only Enter ends one', () => {
    show();
    type('npm publish, now');
    expect([value, text]).toEqual([[], 'npm publish, now']);
  });

  it('several pasted lines are several chips; one line is pasted as usual', () => {
    show();
    const paste = (t: string) => fireEvent.paste(input(), { clipboardData: { getData: () => t } });
    expect(paste('one line')).toBe(true);
    expect(paste('npm publish\r\n\r\nnpm view\n')).toBe(false);
    expect(value).toEqual(['npm publish', 'npm view']);
    expect(chipsOf('a, b\nc', undefined)).toEqual(['a, b', 'c']);
  });

  it('leaving the field makes a chip, but not when only the window lost the focus', () => {
    show();
    act(() => input().focus());
    type('a.example');
    fireEvent.blur(input());
    expect(value).toEqual([]);
    act(() => input().blur());
    expect([value, text]).toEqual([['a.example'], '']);
  });

  it('Backspace in the empty input goes to the last chip, arrows go between them, and Delete removes one', () => {
    show({ start: ['a', 'b', 'c'] });
    act(() => input().focus());
    key(input(), 'Backspace');
    // Nothing is removed yet.
    expect([value, focused()]).toEqual([['a', 'b', 'c'], 'Remove c']);
    key(chip('c'), 'ArrowLeft');
    expect(focused()).toBe('Remove b');
    key(chip('b'), 'Delete');
    expect([value, focused()]).toEqual([['a', 'c'], 'Remove c']);
    expect(screen.getByRole('status').textContent).toBe('b removed');
    key(chip('c'), 'Backspace');
    expect(focused()).toBe('Remove a');
    key(chip('a'), 'ArrowRight');
    expect(document.activeElement).toBe(input());
    fireEvent.click(chip('a'));
    expect(value).toEqual([]);
    expect(document.activeElement).toBe(input());
  });

  it('by touch every chip is 44px high, and removing the last one does not open the keyboard', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('coarse'), addEventListener() {}, removeEventListener() {} }));
    show({ start: ['a'] });
    expect(chip('a').parentElement!.className.split(' ')).toContain('touch:min-h-11');
    fireEvent.click(chip('a'));
    expect(value).toEqual([]);
    expect(document.activeElement).not.toBe(input());
    expect(document.activeElement).not.toBe(document.body);
  });

  it('says its error at the input, and changes nothing while it is read only', () => {
    show({ start: ['a'], error: 'Not a host.', readOnly: true });
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input().getAttribute('aria-describedby')!)!.textContent).toBe('Not a host.');
    fireEvent.click(chip('a'));
    key(chip('a'), 'Delete');
    expect(value).toEqual(['a']);
  });
});
