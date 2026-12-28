/**
 * The Assets tab of the Layers panel (screen-artifacts.md › Insert and Assets): the design's reusable
 * **Blocks** (elements marked `data-oide-block` on any of its HTML pages, `artifacts.designAssets`,
 * with the pending Make a block edits) each with a thumbnail, and its **Images**, each with its own
 * picture. Enter or a click on one inserts a copy at the selection (inside it when it can hold
 * elements, else after it; at the end of the page with nothing selected); dragging one onto the
 * preview inserts it where it is dropped. An inserted block is a plain copy (a note says so). Each
 * block's menu (`···`, or a right click on it, which adds Insert at selection on top): Rename, Stop
 * being a block (pending edits of its element, on whichever page it is) and Select original (on the
 * page shown). A right click on an image offers Insert at selection. While nothing can be inserted
 * (`blocked`) the rows are `aria-disabled` (not `disabled`), so they keep focus and their right-click
 * menu, which says why.
 *
 * A block's thumbnail is its page served with `?oide-map=off&oide-block=<name>` (main shows only
 * that element, the page's styles still applying) in a sandboxed frame, scaled down, decorative. An
 * image's thumbnail is the image itself, served from the design (`oide-artifact://<id>/<path>`), in
 * a sandboxed frame without scripts (the app's CSP keeps `img` to its own files).
 */
import { useEffect, useId, useState, type DragEvent } from 'react';
import type { DesignBlock } from '@oide/protocol';
import { Icon, Menu, cn, useContextMenu, type ContextMenuEntry, type MenuItem } from '@oide/ui';
import { invokeOr } from '../../lib/bridge';
import { useTouch } from '../../lib/phone';
import { trackContextMenuOpened } from '../../lib/telemetry';
import { blockNameTaken, cleanBlockName } from './useDesignEditing';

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
  /** The page the preview shows (Select original works there). */
  page?: string;
  /** Rename a block (`name`) or stop it being one (''); false: not done (the user was told why). */
  onBlock?: (block: DesignBlock, name: string) => boolean;
  /** Select the block's own element on the page shown. */
  onSelectBlock?: (block: DesignBlock) => void;
}

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export function AssetsPanel({ artifactId, blocks, images, savedBlocks, onInsertBlock, onInsertImage, onDrag, blocked, page, onBlock, onSelectBlock }: AssetsPanelProps) {
  /** By finger nothing is dragged: a row held opens its menu, a tap inserts. */
  const touch = useTouch();
  /** The block being renamed (its source). */
  const [renaming, setRenaming] = useState<string | null>(null);
  const blockItems = (b: DesignBlock): MenuItem[] => {
    const elsewhere = page !== undefined && b.file !== page;
    return [
      { id: 'rename', label: 'Rename', icon: 'pencil', disabled: !!blocked || !onBlock, ...(blocked ? { title: blocked } : {}), onSelect: () => setRenaming(b.src) },
      { id: 'unblock', label: 'Stop being a block', icon: 'close', disabled: !!blocked || !onBlock, ...(blocked ? { title: blocked } : {}), onSelect: () => onBlock?.(b, '') },
      {
        id: 'select',
        label: 'Select original',
        icon: 'frame',
        disabled: elsewhere || !onSelectBlock,
        ...(elsewhere ? { title: `It is on ${b.file}: open that page to select it.` } : {}),
        onSelect: () => onSelectBlock?.(b),
      },
    ];
  };
  /** Insert at selection: the row's click, on top of its right-click menu. */
  const insertItem = (run: () => void): MenuItem => ({ id: 'insert', label: 'Insert at selection', icon: 'plus', disabled: !!blocked, ...(blocked ? { title: blocked } : {}), onSelect: run });
  const assetMenu = useContextMenu<{ block: DesignBlock } | { image: string }>({ onOpen: (via) => trackContextMenuOpened('design_asset', via) });
  const assetMenuItems = (t: { block: DesignBlock } | { image: string } | undefined): ContextMenuEntry[] => {
    if (!t) return [];
    if ('image' in t) return [insertItem(() => onInsertImage(t.image))];
    return [insertItem(() => onInsertBlock(t.block)), { id: 'sep', separator: true }, ...blockItems(t.block)];
  };
  const menuOn = (t: { block: DesignBlock } | { image: string }) =>
    assetMenu.open && !!assetMenu.target && ('block' in t ? 'block' in assetMenu.target && assetMenu.target.block.src === t.block.src : 'image' in assetMenu.target && assetMenu.target.image === t.image);
  const drag = (e: DragEvent<HTMLElement>, item: { block: DesignBlock } | { image: string }) => {
    if (blocked) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData(ASSET_DRAG_TYPE, 'block' in item ? item.block.src : item.image);
    e.dataTransfer.effectAllowed = 'copy';
    onDrag(item);
  };
  const row = 'w-full touch:min-h-11 flex items-center gap-2 px-2 py-1.5 rounded-md border border-transparent text-left text-[12.5px] text-ink hover:bg-raised focus-visible:border-accent outline-none aria-disabled:opacity-60';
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
          <>
          <p className="m-0 px-1.5 pb-1 text-[11.5px] text-ink-3 leading-[1.45]">Inserting a block adds a copy: later changes to the block do not change its copies.</p>
          <ul aria-label="Blocks" className="m-0 p-0 list-none flex flex-col gap-1">
            {blocks.map((b) =>
              renaming === b.src ? (
                <li key={b.src}>
                  <BlockRename
                    block={b}
                    blocks={blocks}
                    onDone={(name, blur) => {
                      if (name === null || cleanBlockName(name) === b.name) return setRenaming(null);
                      // Enter keeps the field open when the name cannot be used; a click away gives up.
                      const done = !!cleanBlockName(name) && !!onBlock?.(b, name);
                      if (done || blur) setRenaming(null);
                    }}
                  />
                </li>
              ) : (
              <li key={b.src} className="group/block relative flex items-center">
                <button
                  type="button"
                  className={cn(row, menuOn({ block: b }) ? 'bg-selected' : 'bg-transparent')}
                  aria-disabled={blocked ? true : undefined}
                  aria-haspopup="menu"
                  draggable={!blocked && !touch}
                  onDragStart={(e) => drag(e, { block: b })}
                  onDragEnd={() => onDrag(null)}
                  onClick={() => !blocked && onInsertBlock(b)}
                  {...assetMenu.bind({ block: b })}
                  title={`Insert a copy of ${b.name} at the selection (Enter), or drag it onto the preview`}
                  aria-label={`${b.name}, block from ${b.file}`}
                >
                  <BlockThumb artifactId={artifactId} block={b} saved={savedBlocks.has(b.src)} />
                  <span className="flex-1 min-w-0 flex flex-col pr-6 touch:pr-11">
                    <span className="truncate">{b.name}</span>
                    <span className="truncate font-mono text-[11px] text-ink-3">{b.file}</span>
                  </span>
                </button>
                <span className="absolute right-1 opacity-0 group-hover/block:opacity-100 focus-within:opacity-100 touch:opacity-100" onKeyDown={(e) => e.stopPropagation()}>
                  <Menu
                    label={`Actions for the block ${b.name}`}
                    align="end"
                    portal
                    triggerClassName="w-6 h-6 px-0 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-raised hover:text-ink"
                    trigger={<Icon name="more" size={16} />}
                    items={blockItems(b)}
                  />
                </span>
              </li>
              ),
            )}
          </ul>
          </>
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
                  className={cn(row, menuOn({ image: i.path }) ? 'bg-selected' : 'bg-transparent')}
                  aria-disabled={blocked ? true : undefined}
                  aria-haspopup="menu"
                  draggable={!blocked && !touch}
                  onDragStart={(e) => drag(e, { image: i.path })}
                  onDragEnd={() => onDrag(null)}
                  onClick={() => !blocked && onInsertImage(i.path)}
                  {...assetMenu.bind({ image: i.path })}
                  title={`Insert ${i.path} at the selection (Enter), or drag it onto the preview`}
                >
                  <ImageThumb artifactId={artifactId} path={i.path} />
                  <span className="flex-1 min-w-0 truncate font-mono text-[11.5px]">{i.path}</span>
                  <span className="text-[11px] text-ink-3 shrink-0">{kb(i.size)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {assetMenu.menu(assetMenuItems, (t) => (t && 'block' in t ? `Actions for the block ${t.block.name}` : `Actions for ${t?.image ?? 'the asset'}`))}
    </div>
  );
}

