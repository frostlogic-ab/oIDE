/**
 * The Design panel's arithmetic (designInspect.ts): colours to hex, box shorthands, Copy CSS and the
 * best-effort Tailwind classes, from the computed values the Select tool reports.
 */
import { describe, expect, it } from 'vitest';
import { PreviewSelected } from '@oide/protocol';
import { cssHex, isTransparent, selectionCss, selectionTailwind, sidesShorthand } from './designInspect';

const zero = { top: 0, right: 0, bottom: 0, left: 0 };
const sel = (extra: Partial<Record<string, unknown>> = {}) =>
  PreviewSelected.parse({
    type: 'oide-selected',
    selector: 'main',
    tag: 'main',
    rect: { x: 0, y: 0, w: 640, h: 200 },
    viewport: { w: 1000, h: 700 },
    box: { margin: zero, padding: { top: 8, right: 16, bottom: 8, left: 16 }, border: { top: 1, right: 1, bottom: 1, left: 1 } },
    style: {
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      alignItems: 'center',
      rowGap: '12px',
      columnGap: '12px',
      backgroundColor: 'rgb(21, 24, 29)',
      borderStyle: 'dashed',
      borderColor: 'rgb(52, 58, 68)',
      borderRadius: '12px',
      boxShadow: 'rgba(0, 0, 0, 0.2) 0px 1px 2px 0px',
      opacity: '0.5',
    },
    nav: { parent: true, child: true, prev: false, next: false },
    ...extra,
  });

describe('designInspect', () => {
  it('reads computed colours as hex, with an alpha byte when not opaque', () => {
    expect(cssHex('rgb(122, 162, 247)')).toBe('#7AA2F7');
    expect(cssHex('rgba(0, 0, 0, 0.2)')).toBe('#00000033');
    expect(cssHex('rgb(0 0 0 / 50%)')).toBe('#00000080');
    expect(cssHex('#abc')).toBe('#AABBCC');
    // Tailwind v4's palette is OKLCH: read as sRGB hex (clipped to the gamut).
    expect(cssHex('oklch(0.7 0.1 250)')).toBe('#6DA3DA');
    expect(cssHex('oklch(51.1% 0.262 276.966)')).toMatch(/^#[0-9A-F]{6}$/);
    expect(cssHex('url(https://x.example/a.png)')).toBeNull();
    expect(isTransparent('rgba(0, 0, 0, 0)')).toBe(true);
    expect(isTransparent('transparent')).toBe(true);
    expect(isTransparent('rgb(1, 2, 3)')).toBe(false);
  });

  it('writes four sides as the shortest shorthand', () => {
    expect(sidesShorthand(zero)).toBeNull();
    expect(sidesShorthand({ top: 4, right: 4, bottom: 4, left: 4 })).toBe('4px');
    expect(sidesShorthand({ top: 8, right: 16, bottom: 8, left: 16 })).toBe('8px 16px');
    expect(sidesShorthand({ top: 4, right: 0, bottom: 6, left: 0 })).toBe('4px 0 6px');
    expect(sidesShorthand({ top: 1, right: 2, bottom: 3, left: 4 })).toBe('1px 2px 3px 4px');
  });

  it('copies a flex container as CSS and as Tailwind classes', () => {
    expect(selectionCss(sel())).toBe(
      [
        '/* main */',
        'width: 640px;',
        'height: 200px;',
        'display: flex;',
        'flex-direction: column;',
        'justify-content: space-between;',
        'align-items: center;',
        'gap: 12px;',
        'padding: 8px 16px;',
        'background-color: #15181D;',
        'border: 1px dashed #343A44;',
        'border-radius: 12px;',
        'box-shadow: rgba(0, 0, 0, 0.2) 0px 1px 2px 0px;',
        'opacity: 0.5;',
      ].join('\n'),
    );
    expect(selectionTailwind(sel())).toBe(
      'w-[640px] h-[200px] flex flex-col justify-between items-center gap-3 px-4 py-2 bg-[#15181D] border border-dashed border-[#343A44] rounded-xl shadow-[rgba(0,0,0,0.2)_0px_1px_2px_0px] opacity-50',
    );
  });

  it('keeps a selector from closing the CSS comment', () => {
    expect(selectionCss(sel({ selector: 'a*/b' })).split('\n')[0]).toBe('/* a* /b */');
  });
});
