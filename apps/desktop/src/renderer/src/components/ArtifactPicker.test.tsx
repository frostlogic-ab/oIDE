// @vitest-environment jsdom
/** ArtifactPicker: ticks several artifacts, keyboard only, `exclude` and `max`. */
import { useRef, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArtifactMeta, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { ArtifactPicker } from './ArtifactPicker';

const meta = (id: string, title: string, kind: ArtifactMeta['kind']) =>
  ArtifactMeta.parse({ id, slug: id, title, kind, projectId: 'p1', location: 'repo', version: 1, entry: kind === 'design' ? 'index.html' : 'doc.md', createdAt: 1, updatedAt: 1 });

const list = [meta('a-main', 'Main window', 'design'), meta('a-rfc', 'Manifest RFC', 'doc'), meta('a-retry', 'Retry policy', 'doc'), meta('a-site', 'Pricing page', 'design')];

beforeEach(() => {
  installFallbackBridge({ invoke: async (c: string) => (c === 'artifacts.list' ? list : []), on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
});
afterEach(cleanup);

function Host(props: { exclude?: string[]; max?: number; onPick?: (l: ArtifactMeta[]) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button ref={trigger} type="button" onClick={() => setOpen(true)}>
        Attach artifact
      </button>
      {open && (
        <ArtifactPicker
          id="picker"
          projectId="p1"
          triggerRef={trigger}
          {...(props.exclude ? { exclude: props.exclude } : {})}
          {...(props.max !== undefined ? { max: props.max } : {})}
          onPick={(l) => {
            props.onPick?.(l);
            setOpen(false);
          }}
          onClose={(restore) => {
            setOpen(false);
            if (restore) trigger.current?.focus();
          }}
        />
      )}
    </div>
  );
}

const options = () => screen.getAllByRole('option');
const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });

describe('ArtifactPicker', () => {
  it('keyboard only: filter, Space ticks two rows, Enter attaches them in the order ticked', async () => {
    const onPick = vi.fn();
    render(<Host onPick={onPick} />);
    const trigger = screen.getByRole('button', { name: 'Attach artifact' });
    trigger.focus();
    fireEvent.click(trigger);
    const filter = screen.getByRole('textbox', { name: 'Filter artifacts' });
    expect(document.activeElement).toBe(filter);
    await waitFor(() => expect(options()).toHaveLength(4));
    expect(screen.getByRole('listbox', { name: 'Artifacts' }).getAttribute('aria-multiselectable')).toBe('true');

    fireEvent.change(filter, { target: { value: 'doc' } });
    expect(options().map((o) => o.textContent)).toEqual(['Manifest RFCdoc', 'Retry policydoc']);
    key('ArrowDown');
    expect(document.activeElement).toBe(options()[0]);
    key('ArrowDown');
    key(' ');
    key('ArrowUp');
    key(' ');
    expect(options().map((o) => o.getAttribute('aria-selected'))).toEqual(['true', 'true']);
    expect(screen.getByRole('button', { name: 'Attach 2' })).toBeTruthy();
    key('Enter');
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0]![0].map((a: ArtifactMeta) => a.id)).toEqual(['a-retry', 'a-rfc']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Space on a ticked row unticks it; Esc closes and focus returns to the trigger', async () => {
    const onPick = vi.fn();
    render(<Host onPick={onPick} />);
    const trigger = screen.getByRole('button', { name: 'Attach artifact' });
    fireEvent.click(trigger);
    await waitFor(() => expect(options()).toHaveLength(4));
    key('ArrowDown');
    key(' ');
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
    key(' ');
    expect(options()[0]!.getAttribute('aria-selected')).toBe('false');
    key('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('Cancel closes without attaching; every control has a label', async () => {
    const onPick = vi.fn();
    render(<Host onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Attach artifact' }));
    await waitFor(() => expect(options()).toHaveLength(4));
    expect(screen.getByRole('dialog', { name: 'Attach artifacts' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Attach' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(options()[1]!);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('hides the excluded ids', async () => {
    render(<Host exclude={['a-site', 'a-main']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Attach artifact' }));
    await waitFor(() => expect(options().map((o) => o.textContent)).toEqual(['Manifest RFCdoc', 'Retry policydoc']));
  });

  it('at the limit, disables the other rows and says why', async () => {
    const onPick = vi.fn();
    render(<Host max={2} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Attach artifact' }));
    await waitFor(() => expect(options()).toHaveLength(4));
    expect(screen.queryByText('Up to 10 artifacts per message')).toBeNull();
    fireEvent.click(options()[0]!);
    fireEvent.click(options()[2]!);
    expect(options().map((o) => o.getAttribute('aria-disabled'))).toEqual([null, 'true', null, 'true']);
    expect(screen.getByText('Up to 10 artifacts per message')).toBeTruthy();
    fireEvent.click(options()[3]!);
    expect(options()[3]!.getAttribute('aria-selected')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Attach 2' }));
    expect(onPick.mock.calls[0]![0].map((a: ArtifactMeta) => a.id)).toEqual(['a-main', 'a-retry']);
  });
});
