/**
 * Artifacts grid › folders (ADR 0053, screen-artifacts.md › Folders): the breadcrumb above the grid and the
 * folder tiles before the artifacts, with a tile's inline rename (New folder opens in it). Tiles drag, and tiles and
 * breadcrumb segments take drops (useGridDrag.ts).
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ARTIFACT_FOLDER_LIMITS, type ArtifactFolder } from '@oide/protocol';
import { Icon, cn, isContextMenuKey } from '@oide/ui';
import { artifactCount } from './folders';
import type { DragSourceProps, DropTarget } from './useGridDrag';

/** The accent outline of a drop target a drag hovers. */
export const DROP_OVER = 'outline-2 outline-accent -outline-offset-2';

/** `Artifacts › Clients › Acme`: every segment a button, the current folder last with `aria-current`. */
export function FolderBreadcrumb({
  path,
  searching,
  onGo,
  dropFor,
  menuFor,
}: {
  path: ArtifactFolder[];
  searching: boolean;
  onGo: (folderId: string | undefined) => void;
  /** A segment as a drop target (every one but the current folder): how things move up. */
  dropFor?: (folderId: string | undefined) => DropTarget;
  /** A folder segment's right-click menu (the folder's own, as on its tile: Delete folder… for the folder you are in). */
  menuFor?: (folder: ArtifactFolder) => { onContextMenu: (e: MouseEvent<Element>) => void; onKeyDown: (e: KeyboardEvent<Element>) => void };
}) {
  if (searching) {
    return (
      <nav aria-label="Folder" className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
        <Icon name="search" size={14} className="text-ink-3" />
        Results in all folders
      </nav>
    );
  }
  const steps: Array<{ id: string | undefined; name: string; folder?: ArtifactFolder }> = [{ id: undefined, name: 'Artifacts' }, ...path.map((f) => ({ id: f.id, name: f.name, folder: f }))];
  return (
    <nav aria-label="Folder" className="min-w-0">
      <ol className="m-0 -ml-1.5 p-0 list-none flex items-center gap-1 flex-wrap text-[12.5px]">
        {steps.map((s, i) => {
          const last = i === steps.length - 1;
          const drop = last ? undefined : dropFor?.(s.id);
          const menu = s.folder && menuFor ? menuFor(s.folder) : undefined;
          return (
            <li key={s.id ?? 'root'} className="flex items-center gap-1 min-w-0">
              {i > 0 && (
                <span aria-hidden="true" className="text-ink-4">
                  ›
                </span>
              )}
              <button
                type="button"
                aria-current={last ? 'page' : undefined}
                onClick={() => !last && onGo(s.id)}
                {...drop?.props}
                {...(menu
                  ? {
                      onContextMenu: (e: MouseEvent<HTMLButtonElement>) => {
                        e.preventDefault();
                        e.stopPropagation();
                        menu.onContextMenu(e);
                      },
                      onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
                        if (!isContextMenuKey(e)) return;
                        e.stopPropagation();
                        menu.onKeyDown(e);
                      },
                    }
                  : {})}
                className={cn('max-w-[220px] truncate h-6 touch:h-11 touch:min-w-11 px-1.5 rounded-md border-0 bg-transparent', last ? 'text-ink font-medium' : 'text-ink-3 hover:text-ink hover:bg-raised', drop?.over && cn(DROP_OVER, 'text-ink bg-raised'))}
              >
                {s.name}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

interface FolderTileProps {
  folder: ArtifactFolder;
  /** Artifacts in it and below that match the filters. */
  count: number;
  selected: boolean;
  renaming: boolean;
  /** A click (with its Ctrl/Cmd and Shift keys, for selecting several), or a right-click or the Menu key (none). */
  onSelect: (e?: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => void;
  onOpen: () => void;
  /** Save a new name: resolves to why it was refused, or null once saved (or unchanged). */
  onRename: (name: string) => Promise<string | null>;
  onCancelRename: () => void;
  /** Its right-click menu (`useContextMenu().bind(folder)`); the Menu key and Shift+F10 open it too. */
  menu?: { onContextMenu: (e: MouseEvent<Element>) => void; onKeyDown: (e: KeyboardEvent<Element>) => void };
  /** F2 on the focused tile. */
  onRenameKey?: () => void;
  /** Delete on the focused tile. */
  onDeleteKey?: () => void;
  /** Dragging the tile (a folder moves into another one, or up). */
  drag?: DragSourceProps;
  /** The tile as a drop target. */
  drop?: DropTarget;
  /** Touch and phone: room at the right end for the "…" button or the check the grid lays over it. */
  roomRight?: boolean;
  /** Select (touch) is on: a click or Enter picks the tile, and nothing opens it. */
  selecting?: boolean;
}

const TILE = 'flex items-center gap-3 h-[60px] touch:h-auto touch:min-h-[60px] px-3 rounded-xl border text-left text-ink box-border';

/**
 * A folder: double-click or Enter opens it; a click selects it (Ctrl/Cmd and Shift select several); F2 renames, Delete
 * asks to delete, right-click has the rest. On touch a tap opens it (`onSelect` of index.tsx decides).
 */
export function FolderTile({ folder, count, selected, renaming, onSelect, onOpen, onRename, onCancelRename, menu, onRenameKey, onDeleteKey, drag, drop, roomRight, selecting }: FolderTileProps) {
  const ref = useRef<HTMLButtonElement>(null);
  // Back on the tile once a rename ends, so the keyboard stays where it was.
  const wasRenaming = useRef(renaming);
  useEffect(() => {
    if (wasRenaming.current && !renaming) ref.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);

  const label = (
    <>
      <Icon name="folder" size={22} className="text-ink-3 shrink-0" />
      <span className="flex flex-col gap-[2px] min-w-0">
        <span className="font-semibold truncate" title={folder.name}>
          {folder.name}
        </span>
        <span className="text-[12px] text-ink-3">{artifactCount(count)}</span>
      </span>
    </>
  );

  if (renaming) {
    return (
      <div className={cn(TILE, 'border-accent bg-card touch:py-2')} data-folder-id={folder.id}>
        <Icon name="folder" size={22} className="text-ink-3 shrink-0" />
        <FolderNameField name={folder.name} onSave={onRename} onCancel={onCancelRename} />
      </div>
    );
  }
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={selected}
      aria-selected={selected}
      aria-label={`${folder.name}, folder, ${artifactCount(count)}`}
      data-folder-id={folder.id}
      onClick={(e) => onSelect(e)}
      onDoubleClick={selecting ? undefined : onOpen}
      onContextMenu={(e) => {
        // The grid's own menu (New artifact…, New folder) is for empty space only.
        e.stopPropagation();
        onSelect();
        menu?.onContextMenu(e);
      }}
      onKeyDown={(e) => {
        const run = e.key === 'Enter' && !selecting ? onOpen : e.key === 'F2' ? onRenameKey : e.key === 'Delete' ? onDeleteKey : undefined;
        if (run) {
          e.preventDefault();
          e.stopPropagation();
          run();
          return;
        }
        if (menu && isContextMenuKey(e)) {
          e.stopPropagation();
          onSelect();
          menu.onKeyDown(e);
        }
      }}
      {...drag}
      {...drop?.props}
      className={cn(TILE, 'min-w-0', roomRight && 'pr-12', selected ? 'border-accent bg-selected' : 'border-line-2 bg-card hover:border-line-hover', drop?.over && DROP_OVER)}
    >
      {label}
    </button>
  );
}

/** The inline name field: Enter saves, Esc cancels, leaving it saves a valid name; an empty name is refused. */
function FolderNameField({ name, onSave, onCancel }: { name: string; onSave: (name: string) => Promise<string | null>; onCancel: () => void }) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  /** A save in flight or done: a blur on the way out does not save twice. */
  const busy = useRef(false);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const save = async () => {
    if (busy.current) return;
    const next = value.trim();
    if (!next) return setError('Give the folder a name.');
    busy.current = true;
    const why = await onSave(next);
    busy.current = false;
    if (why) {
      setError(why);
      input.current?.focus();
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      busy.current = true;
      onCancel();
    }
  };
  return (
    <span className="flex flex-col gap-[2px] min-w-0 flex-1">
      <input
        ref={input}
        aria-label="Folder name"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        value={value}
        maxLength={ARTIFACT_FOLDER_LIMITS.name}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          // Leaving the field keeps a valid name and drops an empty one (the folder keeps its name).
          if (busy.current) return;
          if (value.trim()) void save();
          else onCancel();
        }}
        className="h-6 touch:h-11 w-full min-w-0 px-1.5 rounded-md border border-line-3 bg-ground text-ink text-[13px] font-semibold outline-none focus:border-accent"
      />
      {error ? (
        <span id={errorId} role="alert" className="text-[11.5px] text-bad truncate" title={error}>
          {error}
        </span>
      ) : (
        <span className="text-[11.5px] text-ink-3 touch:hidden">Enter to save, Esc to cancel</span>
      )}
    </span>
  );
}