/** Rename a block in place: Enter keeps the name (unless another block has it or it is empty), Esc or a click away gives up. */
function BlockRename({ block, blocks, onDone }: { block: DesignBlock; blocks: readonly DesignBlock[]; onDone: (name: string | null, blur?: boolean) => void }) {
  const [value, setValue] = useState(block.name);
  const id = useId();
  const taken = blockNameTaken(blocks, cleanBlockName(value), block.src);
  return (
    <div className="flex flex-col gap-1 px-2 py-1.5 rounded-md border border-accent bg-card">
      <label htmlFor={id} className="text-[11.5px] text-ink-3">
        Rename the block {block.name}
      </label>
      <input
        id={id}
        autoFocus
        value={value}
        maxLength={100}
        aria-invalid={!!taken}
        aria-describedby={taken ? `${id}-taken` : undefined}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            if (!taken) onDone(value);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onDone(null);
          }
        }}
        onBlur={() => onDone(taken ? null : value, true)}
        className="h-6 touch:min-h-11 px-1.5 rounded-sm border border-line-3 bg-chrome text-ink text-[12.5px] outline-none focus:border-accent"
      />
      {taken && (
        <span id={`${id}-taken`} role="alert" className="text-[11.5px] text-warn">
          “{cleanBlockName(value)}” is already a block (on {taken.file}).
        </span>
      )}
    </div>
  );
}

/** Where the design's files are served from (`oide-artifact://<id>`), or null while asked. */
function useDesignOrigin(artifactId: string): string | null {
  const [origin, setOrigin] = useState<{ id: string; at: string } | null>(null);
  useEffect(() => {
    let on = true;
    invokeOr('artifacts.previewUrl', { id: artifactId }, null)
      .then((r) => {
        const m = r?.url ? /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)\//i.exec(r.url) : null;
        if (on && m) setOrigin({ id: artifactId, at: m[1]! });
      })
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [artifactId]);
  return origin?.id === artifactId ? origin.at : null;
}

/** An image of the design as a 32×32 tile (decorative): the image itself, in a frame without scripts. */
function ImageThumb({ artifactId, path }: { artifactId: string; path: string }) {
  const origin = useDesignOrigin(artifactId);
  const url = origin ? `${origin}/${path.split('/').map(encodeURIComponent).join('/')}` : null;
  return (
    <span aria-hidden className="relative w-8 h-8 shrink-0 rounded-[4px] border border-line-3 overflow-hidden bg-chrome flex items-center justify-center">
      {url ? (
        <iframe title="" src={url} sandbox="" tabIndex={-1} loading="lazy" referrerPolicy="no-referrer" data-testid="image-thumb" className="absolute left-0 top-0 border-0 pointer-events-none origin-top-left" style={{ width: 128, height: 128, transform: 'scale(0.25)' }} />
      ) : (
        <Icon name="image" size={14} className="text-ink-3" />
      )}
    </span>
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
