// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { ContextChips } from './ContextChips';

beforeEach(() => {
  installFallbackBridge({
    invoke: vi.fn(async (command: string) => {
      if (command === 'artifacts.list') return [];
      throw new Error(`[not_implemented] ${command}`);
    }) as unknown as OideBridge['invoke'],
    on: (() => () => {}) as OideBridge['on'],
    platform: 'win32',
  });
});
afterEach(cleanup);

const open = () => {
  fireEvent.click(screen.getByRole('button', { name: '+ Artifact, file or URL' }));
  return screen.getByRole('group', { name: 'Add context' });
};

describe('ContextChips: Add context', () => {
  it('moves focus to the selected Artifact radio when the panel opens', () => {
    render(<ContextChips value={[]} onChange={() => {}} projectId="oide" />);
    const panel = open();
    const artifact = within(panel).getByRole('radio', { name: 'Artifact' });
    expect(artifact.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(artifact);
  });

  it('shows an error for an invalid URL and clears it as soon as the field is edited', () => {
    const onChange = vi.fn();
    render(<ContextChips value={[]} onChange={onChange} projectId="oide" />);
    const panel = open();
    fireEvent.click(within(panel).getByRole('radio', { name: 'URL' }));
    const field = within(panel).getByRole('textbox', { name: 'URL' }) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'not a url' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add' }));
    expect(within(panel).getByRole('alert').textContent).toBe('That is not a valid http(s) URL.');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: 'not a url!' } });
    expect(within(panel).queryByRole('alert')).toBeNull();
    expect(field.getAttribute('aria-invalid')).toBeNull();
  });
});
