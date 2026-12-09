/**
 * Artifact previews:
 * - design: sandboxed <iframe> on `artifacts.previewUrl` (oide-artifact:// served by main with a
 *   CSP that allows no network but the sites the user allowed, ADR 0032: the full-size frame asks
 *   "Allow this site?" when the page is blocked from one, see HostPrompt.tsx; HTML as is, React through main's generated page and the bundled offline
 *   runtime). `sandbox="allow-scripts"` without `allow-same-origin` keeps it an opaque origin. A past
 *   version (History) loads `artifacts.previewUrl { id, version }`, its snapshot served read-only by
 *   main (ADR 0048), so React and multi-file versions render as they looked. With `draft` (the open
 *   view's Preview while there are unsaved edits) it loads main's draft URL, which answers the edited
 *   files with their unsaved text (`artifacts.previewDraft`, draftStore.ts), and reloads on each new
 *   draft where the page was scrolled to. When main has no preview URL (dev:web mock) HTML goes in
 *   via `srcdoc` with an empty sandbox (no scripts at all); React source never does, a short notice
 *   shows instead.
 * - doc: Markdown rendered with `marked`, sanitised with DOMPurify.
 * - whiteboard: read-only SVG render of the Excalidraw JSON (v1; no embedded Excalidraw editor).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { looksLikeReact, PreviewPickerMessage, type ArtifactKind } from '@oide/protocol';
import { cn } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { copySwatchOnClick } from '../../lib/colourSwatches';
import { headingId, renderMarkdown } from '../../lib/markdown';
import { toast } from '../../stores/ui';
import { BoardMini } from './Board/BoardMini';
import { HostPromptBar, useHostPrompts } from './HostPrompt';
import { frameFit, type FrameFit } from './model';
import { WhiteboardSvg } from './Whiteboard';

export function MarkdownView({
  source,
  className,
  viewRef,
  onClickCapture,
  images,
}: {
  source: string;
  className?: string;
  viewRef?: Ref<HTMLDivElement>;
  onClickCapture?: (e: React.MouseEvent<HTMLDivElement>) => void;
  /** A kanban card's images by path (data: URLs): `images/<hash>.png` shows the board's file (kanban-boards.md › Images). */
  images?: Readonly<Record<string, string>>;
}) {
  // Sanitised by DOMPurify in renderMarkdown.
  const html = useMemo(() => renderMarkdown(source, images ? { images } : {}), [source, images]);
  return (
    <div
      ref={viewRef}
      className={cn('oide-md', className)}
      onClickCapture={onClickCapture}
      onClick={(e) => {
        // A colour swatch copies its value.
        if (copySwatchOnClick(e.target)) return;
        // Links never navigate the app window: https links open in the system browser.
        const a = (e.target as HTMLElement).closest('a');
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute('href') ?? '';
        // A link to a heading of the doc (`#install`, GitHub-style) scrolls to it.
        if (href.startsWith('#') && href.length > 1) {
          let want = href.slice(1);
          try {
            want = decodeURIComponent(want);
          } catch {
            /* keep it as written */
          }
          const root = e.currentTarget;
          const el = root.querySelector(`#${CSS.escape(headingId(want))}`) ?? root.querySelector(`#${CSS.escape(`oide-h-${want}`)}`);
          el?.scrollIntoView?.({ block: 'start' });
          return;
        }
        // Main refuses hosts off the allow-list: say so rather than a click that does nothing.
        if (/^https:\/\//i.test(href))
          void oide.invoke('shell.openExternal', { url: href }).catch((err: unknown) => toast(`Could not open ${href}: ${ipcErrorMessage(err)}`, 'error'));
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** Width and height of an element, tracked with ResizeObserver. */
function useBox<T extends HTMLElement>(): [React.RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setBox((b) => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }));
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, box];
}

interface DesignFrameProps {
  artifactId: string;
  title: string;
  /** HTML used when there is no preview URL (for a past version: its entry's text). */
  html: string;
  /** Use `html` even when main serves a preview URL (unsaved edits). */
  forceInline?: boolean;
  /**
   * A past version (History): the frame loads that version's snapshot, served read-only by main
   * (ADR 0048); `html` (its entry's text) is only the fallback when main serves no URL.
   */
  pastVersion?: number;
  /** Render a 1280px-wide page scaled down to the box (thumbnail-style preview). */
  scaled?: boolean;
  /** Bumped after a save so the iframe reloads. */
  version?: number;
  /** Bumped to load the same page again (Undo of a Layers edit: the page plays the pending edits left). */
  reload?: number;
  /**
   * Live preview of unsaved edits: main's draft number (draftStore.ts `usePreviewDraftRev`). Set,
   * the frame loads the draft URL and reloads on each new number, keeping the scroll position.
   */
  draft?: number;
  className?: string;
  /** The frame element (point and comment talks to its window). */
  frameRef?: Ref<HTMLIFrameElement>;
  /**
   * How the preview is shown: `url` (main serves it, with the picker script), `inline` (srcdoc, no
   * scripts, no picker), `react` (a notice), `loading` (asking main for the URL).
   */
  onSource?: (source: DesignSource) => void;
  /** Shown instead of the inline (srcdoc) preview when main serves no URL (thumbnails have no HTML at hand). */
  fallback?: React.ReactNode;
  /** No scrollbar in the frame (thumbnails: the page is cut at the box, nothing to scroll to). */
  noScroll?: boolean;
  /**
   * Render the page at this CSS width (the Preview's Size: Desktop, Tablet, Mobile) and the box's
   * height, centred, scaled down when the box is narrower. Undefined: fill the box (Fit).
   */
  width?: number;
  /** Where the frame sits in the box (its CSS size, scale and offset), each time it changes. */
  onFit?: (fit: FrameFit) => void;
  /** Another page of the design than its entry (an .html file path; the Canvas shows every page, Variations each variant's). */
  page?: string;
  /** Ask "Allow this site?" when the page is blocked from one (default on; the Canvas's frames don't). */
  hostPrompts?: boolean;
}

export type DesignSource = 'url' | 'inline' | 'react' | 'loading';

export function DesignFrame({ artifactId, title, html, forceInline, pastVersion, scaled, version, reload = 0, draft, className, frameRef, onSource, fallback, noScroll, width: fixed, onFit, page, hostPrompts = true }: DesignFrameProps) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [ref, box] = useBox<HTMLDivElement>();
  const width = box.w;
  // Unsaved edits apply to the current version's entry only (not a past version or another page).
  const drafting = draft !== undefined && pastVersion === undefined && !page;

  useEffect(() => {
    if (forceInline) return;
    let live = true;
    setUrl(undefined);
    invokeOr(
      'artifacts.previewUrl',
      pastVersion !== undefined ? { id: artifactId, version: pastVersion } : page ? { id: artifactId, page } : drafting ? { id: artifactId, draft: true } : { id: artifactId },
      null,
    )
      .then((r) => live && setUrl(r?.url ?? null))
      .catch(() => live && setUrl(null));
    return () => {
      live = false;
    };
  }, [artifactId, forceInline, pastVersion, version, page, drafting]);

  const PAGE = 1280;
  const scale = scaled && width ? width / PAGE : 1;
  // A fixed size (not thumbnails): that CSS width, centred, scaled down to the box when wider.
  const sized = !scaled && !!fixed;
  const fit = useMemo(() => frameFit(box, scaled ? undefined : fixed), [box, scaled, fixed]);
  useEffect(() => onFit?.(fit), [fit, onFit]);
  const frameStyle: React.CSSProperties | undefined =
    scaled && width
      ? { width: PAGE, height: `${100 / scale}%`, transform: `scale(${scale})`, transformOrigin: '0 0' }
      : sized
        ? { position: 'absolute', top: 0, left: fit.left, width: fixed, height: box.h ? fit.h : '100%', ...(fit.scale < 1 ? { transform: `scale(${fit.scale})`, transformOrigin: '0 0' } : {}) }
        : undefined;
  const common = {
    title: `Preview of ${title}`,
    className: cn('border-0 bg-white block', !scaled && !sized && 'w-full h-full'),
    style: frameStyle,
    referrerPolicy: 'no-referrer' as const,
    tabIndex: scaled ? -1 : 0,
    ...(noScroll ? { scrolling: 'no' } : {}),
  };

  // React needs the runtime that main serves with the saved version: it never goes into srcdoc.
  const inline = forceInline || url === null;
  const react = useMemo(() => inline && looksLikeReact(html), [inline, html]);
  const source: DesignSource = react ? 'react' : inline ? 'inline' : url ? 'url' : 'loading';
  useEffect(() => onSource?.(source), [source, onSource]);

  // The full-size preview asks before the page loads from a site (thumbnails show what is allowed).
  const own = useRef<HTMLIFrameElement | null>(null);
  const setFrame = useCallback(
    (el: HTMLIFrameElement | null) => {
      own.current = el;
      if (typeof frameRef === 'function') frameRef(el);
      else if (frameRef) (frameRef as React.MutableRefObject<HTMLIFrameElement | null>).current = el;
    },
    [frameRef],
  );
  const asks = hostPrompts && !scaled && source === 'url';
  const hosts = useHostPrompts(artifactId, own, asks);
  const frameKey = `${url}#${version ?? 0}#${hosts.reloads}#${drafting ? draft : ''}#${reload}`;
  useKeptScroll(own, frameKey, !scaled && source === 'url');

  return (
    <div ref={ref} className={cn('relative overflow-hidden', className)}>
      {inline && fallback !== undefined ? (
        fallback
      ) : react ? (
        <ReactNotice
          text={
            forceInline
              ? 'Only the saved version of a React design can be previewed. Save your changes, or use Compare to see older versions.'
              : pastVersion !== undefined
                ? `v${pastVersion} of a React design can't be previewed here. Use Compare to see its code.`
                : 'React designs preview in the desktop app.'
          }
          scaled={scaled}
        />
      ) : inline ? (
        <iframe ref={setFrame} {...common} sandbox="" srcDoc={html} />
      ) : url ? (
        <iframe ref={setFrame} key={frameKey} {...common} sandbox="allow-scripts" src={url} />
      ) : null}
      {asks && <HostPromptBar prompts={hosts} />}
    </div>
  );
}

/**
 * Where the served page was scrolled to (the picker's `oide-scroll`), put back when the frame reloads
 * (`key` changes: a new draft, a save, an allowed site) once the new page's picker is ready. A page
 * the user opened inside the frame (a link) keeps its own position.
 */
function useKeptScroll(frame: React.RefObject<HTMLIFrameElement | null>, key: string, on: boolean) {
  const last = useRef<{ x: number; y: number } | null>(null);
  const restore = useRef<{ x: number; y: number } | null>(null);
  const prevKey = useRef(key);
  useEffect(() => {
    if (prevKey.current === key) return;
    prevKey.current = key;
    restore.current = last.current;
  }, [key]);
  useEffect(() => {
    if (!on) return;
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win) return;
      const parsed = PreviewPickerMessage.safeParse(e.data);
      if (!parsed.success) return;
      const m = parsed.data;
      if (m.type === 'oide-scroll') last.current = { x: m.x, y: m.y };
      else if (m.type === 'oide-picker-ready') {
        const to = restore.current;
        restore.current = null;
        last.current = to;
        // The frame is an opaque origin: '*' is the only target it matches; only two numbers go in.
        if (to && (to.x > 0 || to.y > 0)) win.postMessage({ type: 'oide-scroll-to', x: to.x, y: to.y }, '*');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frame, on]);
}

/** Stands in for a React design's preview where only the saved version can run (past versions). */
function ReactNotice({ text, scaled }: { text: string; scaled?: boolean }) {
  return (
    <div role="note" className={cn('absolute inset-0 flex items-center justify-center bg-raised text-ink-2 text-center', scaled ? 'p-4 text-[12.5px]' : 'p-6 text-[13px]')}>
      {text}
    </div>
  );
}

export interface ArtifactPreviewProps {
  artifactId: string;
  title: string;
  kind: ArtifactKind;
  content: string;
  forceInline?: boolean;
  /** A past version (History): a design loads its snapshot from main (`DesignFrame`). */
  pastVersion?: number;
  /** Compact (detail pane) vs full (Open view). */
  compact?: boolean;
  version?: number;
  className?: string;
}

export function ArtifactPreview({ artifactId, title, kind, content, forceInline, pastVersion, compact, version, className }: ArtifactPreviewProps) {
  if (kind === 'design')
    return <DesignFrame artifactId={artifactId} title={title} html={content} forceInline={forceInline} {...(pastVersion !== undefined ? { pastVersion } : {})} scaled={compact} version={version} className={cn('w-full h-full', className)} />;
  if (kind === 'doc')
    return (
      <div className={cn('relative w-full h-full overflow-auto', compact && 'overflow-hidden', className)}>
        <MarkdownView source={content} className={compact ? 'oide-md-compact' : undefined} />
        {/* The compact preview is cut at a fixed height: fade the last line out instead of slicing it. */}
        {compact && <div aria-hidden="true" className="oide-md-fade" />}
      </div>
    );
  if (kind === 'board') return <BoardMini json={content} title={title} className={cn('w-full h-full', className)} />;
  return <WhiteboardSvg json={content} title={title} className={cn('w-full h-full', className)} />;
}

/** Stylised thumbnails from the design (grid cards): grey blocks per kind, not real content. */
export function KindThumb({ kind }: { kind: ArtifactKind }) {
  if (kind === 'design')
    return (
      <div className="absolute inset-[14px] flex gap-1.5" aria-hidden="true">
        <div className="w-[22%] bg-line-2 rounded-[4px]" />
        <div className="flex-1 grid grid-cols-3 gap-[5px]">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="bg-line-5 rounded-xs" />
          ))}
        </div>
      </div>
    );
  if (kind === 'doc')
    return (
      <div className="absolute inset-x-5 inset-y-4 flex flex-col gap-2" aria-hidden="true">
        <div className="w-[55%] h-[9px] bg-line-3 rounded-xs" />
        {[92, 86, 90, 60].map((w) => (
          <div key={w} className="h-[5px] bg-line-5 rounded-xs" style={{ width: `${w}%` }} />
        ))}
      </div>
    );
  if (kind === 'board')
    return (
      <div className="absolute inset-x-4 inset-y-4 flex gap-1.5" aria-hidden="true">
        {[3, 2, 4, 1].map((n, i) => (
          <div key={i} className="flex-1 flex flex-col gap-1 rounded-[4px] bg-line-2 p-1">
            {Array.from({ length: n }, (_, j) => (
              <div key={j} className="h-[10px] bg-line-5 rounded-xs" />
            ))}
          </div>
        ))}
      </div>
    );
  return (
    <div aria-hidden="true">
      <div className="absolute left-[18px] top-[26px] w-[52px] h-[30px] border-[1.5px] border-link rounded-sm" />
      <div className="absolute left-[70px] top-[41px] w-9 h-[1.5px] bg-ink-4" />
      <div className="absolute left-[106px] top-[26px] w-[52px] h-[30px] border-[1.5px] border-ok rounded-[15px]" />
      <div className="absolute left-[60px] top-[74px] w-[60px] h-[26px] bg-warn-line rounded-xs" />
    </div>
  );
}
