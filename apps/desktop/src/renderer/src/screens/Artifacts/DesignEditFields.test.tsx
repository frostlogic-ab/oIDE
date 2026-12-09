// @vitest-environment jsdom
/** The Design panel's colour field: the design's colour variables as swatches that write `var(--name)`; a bad hex says why. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ColourField } from './DesignEditFields';

afterEach(cleanup);

describe('ColourField', () => {
  it('offers the colour variables as swatches that write var(--name), the matching one pressed', () => {
    const onCommit = vi.fn(() => null);
    const onVariable = vi.fn();
    render(<ColourField name="Fill" value="rgb(122, 162, 247)" vars={['--accent']} colourVars={[{ name: '--accent', hex: '#7AA2F7' }, { name: '--ink', hex: '#E6E8EB' }]} onCommit={onCommit} onVariable={onVariable} />);
    const group = screen.getByRole('group', { name: "Fill: the design's colour variables" });
    expect(group).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use var(--accent), #7AA2F7' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Use var(--ink), #E6E8EB' }));
    expect(onCommit).toHaveBeenCalledWith('var(--ink)');
    expect(onVariable).toHaveBeenCalledTimes(1);
  });

  it('a hex it cannot read says why and shows the colour again', () => {
    const onCommit = vi.fn();
    render(<ColourField name="Fill" value="rgb(122, 162, 247)" onCommit={onCommit} />);
    const hex = screen.getByLabelText('Fill: hex') as HTMLInputElement;
    fireEvent.change(hex, { target: { value: 'zzz' } });
    fireEvent.keyDown(hex, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/Use a hex colour like #1E2430/);
    expect(hex.value).toBe('#7AA2F7');
  });
});
