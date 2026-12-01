// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelLetterChip } from './Chip.js';
import { Tooltip, tooltipPosition } from './Tooltip.js';

const rect = { top: 100, bottom: 122, left: 40, right: 140, width: 100 };

describe('tooltipPosition', () => {
  it('puts top placements 6px above the trigger, lifted by their own height', () => {
    expect(tooltipPosition(rect, 'top-start', 800)).toEqual({ top: 94, left: 40, transform: 'translateY(-100%)' });
    expect(tooltipPosition(rect, 'top', 800)).toEqual({ top: 94, left: 90, transform: 'translate(-50%, -100%)' });
  });

  it('puts bottom placements 6px below the trigger', () => {
    expect(tooltipPosition(rect, 'bottom-start', 800)).toEqual({ top: 128, left: 40, transform: 'translateY(0)' });
  });

  it('anchors end placements to the trigger right edge from the viewport right', () => {
    expect(tooltipPosition(rect, 'top-end', 800)).toEqual({ top: 94, right: 660, transform: 'translateY(-100%)' });
  });
});

describe('Tooltip portal', () => {
  afterEach(cleanup);

  it('renders the bubble in document.body, outside any clipping ancestor', () => {
    const { container, getByRole } = render(
      createElement('div', { style: { overflow: 'auto' } }, createElement(ModelLetterChip, { name: 'Audit docs', status: 'done' })),
    );
    const tip = document.body.querySelector('[role="tooltip"]')!;
    expect(container.contains(tip)).toBe(false);
    expect(getByRole('button').getAttribute('aria-describedby')).toBe(tip.id);
  });

  it('stays open while focused even after the pointer leaves, and closes on scroll', () => {
    const { getByRole } = render(createElement(Tooltip, { content: 'Hello', portal: true, children: createElement('button', null, 'x') }));
    const tip = document.body.querySelector('[role="tooltip"]')!;
    const button = getByRole('button');
    expect(tip.className).toContain('hidden');
    fireEvent.pointerEnter(button);
    fireEvent.focus(button);
    fireEvent.pointerLeave(button);
    expect(tip.className).not.toContain('hidden');
    fireEvent.scroll(window);
    expect(tip.className).toContain('hidden');
  });

  const mount = () => {
    const { getByRole } = render(createElement(Tooltip, { content: 'Hello', portal: true, children: createElement('button', null, 'x') }));
    return { tip: document.body.querySelector<HTMLElement>('[role="tooltip"]')!, button: getByRole('button') };
  };

  it('a press closes it, and the focus the press gives does not reopen it; keyboard focus does', () => {
    const { tip, button } = mount();
    fireEvent.pointerEnter(button);
    expect(tip.className).not.toContain('hidden');
    fireEvent.pointerDown(button);
    fireEvent.focus(button);
    fireEvent.pointerUp(button);
    expect(tip.className).toContain('hidden');
    fireEvent.blur(button);
    fireEvent.focus(button);
    expect(tip.className).not.toContain('hidden');
  });

  it('a press that turns into a drag (no pointerup) still lets the next keyboard focus open it', () => {
    const { tip, button } = mount();
    fireEvent.pointerDown(button);
    fireEvent.focus(button);
    expect(tip.className).toContain('hidden');
    fireEvent.blur(button);
    fireEvent.focus(button);
    expect(tip.className).not.toContain('hidden');
  });

  it('Escape dismisses a bubble that only hover opened, wherever focus is', () => {
    const { tip, button } = mount();
    fireEvent.pointerEnter(button);
    expect(tip.className).not.toContain('hidden');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(tip.className).toContain('hidden');
  });

  it('a press that ends outside the trigger does not swallow the next keyboard focus', () => {
    const { tip, button } = mount();
    fireEvent.pointerDown(button);
    fireEvent.pointerLeave(button);
    fireEvent.focus(button);
    expect(tip.className).not.toContain('hidden');
  });

  it('Escape dismisses it', () => {
    const { tip, button } = mount();
    fireEvent.focus(button);
    expect(tip.className).not.toContain('hidden');
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(tip.className).toContain('hidden');
  });

  it('slides a bubble that would cross the window edge back inside', () => {
    const { tip, button } = mount();
    const spy = vi.spyOn(tip, 'getBoundingClientRect').mockReturnValue({ left: window.innerWidth - 100, right: window.innerWidth + 200, top: 0, bottom: 20, width: 300, height: 20, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.focus(button);
    expect(tip.style.marginLeft).toBe('-208px');
    spy.mockRestore();
  });

  it('moves an end-placed bubble (placed by `right`) through its right margin', () => {
    const { getByRole } = render(createElement(Tooltip, { content: 'Hello', portal: true, placement: 'top-end', children: createElement('button', null, 'x') }));
    const tip = document.body.querySelector<HTMLElement>('[role="tooltip"]')!;
    const spy = vi.spyOn(tip, 'getBoundingClientRect').mockReturnValue({ left: -50, right: 250, top: 0, bottom: 20, width: 300, height: 20, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.focus(getByRole('button'));
    expect(tip.style.marginRight).toBe('-58px');
    expect(tip.style.marginLeft).toBe('');
    spy.mockRestore();
  });

  it('disabled: no bubble and no description, on the same trigger element', () => {
    const view = (disabled: boolean) => createElement(Tooltip, { content: 'Hello', portal: true, disabled, children: createElement('button', null, 'x') });
    const { getByRole, rerender } = render(view(false));
    const button = getByRole('button');
    expect(button.getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.focus(button);
    rerender(view(true));
    expect(getByRole('button')).toBe(button);
    expect(button.hasAttribute('aria-describedby')).toBe(false);
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
    fireEvent.pointerEnter(button);
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
  });
});
