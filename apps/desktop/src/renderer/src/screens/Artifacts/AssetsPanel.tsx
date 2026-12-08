/**
 * The Assets tab of the Layers panel (screen-artifacts.md › Insert and Assets): the design's reusable
 * **Blocks** (elements marked `data-oide-block` on any of its HTML pages, `artifacts.designAssets`,
 * with the pending Make a block edits) each with a thumbnail, and its **Images**. Enter or a click on
 * one inserts a copy at the selection (inside it when it can hold elements, else after it; at the end
 * of the page with nothing selected); dragging one onto the preview does the same.
 *
 * A block's thumbnail is its page served with `?oide-map=off&oide-block=<name>` (main shows only
 * that element, the page's styles still applying) in a sandboxed frame, scaled down, decorative.
 */
import { useEffect, useState, type DragEvent } from 'react';
import type { DesignBlock } from '@oide/protocol';
import { Icon, cn } from '@oide/ui';
import { invokeOr } from '../../lib/bridge';

/** What a drag from Assets carries (the preview's drop target reads it). */
export const ASSET_DRAG_TYPE = 'application/x-oide-design-asset';

export interface AssetsPanelProps {
  artifactId: string;
  /** null while main reads them. */
  blocks: DesignBlock[] | null;
  images: Array<{ path: string; size: number }> | null;
  /** The saved blocks (a pending one has no thumbnail yet). */
  savedBlocks: ReadonlySet<string>;
  onInsertBlock: (block: DesignBlock) => void;
  onInsertImage: (path: string) => void;
  /** A drag began (the preview shows where it can be dropped) or ended. */
  onDrag: (item: { block: DesignBlock } | { image: string } | null) => void;
  /** Why nothing can be inserted now. */
  blocked?: string;
}

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export function AssetsPanel({ artifactId, blocks, images, savedBlocks, onInsertBlock, onInsertImage, onDrag, blocked }: AssetsPanelProps) {
  const drag = (e: DragEvent<HTMLElement>, item: { block: DesignBlock } | { image: string }) => {
    if (blocked) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData(ASSET_DRAG_TYPE, 'block' in item ? item.block.src : item.image);
    e.dataTransfer.effectAllowed = 'copy';
    onDrag(item);
  };
  const row = 'w-full flex items-center gap-2 px-2 py-1.5 rounded-md border border-transparent text-left text-[12.5px] text-ink bg-transparent hover:bg-raised focus-visible:border-accent outline-none disabled:opacity-60';
  return (
    <div className="flex-1 min-h-0 overflow-auto py-1">
      {blocked && (
        <p role="note" className="m-0 px-3 py-2 border-b border-line text-[11.5px] text-ink-3">
          {blocked}
        </p>
      )}
      <section aria-labelledby={`${artifactId}-blocks`} className="px-1.5 pb-2">
        <h3 id={`${artifactId}-blocks`} className="m-0 px-1.5 pt-2 pb-1 text-[11.5px] font-semibold text-ink-2 uppercase tracking-[0.04em]">
          Blocks
        </h3>
        {!blocks ? (
          <p className="m-0 px-1.5 text-[12px] text-ink-3">Reading the design…</p>
        ) : !blocks.length ? (
          <p className="m-0 px-1.5 text-[12px] text-ink-3 leading-[1.5]">No blocks yet. Select an element and choose Make a block in the Design panel to reuse it on any page.</p>
        ) : (
          <ul aria-label="Blocks" className="m-0 p-0 list-none flex flex-col gap-1">
            {blocks.map((b) => (
              <li key={b.src}>
                <button
                  type="button"
                  className={row}
                  disabled={!!blocked}
                  draggable={!blocked}
                  onDragStart={(e) => drag(e, { block: b })}
                  onDragEnd={() => onDrag(null)}
                  onClick={() => onInsertBlock(b)}
                  title={`Insert a copy of ${b.name} at the selection (Enter), or drag it onto the preview`}
                  aria-label={`${b.name}, block from ${b.file}`}
                >
                  <BlockThumb artifactId={artifactId} block={b} saved={savedBlocks.has(b.src)} />
                  <span className="flex-1 min-w-0 flex flex-col">
                    <span className="truncate">{b.name}</span>
                    <span className="truncate font-mono text-[11px] text-ink-3">{b.file}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby={`${artifactId}-images`} className="px-1.5 pb-2 border-t border-line">
        <h3 id={`${artifactId}-images`} className="m-0 px-1.5 pt-2 pb-1 text-[11.5px] font-semibold text-ink-2 uppercase tracking-[0.04em]">
          Images
        </h3>
        {!images ? (
          <p className="m-0 px-1.5 text-[12px] text-ink-3">Reading the design…</p>
        ) : !images.length ? (
          <p className="m-0 px-1.5 text-[12px] text-ink-3 leading-[1.5]">No images yet. Insert › Image copies one into the design.</p>
        ) : (
          <ul aria-label="Images" className="m-0 p-0 list-none flex flex-col gap-0.5">
            {images.map((i) => (
              <li key={i.path}>
                <button
                  type="button"
                  className={row}
                  disabled={!!blocked}
                  draggable={!blocked}
                  onDragStart={(e) => drag(e, { image: i.path })}
                  onDragEnd={() => onDrag(null)}
                  onClick={() => onInsertImage(i.path)}
                  title={`Insert ${i.path} at the selection (Enter), or drag it onto the preview`}
                >
                  <Icon name="image" size={14} className="text-ink-3 shrink-0" />
                  <span className="flex-1 min-w-0 truncate font-mono text-[11.5px]">{i.path}</span>
                  <span className="text-[11px] text-ink-3 shrink-0">{kb(i.size)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** A block's page showing only that block, laid out 320 px wide and scaled to a 64×40 tile (decorative). */
function BlockThumb({ artifactId, block, saved }: { artifactId: string; block: DesignBlock; saved: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!saved) return;
    let on = true;
    invokeOr('artifacts.previewUrl', { id: artifactId, page: block.file }, null)
      .then((r) => {
        if (!on || !r?.url) return;
        const u = r.url.split('?')[0]!;
        setUrl(`${u}?oide-map=off&oide-block=${encodeURIComponent(block.name)}`);
      })
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [artifactId, block.file, block.name, saved]);
  return (
    <span aria-hidden className={cn('relative w-16 h-10 shrink-0 rounded-[4px] border border-line-3 overflow-hidden bg-white flex items-center justify-center')}>
      {url ? (
        <iframe title="" src={url} sandbox="allow-scripts" tabIndex={-1} loading="lazy" referrerPolicy="no-referrer" className="absolute left-0 top-0 border-0 pointer-events-none origin-top-left" style={{ width: 320, height: 200, transform: 'scale(0.2)' }} />
      ) : (
        <Icon name="frame" size={14} className="text-ink-4" />
      )}
    </span>
  );
}
