import { lazy, Suspense, useCallback, useRef, useState, type ClipboardEvent, type DOMAttributes, type DragEvent, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { ATTACHMENT_LIMITS, IMAGE_MEDIA_TYPES, type ImageAttachment, type MessageAttachment, type PickedAttachments, type SketchSurface } from '@oide/protocol';
import { Dialog, Icon, Spinner } from '@oide/ui';
import { attachmentBytes, attachmentName, formatSize, imageSrc, isImageType, readImage, rejectedMessages, withinLimits } from '../lib/attachments';
import { ipcErrorMessage, oide } from '../lib/bridge';
import type { SketchScene } from '../lib/sketch';
import { isWebMode } from '../lib/web/bridge';

/** The Sketch canvas: a lazy chunk, so Excalidraw loads only when someone opens it. */
const SketchDialog = lazy(() => import('./SketchDialog'));

let nextKey = 0;

export interface AttachmentsState {
  items: Array<{ key: string; attachment: MessageAttachment }>;
  attachments: MessageAttachment[];
  /** The last refusal(s), shown under the input; cleared by the next add or remove. */
  error: string | null;
  dragging: boolean;
  busy: boolean;
  add(incoming: readonly MessageAttachment[], extraErrors?: string[]): void;
  /**
   * Pasted or dropped files: images are read here, other files go through preload (main registers their paths).
   * `photos`: picked with Photo from this device, where anything but an image is refused with the reason.
   */
  addFiles(files: readonly File[], from?: 'photos'): Promise<void>;
  /** Attach file: the native multi-file picker (`dialog.pickFiles`). */
  pick(): Promise<void>;
  remove(key: string): void;
  clear(): void;
  /**
   * Excalidraw scenes of the sketch attachments, by item key: in memory only, for Edit sketch.
   * Removing the attachment (or clearing the message) forgets its scene.
   */
  sketches: Readonly<Record<string, SketchScene>>;
  /** The Sketch dialog: open for a new sketch (`key: null`) or to edit the sketch with that key; `null` when closed. */
  sketching: { key: string | null } | null;
  openSketch(key?: string | null): void;
  closeSketch(): void;
  /**
   * Adds a sketch's image, or replaces the image at `replaceKey` (Edit sketch), and keeps its scene.
   * Returns the refusal for the user (limits), or `null` when it was attached.
   */
  putSketch(image: ImageAttachment, scene: SketchScene, replaceKey?: string | null): string | null;
  dismissError(): void;
  onPaste(e: ClipboardEvent<HTMLElement>): void;
  dropProps: {
    onDragEnter(e: DragEvent<HTMLElement>): void;
    onDragOver(e: DragEvent<HTMLElement>): void;
    onDragLeave(e: DragEvent<HTMLElement>): void;
    onDrop(e: DragEvent<HTMLElement>): void;
  };
}

const hasFiles = (e: DragEvent<HTMLElement>) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

/** "<name> is not an image: …" for an input that takes images only. */
export const notAnImage = (name: string) => `${name} is not an image: only screenshots, mock-ups and sketches can be attached here.`;

/**
 * Paste, drop and Attach file for one prompt input. `imagesOnly` (New artifact › Start from): other
 * files are refused with a line each instead of attached by path. `initial`: the attachments (and their
 * sketch scenes) to start with, read once on mount (a kept draft coming back).
 */
export function useAttachments({
  disabled = false,
  imagesOnly = false,
  initial,
}: {
  disabled?: boolean;
  imagesOnly?: boolean;
  initial?: { items: ReadonlyArray<{ key: string; attachment: MessageAttachment }>; sketches: Readonly<Record<string, SketchScene>> };
} = {}): AttachmentsState {
  const [items, setItems] = useState<AttachmentsState['items']>(() => [...(initial?.items ?? [])]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sketches, setSketches] = useState<Record<string, SketchScene>>(() => ({ ...(initial?.sketches ?? {}) }));
  const [sketching, setSketching] = useState<AttachmentsState['sketching']>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const depth = useRef(0);
  /** Bumped by `clear`: a paste, drop or pick still being read when the message is sent or the form reset is dropped. */
  const generation = useRef(0);

  const add = useCallback((all: readonly MessageAttachment[], extraErrors: string[] = []) => {
    const incoming = imagesOnly ? all.filter((a) => a.kind === 'image') : all;
    const refused = imagesOnly ? all.filter((a) => a.kind !== 'image').map((a) => notAnImage(attachmentName(a))) : [];
    const { added, errors } = withinLimits(
      itemsRef.current.map((i) => i.attachment),
      incoming,
    );
    const next = [...itemsRef.current, ...added.map((attachment) => ({ key: `att-${++nextKey}`, attachment }))];
    itemsRef.current = next;
    setItems(next);
    const lines = [...extraErrors, ...refused, ...errors];
    setError(lines.length ? lines.join(' ') : null);
  }, [imagesOnly]);

  const fromMain = useCallback((r: PickedAttachments) => add(r.attachments, rejectedMessages(r.rejected)), [add]);

  const addFiles = useCallback(
    async (files: readonly File[], from?: 'photos') => {
      if (disabled || !files.length) return;
      const gen = generation.current;
      setBusy(true);
      try {
        const images: MessageAttachment[] = [];
        const errors: string[] = [];
        const others: File[] = [];
        for (const f of files) {
          if (from === 'photos' || isImageType(f.type)) {
            try {
              images.push(await readImage(f, from === 'photos' ? 'Photo' : undefined));
            } catch (err) {
              errors.push((err as Error).message);
            }
          } else if (imagesOnly) errors.push(notAnImage(f.name || 'That file'));
          else others.push(f);
        }
        let picked: PickedAttachments = { attachments: [], rejected: [] };
        if (others.length) {
          const bridge = typeof window !== 'undefined' ? window.oide : undefined;
          if (bridge?.attachDropped) picked = await bridge.attachDropped(others);
          else errors.push('Dropping files other than images needs the desktop app; use Attach file instead.');
          // A File without a path (made by the page, or a virtual file) is skipped by preload.
          const missing = others.length - picked.attachments.length - picked.rejected.length;
          if (bridge?.attachDropped && missing > 0) errors.push(`${missing === 1 ? 'One item' : `${missing} items`} could not be attached (not a file on this computer).`);
        }
        if (gen !== generation.current) return;
        add([...images, ...picked.attachments], [...errors, ...rejectedMessages(picked.rejected)]);
      } catch (err) {
        if (gen === generation.current) setError(ipcErrorMessage(err));
      } finally {
        setBusy(false);
      }
    },
    [add, disabled, imagesOnly],
  );

  const pick = useCallback(async () => {
    if (disabled) return;
    const gen = generation.current;
    setBusy(true);
    try {
      const picked = await oide.invoke('dialog.pickFiles', { title: imagesOnly ? 'Add images' : 'Attach files' });
      if (gen === generation.current) fromMain(picked);
    } catch (err) {
      setError(`Could not attach: ${ipcErrorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  }, [disabled, fromMain, imagesOnly]);

  const remove = useCallback((key: string) => {
    const next = itemsRef.current.filter((i) => i.key !== key);
    itemsRef.current = next;
    setItems(next);
    setError(null);
    setSketches((s) => {
      if (!(key in s)) return s;
      const rest = { ...s };
      delete rest[key];
      return rest;
    });
  }, []);

  const clear = useCallback(() => {
    generation.current++;
    itemsRef.current = [];
    setItems([]);
    setError(null);
    setSketches({});
  }, []);

  const putSketch = useCallback((image: ImageAttachment, scene: SketchScene, replaceKey?: string | null): string | null => {
    const replacing = replaceKey ? itemsRef.current.some((i) => i.key === replaceKey) : false;
    const others = itemsRef.current.filter((i) => !replacing || i.key !== replaceKey).map((i) => i.attachment);
    const { added, errors } = withinLimits(others, [image]);
    if (errors.length) return errors.join(' ');
    // Nothing added and no refusal: the same image is already attached (an unchanged copy of a sketch).
    const key = replacing ? replaceKey! : `att-${++nextKey}`;
    if (added.length) {
      const next = replacing
        ? itemsRef.current.map((i) => (i.key === key ? { key, attachment: image } : i))
        : [...itemsRef.current, { key, attachment: image }];
      itemsRef.current = next;
      setItems(next);
      setSketches((s) => ({ ...s, [key]: scene }));
    }
    setError(null);
    return null;
  }, []);

  const onPaste = (e: ClipboardEvent<HTMLElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return; // plain text paste: let the input handle it
    e.preventDefault();
    void addFiles(files);
  };

  const dropProps: AttachmentsState['dropProps'] = {
    onDragEnter: (e) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      setDragging(true);
    },
    onDragOver: (e) => {
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: () => {
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(false);
    },
    onDrop: (e) => {
      depth.current = 0;
      setDragging(false);
      if (disabled || !hasFiles(e)) return;
      e.preventDefault();
      void addFiles(Array.from(e.dataTransfer.files));
    },
  };

  return {
    items,
    attachments: items.map((i) => i.attachment),
    error,
    dragging,
    busy,
    add,
    addFiles,
    pick,
    remove,
    clear,
    sketches,
    sketching,
    openSketch: (key = null) => setSketching({ key }),
    closeSketch: () => setSketching(null),
    putSketch,
    dismissError: () => setError(null),
    onPaste,
    dropProps,
  };
}

const PILL = 'h-[26px] touch:h-11 touch:rounded-[22px] gap-1.5 px-2.5 rounded-[13px] border border-dashed border-line-hover text-[12px] hover:border-ink-4';
const ICON = 'touch:w-11 touch:h-11 rounded-[7px] border border-line-3 hover:bg-raised';

/**
 * Paperclip button that opens the native picker. `pill`: the Spawn context row's dashed "Attach file"
 * pill; `label` changes its text (Plan with an agent: "Add image"). In web mode that picker shows the server's
 * files, so Photo from this device sits beside it.
 */
export function AttachFileButton({
  state,
  disabled,
  size = 30,
  variant = 'icon',
  label = 'Attach file',
}: {
  state: AttachmentsState;
  disabled?: boolean;
  size?: 28 | 30;
  variant?: 'icon' | 'pill';
  label?: string;
}) {
  const common = 'shrink-0 inline-flex items-center justify-center bg-transparent text-ink-2 hover:text-ink disabled:opacity-50';
  const look = `${common} ${variant === 'pill' ? PILL : `${ICON} ${size === 30 ? 'w-[30px] h-[30px]' : 'w-7 h-7'}`}`;
  return (
    <>
      <button
        type="button"
        aria-label={variant === 'icon' ? label : undefined}
        title="Attach file (or paste a screenshot, or drop files here)"
        disabled={disabled || state.busy}
        onClick={() => void state.pick()}
        className={look}
      >
        <Icon name="paperclip" size={variant === 'pill' ? 13 : 15} />
        {variant === 'pill' && label}
      </button>
      {isWebMode() && <DevicePhotoButton state={state} disabled={disabled} variant={variant} className={look} />}
    </>
  );
}

const PHOTO_LABEL = 'Photo from this device';

/**
 * Web mode: images from the phone or computer the browser runs on, the camera included, read in the page as a pasted
 * image is. `accept` names the types an agent takes: an iPhone then gives its own photos (HEIC) as JPEG.
 */
function DevicePhotoButton({ state, disabled, variant, className }: { state: AttachmentsState; disabled?: boolean; variant: 'icon' | 'pill'; className: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        aria-label={variant === 'icon' ? PHOTO_LABEL : undefined}
        title={PHOTO_LABEL}
        disabled={disabled || state.busy}
        onClick={() => input.current?.click()}
        className={className}
      >
        <Icon name="image" size={variant === 'pill' ? 13 : 15} />
        {variant === 'pill' && PHOTO_LABEL}
      </button>
      <input
        ref={input}
        type="file"
        accept={IMAGE_MEDIA_TYPES.join(',')}
        multiple
        hidden
        aria-label={PHOTO_LABEL}
        // Its own click, sent by the button, is not one on the host (a Wall tile opens on a click).
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          // The same photo can be picked again after it was removed.
          e.target.value = '';
          void state.addFiles(files, 'photos');
        }}
      />
    </>
  );
}

/**
 * Ends React's bubbling of an event at the Sketch dialog. The dialog is portaled to <body> but sits inside
 * the prompt input in the React tree, so its events would reach the host's handlers: a click on the
 * dialog's padding would open Focus from a Wall tile, a paste or drop would attach files to the message
 * behind it. Only React's propagation ends here (the check React makes before each ancestor's handler);
 * the native event still reaches window and document, where Excalidraw and its popovers listen (pointer
 * move and up, paste, keys, presses outside a popover). `stopPropagation()` would stop those too.
 */
function endReactBubbling(e: SyntheticEvent): void {
  e.isPropagationStopped = () => true;
}

/** Every event a host around a prompt input could react to. */
const SKETCH_BOUNDARY: DOMAttributes<HTMLDivElement> = {
  onClick: endReactBubbling,
  onDoubleClick: endReactBubbling,
  onContextMenu: endReactBubbling,
  onMouseDown: endReactBubbling,
  onMouseUp: endReactBubbling,
  onPointerDown: endReactBubbling,
  onPointerUp: endReactBubbling,
  onTouchStart: endReactBubbling,
  onTouchEnd: endReactBubbling,
  onFocus: endReactBubbling,
  onBlur: endReactBubbling,
  onKeyDown: endReactBubbling,
  onKeyUp: endReactBubbling,
  onPaste: endReactBubbling,
  onCopy: endReactBubbling,
  onCut: endReactBubbling,
  onDragEnter: endReactBubbling,
  onDragOver: endReactBubbling,
  onDragLeave: endReactBubbling,
  onDrop: endReactBubbling,
  onSubmit: endReactBubbling,
  onChange: endReactBubbling,
  onInput: endReactBubbling,
  onWheel: endReactBubbling,
};

/**
 * Sketch: opens a canvas (components/SketchDialog.tsx) whose drawing is attached as a PNG image, like a
 * pasted screenshot. Same variants as Attach file (`pill`: the dashed "Sketch" pill). It also hosts
 * the dialog when the tray's Edit sketch reopens one, so every surface with a tray needs this button.
 * The dialog's events end at `SKETCH_BOUNDARY`, so it works the same wherever the button is placed.
 * Disabled with Attach, and at `ATTACHMENT_LIMITS.count` attachments (the reason is the tooltip).
 */
export function SketchButton({
  state,
  surface,
  disabled,
  size = 30,
  variant = 'icon',
}: {
  state: AttachmentsState;
  /** Where it is, for telemetry (`sketch_attached`, `sketch_discarded`). */
  surface: SketchSurface;
  disabled?: boolean;
  size?: 28 | 30;
  variant?: 'icon' | 'pill';
}) {
  const full = state.items.length >= ATTACHMENT_LIMITS.count;
  const tip = full ? `At most ${ATTACHMENT_LIMITS.count} attachments per message: remove one to add a sketch.` : 'Sketch: draw something and attach it as an image';
  const common = 'shrink-0 inline-flex items-center justify-center bg-transparent text-ink-2 hover:text-ink disabled:opacity-50';
  return (
    <>
      {/* A disabled button gets no pointer events, so the reason sits on a wrapper too. */}
      <span title={tip} className="shrink-0 inline-flex">
        <button
          type="button"
          aria-label={variant === 'icon' ? 'Sketch' : undefined}
          title={tip}
          disabled={disabled || state.busy || full}
          onClick={() => state.openSketch(null)}
          className={
            variant === 'pill'
              ? `${common} ${PILL}`
              : `${common} ${ICON} ${size === 30 ? 'w-[30px] h-[30px]' : 'w-7 h-7'}`
          }
        >
          <Icon name="pencil" size={variant === 'pill' ? 13 : 15} />
          {variant === 'pill' && 'Sketch'}
        </button>
      </span>
      {state.sketching &&
        createPortal(
          <div className="contents" {...SKETCH_BOUNDARY}>
            <Suspense
              fallback={
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim">
                  <Spinner label="Loading the sketch canvas" />
                </div>
              }
            >
              <SketchDialog state={state} editKey={state.sketching.key} surface={surface} onClose={state.closeSketch} />
            </Suspense>
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * Removable chips for pending attachments: a thumbnail for images, a file icon otherwise, with the
 * name (truncated, full name in the tooltip) and the size. `compact` is the Wall tile's one-line row.
 * Clicking an image's thumbnail opens it at full size; a sketch's reopens the Sketch canvas (Edit sketch).
 */
export function AttachmentTray({ state, compact = false, className }: { state: AttachmentsState; compact?: boolean; className?: string }) {
  const preview = useImagePreview(state);
  if (!state.items.length && !state.error) return null;
  return (
    <div className={`flex flex-col gap-1 min-w-0 ${className ?? ''}`}>
      {state.items.length > 0 && (
        <ul aria-label="Attachments" className={`flex gap-1.5 min-w-0 list-none m-0 p-0 ${compact ? 'flex-nowrap overflow-x-auto' : 'flex-wrap phone:flex-nowrap phone:overflow-x-auto'}`}>
          {state.items.map(({ key, attachment: a }) => {
            const name = attachmentName(a);
            const size = formatSize(attachmentBytes(a));
            const sketch = key in state.sketches;
            return (
              <li key={key} title={a.kind === 'file' ? `${name} · ${size} · ${a.path}` : `${name} · ${size}`} className={`shrink-0 inline-flex items-center gap-1.5 rounded-[8px] border border-line-3 bg-raised pl-1 pr-0.5 touch:h-[46px] ${compact ? 'h-6 max-w-[160px]' : 'h-[30px] max-w-[240px]'}`}>
                {a.kind === 'image' ? (
                  <button
                    type="button"
                    aria-label={sketch ? `Edit ${name}` : `Preview ${name}`}
                    onClick={() => (sketch ? state.openSketch(key) : preview.open(key))}
                    className={`shrink-0 p-0 border-0 bg-transparent rounded-[4px] hover:opacity-80 touch:h-full touch:min-w-9 touch:inline-flex touch:items-center touch:justify-center ${sketch ? 'cursor-pointer' : 'cursor-zoom-in'}`}
                  >
                    <img src={imageSrc(a)} alt="" className={`block ${compact ? 'w-4 h-4' : 'w-[22px] h-[22px]'} rounded-[4px] object-cover bg-chrome`} />
                  </button>
                ) : (
                  <Icon name="file" size={compact ? 12 : 14} className="text-ink-3 mx-0.5" />
                )}
                <span className={`min-w-0 truncate text-ink ${compact ? 'text-[11px]' : 'text-[12px]'}`}>{name}</span>
                {!compact && <span className="shrink-0 font-mono text-[11px] text-ink-3">{size}</span>}
                {sketch && !compact && (
                  <button
                    type="button"
                    aria-label="Edit sketch"
                    title="Edit sketch"
                    onClick={() => state.openSketch(key)}
                    className="shrink-0 w-5 h-5 touch:w-10 touch:h-full inline-flex items-center justify-center rounded-full border-0 bg-transparent text-ink-3 hover:text-ink hover:bg-selected"
                  >
                    <Icon name="pencil" size={11} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  onClick={() => state.remove(key)}
                  className="shrink-0 w-5 h-5 touch:w-10 touch:h-full inline-flex items-center justify-center rounded-full border-0 bg-transparent text-ink-3 hover:text-ink hover:bg-selected"
                >
                  <Icon name="close" size={11} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {state.error && (
        <div role="alert" className="flex items-start gap-1.5 text-[12px] leading-[1.4] text-bad">
          <Icon name="alert-circle" size={13} className="mt-px shrink-0" />
          <span className="min-w-0 flex-1">{state.error}</span>
          <button type="button" aria-label="Dismiss" onClick={state.dismissError} className="shrink-0 w-4 h-4 inline-flex items-center justify-center border-0 bg-transparent text-bad hover:text-ink touch:relative touch:after:absolute touch:after:-inset-3.5">
            <Icon name="close" size={10} />
          </button>
        </div>
      )}
      {preview.dialog}
    </div>
  );
}

/**
 * The image at full size in a dialog, titled with its name and size. Portaled to <body>: callers sit in
 * transformed (virtualized) lists or inside another dialog, which would clip or stack a fixed overlay.
 * Esc closes only this dialog, not one it was opened from.
 */
export function ImagePreviewDialog({ image, onClose }: { image: ImageAttachment; onClose: () => void }) {
  return createPortal(
    <Dialog open onClose={onClose} title={attachmentName(image)} description={formatSize(attachmentBytes(image))} width={960} showClose>
      <div className="flex justify-center">
        <img src={imageSrc(image)} alt={attachmentName(image)} className="max-w-full max-h-[70vh] object-contain rounded-[6px]" />
      </div>
    </Dialog>,
    document.body,
  );
}

/** Which pending image (by item key) is open in the preview; `null` when none. */
export function useImagePreview(state: AttachmentsState | undefined) {
  const [key, setKey] = useState<string | null>(null);
  const item = key ? state?.items.find((i) => i.key === key) : undefined;
  const image = item?.attachment.kind === 'image' ? item.attachment : undefined;
  return {
    open: setKey,
    dialog: image ? <ImagePreviewDialog image={image} onClose={() => setKey(null)} /> : null,
  };
}

/** Thumbnails and file chips under a sent user message (Focus transcript); images open larger on click. */
export function MessageAttachments({ attachments }: { attachments: readonly MessageAttachment[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const shown = open !== null ? attachments[open] : undefined;
  return (
    <div className="flex flex-wrap items-end justify-end gap-1.5">
      {attachments.map((a, i) =>
        a.kind === 'image' ? (
          <button
            key={i}
            type="button"
            aria-label={`Open ${attachmentName(a)}`}
            title={`${attachmentName(a)} · ${formatSize(attachmentBytes(a))}`}
            onClick={() => setOpen(i)}
            className="p-0 border border-line-3 rounded-[8px] overflow-hidden bg-chrome hover:border-line-hover cursor-zoom-in"
          >
            <img src={imageSrc(a)} alt={attachmentName(a)} className="block max-h-[120px] max-w-[200px] object-contain" />
          </button>
        ) : (
          <span key={i} title={a.path} className="inline-flex items-center gap-1.5 h-[26px] px-2 rounded-[8px] border border-line-3 bg-card text-[12px] text-ink-2 max-w-[260px]">
            <Icon name="file" size={13} className="text-ink-3 shrink-0" />
            <span className="truncate">{a.name}</span>
            <span className="shrink-0 font-mono text-[11px] text-ink-3">{formatSize(a.size)}</span>
          </span>
        ),
      )}
      {shown?.kind === 'image' && <ImagePreviewDialog image={shown} onClose={() => setOpen(null)} />}
    </div>
  );
}
