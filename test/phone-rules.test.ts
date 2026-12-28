import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHONE_QUERY, TOUCH_QUERY, TURNED_QUERY } from '../packages/ui/src/touch.js';

/** The phone rules that live in plain text (docs/wiki/pages/phone.md): the kit's stylesheet and the page's viewport tag. */
const read = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8');
const css = read('packages/ui/src/tokens.css');

describe('phone rules', () => {
  it('class names and code ask the same questions', () => {
    expect(css).toContain(`@custom-variant phone (@media ${PHONE_QUERY});`);
    expect(css).toContain(`@custom-variant touch (@media ${TOUCH_QUERY});`);
    expect(css).toContain(`@custom-variant turned (@media ${TURNED_QUERY});`);
    expect(css).toContain(`@custom-variant writing-low {\n  @media ${TURNED_QUERY} {`);
    // The narrow layout of Focus and Agents, and the stylesheets that cannot use a variant.
    for (const name of ['focus', 'wall']) expect(css).toMatch(new RegExp(`@custom-variant ${name}-narrow \\{[^}]*\\}\\s*@media ${PHONE_QUERY.replace(/[()]/g, '\\$&')} \\{`));
    for (const file of ['Focus/focus.css', 'Files/monaco/monaco.css']) expect(read(`apps/desktop/src/renderer/src/screens/${file}`)).toContain(PHONE_QUERY);
  });

  it('nothing asks for a phone by its width alone, which misses a turned one', () => {
    // Its toolbar is about its own width: excalidraw-theme.css says so.
    const ownRule = ['excalidraw-theme.css'];
    const root = join(import.meta.dirname, '../apps/desktop/src/renderer/src');
    const found = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f) && !ownRule.some((o) => f.endsWith(o)))
      .filter((f) => /@media[^{\n]*(width\s*<\s*700px|max-width:\s*(699|700)px)|max-\[(699|700)px\]:/.test(readFileSync(join(root, f), 'utf8').replaceAll(PHONE_QUERY, '').replaceAll('@max-[', '')));
    expect(found).toEqual([]);
  });

  it('every field has 16px text by touch, over its own text size (no zoom on iPhones)', () => {
    // In the base layer and important: only that beats every utility, `text-[13px]!` included. Outside the layers, or
    // without `!important`, a caller's class would win. e2e/phone-controls.spec.ts measures fields that have one.
    const base = /^@layer base \{\r?\n([\s\S]*?)^\}/m.exec(css)?.[1];
    expect(base).toMatch(/@media \(pointer: coarse\) \{\s*:is\(input, select, textarea\)[^{]*\{\s*font-size: 16px !important;/);
  });

  it('the page makes room for the keyboard in Chrome', () => {
    expect(read('apps/desktop/src/renderer/index.html')).toMatch(/<meta name="viewport" content="[^"]*\binteractive-widget=resizes-content\b/);
  });

  it('every tip in the app that speaks of a mouse or keys says something else by touch', () => {
    const MOUSE = /\b(right-)?click|\bhover|\bdrag|\bdrop\b|\bpress \{|key(s|\b)|keyboard/i;
    const root = join(import.meta.dirname, '../apps/desktop/src/renderer/src');
    const tips = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx') && !f.endsWith('OnceTip.tsx'))
      .flatMap((f) => readFileSync(join(root, f), 'utf8').match(/<OnceTip\b[\s\S]*?<\/OnceTip>/g) ?? []);
    expect(tips.length).toBeGreaterThan(30);
    for (const tip of tips) {
      const id = /id="([^"]+)"/.exec(tip)![1];
      const byTouch = /byTouch=("[^"]*"|\{[\s\S]*?\})/.exec(tip)?.[1];
      const body = tip.slice(tip.indexOf('title=')).replace(/^title=("[^"]*"|\{[^}]*\})/, '');
      if (MOUSE.test(body)) expect(byTouch, `${id} needs byTouch`).toBeDefined();
      if (byTouch) expect(byTouch, id).not.toMatch(MOUSE);
    }
  });
});
