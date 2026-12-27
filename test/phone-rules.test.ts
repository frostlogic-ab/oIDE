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
    // Outside the layers, or a field's `text-[13px]` utility would win.
    expect(css).toMatch(/^@media \(pointer: coarse\) \{\s*input,\s*select,\s*textarea \{\s*font-size: 16px;/m);
  });

  it('the page makes room for the keyboard in Chrome', () => {
    expect(read('apps/desktop/src/renderer/index.html')).toMatch(/<meta name="viewport" content="[^"]*\binteractive-widget=resizes-content\b/);
  });
});
