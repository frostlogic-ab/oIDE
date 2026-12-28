// @vitest-environment jsdom
import { createElement, Fragment, StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog.js';

afterEach(cleanup);

const footer = createElement('button', { type: 'button' }, 'No thanks');

describe('Dialog body', () => {
  it('scrolls the center body so the footer stays on a short window', () => {
    render(
      createElement(
        Dialog,
        { open: true, onClose: () => {}, title: 'Tall', footer },
        createElement('p', null, 'one'),
        createElement('p', null, 'two'),
      ),
    );
    const body = screen.getByText('one').parentElement!;
    expect(body).toBe(screen.getByText('two').parentElement);
    // It shrinks (min-h-0) inside the capped dialog and scrolls; header and footer do not shrink.
    expect(body.className).toMatch(/\bmin-h-0\b/);
    expect(body.className).toMatch(/\boverflow-y-auto\b/);
    // Children keep the dialog's own rhythm (gap) and full width.
    expect(body.className).toMatch(/\bflex-col\b/);
    expect(body.className).toMatch(/\bgap-3\.5\b/);
    const dialog = screen.getByRole('dialog');
    expect(body.parentElement).toBe(dialog);
    expect(dialog.lastElementChild!.contains(screen.getByRole('button', { name: 'No thanks' }))).toBe(true);
    expect(dialog.lastElementChild!.className).toMatch(/\bshrink-0\b/);
  });

  it('adds no body when there are no children (title and footer only)', () => {
    render(createElement(Dialog, { open: true, onClose: () => {}, title: 'Confirm', footer }, null, false));
    expect(screen.getByRole('dialog').children).toHaveLength(2);
  });

  it('keeps the top variant body as it was', () => {
    render(createElement(Dialog, { open: true, onClose: () => {}, title: 'Spawn', position: 'top' }, createElement('p', null, 'form')));
    expect(screen.getByText('form').parentElement!.className).toMatch(/\bflex-1 min-h-0\b/);
  });

  it.each(['center', 'top'] as const)('%s: capped at the visible window, and only the body gives way', (position) => {
    render(createElement(Dialog, { open: true, onClose: () => {}, title: 'Tall', description: 'More', footer, position }, createElement('p', null, 'body')));
    const dialog = screen.getByRole('dialog');
    // The scrim is the visible window (tokens.css, lib/viewport.ts); its padding is the room around the dialog.
    expect(dialog.parentElement!.className).toContain('h-(--app-height)');
    expect(dialog.className).toMatch(/\bmax-h-full\b/);
    expect(dialog.outerHTML).not.toContain('100vh');
    const body = screen.getByText('body').parentElement!;
    for (const part of dialog.children) {
      if (part === body) expect(part.className).toMatch(/\bmin-h-0\b.*\boverflow-y-auto\b/);
      else expect(part.className).toMatch(/\bshrink-0\b/);
    }
  });

  it('takes the full width on a phone, over its own width', () => {
    render(createElement(Dialog, { open: true, onClose: () => {}, title: 'Wide', width: 720 }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.style.width).toBe('720px');
    expect(dialog.className).toContain('phone:w-full!');
    // Nor does a caller's minimum (Sketch: `min-w-[640px] min-h-[480px]`) hold there.
    expect(dialog.className.split(' ')).toEqual(expect.arrayContaining(['phone:min-w-0', 'phone:min-h-0', 'touch:min-h-0']));
  });
});

describe('Dialog focus', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it.each([
    ['a mouse', false],
    ['a finger', true],
  ])('goes back to the opener on close, with %s (without a scroll by touch)', (_name, touch) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: touch && query === '(pointer: coarse)' }));
    render(createElement('button', { type: 'button' }, 'Opener'));
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    const focus = vi.spyOn(opener, 'focus');
    const { unmount } = render(createElement(Dialog, { open: true, onClose: () => {}, title: 'Confirm', footer }));
    unmount();
    expect(focus.mock.calls).toEqual([[{ preventScroll: touch }]]);
    expect(document.activeElement).toBe(opener);
  });

  /** A button that opens a dialog whose field has `autoFocus`; Next replaces it with a second one like it. */
  function Page() {
    const [step, setStep] = useState(0);
    const dialog = (n: number) =>
      createElement(
        Dialog,
        { key: n, open: step === n, onClose: () => setStep(0), title: `Step ${n}`, position: 'top' },
        createElement('input', { 'aria-label': `Name ${n}`, autoFocus: true }),
        createElement('button', { type: 'button', onClick: () => setStep(n + 1) }, 'Next'),
      );
    return createElement(Fragment, null, createElement('button', { type: 'button', onClick: () => setStep(1) }, 'Open'), dialog(1), dialog(2));
  }

  /** Past the dialog's own timer, which moves the focus in. */
  const settle = () => act(() => new Promise((done) => setTimeout(done, 5)));

  async function openPage(strict: boolean): Promise<HTMLElement> {
    render(strict ? createElement(StrictMode, null, createElement(Page)) : createElement(Page));
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name 1' }));
    return opener;
  }

  it.each([
    ['', false],
    [' (StrictMode)', true],
  ])('a field with autoFocus has the focus while open, and the opener gets it back on close%s', async (_name, strict) => {
    const opener = await openPage(strict);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('a dialog that replaces another keeps its autoFocus, and gives the focus back to the first opener', async () => {
    const opener = await openPage(false);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name 2' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(opener);
  });
});
