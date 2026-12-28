import { expect, test, type Page } from '@playwright/test';
import { expectFieldText, expectFingerSize, expectInReach, phoneShot } from './phone';
import { LONG_FILE, LONG_PROJECT, answerUsage, subscriptionUsage, usageStats } from './usage-data';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Usage on a phone (wiki screen-usage.md › On a phone), by tapping only, opened from Tokens today: every chart's labels
 * measured, each day of a 30-day chart read by touch, nothing wider than the screen, and the screen at 1280px. The built
 * web server in a real browser; the numbers are usage-data.ts's, as a fresh profile has none.
 */

const SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 800 },
];
const RANGES = [
  { range: '7d', label: '7 days', title: 'Usage, last 7 days' },
  { range: '30d', label: '30 days', title: 'Usage, last 30 days' },
  { range: '1y', label: '1 year', title: 'Usage, last year' },
] as const;

let ctx: LaunchedWebApp;
let page: Page;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

test.beforeAll(async () => {
  ctx = await launchWebApp({}, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  await answerUsage(page);
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: /^More/ }).tap();
  await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: /^Status/ }).tap();
  await page.getByRole('button', { name: 'Open Usage' }).tap();
  await expect(scroller()).toBeVisible();
});
test.afterAll(async () => {
  await ctx?.close();
});

const scroller = () => page.getByTestId('usage-scroll');
const region = (name: string | RegExp) => page.getByRole('region', { name });

async function show(size: { width: number; height: number }, { label, title }: (typeof RANGES)[number]): Promise<void> {
  await page.setViewportSize(size);
  await scroller().evaluate((el) => (el.scrollTop = 0));
  await page.getByRole('radio', { name: label }).tap();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(page.getByTestId('subscription-chart')).toHaveAttribute('viewBox', new RegExp(`^0 0 ${size.width - 58} `));
}

/** Every chart's visible labels under 11px, over another label, or past the window's sides. */
const labelFaults = () =>
  scroller().evaluate((root) => {
    const faults: string[] = [];
    let labels = 0;
    for (const chart of root.querySelectorAll('[data-testid="bar-chart"], [data-testid="subscription-chart"]')) {
      const seen: Array<{ text: string; r: DOMRect }> = [];
      const walk = document.createTreeWalker(chart, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const el = n.parentElement!;
        const text = n.textContent!.trim();
        if (!text || el.closest('.sr-only, [data-testid="chart-readout"]')) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        const scale = el instanceof SVGGraphicsElement ? el.getScreenCTM()!.a : 1;
        const size = parseFloat(getComputedStyle(el).fontSize) * scale;
        if (size < 10.99) faults.push(`"${text}" is ${size.toFixed(1)}px`);
        if (range.getClientRects().length > 1) faults.push(`"${text}" wraps`);
        if (r.left < 0 || r.right > window.innerWidth) faults.push(`"${text}" leaves the window`);
        for (const o of seen) if (r.left < o.r.right && o.r.left < r.right && r.top < o.r.bottom - 1 && o.r.top < r.bottom - 1) faults.push(`"${text}" over "${o.text}"`);
        seen.push({ text, r });
        labels++;
      }
      // Nor does a reset line run through a word.
      for (const line of chart.querySelectorAll('[data-testid="subscription-reset"] line')) {
        const l = line.getBoundingClientRect();
        for (const o of seen) if (l.left > o.r.left && l.left < o.r.right && l.top < o.r.bottom - 1 && o.r.top < l.bottom - 1) faults.push(`a reset line through "${o.text}"`);
      }
    }
    return { faults, labels };
  });

/** Nothing is wider than the page, and no text is cut off with an ellipsis. */
const cutOff = () =>
  scroller().evaluate((root) => {
    const faults: string[] = [];
    if (root.scrollWidth > root.clientWidth) faults.push(`the page is ${root.scrollWidth}px wide in ${root.clientWidth}px`);
    for (const el of root.querySelectorAll<HTMLElement>('section *, dl *, span')) {
      if (el.closest('.sr-only, svg') || !el.textContent?.trim()) continue;
      const r = el.getBoundingClientRect();
      if (r.right > window.innerWidth + 1) faults.push(`outside: ${el.textContent.trim().slice(0, 60)}`);
      if (getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth) faults.push(`cut off: ${el.textContent.trim().slice(0, 60)}`);
    }
    return faults;
  });

