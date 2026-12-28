/**
 * Compare › Visual (a design's two versions rendered, not their code): the From and To versions as
 * two live frames (`DesignFrame` on each version's read-only preview URL, ADR 0048), laid out:
 * - **Side by side**;
 * - **Overlay** (stacked, From on the left of a draggable divider and To on the right; ← / → move
 *   the focused divider by 5%, Home / End to the edges);
 * - **Opacity** (onion skin: To over From at the opacity of the "To opacity" slider);
 * - **Difference** (To over From with `mix-blend-mode: difference`: what is the same turns black,
 *   what changed stays lit, so a 2 px shift shows as a bright outline).
 * In the three stacked layouts, holding H (`artifacts.compareFlip`) or the "Hold to flip" button
 * shows the From version alone until released, to flip between the two in place.
 *
 * Scroll is synced: each frame's picker script posts its scroll offset once the screen turns sync on
 * (`oide-scroll-sync`), and the other frame is scrolled to it (`oide-scroll-to`). The frames are the
 * user's or an agent's code in opaque-origin sandboxes: only messages from those two windows that
 * parse as `PreviewPickerMessage` are used, and only for the scroll offset.
 *
 * The page is laid out at the Preview's Size (Fit, Desktop, Tablet, Mobile, Custom, Landscape), as in
 * Preview; the Size switch sits in this toolbar too (`sizeControl`), so a size is picked without leaving
 * Compare. The layout is remembered across restarts for every design (`previewSizeStore.ts`).
 *
 * On a phone it opens on Overlay, and a layout picked there is not remembered: two frames side by side are too narrow.
 *
 * Variations › Compare with current uses it too, on two pages of the current version (`VisualSide.current`):
 * the entry and a variant's page.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { PreviewPickerMessage } from '@oide/protocol';
import { Kbd, SegmentedControl, cn } from '@oide/ui';
import { trackArtifactCompareLayout } from '../../lib/telemetry';
import { usePhone } from '../../lib/phone';
import { useKeymapScope } from '../../lib/useKeymap';
import { DesignFrame } from './Preview';
import { PHONE_EDGES, PHONE_TOOLS } from './phoneClasses';
import { usePreviewSizes, type CompareLayout } from './previewSizeStore';

export type { CompareLayout } from './previewSizeStore';

const LAYOUTS: Array<{ value: CompareLayout; label: string }> = [
  { value: 'side', label: 'Side by side' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'opacity', label: 'Opacity' },
  { value: 'difference', label: 'Difference' },
];

const HINT: Record<CompareLayout, string> = {
  side: 'Scrolling one scrolls both.',
  overlay: 'Drag the divider, or focus it and use ← / →. Scrolling one scrolls both.',
  opacity: 'To is drawn over From: slide its opacity to fade between them.',
  difference: 'What is the same turns black; what changed stays lit.',
};

export interface VisualSide {
  version: number;
  /** "v3 · edited by you", "v5 · Retry policy agent". */
  label: string;
  /** The version's entry text (only used when main serves no preview URL). */
  html: string;
  /**
   * A page of the current version instead of a past version's entry (Variations › Compare with current:
   * the entry, `page` undefined, beside a variant's page). Served as the Preview serves it, not as a snapshot.
   */
  current?: { page?: string };
}

export interface VisualCompareProps {
  artifactId: string;
  title: string;
  from: VisualSide;
  to: VisualSide;
  /** The Preview's Size as a CSS width; undefined is Fit. */
  width?: number;
  /** The Size switch, after Layout. */
  sizeControl?: ReactNode;
}

const STEP = 5;
/** How the divider names a side: its version, or (a page of the current version) its label. */
const sideName = (s: VisualSide) => (s.current ? s.label : `v${s.version}`);
const clamp = (n: number) => Math.max(0, Math.min(100, n));

