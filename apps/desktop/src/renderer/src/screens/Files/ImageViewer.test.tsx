// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { files as mockFiles } from '../../lib/mock/scm';
import { setupMockApp } from '../SourceControl/testing';
import { ImageView, RasterImage } from './ImageViewer';

// jsdom has no canvas: the encoder hands back a tiny PNG.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
vi.mock('./imageEncode', async (orig) => ({
  ...(await orig<typeof import('./imageEncode')>()),
  encodeImage: vi.fn(async () => PNG),
}));

afterEach(cleanup);

const OIDE = '/Users/you/code/oide';

/** jsdom never decodes images: give the <img> a size and fire its load. */
function loadImage(name: string, width: number, height: number) {
  const img = screen.getByAltText(name) as HTMLImageElement;
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  fireEvent.load(img);
  return img;
}

describe('Files image viewer', () => {
  it('shows a raster image with its size, zooms, and saves an edited copy or replaces the original', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    const onSaved = vi.fn();
    const onEdit = vi.fn();
    render(<RasterImage root={OIDE} path="assets/icon.png" onSaved={onSaved} onEdit={onEdit} />);
    const img = (await screen.findByRole('img', { name: 'icon.png' })) as HTMLImageElement;
    // A blob: URL of the bytes (a data: URL where blob URLs are missing).
    expect(img.src).toMatch(/^(blob:|data:image\/png;base64,iVBOR)/);
    expect(invoke).toHaveBeenCalledWith('files.readImage', { root: OIDE, path: 'assets/icon.png' });
    loadImage('icon.png', 400, 200);
    expect(screen.getByTestId('image-size').textContent).toBe('400 × 200');

    fireEvent.click(screen.getByRole('button', { name: '100%' }));
    expect(screen.getByLabelText('Zoom').textContent).toBe('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByLabelText('Zoom').textContent).toBe('150%');

    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    // Opening the tools is editing: a preview tab is kept open.
    expect(onEdit).toHaveBeenCalledTimes(1);
    const tools = screen.getByRole('complementary', { name: 'Image tools' });
    // Resize keeps the aspect ratio.
    fireEvent.change(within(tools).getByLabelText('Width'), { target: { value: '100' } });
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('50');
    expect(within(tools).getByLabelText('File name')).toHaveProperty('value', 'assets/icon-edited.png');
    await waitFor(() =>
      expect(screen.getByTestId('image-estimate').textContent).toContain('100 × 50 · PNG · 12 B'),
    );

    fireEvent.click(within(tools).getByRole('button', { name: 'Save copy' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('assets/icon-edited.png', false));
    expect(invoke).toHaveBeenCalledWith(
      'files.writeImage',
      expect.objectContaining({ root: OIDE, path: 'assets/icon-edited.png', overwrite: false }),
    );
    expect(mockFiles.get(OIDE)?.get('assets/icon-edited.png')).toBe(
      `base64:${btoa(String.fromCharCode(...PNG))}`,
    );

    // Again: the suggested name is taken, so the next one is used.
    fireEvent.click(within(tools).getByRole('button', { name: 'Save copy' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('assets/icon-edited-2.png', false));
    await waitFor(() =>
      expect(within(tools).getByRole('button', { name: 'Save copy' })).toHaveProperty('disabled', false),
    );
    fireEvent.click(within(tools).getByRole('button', { name: 'Save copy' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('assets/icon-edited-3.png', false));
    await waitFor(() =>
      expect(within(tools).getByRole('button', { name: 'Save copy' })).toHaveProperty('disabled', false),
    );
    // A name the user typed is never changed: a taken one is refused, and the error shows.
    fireEvent.change(within(tools).getByLabelText('File name'), { target: { value: 'assets/icon.png' } });
    fireEvent.click(within(tools).getByRole('button', { name: 'Save copy' }));
    expect(await within(tools).findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringMatching(/already exists/),
    );

    // Replacing asks once more first.
    fireEvent.click(within(tools).getByRole('button', { name: 'Replace original' }));
    fireEvent.click(within(tools).getByRole('button', { name: 'Replace icon.png?' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('assets/icon.png', true));
    expect(invoke).toHaveBeenCalledWith(
      'files.writeImage',
      expect.objectContaining({ path: 'assets/icon.png', overwrite: true }),
    );
  });

  it('converts: Optimize for web picks WebP and caps the size; ICO is capped at 256 px', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    render(
      <ImageView
        src="data:image/png;base64,AAAA"
        path="photo.png"
        root={OIDE}
        source="raster"
        bytes={1000}
      />,
    );
    loadImage('photo.png', 4000, 3000);
    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    const tools = screen.getByRole('complementary', { name: 'Image tools' });
    fireEvent.click(within(tools).getByRole('button', { name: 'Optimize for web' }));
    expect((within(tools).getByLabelText('Width') as HTMLInputElement).value).toBe('1920');
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('1440');
    expect(within(tools).getByLabelText('File name')).toHaveProperty('value', 'photo.webp');
    expect(within(tools).queryByRole('button', { name: 'Replace original' })).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId('image-estimate').textContent).toContain('WebP · 12 B (-99%)'),
    );

    fireEvent.change(within(tools).getByLabelText('Save as'), { target: { value: 'ico' } });
    expect((within(tools).getByLabelText('Width') as HTMLInputElement).value).toBe('256');
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('192');
    expect(within(tools).getByLabelText('File name')).toHaveProperty('value', 'photo.ico');

    // The kept aspect ratio still follows a later crop (no stretched result).
    fireEvent.change(within(tools).getByLabelText('Save as'), { target: { value: 'webp' } });
    fireEvent.change(within(tools).getByLabelText('Aspect ratio'), { target: { value: '1:1' } });
    expect((within(tools).getByLabelText('Width') as HTMLInputElement).value).toBe('256');
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('256');
    fireEvent.click(within(tools).getByRole('button', { name: '50%' }));
    fireEvent.change(within(tools).getByLabelText('Aspect ratio'), { target: { value: '16:9' } });
    expect((within(tools).getByLabelText('Width') as HTMLInputElement).value).toBe('1500');
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('844');
  });

  it('crops with numbers and an aspect ratio, and draws SVG through <img> (never inline markup)', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><script>alert(1)</script></svg>';
    const { container } = render(
      <ImageView
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`}
        svgSource={source}
        path="logo.svg"
        root={OIDE}
        source="svg"
      />,
    );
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

describe('Files image tools, edge cases', () => {
  it('numbers the default name when it is taken, and fits ICO without overshooting 256', async () => {
    const { invoke } = await setupMockApp({ screen: 'files', params: {} });
    mockFiles.get(OIDE)!.set('pic-edited.png', 'base64:AAAA');
    render(<ImageView src="data:image/png;base64,AAAA" path="pic.png" root={OIDE} source="raster" />);
    loadImage('pic.png', 1002, 3000);
    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    const tools = screen.getByRole('complementary', { name: 'Image tools' });
    fireEvent.click(within(tools).getByRole('button', { name: '50%' }));
    fireEvent.click(within(tools).getByRole('button', { name: 'Save copy' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        'files.writeImage',
        expect.objectContaining({ path: 'pic-edited-2.png' }),
      ),
    );
    expect(mockFiles.get(OIDE)!.has('pic-edited-2.png')).toBe(true);

    fireEvent.change(within(tools).getByLabelText('Save as'), { target: { value: 'ico' } });
    expect((within(tools).getByLabelText('Height') as HTMLInputElement).value).toBe('256');
    expect(Number((within(tools).getByLabelText('Width') as HTMLInputElement).value)).toBeLessThanOrEqual(
      256,
    );
    expect(within(tools).queryByText(/An icon is at most/)).toBeNull();
  });

  it('keeps the tools and their settings while an edited SVG is broken', async () => {
    await setupMockApp({ screen: 'files', params: {} });
    const good = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>';
    const { rerender } = render(
      <ImageView src="data:image/svg+xml,good" svgSource={good} path="a.svg" root={OIDE} source="svg" />,
    );
    loadImage('a.svg', 100, 100);
    fireEvent.click(screen.getByRole('button', { name: 'Edit image' }));
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '40' } });
    rerender(
      <ImageView src="data:image/svg+xml,bad" svgSource="<svg" path="a.svg" root={OIDE} source="svg" />,
    );
    fireEvent.error(screen.getByAltText('a.svg'));
    expect(screen.getByRole('alert').textContent).toMatch(/has an error/);
    const tools = screen.getByRole('complementary', { name: 'Image tools' });
    expect((within(tools).getByLabelText('Width') as HTMLInputElement).value).toBe('40');
    expect(within(tools).getByRole('button', { name: 'Save copy' })).toHaveProperty('disabled', true);
    rerender(
      <ImageView src="data:image/svg+xml,good2" svgSource={good} path="a.svg" root={OIDE} source="svg" />,
    );
    loadImage('a.svg', 100, 100);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(within(tools).getByRole('button', { name: 'Save copy' })).toHaveProperty('disabled', false);
  });
});
