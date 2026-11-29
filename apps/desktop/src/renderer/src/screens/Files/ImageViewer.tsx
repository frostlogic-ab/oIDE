/**
 * The Files image viewer: raster images (png, jpg, gif, webp, avif, bmp, ico) read with
 * files.readImage, and the rendered page of an SVG tab. Fit or zoom (Ctrl/Cmd + wheel) on a
 * checkerboard, with the image's size and weight. "Edit image" opens the tools beside it: crop,
 * resize, convert (PNG, JPEG, WebP, ICO), quality and "Optimize for web"; the result is saved as a
 * new file or replaces the original (files.writeImage). Everything is drawn on a canvas in the
 * renderer; SVG goes through `<img>`, so its scripts never run and it loads nothing.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, Checkbox, Icon, Select, Spinner, TextField } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { trackImageEdited } from '../../lib/telemetry';
import { toast } from '../../stores/ui';
import { MAX_IMAGE_BYTES } from '@oide/protocol';
import { encodeImage, intrinsicSize, MAX_SIDE, type EncodePlan, type SourceImage } from './imageEncode';
import {
  bytesToBase64,
  clampRect,
  extOf,
  FORMAT_EXT,
  fitAspect,
  fitWithin,
  formatBytes,
  formatOfPath,
  ICO_MAX,
  IMAGE_FORMATS,
  imageDataUrl,
  keepAspect,
  outputName,
  WEB_MAX,
  WEB_QUALITY,
  type ImageFormat,
  type Rect,
} from './imageFiles';
import './ImageViewer.css';

/** Outputs up to this many pixels show their weight as you edit (each estimate is a full encode). */
const ESTIMATE_MAX_PIXELS = 12_000_000;
const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];
const ASPECTS = [
  { value: 'free', label: 'Free', ratio: 0 },
  { value: '1:1', label: '1:1 (square)', ratio: 1 },
  { value: '4:3', label: '4:3', ratio: 4 / 3 },
  { value: '3:2', label: '3:2', ratio: 3 / 2 },
  { value: '16:9', label: '16:9', ratio: 16 / 9 },
  { value: '9:16', label: '9:16', ratio: 9 / 16 },
] as const;
type Aspect = (typeof ASPECTS)[number]['value'];

export interface ImageViewProps {
  /** A data: URL of the image. */
  src: string;
  /** The file's path in its checkout. */
  path: string;
  /** The checkout root (the tools save into it). */
  root: string;
  /** The file's size in bytes, when known. */
  bytes?: number;
  /** `svg`: the rendered page of an SVG tab (its `svgSource` gives the default size of a viewBox-only SVG). */
  source: 'raster' | 'svg';
  svgSource?: string;
  /** The tools saved `path` (a new file, or the original when `replaced`). */
  onSaved?(path: string, replaced: boolean): void;
  /** The tools were opened: the image is being edited (a preview tab is kept open). */
  onEdit?(): void;
  className?: string;
}

/**
 * The image's bytes as a blob: URL (half the memory of a data: URL for a big image; revoked when
 * done), or a data: URL where blob URLs are missing (jsdom). The renderer CSP allows both.
 */
function imageUrl(path: string, base64: string): { url: string; revoke(): void } {
  if (typeof URL.createObjectURL !== 'function') return { url: imageDataUrl(path, base64), revoke: () => {} };
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const type = imageDataUrl(path, '').slice(5).split(';')[0];
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  return { url, revoke: () => URL.revokeObjectURL(url) };
}

