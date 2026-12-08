import { describe, expect, it } from 'vitest';
import { classesOf, classesReplacedBy, colourHex, editClassList, isTailwindClassToken, tailwindColourHex, tailwindCompletions, tailwindFor, tailwindGroupOf, toggleClass } from './tailwind.js';

const edit = (text: string, prop: string, value: string) => {
  const change = tailwindFor(prop, value);
  if (!change) throw new Error(`${prop}: ${value} has no class`);
  return editClassList(text, change);
};

describe('tailwindFor', () => {
  it('writes values on the default scales as their utilities', () => {
    expect(tailwindFor('font-size', '30px')?.cls).toBe('text-3xl');
    expect(tailwindFor('font-size', '1.25rem')?.cls).toBe('text-xl');
    expect(tailwindFor('font-weight', '600')?.cls).toBe('font-semibold');
    expect(tailwindFor('line-height', '1.5')?.cls).toBe('leading-normal');
    expect(tailwindFor('line-height', '24px')?.cls).toBe('leading-6');
    expect(tailwindFor('letter-spacing', '-0.025em')?.cls).toBe('tracking-tight');
    expect(tailwindFor('padding-top', '32px')?.cls).toBe('pt-8');
    expect(tailwindFor('padding', '6px')?.cls).toBe('p-1.5');
    expect(tailwindFor('margin-left', '-8px')?.cls).toBe('-ml-2');
    expect(tailwindFor('margin', 'auto')?.cls).toBe('m-auto');
    expect(tailwindFor('gap', '1px')?.cls).toBe('gap-px');
    expect(tailwindFor('width', '100%')?.cls).toBe('w-full');
    expect(tailwindFor('height', 'fit-content')?.cls).toBe('h-fit');
    expect(tailwindFor('border-radius', '8px')?.cls).toBe('rounded-lg');
    expect(tailwindFor('border-top-left-radius', '9999px')?.cls).toBe('rounded-tl-full');
    expect(tailwindFor('opacity', '0.5')?.cls).toBe('opacity-50');
    expect(tailwindFor('box-shadow', 'rgba(0, 0, 0, 0.1) 0px 10px 15px -3px, rgba(0, 0, 0, 0.1) 0px 4px 6px -4px')?.cls).toBe('shadow-lg');
    expect(tailwindFor('box-shadow', 'none')?.cls).toBe('shadow-none');
    expect(tailwindFor('flex-direction', 'column')?.cls).toBe('flex-col');
    expect(tailwindFor('align-items', 'flex-start')?.cls).toBe('items-start');
    expect(tailwindFor('justify-content', 'space-between')?.cls).toBe('justify-between');
    expect(tailwindFor('display', 'none')?.cls).toBe('hidden');
  });

  it('writes palette colours by name and others as arbitrary values', () => {
    const indigo = tailwindColourHex('indigo-600')!;
    expect(indigo).toMatch(/^#[0-9A-F]{6}$/);
    expect(tailwindFor('background-color', indigo)?.cls).toBe('bg-indigo-600');
    expect(tailwindFor('background-color', indigo.toLowerCase())?.cls).toBe('bg-indigo-600');
    expect(tailwindFor('background-color', `${indigo}80`)?.cls).toBe('bg-indigo-600/50');
    expect(tailwindFor('color', '#ffffff')?.cls).toBe('text-white');
    expect(tailwindFor('color', '#123456')?.cls).toBe('text-[#123456]');
    expect(tailwindFor('border-color', 'transparent')?.cls).toBe('border-transparent');
    expect(tailwindFor('background-color', 'oklch(27.9% 0.041 260.031)')?.cls).toBe('bg-slate-800');
  });

  it('writes off-scale values as arbitrary values', () => {
    expect(tailwindFor('font-size', '33px')?.cls).toBe('text-[33px]');
    expect(tailwindFor('padding-left', '13px')?.cls).toBe('pl-[13px]');
    expect(tailwindFor('width', '350.5px')?.cls).toBe('w-[350.5px]');
    expect(tailwindFor('box-shadow', '0 4px 12px rgba(0, 0, 0, 0.25)')?.cls).toBe('shadow-[0_4px_12px_rgba(0,_0,_0,_0.25)]');
  });

  it('leaves properties without a utility to the style', () => {
    expect(tailwindFor('font-family', 'Inter, sans-serif')).toBeNull();
    expect(tailwindFor('line-height', 'normal')).toBeNull();
    expect(tailwindFor('color', 'not a colour')).toBeNull();
  });
});

describe('tailwindGroupOf', () => {
  it('tells the overloaded prefixes apart', () => {
    expect(tailwindGroupOf('text-xl')).toBe('font-size');
    expect(tailwindGroupOf('text-[33px]')).toBe('font-size');
    expect(tailwindGroupOf('text-sm/6')).toBe('font-size');
    expect(tailwindGroupOf('text-slate-400')).toBe('color');
    expect(tailwindGroupOf('text-[#123456]')).toBe('color');
    expect(tailwindGroupOf('text-center')).toBe('text-align');
    expect(tailwindGroupOf('bg-white/10')).toBe('background-color');
    expect(tailwindGroupOf('bg-gradient-to-r')).toBeUndefined();
    expect(tailwindGroupOf('border')).toBe('border-width');
    expect(tailwindGroupOf('border-slate-700')).toBe('border-color');
    expect(tailwindGroupOf('border-t')).toBeUndefined();
    expect(tailwindGroupOf('font-bold')).toBe('font-weight');
    expect(tailwindGroupOf('font-mono')).toBeUndefined();
    expect(tailwindGroupOf('rounded-lg')).toBe('border-radius');
    expect(tailwindGroupOf('rounded-tl-lg')).toBe('border-top-left-radius');
    expect(tailwindGroupOf('shadow-indigo-500/50')).toBeUndefined();
    expect(tailwindGroupOf('-mt-4')).toBe('margin-top');
    expect(tailwindGroupOf('px-4')).toBe('padding-x');
    expect(tailwindGroupOf('justify-items-center')).toBeUndefined();
    expect(tailwindGroupOf('md:text-xl')).toBe('font-size');
  });
});

describe('editClassList', () => {
  it('swaps the class of the edited group', () => {
    expect(edit('text-xl font-bold text-white', 'font-size', '30px')).toBe('text-3xl font-bold text-white');
    expect(edit('px-4 py-2 bg-slate-800 rounded', 'background-color', tailwindColourHex('indigo-600')!)).toBe('px-4 py-2 bg-indigo-600 rounded');
  });

  it('leaves prefixed classes alone', () => {
    expect(edit('md:text-xl hover:text-2xl', 'font-size', '30px')).toBe('md:text-xl hover:text-2xl text-3xl');
    expect(edit('text-lg md:text-xl', 'font-size', '30px')).toBe('text-3xl md:text-xl');
  });

  it('adds one side over the shorthand, and the shorthand replaces every side', () => {
    expect(edit('p-4', 'padding-top', '32px')).toBe('p-4 pt-8');
    expect(edit('p-4 pt-2', 'padding-top', '32px')).toBe('p-4 pt-8');
    expect(edit('px-4 py-2 pt-1 font-bold', 'padding', '8px')).toBe('p-2 font-bold');
  });

  it('removes the group for an empty value, and splits size-* for one axis', () => {
    expect(edit('w-10 flex-1', 'width', '')).toBe('flex-1');
    expect(edit('size-10 rounded', 'width', '64px')).toBe('h-10 rounded w-16');
  });

  it('keeps whitespace and important marks', () => {
    expect(edit('\n  text-xl\n  font-bold\n', 'font-size', '24px')).toBe('\n  text-2xl\n  font-bold\n');
    expect(edit('!text-xl', 'font-size', '24px')).toBe('!text-2xl');
    expect(edit('', 'font-size', '24px')).toBe('text-2xl');
  });
});

describe('toggleClass and completion', () => {
  it('adds once and removes every copy', () => {
    expect(toggleClass('a b', 'c', true)).toBe('a b c');
    expect(toggleClass('a b', 'b', true)).toBe('a b');
    expect(toggleClass('a b a', 'a', false)).toBe('b');
    expect(classesOf('  a  b ')).toEqual(['a', 'b']);
  });

  it('a new class replaces the class of its group with the same variants', () => {
    const list = ['p-4', 'rounded-lg', 'md:text-lg', 'text-sm', 'bg-slate-800', 'hover:bg-slate-700'];
    expect(classesReplacedBy(list, 'rounded-full')).toEqual(['rounded-lg']);
    expect(classesReplacedBy(list, 'md:text-xl')).toEqual(['md:text-lg']);
    expect(classesReplacedBy(list, 'bg-indigo-600')).toEqual(['bg-slate-800']);
    expect(classesReplacedBy(list, 'pt-8')).toEqual([]);
    expect(classesReplacedBy(list, 'transition')).toEqual([]);
  });

  it('completes known utilities, keeping the variants typed', () => {
    expect(tailwindCompletions('bg-indigo-6')).toEqual(['bg-indigo-600']);
    expect(tailwindCompletions('md:text-x')).toContain('md:text-xl');
    expect(tailwindCompletions('')).toEqual([]);
  });

  it('accepts only class tokens that are safe in a JSX string', () => {
    expect(isTailwindClassToken('md:bg-[#123456]/50')).toBe(true);
    expect(isTailwindClassToken('a"b')).toBe(false);
    expect(isTailwindClassToken('a b')).toBe(false);
    expect(isTailwindClassToken('bg-[url(x)]')).toBe(false);
    expect(isTailwindClassToken('a&amp;')).toBe(false);
  });

  it('reads colours as the browser computes them', () => {
    expect(colourHex('rgb(255, 0, 0)')).toBe('#FF0000');
    expect(colourHex('oklch(1 0 0)')).toBe('#FFFFFF');
    expect(colourHex('oklch(0 0 0 / 0.5)')).toBe('#00000080');
  });
});
