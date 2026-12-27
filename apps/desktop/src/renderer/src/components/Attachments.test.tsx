// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ATTACHMENT_LIMITS, type MessageAttachment } from '@oide/protocol';
import { Dialog } from '@oide/ui';

vi.mock('../lib/bridge', () => ({ oide: { invoke: vi.fn() }, invokeOr: async (_c: string, _a: unknown, fallback: unknown) => fallback, ipcErrorMessage: (e: unknown) => String(e) }));

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../lib/web/bridge', () => ({ isWebMode: () => web.on }));

const { AttachFileButton, AttachmentTray, useAttachments } = await import('./Attachments');
const { ContextChips } = await import('../screens/Spawn/components/ContextChips');

/** Clicking a pending image's thumbnail opens it at full size (Spawn context row and prompt trays). */

const png: MessageAttachment = { kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=', name: 'Pasted image 7.png' };
const file: MessageAttachment = { kind: 'file', path: '/tmp/notes.txt', name: 'notes.txt', size: 12 };

function Harness({ where }: { where: 'tray' | 'spawn' }) {
  const atts = useAttachments();
  const [open, setOpen] = useState(true);
  useEffect(() => atts.add([png, file]), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (where === 'tray') return <AttachmentTray state={atts} />;
  // The Spawn dialog: the preview opens on top of it.
  return (
    <Dialog open={open} onClose={() => setOpen(false)} title="New agent" position="top">
      <ContextChips value={[]} onChange={() => {}} projectId="p1" attachments={atts} />
    </Dialog>
  );
}

afterEach(() => {
  cleanup();
  web.on = false;
});

describe('image attachment preview', () => {
  it('opens a pending image from the prompt tray and closes it', async () => {
    render(<Harness where="tray" />);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Preview notes.txt' })).toBeNull(); // files have no preview
    fireEvent.click(screen.getByRole('button', { name: 'Preview Pasted image 7.png' }));
    const dialog = screen.getByRole('dialog', { name: 'Pasted image 7.png' });
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens from the Spawn context chips, and Esc closes only the preview', async () => {
    render(<Harness where="spawn" />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Preview Pasted image 7.png' }));
    const preview = screen.getByRole('dialog', { name: 'Pasted image 7.png' });
    fireEvent.keyDown(preview, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Pasted image 7.png' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'New agent' })).toBeTruthy();
  });
});

describe('Photo from this device', () => {
  const host = vi.fn();
  function Prompt({ variant }: { variant?: 'pill' }) {
    const atts = useAttachments();
    return (
      <div onClick={host}>
        <AttachmentTray state={atts} />
        <AttachFileButton state={atts} {...(variant ? { variant } : {})} />
      </div>
    );
  }
  const button = () => screen.getByRole('button', { name: 'Photo from this device' });
  const input = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const choose = (...files: File[]) => fireEvent.change(input(), { target: { files } });
  const image = (name: string, bytes = 8) => new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' });

  it('is there in web mode only, beside Attach file', () => {
    const { unmount } = render(<Prompt />);
    expect(screen.queryByRole('button', { name: 'Photo from this device' })).toBeNull();
    expect(input()).toBeNull();
    unmount();
    web.on = true;
    render(<Prompt variant="pill" />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Attach file', 'Photo from this device']);
  });

  it('opens the file dialog for images; that click does not reach the host', () => {
    web.on = true;
    render(<Prompt />);
    expect(input().accept).toBe('image/png,image/jpeg,image/gif,image/webp');
    expect(input().multiple).toBe(true);
    const opened = vi.fn();
    input().addEventListener('click', opened);
    host.mockClear();
    fireEvent.click(button());
    expect(opened).toHaveBeenCalledTimes(1);
    expect(host).toHaveBeenCalledTimes(1); // the button's own click
  });

  it('attaches the images, and names one that has no name of its own', async () => {
    web.on = true;
    render(<Prompt />);
    choose(image('desk.jpg'), image('image.jpg', 9));
    expect(await screen.findByText('desk.jpg')).toBeTruthy();
    expect(screen.getByText(/^Photo \d+\.jpg$/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says why a file that is not an image, or is too large, is refused, and keeps the rest', async () => {
    web.on = true;
    render(<Prompt />);
    choose(new File(['x'], 'IMG_1.heic', { type: 'image/heic' }), new File(['x'], 'notes.txt', { type: 'text/plain' }), image('big.jpg', ATTACHMENT_LIMITS.imageBytes + 1), image('ok.jpg'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('big.jpg: images can be at most 5.0 MB'));
    const said = screen.getByRole('alert').textContent;
    expect(said).toContain('IMG_1.heic: only PNG, JPEG, GIF and WebP images can be attached.');
    expect(said).toContain('notes.txt: only PNG, JPEG, GIF and WebP images can be attached.');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('ok.jpg')]);
  });
});