/** A raster image tab: reads the file, then shows it. A new `reload` value reads it again. */
export function RasterImage({
  root,
  path,
  reload,
  onSaved,
  onEdit,
  onOpened,
}: {
  root: string;
  path: string;
  reload?: unknown;
  onSaved?(path: string, replaced: boolean): void;
  onEdit?(): void;
  /** The file was read (telemetry). */
  onOpened?(): void;
}) {
  const [state, setState] = useState<{ src: string; bytes: number } | { error: string } | null>(null);
  const opened = useRef(onOpened);
  opened.current = onOpened;
  useEffect(() => {
    let on = true;
    let revoke = () => {};
    setState(null);
    oide
      .invoke('files.readImage', { root, path })
      .then((r) => {
        if (!on) return;
        const u = imageUrl(path, r.base64);
        revoke = u.revoke;
        setState({ src: u.url, bytes: r.size });
        opened.current?.();
      })
      .catch((err: unknown) => on && setState({ error: ipcErrorMessage(err) }));
    return () => {
      on = false;
      revoke();
    };
  }, [root, path, reload]);
  if (!state)
    return (
      <div className="absolute inset-0 flex items-center justify-center">
        <Spinner label={`Opening ${path}`} />
      </div>
    );
  if ('error' in state)
    return (
      <div role="alert" className="absolute inset-0 px-5 py-6 text-[12.5px] text-bad">
        Couldn&apos;t open {path}: {state.error}
      </div>
    );
  return (
    <ImageView
      src={state.src}
      bytes={state.bytes}
      path={path}
      root={root}
      source="raster"
      onSaved={onSaved}
      onEdit={onEdit}
      className="absolute inset-0"
    />
  );
}

