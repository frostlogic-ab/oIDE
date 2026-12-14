// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { DesignBlock, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { trackContextMenuOpened } from '../../lib/telemetry';
import { AssetsPanel, type AssetsPanelProps } from './AssetsPanel';

vi.mock('../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../lib/telemetry')>()), trackContextMenuOpened: vi.fn() }));

const bridge: OideBridge = { invoke: (async () => null) as unknown as OideBridge['invoke'], on: (() => () => undefined) as OideBridge['on'], platform: 'win32' };
const card: DesignBlock = { name: 'Card', file: 'index.html', src: 'index.html:12:4', tag: 'div' };
const other: DesignBlock = { name: 'Hero', file: 'about.html', src: 'about.html:3:2', tag: 'section' };

function renderPanel(props: Partial<AssetsPanelProps> = {}) {
  const p = { onInsertBlock: vi.fn(), onInsertImage: vi.fn(), onBlock: vi.fn(() => true), onSelectBlock: vi.fn(), onDrag: vi.fn(), ...props };
  render(<AssetsPanel artifactId="d1" blocks={[card, other]} images={[{ path: 'img/logo.png', size: 2048 }]} savedBlocks={new Set()} page="index.html" {...p} />);
  return p;
}
const menu = () => screen.getByRole('menu');
const items = () => within(menu()).getAllByRole('menuitem') as HTMLButtonElement[];
const item = (name: string) => within(menu()).getByRole('menuitem', { name }) as HTMLButtonElement;

beforeEach(() => {
  installFallbackBridge(bridge);
  vi.mocked(trackContextMenuOpened).mockClear();
});
afterEach(cleanup);

describe('AssetsPanel right-click menus', () => {
  it('a block opens Insert at selection, then the ··· items; each does what the row or ··· does', () => {
    const p = renderPanel();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Card, block from index.html' }));
    expect(menu().getAttribute('aria-label')).toBe('Actions for the block Card');
    expect(items().map((i) => i.textContent)).toEqual(['Insert at selection', 'Rename', 'Stop being a block', 'Select original']);
    expect(trackContextMenuOpened).toHaveBeenCalledWith('design_asset', 'pointer');
    fireEvent.click(item('Insert at selection'));
    expect(p.onInsertBlock).toHaveBeenCalledWith(card);

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Card, block from index.html' }));
    fireEvent.click(item('Stop being a block'));
    expect(p.onBlock).toHaveBeenCalledWith(card, '');

    // From the keyboard (Shift+F10): another page's block cannot be selected here, and says where it is.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Hero, block from about.html' }), { key: 'F10', shiftKey: true });
    expect(item('Select original').disabled).toBe(true);
    expect(item('Select original').title).toBe('It is on about.html: open that page to select it.');
    expect(trackContextMenuOpened).toHaveBeenLastCalledWith('design_asset', 'key');
  });

  it('an image offers Insert at selection only', () => {
    const p = renderPanel();
    fireEvent.contextMenu(screen.getByRole('button', { name: /img\/logo\.png/ }));
    expect(menu().getAttribute('aria-label')).toBe('Actions for img/logo.png');
    expect(items().map((i) => i.textContent)).toEqual(['Insert at selection']);
    fireEvent.click(item('Insert at selection'));
    expect(p.onInsertImage).toHaveBeenCalledWith('img/logo.png');
  });

  it('while blocked, the rows keep their menu and its items say why they are disabled', () => {
    const blocked = 'Save or discard the code edits first.';
    const p = renderPanel({ blocked });
    const row = screen.getByRole('button', { name: 'Card, block from index.html' });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(row);
    expect(p.onInsertBlock).not.toHaveBeenCalled();

    fireEvent.contextMenu(row);
    for (const name of ['Insert at selection', 'Rename', 'Stop being a block']) {
      expect(item(name).disabled).toBe(true);
      expect(item(name).title).toBe(blocked);
    }
    // Select original changes nothing in the design, so it still works.
    fireEvent.click(item('Select original'));
    expect(p.onSelectBlock).toHaveBeenCalledWith(card);

    fireEvent.contextMenu(screen.getByRole('button', { name: /img\/logo\.png/ }));
    expect(item('Insert at selection').disabled).toBe(true);
  });
});
