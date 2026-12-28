import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { PHONE_QUERY } from '../../../packages/ui/src/touch';

/** Helpers for specs at phone size (wiki phone.md): open the page with `launchWebApp(env, { phone: true })`. */

const ON_BAR = ['Agents', 'Artifacts', 'Source control', 'Autopilot'];

/**
 * Opens a screen from the bottom bar, or from its More sheet where the others are ("Files", "Marketplace", "Settings", an
 * extension panel's title). With the rail of a wide window it presses the button there.
 */
export async function goToScreen(page: Page, name: string): Promise<void> {
  const item = (label: string) => page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: new RegExp(`^${label}($|:)`, 'i') });
  // By the window, not by what shows now: right after a resize that is still the bar or rail of before.
  // The rail calls Marketplace "Extension marketplace".
  if (!(await page.evaluate((q) => matchMedia(q).matches, PHONE_QUERY))) return item(`(Extension )?${name}`).click();
  if (ON_BAR.includes(name)) return item(name).tap();
  await item('More').tap();
  await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: new RegExp(`^${name}`) }).tap();
}

const OUT = resolve(import.meta.dirname, '../test-results/phone');

/**
 * Saves what the window shows to `test-results/phone/<area>/<name>-<width>x<height>.png` and returns the path.
 * Playwright empties `test-results` when the next run starts: hand the pictures over right after this one.
 */
export async function phoneShot(page: Page, area: string, name: string): Promise<string> {
  const dir = join(OUT, area);
  mkdirSync(dir, { recursive: true });
  const { width, height } = page.viewportSize()!;
  const path = join(dir, `${name}-${width}x${height}.png`);
  await page.screenshot({ path });
  return path;
}

/** Every button, link and field a person can see. */
const CONTROLS =
  'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="tab"], [role="switch"], [role="radio"], [role="option"]';

/**
 * No visible button, link or field in `scope` (default: the page) lies outside the window or is cut off by a box,
 * unless a box scrolls to it. A control of the page itself has to be in the window: the app does not scroll as a page.
 * Polled: the page takes a moment to follow a new window size.
 */
export async function expectInReach(scope: Page | Locator): Promise<void> {
  await expect.poll(() => outOfReach(scope), { message: 'controls a finger cannot reach' }).toEqual([]);
}

