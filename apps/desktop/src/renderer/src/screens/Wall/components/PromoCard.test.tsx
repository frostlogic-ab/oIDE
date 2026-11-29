// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async () => ({ ok: true }));
vi.mock('../../../lib/bridge', () => ({ oide: { invoke: (...a: unknown[]) => invoke(...(a as [])) } }));
const navigate = vi.fn();
vi.mock('../../../stores/router', () => ({ navigate: (...a: unknown[]) => navigate(...a) }));
const trackPromoClicked = vi.fn();
vi.mock('../../../lib/telemetry', () => ({ trackPromoClicked: (...a: unknown[]) => trackPromoClicked(...a) }));

const { PromoCard, PROMO_ROTATE_MS, PRODUCT_HUNT_URL, DISCORD_INVITE_URL, promoIndexAt } = await import('./PromoCard');

/** The Wall's promo card: oIDE's own promos, rotating every 30 minutes on wall-clock slots. */

const SLOT0 = PROMO_ROTATE_MS * 1002; // slot 1002 = 2·3·167: index 0 for a queue of 2 or 3

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(SLOT0 + 5 * 60_000);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  invoke.mockClear();
  navigate.mockClear();
  trackPromoClicked.mockClear();
});

describe('promoIndexAt', () => {
  it('moves to the next promo in the queue every 30 minutes and wraps', () => {
    expect(promoIndexAt(SLOT0, 2)).toBe(0);
    expect(promoIndexAt(SLOT0 + PROMO_ROTATE_MS - 1, 2)).toBe(0);
    expect(promoIndexAt(SLOT0 + PROMO_ROTATE_MS, 2)).toBe(1);
    expect(promoIndexAt(SLOT0 + 2 * PROMO_ROTATE_MS, 2)).toBe(0);
    expect(promoIndexAt(SLOT0 + 2 * PROMO_ROTATE_MS, 3)).toBe(2);
  });
});

describe('PromoCard', () => {
  it('shows the Marketplace, then Product Hunt, then Discord, one per 30-minute slot', () => {
    render(<PromoCard />);
    expect(screen.getByRole('heading', { name: 'Marketplace' })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(25 * 60_000));
    expect(screen.getByRole('heading', { name: 'Find us on Product Hunt' })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(PROMO_ROTATE_MS));
    expect(screen.getByRole('heading', { name: 'Join our Discord' })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(PROMO_ROTATE_MS));
    expect(screen.getByRole('heading', { name: 'Marketplace' })).toBeTruthy();
  });

  it('opens the Marketplace in the app', () => {
    render(<PromoCard />);
    fireEvent.click(screen.getByRole('link', { name: 'Browse extensions' }));
    expect(navigate).toHaveBeenCalledWith('marketplace', {});
    expect(trackPromoClicked).toHaveBeenCalledWith('marketplace');
  });

  it('opens oIDE on Product Hunt in the system browser, never in the window', () => {
    vi.setSystemTime(SLOT0 + PROMO_ROTATE_MS);
    render(<PromoCard />);
    const badge = screen.getByRole('link', { name: /Find oIDE on Product Hunt/ });
    expect(badge.getAttribute('href')).toBe(PRODUCT_HUNT_URL);
    expect(badge.querySelector('img')).toBeNull(); // drawn inline: no request to Product Hunt
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    badge.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: PRODUCT_HUNT_URL });
    expect(trackPromoClicked).toHaveBeenCalledWith('product_hunt');
  });

  it('opens the oIDE Discord invite in the system browser, never in the window', () => {
    vi.setSystemTime(SLOT0 + 2 * PROMO_ROTATE_MS);
    render(<PromoCard />);
    const link = screen.getByRole('link', { name: /Join the oIDE Discord community/ });
    expect(link.getAttribute('href')).toBe(DISCORD_INVITE_URL);
    expect(link.querySelector('img')).toBeNull(); // logo drawn inline: no request to Discord
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: DISCORD_INVITE_URL });
    expect(trackPromoClicked).toHaveBeenCalledWith('discord');
  });

  it('switches by hand with the dots until the next slot', () => {
    render(<PromoCard />);
    const dot = screen.getByRole('button', { name: 'Show Product Hunt' });
    expect(dot.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(dot);
    expect(screen.getByRole('heading', { name: 'Find us on Product Hunt' })).toBeTruthy();
    expect(dot.getAttribute('aria-pressed')).toBe('true');
    expect(trackPromoClicked).not.toHaveBeenCalled();
    // The next slot is Product Hunt's anyway; the one after goes on in the queue's order.
    act(() => void vi.advanceTimersByTime(25 * 60_000));
    expect(screen.getByRole('heading', { name: 'Find us on Product Hunt' })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(PROMO_ROTATE_MS));
    expect(screen.getByRole('heading', { name: 'Join our Discord' })).toBeTruthy();
  });
});
