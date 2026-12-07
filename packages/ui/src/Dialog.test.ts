// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
});
