import { mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { expectInReach, goToScreen } from './phone';
import { launchFilledSettings, makeSettingsProject, PROJECT } from './settings-setup';

const OUT = process.env.AUDIT_OUT ?? '/tmp/ready2-audit';
const WIDTHS = (process.env.AUDIT_W ?? '390,360').split(',').map(Number);
const SECTIONS = ['Claude Code','Models','Antigravity','Codex','Agents','Orchestrator','Techniques','Permissions','Projects','Artifacts & claude.ai','Extensions','Keyboard shortcuts','Appearance','Editor','Privacy','Updates','Diagnostics'];
test.setTimeout(150_000);

test('audit', async () => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/faults.txt`, '');
  const log = (t: string) => appendFileSync(`${OUT}/faults.txt`, t + '\n');
  const { root } = makeSettingsProject();
  const phone = WIDTHS[0]! < 700;
  const ctx = await launchFilledSettings(root, { phone });
  const { page, invoke } = ctx;
  await invoke('settings.update', { patch: { models: { presets: undefined } } }).catch(() => undefined);
  const main = page.getByRole('main');
  const check = async (page: Page, name: string, w: number) => {
    await page.waitForTimeout(400);
    let msg = '';
    try { await expectInReach(page); } catch (e) { msg = String((e as { matcherResult?: { actual: unknown } }).matcherResult?.actual ?? e); }
    if (msg) log(`[${w}] ${name} REACH ${msg}`);
    const info = await main.evaluate((m) => {
      const out: string[] = [];
      if (m.scrollWidth > m.clientWidth) out.push(`scrolls sideways ${m.scrollWidth}>${m.clientWidth}`);
      const lim = m.getBoundingClientRect().right;
      for (const el of m.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.width <= 1 || !el.checkVisibility()) continue;
        if (r.right > lim + 1) out.push(`right ${Math.round(r.right)}: ${el.tagName} "${(el.textContent ?? '').trim().slice(0, 50)}" .${String(el.className).slice(0, 60)}`);
      }
      for (const el of m.querySelectorAll('button, select, input, a, textarea')) {
        const r = el.getBoundingClientRect();
        if (r.width <= 1 || !el.checkVisibility()) continue;
        const i = el as HTMLInputElement;
        const t = ['checkbox', 'radio'].includes(i.type) ? (i.labels?.[0] ?? el) : el;
        const h = t.getBoundingClientRect().height;
        if (h < 43.5 && getComputedStyle(el, '::after').content === 'none') out.push(`small ${Math.round(h)}: ${el.tagName} "${el.getAttribute('aria-label') ?? (el.textContent ?? '').trim().slice(0, 40)}"`);
      }
      return out;
    });
    for (const l of info) if (phone || !l.startsWith('small')) log(`[${w}] ${name} ${l}`);
    // The whole section in one picture.
    const vp = page.viewportSize()!;
    const need = await main.evaluate((m) => m.scrollHeight - m.clientHeight);
    await page.setViewportSize({ width: w, height: vp.height + need });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${OUT}/${name.replace(/[^\w]+/g, '-')}-${w}.png` });
    await page.setViewportSize({ width: w, height: vp.height });
    dirty = true;
  };
  let dirty = false;
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w, height: phone ? 844 : 900 });
    for (const s of SECTIONS) {
      const nav = s === 'Models' ? 'Claude Code' : s;
      // The tall picture counts as the window without a keyboard from then on.
      if (dirty && phone) await page.reload();
      dirty = false;
      if (phone) { await goToScreen(page, 'Agents'); }
      await goToScreen(page, 'Settings');
      await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: nav, exact: true }).click();
      if (s === 'Models') {
        await page.getByRole('tab', { name: 'Models' }).click();
        await page.getByRole('radio', { name: /^Routed/ }).click();
        await page.getByRole('button', { name: '+ Add model' }).click();
      }
      if (s === 'Techniques') await page.getByRole('button', { name: /Keep it small/ }).click();
      if (s === 'Claude Code') { await page.getByRole('button', { name: '+ Add account' }).click(); await check(page, s, w); continue; }
      if (s === 'Orchestrator') {
        const cloud = page.getByRole('radio', { name: /OpenAI/ });
        log(`cloud radios: ${await cloud.count()}`);
        if (await cloud.count()) { await cloud.click(); await page.getByRole('button', { name: 'Change shortcut for Push to talk' }).click(); await check(page, 'Orchestrator cloud', w); }
        continue;
      }
      if (s === 'Keyboard shortcuts') { await page.getByRole('button', { name: /^Change shortcut/ }).first().click(); await check(page, 'Keys recording', w); continue; }
      if (s === 'Projects') {
        await main.getByRole('button', { name: 'Show', exact: true }).first().click();
        await main.getByRole('button', { name: /^Rerun only/ }).first().click();
        await page.waitForTimeout(1500);
      }
      await check(page, s, w);
    }
  }
  await ctx.close();
  await rm(root, { recursive: true, force: true });
});
