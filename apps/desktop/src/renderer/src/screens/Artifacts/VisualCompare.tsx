/**
 * Compare › Visual (a design's two versions rendered, not their code): the From and To versions as
 * two live frames (`DesignFrame` on each version's read-only preview URL, ADR 0048), either
 * **Side by side** or **Overlay** (stacked, From on the left of a draggable divider and To on the
 * right; ← / → move the focused divider by 5%, Home / End to the edges).
 *
 * Scroll is synced: each frame's picker script posts its scroll offset once the screen turns sync on
 * (`oide-scroll-sync`), and the other frame is scrolled to it (`oide-scroll-to`). The frames are the
 * user's or an agent's code in opaque-origin sandboxes: only messages from those two windows that
 * parse as `PreviewPickerMessage` are used, and only for the scroll offset.
 *
 * The page is laid out at the Preview's Size (Fit, Desktop, Tablet, Mobile), as in Preview.
 *
 * Variations › Compare with current uses it too, on two pages of the current version (`VisualSide.current`):
 * the entry and a variant's page.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { PreviewPickerMessage } from '@oide/protocol';
import { SegmentedControl, cn } from '@oide/ui';
import { DesignFrame } from './Preview';

export type CompareLayout = 'side' | 'overlay';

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
}

const STEP = 5;
/** How the divider names a side: its version, or (a page of the current version) its label. */
const sideName = (s: VisualSide) => (s.current ? s.label : `v${s.version}`);
const clamp = (n: number) => Math.max(0, Math.min(100, n));

export function VisualCompare({ artifactId, title, from, to, width }: VisualCompareProps) {
  const [layout, setLayout] = useState<CompareLayout>('side');
  /** Overlay: where the divider sits, in % of the width from the left (From shows left of it). */
  const [split, setSplit] = useState(50);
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

  const pane = (which: 'from' | 'to', s: VisualSide) => (
    <div
      key={which}
      data-testid={`compare-${which}`}
      className={cn(overlay ? 'absolute inset-0 flex flex-col' : 'flex-1 min-w-0 min-h-0 flex flex-col gap-1.5', overlay && which === 'from' && 'z-[1]')}
      style={overlay && which === 'from' ? { clipPath: `inset(0 ${100 - split}% 0 0)` } : undefined}
    >
      {!overlay && (
        <span className="text-[12px] text-ink-2 truncate" title={s.label}>
          <span className="text-ink-3">{which === 'from' ? 'From ' : 'To '}</span>
          {s.label}
        </span>
      )}
      <div className={cn('relative flex-1 min-h-0 bg-raised overflow-hidden', !overlay && 'rounded-xl border border-line-2', dragging && '[&_iframe]:pointer-events-none')}>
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
    <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2">
      <div className="flex items-center gap-2 flex-wrap">
        <SegmentedControl
          label="Layout"
          options={[
            { value: 'side', label: 'Side by side' },
            { value: 'overlay', label: 'Overlay' },
          ]}
          value={layout}
          onChange={setLayout}
        />
        <span className="text-[11.5px] text-ink-3">{overlay ? 'Drag the divider, or focus it and use ← / →. Scrolling one scrolls both.' : 'Scrolling one scrolls both.'}</span>
      </div>
      <div
        ref={box}
        className={cn('flex-1 min-w-0 min-h-0', overlay ? 'relative rounded-xl border border-line-2 overflow-hidden' : 'flex gap-3')}
        onPointerMove={overlay ? onPointerMove : undefined}
      >
        {pane('from', from)}
        {pane('to', to)}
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
              className="absolute z-[3] top-0 bottom-0 w-4 -ml-2 cursor-ew-resize flex justify-center touch-none focus-visible:outline-none group"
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
