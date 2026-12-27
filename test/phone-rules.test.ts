import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHONE_QUERY, TOUCH_QUERY } from '../packages/ui/src/touch.js';

/** The phone rules that live in plain text (docs/wiki/pages/phone.md): the kit's stylesheet and the page's viewport tag. */
const read = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8');
const css = read('packages/ui/src/tokens.css');

describe('phone rules', () => {
  it('class names and code ask the same two questions', () => {
    expect(css).toContain(`@custom-variant phone (@media ${PHONE_QUERY});`);
    expect(css).toContain(`@custom-variant touch (@media ${TOUCH_QUERY});`);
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
});
