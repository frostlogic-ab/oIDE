import type { Locator, Page } from '@playwright/test';

/** What a person needs to use a screen by keyboard or with poor sight: names, a focus one can see, and contrast (design-system.md). */

const CONTROLS =
  'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="menuitem"], [role="tab"], [role="switch"], [role="radio"], [role="checkbox"], [role="combobox"], [role="option"]';

/** Every visible control in `scope` without a name, one line each. */
export async function unnamed(scope: Locator): Promise<string[]> {
  return scope.evaluate((root, selector) => {
    const text = (ids: string | null) => (ids ?? '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    return [...root.querySelectorAll<HTMLElement>(selector)]
      .filter((c) => c.checkVisibility({ visibilityProperty: true }) && !c.closest('[aria-hidden="true"], [inert]'))
      .filter((c) => {
        const labels = [...((c as HTMLInputElement).labels ?? [])].map((l) => l.textContent).join(' ');
        const own = c.matches('input, select, textarea') ? '' : c.textContent;
        return ![c.getAttribute('aria-label'), text(c.getAttribute('aria-labelledby')), labels, own, c.title].some((n) => n?.trim());
      })
      .map((c) => c.outerHTML.slice(0, 160));
  }, CONTROLS);
}

/**
 * Every visible text in `scope` with a contrast under 4.5:1 (3:1 for large text), one line each. The background is what the
 * boxes behind it add up to. Left out: what is off, what a screen reader and the person both skip (`aria-hidden`), and text on a picture.
 */
export async function unreadable(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    type Rgba = [number, number, number, number];
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!;
    const known = new Map<string, Rgba>();
    // Through a canvas: a computed colour can also be oklab() or color-mix().
    const rgba = (color: string): Rgba => {
      let c = known.get(color);
      if (!c) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data as unknown as Rgba;
        known.set(color, (c = [r, g, b, a / 255]));
      }
      return c;
    };
    const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as Rgba;
    const light = (c: Rgba) => {
      const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const faults = new Set<string>();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const words = node.textContent!.trim();
      const el = node.parentElement!;
      if (!words || el.closest('[aria-hidden="true"], [inert], :disabled, [aria-disabled="true"], script, style, option, .monaco-editor')) continue;
      if (el.closest('label')?.querySelector(':disabled') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      const boxes: Element[] = [];
      for (let b: Element | null = el; b; b = b.parentElement) boxes.push(b);
      if (boxes.some((b) => getComputedStyle(b).backgroundImage !== 'none')) continue;
      const opacity = boxes.reduce((o, b) => o * Number(getComputedStyle(b).opacity), 1);
      const back = boxes.reduceRight<Rgba>((under, b) => over(rgba(getComputedStyle(b).backgroundColor), under), [0, 0, 0, 1]);
      const style = getComputedStyle(el);
      const [r, g, b, a] = rgba(style.color);
      const [one, two] = [light(over([r, g, b, a * opacity], back)), light(back)];
      const ratio = (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) faults.add(`"${words.slice(0, 60)}": ${ratio.toFixed(2)}:1`);
    }
    return [...faults];
  });
}

/** What is wrong with the control that has the focus after a key: it has none, is out of view, or shows no ring. Empty when fine. */
export async function focusFault(page: Page): Promise<string> {
  let fault = '';
  // A ring can fade in.
  for (let i = 0; i < 6; i++) {
    fault = await focusFaultNow(page);
    if (!fault) break;
    await page.waitForTimeout(80);
  }
  return fault;
}

async function focusFaultNow(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return 'nothing has the focus';
    if (el.tagName === 'IFRAME') return '';
    const what = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? '').trim().slice(0, 60)}"`;
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2)));
    if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return `${what} has the focus out of view`;
    if (at && !el.contains(at) && !at.contains(el) && !el.closest('label')?.contains(at)) return `${what} has the focus under ${at.tagName.toLowerCase()} "${(at.closest('[role]')?.textContent ?? at.textContent ?? '').trim().slice(0, 80)}"`;
    // Its own ring, or the one a card around it draws for it.
    for (let b: HTMLElement | null = el, up = 0; b && up < 4; b = b.parentElement, up++) {
      const s = getComputedStyle(b);
      if ((s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1) || (up === 0 && s.boxShadow !== 'none')) return '';
      // A field shows it with its border.
      if (up < 2 && el.matches('input, select, textarea') && b.matches(':focus-within') && parseFloat(s.borderTopWidth) > 0 && !el.matches('[type="radio"], [type="checkbox"]')) return '';
    }
    // A line to resize a panel with draws itself in the accent colour.
    if (el.matches('[role="separator"]') && [...el.children].some((c) => getComputedStyle(c).opacity === '1')) return '';
    return `${what} shows no focus`;
  });
}
