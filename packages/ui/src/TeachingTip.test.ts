// @vitest-environment jsdom
import { createElement, createRef } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEACHING_TIP_GAP, TeachingTip, teachingTipPosition } from './TeachingTip.js';

const vp = { width: 1000, height: 700 };
const bubble = { width: 280, height: 120 };
const rect = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

describe('teachingTipPosition', () => {
  it('centres a top tip above the anchor with the arrow at its middle', () => {
    const a = rect(400, 670, 200, 22);
    expect(teachingTipPosition(a, bubble, 'top', vp)).toEqual({
      top: 670 - TEACHING_TIP_GAP - 120,
      left: 360,
      arrow: 140,
      placement: 'top',
    });
  });

  it('keeps the bubble inside the window and moves the arrow to still point at the anchor', () => {
    const a = rect(940, 670, 40, 22); // near the right edge
    const p = teachingTipPosition(a, bubble, 'top', vp);
    expect(p.left).toBe(1000 - 8 - 280);
    expect(p.left + p.arrow!).toBe(960);
  });

  it('never runs the arrow into the rounded corners', () => {
    const a = rect(0, 670, 10, 22);
    expect(teachingTipPosition(a, bubble, 'top', vp)).toMatchObject({ left: 8, arrow: 16 });
  });

  it('puts a right tip beside the anchor, vertically centred and clamped to the window', () => {
    const a = rect(8, 640, 40, 40); // the rail's Settings button, low in the window
    const p = teachingTipPosition(a, bubble, 'right', vp);
    expect(p.left).toBe(48 + TEACHING_TIP_GAP);
    expect(p.top).toBe(700 - 8 - 120);
    expect(p.top + p.arrow!).toBe(660);
  });

  it('puts bottom and left tips on their sides', () => {
    const a = rect(400, 100, 100, 20);
    expect(teachingTipPosition(a, bubble, 'bottom', vp).top).toBe(120 + TEACHING_TIP_GAP);
    expect(teachingTipPosition(a, bubble, 'left', vp).left).toBe(400 - TEACHING_TIP_GAP - 280);
  });

  describe('on a phone', () => {
    const phone = { width: 360, height: 800 };
    const covers = (p: { top: number; left: number; maxHeight?: number }, a: ReturnType<typeof rect>) => {
      const height = Math.min(bubble.height, p.maxHeight ?? Infinity);
      return p.top < a.bottom && p.top + height > a.top && p.left < a.right && p.left + bubble.width > a.left;
    };

    it('goes below or above an anchor that leaves no room beside it, and points at it', () => {
      const high = rect(200, 60, 44, 44);
      const below = teachingTipPosition(high, bubble, 'left', phone);
      expect(below).toEqual({ top: 104 + TEACHING_TIP_GAP, left: 360 - 8 - 280, arrow: 150, placement: 'bottom' });
      const low = rect(200, 740, 44, 44);
      expect(teachingTipPosition(low, bubble, 'right', phone)).toMatchObject({ top: 740 - TEACHING_TIP_GAP - 120, placement: 'top' });
      expect(teachingTipPosition(low, bubble, 'bottom', phone).placement).toBe('top');
      expect(teachingTipPosition(high, bubble, 'top', phone).placement).toBe('bottom');
    });

    it('scrolls in the larger of the two sides when it fits in neither, and still does not cover the anchor', () => {
      const short = { width: 390, height: 420 };
      const tall = { width: 280, height: 300 };
      const a = rect(20, 200, 200, 44);
      const p = teachingTipPosition(a, tall, 'top', short);
      expect(p).toMatchObject({ top: 8, placement: 'top', maxHeight: 200 - TEACHING_TIP_GAP - 8 });
      expect(covers(p, a)).toBe(false);
    });

    it('lies at the lower edge, without an arrow, over an anchor that fills the window', () => {
      const p = teachingTipPosition(rect(0, 50, 360, 720), bubble, 'left', phone);
      expect(p).toEqual({ top: 800 - 8 - 120, left: 40, placement: 'top' });
    });
  });
});

describe('TeachingTip', () => {
  afterEach(cleanup);

  it('is out of sight while its anchor is scrolled out of the box that clips it, and comes back with it', () => {
    const list = document.createElement('div');
    list.style.overflowY = 'auto';
    const anchor = document.createElement('button');
    list.append(anchor);
    document.body.appendChild(list);
    list.getBoundingClientRect = () => rect(0, 50, 360, 500) as DOMRect;
    let top = 600;
    anchor.getBoundingClientRect = () => rect(20, top, 100, 44) as DOMRect;
    const { getByText } = render(createElement(TeachingTip, { anchorRef: { current: anchor }, title: 'Scrolled away', onClose: () => {}, children: 'Body' }));
    const tip = getByText('Scrolled away').closest('[role="dialog"]')!;
    expect(tip.classList.contains('invisible')).toBe(true);
    top = 300;
    fireEvent.scroll(list);
    expect(tip.classList.contains('visible')).toBe(true);
    list.remove();
  });

  it('renders a labelled, non-modal tip in document.body that closes with ×, Got it and Esc', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = anchor;
    const onClose = vi.fn();
    const { getByRole } = render(
      createElement(TeachingTip, {
        anchorRef: ref,
        title: 'Your draft is parked here',
        onClose,
        children: 'Click to restore.',
      }),
    );
    const tip = getByRole('dialog', { name: 'Your draft is parked here' });
    expect(tip.getAttribute('aria-modal')).toBe('false');
    expect(tip.parentElement).toBe(document.body);
    expect(document.getElementById(tip.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Click to restore.',
    );
    fireEvent.click(getByRole('button', { name: 'Close tip' }));
    fireEvent.click(getByRole('button', { name: 'Got it' }));
    fireEvent.keyDown(tip, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
    anchor.remove();
  });

  it('keeps its clicks to itself: a tip inside a clickable card does not open the card', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = anchor;
    const onCard = vi.fn();
    const { getByRole } = render(
      createElement(
        'div',
        { onClick: onCard, onMouseDown: onCard, onKeyDown: onCard },
        createElement(TeachingTip, {
          anchorRef: ref,
          title: 'In a tile',
          onClose: () => {},
          children: 'Body',
        }),
      ),
    );
    const tip = getByRole('dialog', { name: 'In a tile' });
    fireEvent.mouseDown(tip);
    fireEvent.click(tip);
    fireEvent.click(getByRole('button', { name: 'Got it' }));
    fireEvent.keyDown(tip, { key: 'Enter' });
    expect(onCard).not.toHaveBeenCalled();
    anchor.remove();
  });

  it('sits under modal dialogs by default and over them for a tip that points into one', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = anchor;
    const { getByRole, rerender } = render(
      createElement(TeachingTip, { anchorRef: ref, title: 'Layer', onClose: () => {}, children: 'Body' }),
    );
    expect(getByRole('dialog', { name: 'Layer' }).className).toContain('z-40');
    rerender(
      createElement(TeachingTip, {
        anchorRef: ref,
        title: 'Layer',
        onClose: () => {},
        layer: 'dialog',
        children: 'Body',
      }),
    );
    expect(getByRole('dialog', { name: 'Layer' }).className).toContain('z-[60]');
    anchor.remove();
  });
});
