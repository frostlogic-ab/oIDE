// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { CARD_IMAGE_LIMITS, cardImagePath } from '@oide/protocol';
import { renderMarkdown } from '../../../lib/markdown';
import { bytesToBase64, imageFiles, insertImageMarkdown, readCardImage } from './cardImages';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

describe('card images in the renderer (kanban-boards.md › Images)', () => {
  it('puts an image on a line of its own at the cursor', () => {
    expect(insertImageMarkdown('', 0, '![S](p)')).toEqual({ text: '![S](p)\n', cursor: 8 });
    expect(insertImageMarkdown('Before after', 6, '![S](p)')).toEqual({ text: 'Before\n![S](p)\n after', cursor: 15 });
    expect(insertImageMarkdown('Line\n\nNext', 5, '![S](p)')).toEqual({ text: 'Line\n![S](p)\nNext', cursor: 12 });
  });

  it('reads a pasted PNG under its hash name, and refuses other files', async () => {
    const img = await readCardImage(new Blob([PNG], { type: 'image/png' }));
    expect(img).toEqual({ path: cardImagePath(PNG), data: bytesToBase64(PNG), url: `data:image/png;base64,${bytesToBase64(PNG)}` });
    expect(await readCardImage(new Blob(['<svg/>'], { type: 'image/svg+xml' }))).toMatch(/Only PNG, JPG, GIF, WEBP images/);
    // Too large and no canvas to shrink it here (jsdom): said, never sent.
    const big = new Uint8Array(CARD_IMAGE_LIMITS.bytes + 1);
    big.set(PNG);
    expect(await readCardImage(new Blob([big]))).toMatch(/larger than/);
    expect(imageFiles([new File(['x'], 'a.txt', { type: 'text/plain' }), new File([PNG], 'shot.png', { type: '' })] as unknown as FileList).map((f) => f.name)).toEqual(['shot.png']);
  });

  it('renders a card image from its data: URL, a missing one as its alt text, and leaves other images alone', () => {
    const path = cardImagePath(PNG)!;
    const url = `data:image/png;base64,${bytesToBase64(PNG)}`;
    const html = renderMarkdown(`![Login form](${path})\n\n![remote](https://example.com/x.png)`, { images: { [path]: url } });
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const imgs = [...doc.querySelectorAll('img')];
    expect(imgs.map((i) => [i.getAttribute('src'), i.getAttribute('alt'), i.dataset.cardImage ?? null])).toEqual([
      [url, 'Login form', path],
      ['https://example.com/x.png', 'remote', null],
    ]);
    const missing = new DOMParser().parseFromString(renderMarkdown(`![Login <b>form</b>](${path})`, { images: {} }), 'text/html');
    expect(missing.querySelector('img')).toBeNull();
    expect(missing.querySelector('.oide-md-image-missing')?.textContent).toBe('Login <b>form</b>');
    // Without card images (a doc artifact) nothing changes.
    expect(renderMarkdown(`![x](${path})`)).toContain(`src="${path}"`);
  });
});
