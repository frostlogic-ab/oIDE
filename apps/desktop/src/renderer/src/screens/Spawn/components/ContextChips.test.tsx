// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ArtifactMeta, type ContextChip, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { ContextChips } from './ContextChips';

const meta = (id: string, title: string, kind: ArtifactMeta['kind']) =>
  ArtifactMeta.parse({ id, slug: id, title, kind, projectId: 'oide', location: 'repo', version: 1, entry: kind === 'design' ? 'index.html' : 'doc.md', createdAt: 1, updatedAt: 1 });

let artifacts: ArtifactMeta[] = [];

beforeEach(() => {
  artifacts = [];
  installFallbackBridge({
    invoke: vi.fn(async (command: string) => {
      if (command === 'artifacts.list') return artifacts;
      throw new Error(`[not_implemented] ${command}`);
    }) as unknown as OideBridge['invoke'],
    on: (() => () => {}) as OideBridge['on'],
    platform: 'win32',
  });
});
afterEach(cleanup);

const open = (name = '+ Artifact, file or URL') => {
  fireEvent.click(screen.getByRole('button', { name }));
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

  it('adds a valid URL and a file path (Enter in the field) one at a time, as before', () => {
    const onChange = vi.fn();
    const { rerender } = render(<ContextChips value={[]} onChange={onChange} projectId="oide" />);
    let panel = open();
    fireEvent.click(within(panel).getByRole('radio', { name: 'URL' }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'URL' }), { target: { value: 'https://example.com/spec' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add' }));
    expect(onChange).toHaveBeenLastCalledWith([{ kind: 'url', url: 'https://example.com/spec' }]);
    expect(screen.queryByRole('group', { name: 'Add context' })).toBeNull();

    rerender(<ContextChips value={[{ kind: 'url', url: 'https://example.com/spec' }]} onChange={onChange} projectId="oide" />);
    panel = open();
    fireEvent.click(within(panel).getByRole('radio', { name: 'File' }));
    const path = within(panel).getByRole('textbox', { name: 'File path in the project' });
    fireEvent.change(path, { target: { value: 'src\\shell\\StatusBar.tsx' } });
    fireEvent.keyDown(path, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith([
      { kind: 'url', url: 'https://example.com/spec' },
      { kind: 'file', path: 'src/shell/StatusBar.tsx' },
    ]);
  });

  it('Spawn adds several artifacts at once, in the order ticked, and focus goes back to the trigger', async () => {
    artifacts = [meta('a-main', 'Main window', 'design'), meta('a-rfc', 'Manifest RFC', 'doc'), meta('a-retry', 'Retry policy', 'doc')];
    const onChange = vi.fn();
    render(<ContextChips value={[{ kind: 'file', path: 'README.md' }]} onChange={onChange} projectId="oide" />);
    const panel = open();
    const options = await within(panel).findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Main windowdesign', 'Manifest RFCdoc', 'Retry policydoc']);
    fireEvent.click(options[2]!);
    fireEvent.click(options[0]!);
    fireEvent.click(within(panel).getByRole('button', { name: 'Add 2' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith([
      { kind: 'file', path: 'README.md' },
      { kind: 'artifact', id: 'a-retry', title: 'Retry policy' },
      { kind: 'artifact', id: 'a-main', title: 'Main window' },
    ]);
    expect(screen.queryByRole('group', { name: 'Add context' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ Artifact, file or URL' }));
  });

  it('does not list artifacts already in the row nor the excluded ones (the board being planned)', async () => {
    artifacts = [meta('art-b', 'Backlog', 'board'), meta('a-main', 'Main window', 'design'), meta('a-rfc', 'Manifest RFC', 'doc')];
    render(<ContextChips value={[{ kind: 'artifact', id: 'a-main', title: 'Main window' }]} onChange={() => {}} projectId="oide" exclude={['art-b']} />);
    const panel = open();
    await waitFor(() => expect(within(panel).getAllByRole('option').map((o) => o.textContent)).toEqual(['Manifest RFCdoc']));
  });

  it('says so when every artifact is already in the context', async () => {
    artifacts = [meta('a-main', 'Main window', 'design')];
    render(<ContextChips value={[{ kind: 'artifact', id: 'a-main', title: 'Main window' }]} onChange={() => {}} projectId="oide" />);
    const panel = open();
    expect(await within(panel).findByText('Every artifact here is already in the context.')).toBeTruthy();
  });

  it('at `max` chips the trigger is disabled and says why; below it the picker stops at the room left', async () => {
    artifacts = [meta('a-main', 'Main window', 'design'), meta('a-rfc', 'Manifest RFC', 'doc')];
    const files = (n: number): ContextChip[] => Array.from({ length: n }, (_, i) => ({ kind: 'file', path: `f${i}.ts` }));
    const onChange = vi.fn();
    const { rerender } = render(<ContextChips value={files(10)} onChange={onChange} projectId="oide" max={10} />);
    const trigger = screen.getByRole('button', { name: '+ Artifact, file or URL' });
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    expect(trigger.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(trigger.getAttribute('aria-describedby')!)!.textContent).toBe('Up to 10 items of context');
    fireEvent.click(trigger);
    expect(screen.queryByRole('group', { name: 'Add context' })).toBeNull();

    rerender(<ContextChips value={files(9)} onChange={onChange} projectId="oide" max={10} />);
    expect(trigger.getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByText('Up to 10 items of context')).toBeNull();
    const panel = open();
    const options = await within(panel).findAllByRole('option');
    fireEvent.click(options[0]!);
    expect(options[1]!.getAttribute('aria-disabled')).toBe('true');
    expect(within(panel).getByText('Up to 10 items of context')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Add 1' }));
    expect(onChange).toHaveBeenCalledWith([...files(9), { kind: 'artifact', id: 'a-main', title: 'Main window' }]);
  });
});

describe('ContextChips on a phone', () => {
  it('chips and buttons are as high as a finger, and a long name is cut instead of leaving the window', () => {
    const path = 'src/checkout/payment-methods/saved-cards/SavedCardsList.tsx';
    render(<ContextChips value={[{ kind: 'file', path }]} onChange={() => {}} projectId="oide" />);
    const name = screen.getByText(path);
    expect(name.className).toContain('phone:truncate');
    expect(name.parentElement!.className).toMatch(/touch:h-11.*phone:max-w-full/);
    expect(screen.getByRole('button', { name: '+ Artifact, file or URL' }).className).toContain('touch:h-11');
  });

  it('a path or link has a row of its own over Add and Cancel', () => {
    render(<ContextChips value={[]} onChange={() => {}} projectId="oide" />);
    const panel = open();
    for (const [kind, field] of [['File', 'File path in the project'], ['URL', 'URL']] as const) {
      fireEvent.click(within(panel).getByRole('radio', { name: kind }));
      const input = within(panel).getByRole('textbox', { name: field });
      expect(input.className).toContain('phone:basis-full');
      expect(input.parentElement!.className).toContain('phone:flex-wrap');
    }
  });
});
