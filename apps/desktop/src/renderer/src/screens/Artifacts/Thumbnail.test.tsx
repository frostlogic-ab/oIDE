// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { ArtifactMeta, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { ArtifactThumbnail, clearThumbnailCache, hasThumbnail } from './Thumbnail';

const now = Date.now();
const meta = (id: string, kind: ArtifactMeta['kind'], extra: Partial<ArtifactMeta> = {}) =>
  ArtifactMeta.parse({ id, slug: id, title: `T ${id}`, kind, location: 'app-data', version: 1, entry: 'x', createdAt: now, updatedAt: now, ...extra });

const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';
let snapshot = true;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  const { id } = input as { id: string };
  if (command === 'artifacts.thumbnail') {
    if (id.startsWith('d')) return snapshot ? { type: 'image', url: JPEG, version: 1 } : { type: 'none' };
    return { type: 'text', truncated: false, version: 1, content: id === 'w1' ? '{"elements":[{"type":"rectangle","x":0,"y":0,"width":10,"height":10}]}' : '# Retry policy\n\nBack off with jitter.' };
  }
  throw new Error(`[not_implemented] ${command}`);
});

beforeEach(() => {
  snapshot = true;
  invoke.mockClear();
  clearThumbnailCache();
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: (() => () => {}) as OideBridge['on'], platform: 'win32' });
});
afterEach(cleanup);

const placeholder = <span data-testid="placeholder" />;

describe('ArtifactThumbnail', () => {
  it('shows the snapshot main took of a design as an image, never a live frame', async () => {
    const { container, queryByTestId } = render(<ArtifactThumbnail meta={meta('d1', 'design')} placeholder={placeholder} className="h-[120px]" />);
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(JPEG));
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('');
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    expect(queryByTestId('placeholder')).toBeNull();
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['artifacts.thumbnail']);
  });

  it('asks main once per version: another card (or coming back to the grid) reuses it', async () => {
    const a = render(<ArtifactThumbnail meta={meta('d1', 'design')} placeholder={placeholder} />);
    await waitFor(() => expect(a.container.querySelector('img')).toBeTruthy());
    a.unmount();
    const b = render(<ArtifactThumbnail meta={meta('d1', 'design')} placeholder={placeholder} />);
    expect(b.container.querySelector('img')?.getAttribute('src')).toBe(JPEG);
    expect(invoke).toHaveBeenCalledTimes(1);
    b.rerender(<ArtifactThumbnail meta={meta('d1', 'design', { version: 2, updatedAt: now + 1 })} placeholder={placeholder} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  });

  it('keeps the placeholder when main has no snapshot', async () => {
    snapshot = false;
    const { container, findByTestId } = render(<ArtifactThumbnail meta={meta('d1', 'design')} placeholder={placeholder} />);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(await findByTestId('placeholder')).toBeTruthy();
    expect(container.querySelector('iframe, img')).toBeNull();
  });

  it('renders a doc and a whiteboard from what main sends', async () => {
    const doc = render(<ArtifactThumbnail meta={meta('m1', 'doc')} placeholder={placeholder} />);
    await waitFor(() => expect(doc.container.querySelector('h1')?.textContent).toBe('Retry policy'));
    const board = render(<ArtifactThumbnail meta={meta('w1', 'whiteboard')} placeholder={placeholder} />);
    await waitFor(() => expect(board.container.querySelector('svg rect')).toBeTruthy());
    expect(invoke.mock.calls.every((c) => c[0] === 'artifacts.thumbnail')).toBe(true);
  });

  it('shows the placeholder for an artifact with nothing to show yet', () => {
    for (const m of [meta('a', 'design', { version: 0 }), meta('b', 'design', { brokenImport: true }), meta('c', 'doc', { retrieval: { status: 'retrieving', trigger: 'import', startedAt: now } })]) {
      expect(hasThumbnail(m)).toBe(false);
    }
    const { getByTestId } = render(<ArtifactThumbnail meta={meta('a', 'design', { version: 0 })} placeholder={placeholder} />);
    expect(getByTestId('placeholder')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });
});
