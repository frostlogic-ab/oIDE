/**
 * The Artifacts grid's internal drag (screen-artifacts.md › Folders › Drag and drop): what is being dragged, which
 * target is hovered, and the auto-open timer. Sources are artifact cards and folder tiles; targets are folder tiles,
 * breadcrumb segments, the "Up to <parent>" zone and the grid of the folder shown. Pure rules in `dragMove.ts`.
 */
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import type { ArtifactFolders } from '@oide/protocol';
import { ARTIFACTS_MIME, AUTO_OPEN_MS, isInternalDrag, movesOnto, parseDragItems, setDragChip, type DragItems } from './dragMove';

export interface DropTarget {
  /** Hovered by a drag it accepts: shows the accent outline. */
  over: boolean;
  props: {
    onDragEnter: (e: DragEvent<HTMLElement>) => void;
    onDragOver: (e: DragEvent<HTMLElement>) => void;
    onDragLeave: (e: DragEvent<HTMLElement>) => void;
    onDrop: (e: DragEvent<HTMLElement>) => void;
    'data-drop-over'?: 'true';
  };
}

export interface DragSourceProps {
  draggable: true;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
}

interface Options {
  lib: ArtifactFolders;
  /** A drop the rules accept (`movesOnto` is not null for it). */
  onMove: (items: DragItems, target: string | undefined) => void;
  /** A folder tile or breadcrumb segment hovered for `AUTO_OPEN_MS`. */
  onOpen: (target: string | undefined) => void;
}

export function useGridDrag({ lib, onMove, onOpen }: Options) {
  const [dragging, setDragging] = useState<DragItems | null>(null);
  /** The drag, synchronously (drag events come faster than renders). */
  const current = useRef<DragItems | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const timer = useRef<{ key: string; id: ReturnType<typeof setTimeout> } | null>(null);
  const libRef = useRef(lib);
  libRef.current = lib;
  const handlers = useRef({ onMove, onOpen });
  handlers.current = { onMove, onOpen };

  const stopTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current.id);
    timer.current = null;
  }, []);
  const end = useCallback(() => {
    current.current = null;
    setDragging(null);
    setOver(null);
    stopTimer();
  }, [stopTimer]);
  useEffect(() => stopTimer, [stopTimer]);

  /** A card or tile that drags `items`; `label` is the drag image's text (a title or "N items"). */
  const source = (items: DragItems, label: string): DragSourceProps => ({
    draggable: true,
    onDragStart: (e) => {
      e.stopPropagation();
      const dt = e.dataTransfer;
      if (dt) {
        dt.setData(ARTIFACTS_MIME, JSON.stringify(items));
        dt.effectAllowed = 'move';
        setDragChip(dt, label);
      }
      current.current = items;
      setDragging(items);
      // On the node itself: the card may leave the page (a folder opened under the drag) before the drag ends,
      // and React no longer hears events from a node that is gone.
      e.currentTarget.addEventListener('dragend', end, { once: true });
    },
  });

  /** The drag being hovered over, or null when it is not ours. */
  const itemsOf = (e: DragEvent<HTMLElement>): DragItems | null => (isInternalDrag(e.dataTransfer?.types) ? current.current : null);

  /**
   * A drop target for folder `target` (undefined: the root). `key` names it among the targets on screen; `autoOpen`
   * opens it after a hover (folder tiles and breadcrumb segments).
   */
  const target = (key: string, folder: string | undefined, autoOpen = false): DropTarget => {
    const hover = (e: DragEvent<HTMLElement>) => {
      const items = itemsOf(e);
      if (!items) return;
      // Ours, accepted or not: a target inside the grid never lets it through to the grid behind.
      e.preventDefault();
      e.stopPropagation();
      const ok = movesOnto(items, folder, libRef.current) !== null;
      e.dataTransfer.dropEffect = ok ? 'move' : 'none';
      if (!ok) {
        setOver((o) => (o === key ? null : o));
        if (timer.current?.key === key) stopTimer();
        return;
      }
      setOver(key);
      if (autoOpen && timer.current?.key !== key) {
        stopTimer();
        timer.current = {
          key,
          id: setTimeout(() => {
            timer.current = null;
            setOver(null);
            handlers.current.onOpen(folder);
          }, AUTO_OPEN_MS),
        };
      }
    };
    return {
      over: over === key,
      props: {
        onDragEnter: hover,
        onDragOver: hover,
        onDragLeave: (e) => {
          // Moving onto a child of the target is not leaving it.
          if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
          setOver((o) => (o === key ? null : o));
          if (timer.current?.key === key) stopTimer();
        },
        onDrop: (e) => {
          if (!isInternalDrag(e.dataTransfer?.types)) return;
          e.preventDefault();
          e.stopPropagation();
          const items = current.current ?? parseDragItems(e.dataTransfer.getData(ARTIFACTS_MIME));
          end();
          if (items && movesOnto(items, folder, libRef.current)) handlers.current.onMove(items, folder);
        },
        ...(over === key ? { 'data-drop-over': 'true' as const } : {}),
      },
    };
  };

  return { dragging, source, target, end };
}
