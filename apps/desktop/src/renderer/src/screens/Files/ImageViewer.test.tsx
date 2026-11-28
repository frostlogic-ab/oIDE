// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { files as mockFiles } from '../../lib/mock/scm';
import { setupMockApp } from '../SourceControl/testing';
import { ImageView, RasterImage } from './ImageViewer';

// jsdom has no canvas: the encoder hands back a tiny PNG.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
vi.mock('./imageEncode', async (orig) => ({ ...(await orig<typeof import('./imageEncode')>()), encodeImage: vi.fn(async () => PNG) }));

afterEach(cleanup);

const OIDE = '/Users/you/code/oide';

/** jsdom never decodes images: give the <img> a size and fire its load. */
function loadImage(name: string, width: number, height: number) {
  const img = screen.getByRole('img', { name }) as HTMLImageElement;
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  fireEvent.load(img);
  return img;
}

describe('Files image viewer', () => {
  it('shows a raster image with its size, zooms, and saves an edited copy or replaces the original', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    const onSaved = vi.fn();
    render(<RasterImage root={OIDE} path="assets/icon.png" onSaved={onSaved} />);
    const img = (await screen.findByRole('img', { name: 'icon.png' })) as HTMLImageElement;
    expect(img.src.startsWith('data:image/png;base64,iVBOR')).toBe(true);
    expect(invoke).toHaveBeenCalledWith('files.readImage', { root: OIDE, path: 'assets/icon.png' });
    loadImage('icon.png', 400, 200);
    expect(screen.getByTestId('image-size').textContent).toBe('400 × 200');

    fireEvent.click(screen.getByRole('button', { name: '100%' }));
    expect(screen.getByLabelText('Zoom').textContent).toBe('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByLabelText('Zoom').textContent).toBe('150%');

    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    const tools = screen.getByRole('complementary', { name: 'Image tools' });
    // Resize keeps the aspect ratio.
    fireEvent.change(within(tools).getByLabelText('Width'), { target: { value: '100' } });
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('50');
    expect(within(tools).getByLabelText('File name')).toHaveProperty('value', 'assets/icon-edited.png');
    await waitFor(() => expect(screen.getByTestId('image-estimate').textContent).toContain('100 × 50 · PNG · 12 B'));

    fireEvent.click(within(tools).getByRole('button', { name: 'Save copy' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('assets/icon-edited.png', false));
    expect(invoke).toHaveBeenCalledWith('files.writeImage', expect.objectContaining({ root: OIDE, path: 'assets/icon-edited.png', overwrite: false }));
    expect(mockFiles.get(OIDE)?.get('assets/icon-edited.png')).toBe(`base64:${btoa(String.fromCharCode(...PNG))}`);

    // The same name again is refused, and the error shows.
    fireEvent.click(within(tools).getByRole('button', { name: 'Save copy' }));
    expect(await within(tools).findByRole('alert')).toHaveProperty('textContent', expect.stringMatching(/already exists/));

    // Replacing asks once more first.
    fireEvent.click(within(tools).getByRole('button', { name: 'Replace original' }));
    fireEvent.click(within(tools).getByRole('button', { name: 'Replace icon.png?' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('assets/icon.png', true));
    expect(invoke).toHaveBeenCalledWith('files.writeImage', expect.objectContaining({ path: 'assets/icon.png', overwrite: true }));
  });

  it('converts: Optimize for web picks WebP and caps the size; ICO is capped at 256 px', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    render(<ImageView src="data:image/png;base64,AAAA" path="photo.png" root={OIDE} source="raster" bytes={1000} />);
    loadImage('photo.png', 4000, 3000);
    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    const tools = screen.getByRole('complementary', { name: 'Image tools' });
    fireEvent.click(within(tools).getByRole('button', { name: 'Optimize for web' }));
    expect((within(tools).getByLabelText('Width') as HTMLInputElement).value).toBe('1920');
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('1440');
    expect(within(tools).getByLabelText('File name')).toHaveProperty('value', 'photo.webp');
    expect(within(tools).queryByRole('button', { name: 'Replace original' })).toBeNull();
    await waitFor(() => expect(screen.getByTestId('image-estimate').textContent).toContain('WebP · 12 B (-99%)'));

    fireEvent.change(within(tools).getByLabelText('Save as'), { target: { value: 'ico' } });
    expect((within(tools).getByLabelText('Width') as HTMLInputElement).value).toBe('256');
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('192');
    expect(within(tools).getByLabelText('File name')).toHaveProperty('value', 'photo.ico');
  });

  it('crops with numbers and an aspect ratio, and draws SVG through <img> (never inline markup)', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><script>alert(1)</script></svg>';
    const { container } = render(<ImageView src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`} svgSource={source} path="logo.svg" root={OIDE} source="svg" />);
    expect(container.querySelector('script')).toBeNull();
    // A viewBox-only SVG gets 512 px on its long side.
    loadImage('logo.svg', 300, 150);
    expect(screen.getByTestId('image-size').textContent).toBe('512 × 256');
    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    const tools = screen.getByRole('complementary', { name: 'Image tools' });
    fireEvent.change(within(tools).getByLabelText('Aspect ratio'), { target: { value: '1:1' } });
    expect((within(tools).getByLabelText('W') as HTMLInputElement).value).toBe('256');
    expect((within(tools).getByLabelText('X') as HTMLInputElement).value).toBe('128');
    fireEvent.click(within(tools).getByRole('button', { name: 'Clear crop' }));
    expect((within(tools).getByLabelText('W') as HTMLInputElement).value).toBe('512');
    // An SVG is never replaced by a raster: only a copy (logo.png).
    expect(within(tools).getByLabelText('File name')).toHaveProperty('value', 'logo.png');
    expect(within(tools).queryByRole('button', { name: 'Replace original' })).toBeNull();
  });
});