/** What `expectInReach` finds: one line for each control. */
export async function outOfReach(scope: Page | Locator): Promise<string[]> {
  const root = 'viewportSize' in scope ? scope.locator('body') : scope;
  return root.evaluate((el, selector) => {
    const SLACK = 1;
    const nameOf = (c: Element) => {
      const text = c.getAttribute('aria-label') ?? (c as HTMLInputElement).labels?.[0]?.textContent ?? c.textContent ?? '';
      return `${c.tagName.toLowerCase()} "${text.trim().slice(0, 60)}"`;
    };
    const faults: string[] = [];
    for (const c of el.querySelectorAll(selector)) {
      // Monaco keeps a field of its own under the text.
      if (c.closest('.monaco-editor')) continue;
      if (!c.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const own = c.getBoundingClientRect();
      // Read by screen readers only (`sr-only`), or empty.
      if (own.width <= 1 || own.height <= 1) continue;
      let r = { left: own.left, top: own.top, right: own.right, bottom: own.bottom };
      let fault = '';
      let position = getComputedStyle(c).position;
      for (let box = c.parentElement; box && box !== document.body && !fault; box = box.parentElement) {
        // A fixed box is placed in the window, an absolute one in its nearest positioned ancestor: what is between does not cut it.
        if (position === 'fixed') break;
        const s = getComputedStyle(box);
        if (position === 'absolute' && s.position === 'static') continue;
        position = s.position;
        if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
        const b = box.getBoundingClientRect();
        const start = { x: b.left + box.clientLeft, y: b.top + box.clientTop };
        const axis = (from: number, to: number, boxFrom: number, room: number, content: number, scrolled: number, overflow: string): [number, number] => {
          if (overflow === 'visible') return [from, to];
          if (from >= boxFrom - SLACK && to <= boxFrom + room + SLACK) return [from, to];
          const scrolls = overflow === 'auto' || overflow === 'scroll';
          const at = from - boxFrom + scrolled;
          if (!scrolls || at < -SLACK || at + (to - from) > content + SLACK) fault = 'cut off by a box that does not scroll to it';
          // Scrolled to, it lies somewhere in this box.
          return [boxFrom, Math.min(boxFrom + room, boxFrom + (to - from))];
        };
        const [left, right] = axis(r.left, r.right, start.x, box.clientWidth, box.scrollWidth, box.scrollLeft, s.overflowX);
        const [top, bottom] = axis(r.top, r.bottom, start.y, box.clientHeight, box.scrollHeight, box.scrollTop, s.overflowY);
        r = { left, right, top, bottom };
      }
      if (!fault && (r.left < -SLACK || r.top < -SLACK || r.right > window.innerWidth + SLACK || r.bottom > window.innerHeight + SLACK)) fault = 'outside the window';
      if (fault) faults.push(`${nameOf(c)}: ${fault} (${[own.left, own.top, own.right, own.bottom].map(Math.round).join(', ')})`);
    }
    return faults;
  }, CONTROLS);
}

/**
 * Every visible control in `scope` a finger may miss, one line each: under 44px high (its box, its label or the hit area
 * around it, as `expectFingerSize` measures), or with something else on its middle. Links in running text are left out.
 * All in one go in the page, for a screen with a hundred of them; it scrolls to each and back.
 */
export async function hardToTap(scope: Locator): Promise<string[]> {
  return scope.evaluate((root, selector) => {
    const faults = new Set<string>();
    const boxes = [root, ...root.querySelectorAll('*')].filter((b) => b.scrollHeight > b.clientHeight || b.scrollWidth > b.clientWidth).map((b) => ({ b, top: b.scrollTop, left: b.scrollLeft }));
    for (const c of root.querySelectorAll<HTMLElement>(selector)) {
      if (c.closest('.monaco-editor, .excalidraw, [inert]') || !c.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const own = c.getBoundingClientRect();
      if (own.width <= 1 || own.height <= 1) continue;
      if (c.tagName === 'A' && getComputedStyle(c).display === 'inline') continue;
      const target = c instanceof HTMLInputElement && ['checkbox', 'radio'].includes(c.type) ? (c.labels?.[0] ?? c) : c;
      const middleHit = () => {
        const r = target.getBoundingClientRect();
        const x = Math.max(0, r.left) + (Math.min(innerWidth, r.right) - Math.max(0, r.left)) / 2;
        const y = Math.max(0, r.top) + (Math.min(innerHeight, r.bottom) - Math.max(0, r.top)) / 2;
        return { r, x, y, at: document.elementFromPoint(x, y) };
      };
      let m = middleHit();
      if (!m.at || !target.contains(m.at)) {
        target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        m = middleHit();
      }
      const text = c.getAttribute('aria-label') ?? (c as HTMLInputElement).labels?.[0]?.textContent ?? c.textContent ?? '';
      const name = `${c.getAttribute('role') ?? c.tagName.toLowerCase()} "${text.trim().replace(/\s+/g, ' ').slice(0, 60)}"`;
      // Out of view with nothing of the window under it: a column beside the one a strip snaps to. `outOfReach` judges those.
      if (!m.at) continue;
      if (!target.contains(m.at)) {
        const over = m.at.closest('[aria-label], [data-testid], [role], button, header, nav') ?? m.at;
        faults.add(`${name}: covered by ${over.getAttribute('aria-label') ?? over.getAttribute('data-testid') ?? over.tagName.toLowerCase()}`);
        continue;
      }
      const reaches44 = () => {
        const hits = (y: number) => target.contains(document.elementFromPoint(m.x, y));
        const middle = m.r.top + m.r.height / 2;
        // 42px of the 44: the hit area is drawn from inside the border, and ends between two pixels.
        return hits(middle - 20.5) && hits(middle + 20.5);
      };
      // A field that fills its bordered box is 42px.
      const enough = c instanceof HTMLInputElement ? 41.5 : 43.5;
      if (m.r.height >= enough || reaches44()) continue;
      // At the edge of its box the hit area around it is out of view: measure it in the middle.
      target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      m = middleHit();
      if (!reaches44()) faults.add(`${name}: ${Math.round(m.r.height)}px high`);
    }
    for (const { b, top, left } of boxes) b.scrollTo({ top, left, behavior: 'instant' });
    return [...faults];
  }, CONTROLS);
}

/** Every visible field in `scope` with text under 16px, one line each. */
export async function smallFields(scope: Locator): Promise<string[]> {
  return scope.locator('input:visible, select:visible, textarea:visible').evaluateAll((fields) =>
    (fields as HTMLInputElement[])
      .filter((f) => !f.closest('.monaco-editor, .excalidraw') && !['checkbox', 'radio', 'range', 'color', 'file'].includes(f.type) && parseFloat(getComputedStyle(f).fontSize) < 16)
      .map((f) => `field "${f.getAttribute('aria-label') ?? f.labels?.[0]?.textContent ?? f.id}": text of ${getComputedStyle(f).fontSize}`),
  );
}

/** Every visible field in `scope` has text of 16px or more, whatever classes it has: an iPhone zooms the page for a smaller one. */
export async function expectFieldText(scope: Page | Locator): Promise<void> {
  const sizes = await scope.locator('input:visible, select:visible, textarea:visible').evaluateAll((fields) =>
    (fields as HTMLInputElement[])
      .filter((f) => !f.closest('.monaco-editor, .excalidraw') && !['checkbox', 'radio'].includes(f.type))
      .map((f) => ({ name: f.getAttribute('aria-label') ?? f.labels?.[0]?.textContent ?? f.id, size: parseFloat(getComputedStyle(f).fontSize) })),
  );
  expect(sizes.length, 'visible fields').toBeGreaterThan(0);
  expect(sizes.filter((f) => f.size < 16), 'fields with text under 16px').toEqual([]);
}

/** A finger hits the control over at least 44px of height: its own box, or the hit area around it. */
export async function expectFingerSize(control: Locator): Promise<void> {
  await control.scrollIntoViewIfNeeded();
  const height = await control.evaluate((el) => {
    // A checkbox or a radio button is pressed through its label.
    const target = el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type) ? (el.labels?.[0] ?? el) : el;
    const r = target.getBoundingClientRect();
    if (r.height >= 44) return r.height;
    const hits = (y: number) => target.contains(document.elementFromPoint(r.left + r.width / 2, y));
    const middle = r.top + r.height / 2;
    return hits(middle - 21) && hits(middle + 21) ? 44 : r.height;
  });
  expect(height, `height of ${control}`).toBeGreaterThanOrEqual(44);
}

/** A finger goes down at `at`, moves through `path`, stays `holdMs` and lifts, as real touch input (gestures included). */
export async function touch(page: Page, at: { x: number; y: number }, { holdMs = 0, path = [] }: { holdMs?: number; path?: Array<{ x: number; y: number }> } = {}): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Array<{ x: number; y: number }>) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await send('touchStart', [at]);
  for (const p of path) {
    await send('touchMove', [p]);
    await page.waitForTimeout(16);
  }
  if (holdMs) await page.waitForTimeout(holdMs);
  await send('touchEnd', []);
  await cdp.detach();
}

/** The middle of a control, for `touch`. */
export async function middleOf(control: Locator): Promise<{ x: number; y: number }> {
  const b = (await control.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
