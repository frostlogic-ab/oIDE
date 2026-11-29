/**
 * Thumbnail of an artifact for the Artifacts grid cards and the Wall's Artifacts aside, from
 * `artifacts.thumbnail`: a design is a JPEG snapshot main rendered once for this version (no live
 * frame per card: a React design would compile in every one), a doc is the start of its Markdown, a
 * board or whiteboard is drawn from its JSON. Decorative (`aria-hidden`, no pointer events, out of the
 * tab order): the card around it is the control and carries the title. Until the card scrolls into
 * view, while main works on it, and for an artifact with nothing to show (no files, a running or
 * failed retrieval, a broken import, a snapshot that failed), it shows the `placeholder` (the
 * stylised kind blocks).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ArtifactMeta, CommandOutput } from '@oide/protocol';
import { cn } from '@oide/ui';
import { invokeOr } from '../../lib/bridge';
import { MarkdownView } from './Preview';
import { BoardMini } from './Board/BoardMini';
import { WhiteboardSvg } from './Whiteboard';
import './artifacts.css';

type ThumbMeta = Pick<ArtifactMeta, 'id' | 'kind' | 'title' | 'version' | 'updatedAt' | 'brokenImport' | 'retrieval'>;
type Thumb = CommandOutput<'artifacts.thumbnail'>;

/**
 * Thumbnails already fetched this session, by artifact, version and update time: going back to the
 * grid, or the Wall aside showing the same artifacts, asks main again for none of them.
 */
const CACHE_MAX = 300;
const cache = new Map<string, Thumb>();
const pending = new Map<string, Promise<Thumb>>();

function thumbKey(meta: ThumbMeta): string {
  return `${meta.id}@${meta.version}@${meta.updatedAt}`;
}

function loadThumb(meta: ThumbMeta): Promise<Thumb> {
  const key = thumbKey(meta);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const running = pending.get(key);
  if (running) return running;
  const p = invokeOr('artifacts.thumbnail', { id: meta.id }, { type: 'none' } as Thumb)
    .catch((): Thumb => ({ type: 'none' }))
    .then((t) => {
      cache.set(key, t);
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
      return t;
    })
    .finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

/** Tests: forget every fetched thumbnail. */
export function clearThumbnailCache(): void {
  cache.clear();
  pending.clear();
}

/** True once the element has been near the viewport (then stays true: no reload on scroll). */
function useSeen<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** Whether a thumbnail can show real content for this artifact. */
export function hasThumbnail(meta: ThumbMeta): boolean {
  const r = meta.retrieval?.status;
  return meta.version > 0 && !meta.brokenImport && r !== 'retrieving' && r !== 'failed';
}

export function ArtifactThumbnail({ meta, placeholder, className }: { meta: ThumbMeta; placeholder: ReactNode; className?: string }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const live = seen && hasThumbnail(meta);
  return (
    <div ref={ref} aria-hidden="true" className={cn('relative overflow-hidden pointer-events-none select-none', className)}>
      {live ? <ThumbContent meta={meta} placeholder={placeholder} /> : placeholder}
    </div>
  );
}

/** What main sent for this version; the last one stays up while a newer version loads. */
function ThumbContent({ meta, placeholder }: { meta: ThumbMeta; placeholder: ReactNode }) {
  const key = thumbKey(meta);
  const [thumb, setThumb] = useState<Thumb | undefined>(() => cache.get(key));
  useEffect(() => {
    let on = true;
    const hit = cache.get(key);
    if (hit) setThumb(hit);
    else void loadThumb(meta).then((t) => on && setThumb(t));
    return () => {
      on = false;
    };
    // `key` covers the fields of `meta` that change what main sends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!thumb || thumb.type === 'none') return <>{placeholder}</>;
  if (thumb.type === 'image') return <img src={thumb.url} alt="" draggable={false} decoding="async" className="absolute inset-0 w-full h-full object-cover object-left-top bg-white" />;
  if (meta.kind === 'doc')
    return (
      <div className="absolute inset-0 bg-raised">
        <MarkdownView source={thumb.content} className="oide-md-compact" />
        <div className="oide-md-fade" />
      </div>
    );
  if (meta.kind === 'board') return <BoardMini json={thumb.content} title={meta.title} decorative className="absolute inset-0 w-full h-full" />;
  if (meta.kind === 'whiteboard') return <WhiteboardSvg json={thumb.content} title={meta.title} className="absolute inset-0 w-full h-full" />;
  return <>{placeholder}</>;
}