export function VisualCompare({ artifactId, title, from, to, width, sizeControl }: VisualCompareProps) {
  // Remembered across restarts for every design (previewSizeStore.ts).
  const kept = usePreviewSizes((s) => s.compareLayout);
  const phone = usePhone();
  const [phoneLayout, setPhoneLayout] = useState<CompareLayout>('overlay');
  const layout = phone ? phoneLayout : kept;
  const setLayout = (l: CompareLayout) => {
    if (l === layout) return;
    if (phone) setPhoneLayout(l);
    else usePreviewSizes.getState().setCompareLayout(l);
    trackArtifactCompareLayout(l === 'side' ? 'side_by_side' : l);
  };
  /** Overlay: where the divider sits, in % of the width from the left (From shows left of it). */
  const [split, setSplit] = useState(50);
  /** Opacity: how opaque To is over From, in %. */
  const [fade, setFade] = useState(50);
  /** Held (H, or the Hold to flip button): the stacked layouts show From alone. */
  const [flipped, setFlipped] = useState(false);
  const [dragging, setDragging] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const frames = useRef<{ from: HTMLIFrameElement | null; to: HTMLIFrameElement | null }>({ from: null, to: null });
  const frameRefs = useMemo(
    () => ({
      from: (el: HTMLIFrameElement | null) => void (frames.current.from = el),
      to: (el: HTMLIFrameElement | null) => void (frames.current.to = el),
    }),
    [],
  );
  /** The last scroll offset either frame reported: a frame that (re)loads is scrolled to it. */
  const scroll = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const post = (el: HTMLIFrameElement | null, m: unknown) => {
      try {
        el?.contentWindow?.postMessage(m, '*');
      } catch {
        /* frame gone */
      }
    };
    const onMessage = (e: MessageEvent) => {
      const { from: a, to: b } = frames.current;
      const side = e.source && e.source === a?.contentWindow ? 'from' : e.source && e.source === b?.contentWindow ? 'to' : null;
      if (!side) return;
      const parsed = PreviewPickerMessage.safeParse(e.data);
      if (!parsed.success) return;
      const m = parsed.data;
      const self = side === 'from' ? a : b;
      const other = side === 'from' ? b : a;
      if (m.type === 'oide-picker-ready') {
        post(self, { type: 'oide-scroll-sync', on: true });
        if (scroll.current) post(self, { type: 'oide-scroll-to', ...scroll.current });
      } else if (m.type === 'oide-scroll') {
        scroll.current = { x: m.x, y: m.y };
        post(other, { type: 'oide-scroll-to', x: m.x, y: m.y });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const overlay = layout === 'overlay';
  const stacked = layout !== 'side';
  const flip = stacked && flipped;
  // Hold to flip: the key repeats while held, so its press turns the flip on and any key's release
  // (or the window losing focus) turns it off.
  useKeymapScope('artifact-compare-flip', { 'artifacts.compareFlip': () => setFlipped(true) }, { enabled: stacked });
  useEffect(() => {
    if (!flipped) return;
    const off = () => setFlipped(false);
    window.addEventListener('keyup', off);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('keyup', off);
      window.removeEventListener('blur', off);
    };
  }, [flipped]);

  const moveTo = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    setSplit(Math.round(clamp(((clientX - r.left) / r.width) * 100)));
  };
  const onKey = (e: KeyboardEvent) => {
    const next = e.key === 'ArrowLeft' ? split - STEP : e.key === 'ArrowRight' ? split + STEP : e.key === 'Home' ? 0 : e.key === 'End' ? 100 : null;
    if (next === null) return;
    e.preventDefault();
    setSplit(clamp(next));
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging) moveTo(e.clientX);
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setDragging(false);
  };

  /** How a pane is drawn in the stacked layouts: Overlay clips From (on top); Opacity and Difference draw To over it. */
  const paneStyle = (which: 'from' | 'to'): CSSProperties | undefined => {
    if (layout === 'overlay') return which === 'from' ? { clipPath: flip ? 'none' : `inset(0 ${100 - split}% 0 0)` } : undefined;
    if (which === 'from') return undefined;
    if (layout === 'opacity') return { opacity: flip ? 0 : fade / 100 };
    if (layout === 'difference') return { mixBlendMode: flip ? 'normal' : 'difference', opacity: flip ? 0 : 1 };
    return undefined;
  };
  const onTop = (which: 'from' | 'to') => (overlay ? which === 'from' : stacked && which === 'to');

  const pane = (which: 'from' | 'to', s: VisualSide) => (
    <div
      key={which}
      data-testid={`compare-${which}`}
      className={cn(stacked ? 'absolute inset-0 flex flex-col' : 'flex-1 min-w-0 min-h-0 flex flex-col gap-1.5', onTop(which) && 'z-[1]')}
      style={paneStyle(which)}
    >
      {!stacked && (
        <span className="text-[12px] text-ink-2 truncate" title={s.label}>
          <span className="text-ink-3">{which === 'from' ? 'From ' : 'To '}</span>
          {s.label}
        </span>
      )}
      <div className={cn('relative flex-1 min-h-0 bg-raised overflow-hidden', !stacked && 'rounded-xl border border-line-2', dragging && '[&_iframe]:pointer-events-none')}>
        <DesignFrame
          artifactId={artifactId}
          title={s.current ? `${title}, ${s.label}` : `${title}, v${s.version}`}
          html={s.html}
          {...(s.current ? (s.current.page ? { page: s.current.page } : {}) : { pastVersion: s.version })}
          version={s.version}
          className="w-full h-full"
          frameRef={frameRefs[which]}
          width={width}
          hostPrompts={false}
        />
      </div>
    </div>
  );

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2 phone:gap-1">
      <div className={cn('flex items-center gap-2 flex-wrap', PHONE_TOOLS)}>
        <SegmentedControl label="Layout" options={LAYOUTS} value={layout} onChange={setLayout} />
        {sizeControl}
        {layout === 'opacity' && (
          <label className="flex items-center gap-1.5 text-[12px] text-ink-2">
            To opacity
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={fade}
              aria-label="To opacity"
              aria-valuetext={`${fade}% v${to.version} over v${from.version}`}
              onChange={(e) => setFade(Number(e.target.value))}
              className="w-[120px] accent-accent"
            />
            <span className="font-mono text-[11.5px] text-ink-3 w-9">{fade}%</span>
          </label>
        )}
        {stacked && (
          <button
            type="button"
            aria-pressed={flip}
            aria-keyshortcuts="H"
            title={`Hold to see v${from.version} alone (or hold H)`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture?.(e.pointerId);
              setFlipped(true);
            }}
            onPointerUp={() => setFlipped(false)}
            onPointerCancel={() => setFlipped(false)}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                setFlipped(true);
              }
            }}
            className={cn('h-7 touch:min-h-11 px-2.5 rounded-md border text-[12px] flex items-center gap-1.5 shrink-0 touch:select-none', flip ? 'border-accent bg-selected text-ink' : 'border-line-3 bg-transparent text-ink-2 hover:bg-raised')}
          >
            Hold to flip <Kbd className="touch:hidden">H</Kbd>
          </button>
        )}
        <span className="phone:hidden text-[11.5px] text-ink-3">{HINT[layout]}</span>
      </div>
      <div
        ref={box}
        className={cn('flex-1 min-w-0 min-h-0', stacked ? cn('relative rounded-xl border border-line-2 overflow-hidden isolate', PHONE_EDGES) : 'flex gap-3 phone:gap-1')}
        onPointerMove={overlay ? onPointerMove : undefined}
        data-layout={layout}
      >
        {pane('from', from)}
        {pane('to', to)}
        {flip && (
          <span role="status" className="absolute z-[2] top-2 left-1/2 -translate-x-1/2 max-w-[80%] truncate rounded-md bg-chrome/90 border border-accent px-2 py-0.5 text-[11.5px] text-ink pointer-events-none">
            Showing From only: {from.label}
          </span>
        )}
        {stacked && !overlay && (
          <>
            <span className="absolute z-[2] bottom-2 left-2 max-w-[45%] truncate rounded-md bg-chrome/90 border border-line-3 px-2 py-0.5 text-[11.5px] text-ink-2 pointer-events-none" title={from.label}>
              <span className="text-ink-3">From </span>
              {from.label}
            </span>
            <span className="absolute z-[2] bottom-2 right-2 max-w-[45%] truncate rounded-md bg-chrome/90 border border-line-3 px-2 py-0.5 text-[11.5px] text-ink-2 pointer-events-none" title={to.label}>
              <span className="text-ink-3">To </span>
              {to.label}
            </span>
          </>
        )}
        {overlay && (
          <>
            <span className="absolute z-[2] bottom-2 left-2 max-w-[45%] truncate rounded-md bg-chrome/90 border border-line-3 px-2 py-0.5 text-[11.5px] text-ink-2 pointer-events-none" title={from.label}>
              {from.label}
            </span>
            <span className="absolute z-[2] bottom-2 right-2 max-w-[45%] truncate rounded-md bg-chrome/90 border border-line-3 px-2 py-0.5 text-[11.5px] text-ink-2 pointer-events-none" title={to.label}>
              {to.label}
            </span>
            <div
              role="slider"
              tabIndex={0}
              aria-label="Overlay divider"
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={split}
              aria-valuetext={`${split}% ${sideName(from)}, ${100 - split}% ${sideName(to)}`}
              data-testid="compare-divider"
              onKeyDown={onKey}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className="absolute z-[3] top-0 bottom-0 w-4 -ml-2 touch:w-11 touch:-ml-[22px] cursor-ew-resize flex justify-center touch-none focus-visible:outline-none group"
              style={{ left: `${split}%` }}
            >
              <span aria-hidden="true" className="w-0.5 h-full bg-accent group-focus-visible:w-1" />
              <span aria-hidden="true" className="absolute top-1/2 -translate-y-1/2 w-4 h-8 rounded-md bg-accent border border-ground group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-ink" />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