for (const size of SIZES)
  for (const r of RANGES)
    test(`${r.label} at ${size.width}px: labels of 11px that do not touch, and nothing wider than the screen`, async () => {
      await show(size, r);
      const { faults, labels } = await labelFaults();
      expect(faults).toEqual([]);
      expect(labels).toBeGreaterThan(20);
      expect(await cutOff()).toEqual([]);
      await expectInReach(page);
      await expectFieldText(scroller());

      const height = await scroller().evaluate((el) => ({ step: el.clientHeight, all: el.scrollHeight }));
      for (let i = 0; i * height.step < height.all; i++) {
        await scroller().evaluate((el, top) => (el.scrollTop = top), i * height.step);
        await phoneShot(page, 'usage', `${r.range}-${String(i + 1).padStart(2, '0')}`);
      }
    });

test('every day of a 30-day chart is read by touch, and stays until another tap', async () => {
  for (const size of SIZES) {
    await show(size, RANGES[1]);
    const card = region('Tokens per day');
    const line = card.getByTestId('chart-readout');
    const table = await card.getByRole('rowheader').allTextContents();
    const values = await card.getByRole('cell').allTextContents();
    expect(table).toHaveLength(30);
    const bars = card.getByTestId('bar');
    await bars.first().scrollIntoViewIfNeeded();
    for (let i = 0; i < 30; i++) {
      const b = (await bars.nth(i).boundingBox())!;
      await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
      await expect(line).toContainText(`${values[i]}${table[i]} · Tokens`);
    }
    // One bar back by the arrow; it stays through a scroll.
    const back = line.getByRole('button', { name: 'Previous bar' });
    await expectFingerSize(back);
    await back.tap();
    await expect(line).toContainText(table[28]!);
    await scroller().evaluate((el) => (el.scrollTop += 200));
    await expect(line).toContainText(table[28]!);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await card.scrollIntoViewIfNeeded();
    await phoneShot(page, 'usage', 'read-a-day');
  }
});

test('a day of the subscription chart is read by touch, with its burn', async () => {
  await show(SIZES[1]!, RANGES[1]);
  const card = region('Per subscription');
  const chart = card.getByTestId('subscription-chart');
  await chart.scrollIntoViewIfNeeded();
  const b = (await chart.boundingBox())!;
  await page.touchscreen.tap(b.x + b.width - 6, b.y + 100);
  const last = subscriptionUsage('30d').buckets.at(-1)!;
  await expect(card.getByTestId('chart-readout')).toContainText(`${last.label} · ${last.activeHours} active`);
  await expect(card.getByTestId('chart-readout')).toContainText(/tok\/h total.*tok\/h cache read.*quota/);
  // Two resets a day: every one has its line, no name is crossed by one, and the legend says what they are.
  await card.getByRole('combobox', { name: 'Plan window' }).selectOption('five_hour');
  await expect(card.getByTestId('subscription-body')).toHaveAttribute('aria-busy', 'false');
  await expect(card.getByTestId('subscription-reset')).toHaveCount(60);
  await expect(card.getByTestId('subscription-legend')).toContainText('Reset of the plan window');
  expect((await labelFaults()).faults).toEqual([]);
  await phoneShot(page, 'usage', 'subscription-5-hour');
});

test('By project has a block per project with all its values', async () => {
  await show(SIZES[1]!, RANGES[1]);
  const s = usageStats('30d');
  const blocks = page.getByRole('list', { name: 'Sessions and tokens per project' }).getByRole('listitem');
  await expect(blocks).toHaveCount(s.projects.length);
  await expect(blocks.first()).toContainText(LONG_PROJECT);
  await expect(blocks.first()).toContainText(/tokens.*%.*sessions/);
  const flow = page.getByRole('list', { name: 'Flow per project' }).getByRole('listitem').first();
  for (const text of ['merged', 'lead', 'first pass', 'flaky check', '3 rounds', 'to checks done', 'runs each']) await expect(flow).toContainText(text);
  await expect(page.getByText(LONG_FILE)).toBeVisible();
});

test('at 1280px with a mouse: tooltips and tables, no line under a chart', async () => {
  const wide = await launchWebApp();
  try {
    const p = wide.page;
    await answerUsage(p);
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.getByRole('button', { name: /Tokens today/ }).first().click();
    const card = p.getByRole('region', { name: 'Tokens per day' });
    await card.getByTestId('bar').nth(3).hover();
    await expect(card.getByRole('tooltip')).toBeVisible();
    await expect(p.getByTestId('chart-readout')).toHaveCount(0);
    await expect(p.getByRole('table', { name: 'Sessions and tokens per project' })).toBeVisible();
    await expect(p.getByTestId('subscription-chart')).toHaveAttribute('viewBox', '0 0 1000 250');
  } finally {
    await wide.close();
  }
  expect(ctx.consoleErrors).toEqual([]);
});