export function ImageView({ src, path, root, bytes, source, svgSource, onSaved, onEdit, className }: ImageViewProps) {
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [tools, setTools] = useState(false);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [cropping, setCropping] = useState(false);
  const [aspect, setAspect] = useState<Aspect>('free');
  const name = path.split('/').pop() ?? path;

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(
      ([e]) => e && setStage({ w: e.contentRect.width, h: e.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A new image (an SVG edit, a replaced file): keep the crop inside it.
  useEffect(() => {
    if (natural && crop) setCrop((c) => (c ? clampRect(c, natural.width, natural.height) : c));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [natural?.width, natural?.height]);

  const fit =
    natural && stage.w > 0 ? Math.min(1, (stage.w - 32) / natural.width, (stage.h - 32) / natural.height) : 1;
  const scale = Math.max(0.01, zoom === 'fit' ? fit : zoom);
  const step = (dir: 1 | -1) =>
    setZoom((z) => {
      const cur = z === 'fit' ? fit : z;
      const next =
        dir > 0 ? ZOOMS.find((v) => v > cur + 1e-6) : [...ZOOMS].reverse().find((v) => v < cur - 1e-6);
      return next ?? cur;
    });
  const stepRef = useRef(step);
  stepRef.current = step;

  // Ctrl/Cmd + wheel zooms (a native listener: React's wheel listener is passive).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      stepRef.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const full: Rect | null = natural ? { x: 0, y: 0, w: natural.width, h: natural.height } : null;
  const region = crop ?? full;
  const ratio = ASPECTS.find((a) => a.value === aspect)?.ratio ?? 0;

  // ------------------------------------------------------------------ crop by dragging on the image
  const wrapRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    mode: 'new' | 'move' | 'nw' | 'ne' | 'sw' | 'se';
    start: { x: number; y: number };
    rect: Rect;
  } | null>(null);
  const toImage = (e: ReactPointerEvent): { x: number; y: number } => {
    const r = wrapRef.current!.getBoundingClientRect();
    const nw = natural!.width;
    const nh = natural!.height;
    return {
      x: Math.min(nw, Math.max(0, ((e.clientX - r.left) / r.width) * nw)),
      y: Math.min(nh, Math.max(0, ((e.clientY - r.top) / r.height) * nh)),
    };
  };
  const fromCorners = (fixed: { x: number; y: number }, p: { x: number; y: number }): Rect => {
    let w = Math.abs(p.x - fixed.x);
    let h = Math.abs(p.y - fixed.y);
    if (ratio) {
      h = w / ratio;
      const maxH = p.y >= fixed.y ? natural!.height - fixed.y : fixed.y;
      if (h > maxH) {
        h = maxH;
        w = h * ratio;
      }
    }
    return { x: p.x >= fixed.x ? fixed.x : fixed.x - w, y: p.y >= fixed.y ? fixed.y : fixed.y - h, w, h };
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!cropping || !natural || e.button !== 0) return;
    e.preventDefault();
    const p = toImage(e);
    const handle = (e.target as HTMLElement).dataset.handle as 'nw' | 'ne' | 'sw' | 'se' | undefined;
    const r = crop ?? full!;
    const inside = crop && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    drag.current = { mode: handle ?? (inside ? 'move' : 'new'), start: p, rect: r };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !natural) return;
    const p = toImage(e);
    const { rect: r, start } = d;
    let next: Rect;
    if (d.mode === 'move') {
      next = {
        ...r,
        x: Math.min(natural.width - r.w, Math.max(0, r.x + p.x - start.x)),
        y: Math.min(natural.height - r.h, Math.max(0, r.y + p.y - start.y)),
      };
    } else if (d.mode === 'new') {
      next = fromCorners(start, p);
    } else {
      const fixed = { x: d.mode.includes('w') ? r.x + r.w : r.x, y: d.mode.includes('n') ? r.y + r.h : r.y };
      next = fromCorners(fixed, p);
    }
    if (next.w >= 1 && next.h >= 1) setCrop(clampRect(next, natural.width, natural.height));
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const pickAspect = (a: Aspect) => {
    setAspect(a);
    const r = ASPECTS.find((x) => x.value === a)?.ratio ?? 0;
    if (r && natural) setCrop(clampRect(fitAspect(crop ?? full!, r), natural.width, natural.height));
  };

  const dispW = natural ? Math.max(1, Math.round(natural.width * scale)) : undefined;
  const dispH = natural ? Math.max(1, Math.round(natural.height * scale)) : undefined;
  const shown = crop && natural ? crop : null;

  return (
    <div className={`flex min-h-0 min-w-0 bg-ground ${className ?? 'flex-1'}`} data-testid="image-view">
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        <div
          role="toolbar"
          aria-label="Image"
          className="flex items-center gap-2 h-9 px-3 border-b border-line bg-chrome shrink-0 text-[11.5px] text-ink-3"
        >
          <span className="font-mono text-ink-2 truncate" title={path}>
            {name}
          </span>
          {natural && (
            <span className="font-mono shrink-0" data-testid="image-size">
              {natural.width} × {natural.height}
            </span>
          )}
          {bytes !== undefined && <span className="shrink-0">{formatBytes(bytes)}</span>}
          <span className="flex-1" />
          <IconButton icon="zoom-out" label="Zoom out" onClick={() => step(-1)} disabled={!natural} />
          <button
            type="button"
            aria-pressed={zoom === 'fit'}
            onClick={() => setZoom('fit')}
            className={`h-6 px-2 rounded-sm border-0 text-[11.5px] cursor-pointer ${zoom === 'fit' ? 'bg-selected text-ink' : 'bg-transparent text-ink-3 hover:text-ink-2'}`}
          >
            Fit
          </button>
          <button
            type="button"
            aria-pressed={zoom === 1}
            onClick={() => setZoom(1)}
            className={`h-6 px-2 rounded-sm border-0 text-[11.5px] cursor-pointer ${zoom === 1 ? 'bg-selected text-ink' : 'bg-transparent text-ink-3 hover:text-ink-2'}`}
          >
            100%
          </button>
          <IconButton icon="zoom-in" label="Zoom in" onClick={() => step(1)} disabled={!natural} />
          <output aria-label="Zoom" className="font-mono w-11 text-right">
            {Math.round(scale * 100)}%
          </output>
          <button
            type="button"
            aria-pressed={tools}
            onClick={() => {
              if (!tools) onEdit?.();
              setTools(!tools);
              setCropping(false);
            }}
            disabled={!natural}
            className={`inline-flex items-center gap-1.5 h-6 px-2 ml-1 rounded-sm border border-line-2 text-[11.5px] cursor-pointer disabled:opacity-50 ${tools ? 'bg-selected text-ink' : 'bg-card text-ink-2 hover:text-ink'}`}
          >
            <Icon name="image" size={13} />
            Edit image
          </button>
        </div>
        <div
          ref={stageRef}
          className="relative flex-1 min-h-0 overflow-auto flex p-4 box-border"
          data-testid="image-stage"
        >
          {broken && (
            <p role="alert" className="m-auto text-[12.5px] text-ink-3">
              {source === 'svg'
                ? 'This SVG has an error and cannot be drawn. Edit shows its source.'
                : `${name} could not be decoded as an image.`}
            </p>
          )}
          {/* Kept mounted while broken: a half-typed SVG must not close the tools or lose their settings. */}
          <div
            ref={wrapRef}
            hidden={broken}
            className={`relative m-auto shrink-0 oide-checker ${tools && shown ? 'overflow-hidden' : ''}`}
            style={{
              width: dispW,
              height: dispH,
              cursor: cropping ? 'crosshair' : undefined,
              touchAction: cropping ? 'none' : undefined,
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <img
              ref={setImgEl}
              src={src}
              alt={name}
              draggable={false}
              onLoad={(e) => {
                setBroken(false);
                setNatural(intrinsicSize(e.currentTarget, svgSource));
              }}
              onError={() => setBroken(true)}
              className="block select-none"
              style={{
                width: dispW,
                height: dispH,
                imageRendering: source === 'raster' && scale >= 2 ? 'pixelated' : undefined,
              }}
            />
            {tools && shown && natural && (
              <div
                aria-hidden="true"
                className="absolute border border-accent pointer-events-none"
                style={{
                  left: `${(shown.x / natural.width) * 100}%`,
                  top: `${(shown.y / natural.height) * 100}%`,
                  width: `${(shown.w / natural.width) * 100}%`,
                  height: `${(shown.h / natural.height) * 100}%`,
                  boxShadow: '0 0 0 9999px rgba(11, 13, 16, 0.6)',
                }}
              >
                {cropping &&
                  (['nw', 'ne', 'sw', 'se'] as const).map((h) => (
                    <span
                      key={h}
                      data-handle={h}
                      className="absolute w-2.5 h-2.5 bg-accent rounded-[2px] pointer-events-auto"
                      style={{
                        left: h.includes('w') ? -1 : undefined,
                        right: h.includes('e') ? -1 : undefined,
                        top: h.includes('n') ? -1 : undefined,
                        bottom: h.includes('s') ? -1 : undefined,
                        cursor: h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize',
                      }}
                    />
                  ))}
              </div>
            )}
          </div>
        </div>
      </div>
      {tools && natural && region && imgEl && (
        <ImageTools
          img={{ img: imgEl, width: natural.width, height: natural.height, vector: source === 'svg' }}
          broken={broken}
          src={src}
          path={path}
          root={root}
          bytes={bytes}
          source={source}
          crop={crop}
          region={region}
          setCrop={(r) => setCrop(r && clampRect(r, natural.width, natural.height))}
          cropping={cropping}
          setCropping={setCropping}
          aspect={aspect}
          setAspect={pickAspect}
          onSaved={(p, replaced) => {
            if (replaced) {
              setCrop(null);
              setCropping(false);
            }
            onSaved?.(p, replaced);
          }}
        />
      )}
    </div>
  );
}

function IconButton({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: 'zoom-in' | 'zoom-out';
  label: string;
  onClick(): void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center justify-center w-6 h-6 rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:text-ink hover:bg-raised disabled:opacity-50"
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

interface ToolsProps {
  img: SourceImage;
  /** The image does not draw right now (an SVG being edited): nothing to estimate or save. */
  broken: boolean;
  src: string;
  path: string;
  root: string;
  bytes?: number;
  source: 'raster' | 'svg';
  crop: Rect | null;
  /** The crop, or the whole image. */
  region: Rect;
  setCrop(r: Rect | null): void;
  cropping: boolean;
  setCropping(on: boolean): void;
  aspect: Aspect;
  setAspect(a: Aspect): void;
  onSaved(path: string, replaced: boolean): void;
}

const toInt = (v: string): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : 0;
};

function ImageTools({
  img,
  broken,
  src,
  path,
  root,
  bytes,
  source,
  crop,
  region,
  setCrop,
  cropping,
  setCropping,
  aspect,
  setAspect,
  onSaved,
}: ToolsProps) {
  const own = formatOfPath(path);
  const [format, setFormat] = useState<ImageFormat>(own ?? 'png');
  const [quality, setQuality] = useState(WEB_QUALITY + 10);
  // null: follows the crop. With the aspect kept, the side typed last wins.
  const [outW, setOutW] = useState<number | null>(null);
  const [outH, setOutH] = useState<number | null>(null);
  const [lock, setLock] = useState(true);
  const [optimized, setOptimized] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<{ bytes: number } | { error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);

  let width: number;
  let height: number;
  if (lock) {
    width = outW ?? (outH !== null ? keepAspect(outH, region.h, region.w) : region.w);
    height = outW === null && outH !== null ? outH : keepAspect(width, region.w, region.h);
  } else {
    width = outW ?? region.w;
    height = outH ?? region.h;
  }
  const lossy = format === 'jpeg' || format === 'webp';
  const sizeError =
    width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE
      ? `The size must be between 1 and ${MAX_SIDE} pixels a side.`
      : format === 'ico' && (width > ICO_MAX || height > ICO_MAX)
        ? `An icon is at most ${ICO_MAX} × ${ICO_MAX} pixels.`
        : null;
  const plan: EncodePlan = useMemo(
    () => ({ crop: region, width, height, format, quality }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [region.x, region.y, region.w, region.h, width, height, format, quality],
  );
  const target = name ?? outputName(path, format);
  const ext = extOf(target);
  const nameError = !target.trim()
    ? 'A file name is required.'
    : ext !== FORMAT_EXT[format] && !(format === 'jpeg' && ext === 'jpeg')
      ? `The name must end with .${FORMAT_EXT[format]}.`
      : null;
  const cropped = Boolean(crop) && (region.w !== img.width || region.h !== img.height);
  const resized = width !== region.w || height !== region.h;
  const converted = own !== format;
  const unchanged = !cropped && !resized && !converted && !optimized && quality === WEB_QUALITY + 10;
  const canReplace = source === 'raster' && own === format;

  // The output's weight, a moment after the last change (not for very large images: each estimate
  // is a full encode on the renderer's thread).
  const estimable =
    !sizeError &&
    !broken &&
    width * height <= ESTIMATE_MAX_PIXELS &&
    region.w * region.h <= ESTIMATE_MAX_PIXELS * 2;
  useEffect(() => {
    if (!estimable) return setEstimate(null);
    let on = true;
    setEstimate(null);
    const t = setTimeout(() => {
      encodeImage(img, plan)
        .then((b) => on && setEstimate({ bytes: b.length }))
        .catch(
          (err: unknown) => on && setEstimate({ error: err instanceof Error ? err.message : String(err) }),
        );
    }, 350);
    return () => {
      on = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, src, estimable]);

  useEffect(() => setConfirmReplace(false), [plan, name]);

  const setSize = (side: 'w' | 'h', v: number) => {
    if (lock) {
      if (side === 'w') {
        setOutW(v);
        setOutH(null);
      } else {
        setOutH(v);
        setOutW(null);
      }
    } else if (side === 'w') {
      setOutW(v);
      setOutH(height);
    } else {
      setOutH(v);
      setOutW(width);
    }
  };
  const fitTo = (max: number) => {
    const f = fitWithin(width, height, max);
    // With the aspect kept, pin the long side: the short one, derived from it, can never exceed `max`
    // and still follows a later crop.
    if (!lock) {
      setOutW(f.w);
      setOutH(f.h);
    } else if (height > width) {
      setOutH(f.h);
      setOutW(null);
    } else {
      setOutW(f.w);
      setOutH(null);
    }
  };
  const pickFormat = (f: ImageFormat) => {
    setFormat(f);
    if (f === 'ico' && (width > ICO_MAX || height > ICO_MAX)) fitTo(ICO_MAX);
  };
  const optimize = () => {
    setFormat('webp');
    setQuality(WEB_QUALITY);
    if (width > WEB_MAX || height > WEB_MAX) fitTo(WEB_MAX);
    setOptimized(true);
  };
  const reset = () => {
    setCrop(null);
    setCropping(false);
    setAspect('free');
    setFormat(own ?? 'png');
    setQuality(WEB_QUALITY + 10);
    setOutW(null);
    setOutH(null);
    setLock(true);
    setOptimized(false);
    setName(null);
    setError(null);
  };

  const save = async (replace: boolean) => {
    if (sizeError || broken || (!replace && nameError)) return;
    setBusy(true);
    setError(null);
    try {
      const out = await encodeImage(img, plan);
      if (out.length > MAX_IMAGE_BYTES)
        throw new Error(
          `The result is ${formatBytes(out.length)}, over the ${formatBytes(MAX_IMAGE_BYTES)} oIDE saves. Make it smaller or pick JPEG or WebP.`,
        );
      const base64 = bytesToBase64(out);
      const write = (p: string) =>
        oide.invoke('files.writeImage', { root, path: p, base64, overwrite: replace });
      let r: { path: string } | undefined;
      if (replace || name !== null) r = await write(replace ? path : target.trim());
      else {
        // The suggested name is taken: the next one (logo-edited-2.png...), as a file manager does.
        const taken = new Set<string>();
        while (!r) {
          const p = outputName(path, format, (x) => taken.has(x));
          try {
            r = await write(p);
          } catch (err) {
            if (ipcErrorCode(err) !== 'conflict' || taken.has(p) || taken.size >= 50) throw err;
            taken.add(p);
          }
        }
      }
      trackImageEdited({
        source,
        format,
        cropped,
        resized,
        converted,
        optimized,
        target: replace ? 'replace' : 'copy',
      });
      toast(`Saved ${r.path}`, 'success', { duration: 2500 });
      setConfirmReplace(false);
      if (replace) reset();
      else setName(null);
      onSaved(r.path, replace);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const delta =
    estimate && 'bytes' in estimate && bytes ? Math.round(((estimate.bytes - bytes) / bytes) * 100) : null;
  const numField = (label: string, value: number, onChange: (v: number) => void, max: number) => (
    <TextField
      label={label}
      type="number"
      size={28}
      min={0}
      max={max}
      value={String(value)}
      onChange={(e) => onChange(toInt(e.target.value))}
      containerClassName="gap-1 min-w-0"
      className="w-full font-mono"
    />
  );

  return (
    <aside
      aria-label="Image tools"
      className="w-[272px] shrink-0 border-l border-line bg-panel overflow-auto p-3 flex flex-col gap-4 text-[12px] text-ink-2"
    >
      <section aria-labelledby="img-crop" className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h3 id="img-crop" className="m-0 text-[12px] font-semibold text-ink">
            Crop
          </h3>
          <span className="flex-1" />
          <button
            type="button"
            aria-pressed={cropping}
            onClick={() => {
              if (!cropping && !crop) setCrop(region);
              setCropping(!cropping);
            }}
            className={`inline-flex items-center gap-1.5 h-6 px-2 rounded-sm border border-line-2 text-[11.5px] cursor-pointer ${cropping ? 'bg-selected text-ink' : 'bg-card text-ink-2 hover:text-ink'}`}
          >
            <Icon name="crop" size={13} />
            {cropping ? 'Done' : 'Crop'}
          </button>
        </div>
        {cropping && (
          <p className="m-0 text-[11.5px] text-ink-3">
            Drag on the image to pick the part to keep; drag inside it to move, or a corner to resize.
          </p>
        )}
        <Select
          label="Aspect ratio"
          size={28}
          value={aspect}
          options={ASPECTS.map((a) => ({ value: a.value, label: a.label }))}
          onChange={(e) => setAspect(e.target.value as Aspect)}
          containerClassName="gap-1"
        />
        <div className="grid grid-cols-4 gap-1.5">
          {numField('X', region.x, (v) => setCrop({ ...region, x: v }), img.width)}
          {numField('Y', region.y, (v) => setCrop({ ...region, y: v }), img.height)}
          {numField('W', region.w, (v) => setCrop({ ...region, w: v }), img.width)}
          {numField('H', region.h, (v) => setCrop({ ...region, h: v }), img.height)}
        </div>
        {crop && (
          <Button size={28} variant="ghost" onClick={() => setCrop(null)} className="self-start">
            Clear crop
          </Button>
        )}
      </section>

      <section aria-labelledby="img-resize" className="flex flex-col gap-2">
        <h3 id="img-resize" className="m-0 text-[12px] font-semibold text-ink">
          Resize
        </h3>
        <div className="grid grid-cols-2 gap-1.5">
          {numField('Width', width, (v) => setSize('w', v), MAX_SIDE)}
          {numField('Height', height, (v) => setSize('h', v), MAX_SIDE)}
        </div>
        <Checkbox
          label="Keep aspect ratio"
          checked={lock}
          onChange={(on) => {
            setLock(on);
            if (on) setOutH(null);
            else {
              setOutW(width);
              setOutH(height);
            }
          }}
        />
        <div className="flex gap-1">
          {[0.25, 0.5, 0.75, 1].map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => {
                setOutW(Math.max(1, Math.round(region.w * f)));
                setOutH(lock ? null : Math.max(1, Math.round(region.h * f)));
              }}
              className="h-6 px-2 rounded-sm border border-line-2 bg-card text-ink-2 text-[11.5px] cursor-pointer hover:text-ink"
            >
              {f * 100}%
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="img-format" className="flex flex-col gap-2">
        <h3 id="img-format" className="m-0 text-[12px] font-semibold text-ink">
          Format
        </h3>
        <Select
          label="Save as"
          hideLabel
          size={28}
          value={format}
          options={IMAGE_FORMATS.map((f) => ({ value: f.format, label: f.label }))}
          onChange={(e) => pickFormat(e.target.value as ImageFormat)}
        />
        {lossy && (
          <label className="flex flex-col gap-1">
            <span className="flex justify-between">
              <span className="font-semibold">Quality</span>
              <span className="font-mono text-ink-3">{quality}</span>
            </span>
            <input
              type="range"
              min={1}
              max={100}
              value={quality}
              onChange={(e) => setQuality(toInt(e.target.value))}
              className="oide-image-quality"
            />
          </label>
        )}
        {format === 'jpeg' && (
          <p className="m-0 text-[11.5px] text-ink-3">JPEG has no transparency: clear areas turn white.</p>
        )}
        {extOf(path) === 'gif' && (
          <p className="m-0 text-[11.5px] text-ink-3">An animated GIF is saved as its first frame.</p>
        )}
        <Button size={28} variant="secondary" onClick={optimize} className="self-start">
          Optimize for web
        </Button>
        <p className="m-0 text-[11.5px] text-ink-3 leading-[1.45]">
          WebP at {WEB_QUALITY}% quality, at most {WEB_MAX} px on the long side. Saving always removes
          metadata such as camera and location data.
        </p>
      </section>

      <section aria-labelledby="img-save" className="flex flex-col gap-2 border-t border-line pt-3">
        <h3 id="img-save" className="m-0 text-[12px] font-semibold text-ink">
          Result
        </h3>
        <p className="m-0 font-mono text-[11.5px] text-ink-3" aria-live="polite" data-testid="image-estimate">
          {width} × {height} · {IMAGE_FORMATS.find((f) => f.format === format)?.label}
          {sizeError || broken
            ? ''
            : !estimable
              ? ' · size shown once saved'
              : estimate === null
                ? ' · …'
                : 'error' in estimate
                  ? ''
                  : ` · ${formatBytes(estimate.bytes)}${delta !== null ? ` (${delta > 0 ? '+' : ''}${delta}%)` : ''}`}
        </p>
        {sizeError && <p className="m-0 text-[11.5px] text-bad">{sizeError}</p>}
        {estimate && 'error' in estimate && <p className="m-0 text-[11.5px] text-bad">{estimate.error}</p>}
        <TextField
          label="File name"
          hint="A path in this checkout."
          size={28}
          mono
          value={target}
          onChange={(e) => setName(e.target.value)}
          error={nameError ?? undefined}
          containerClassName="gap-1"
        />
        {error && (
          <p role="alert" className="m-0 text-[11.5px] text-bad">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-1.5">
          <Button
            size={28}
            variant="primary"
            onClick={() => void save(false)}
            disabled={busy || broken || Boolean(sizeError) || Boolean(nameError)}
          >
            {busy ? 'Saving…' : 'Save copy'}
          </Button>
          {canReplace && (
            <Button
              size={28}
              variant={confirmReplace ? 'danger' : 'secondary'}
              onClick={() => (confirmReplace ? void save(true) : setConfirmReplace(true))}
              disabled={busy || broken || Boolean(sizeError) || unchanged}
              title={unchanged ? 'Change the image first.' : undefined}
            >
              {confirmReplace ? `Replace ${path.split('/').pop()}?` : 'Replace original'}
            </Button>
          )}
          <Button size={28} variant="ghost" onClick={reset} disabled={busy}>
            Reset
          </Button>
        </div>
      </section>
    </aside>
  );
}
