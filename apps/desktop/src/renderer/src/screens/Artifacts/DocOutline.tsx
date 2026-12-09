/**
 * A doc Preview's Outline (the toolbar beside Preview | Code | Compare): a menu of the doc's headings
 * that scrolls the Preview to the one picked. Shown only for docs with three headings or more. The ids
 * come from `docHeadings`, the same ones `renderMarkdown` puts on the rendered headings.
 */
import { useMemo } from 'react';
import { Icon, Menu } from '@oide/ui';
import { docHeadings } from '../../lib/markdown';
import { trackDocOutlineJump } from '../../lib/telemetry';

/** Fewer headings than this: no Outline (nothing to jump between). */
export const OUTLINE_MIN_HEADINGS = 3;

const INDENT = ['', 'pl-3', 'pl-6', 'pl-9', 'pl-12', 'pl-[60px]'];

export function DocOutline({ source, onJump }: { source: string; onJump: (id: string) => void }) {
  const headings = useMemo(() => docHeadings(source), [source]);
  if (headings.length < OUTLINE_MIN_HEADINGS) return null;
  const top = Math.min(...headings.map((h) => h.depth));
  return (
    <Menu
      label="Outline"
      triggerTitle="Jump to a section of this doc"
      trigger={
        <>
          <Icon name="align-left" size={14} className="text-ink-3" />
          Outline
        </>
      }
      items={headings.map((h) => ({
        id: h.id,
        title: h.text,
        label: <span className={`block truncate max-w-[340px] ${INDENT[h.depth - top] ?? ''} ${h.depth === top ? 'font-semibold' : 'text-ink-2'}`}>{h.text || 'Untitled section'}</span>,
        onSelect: () => {
          onJump(h.id);
          trackDocOutlineJump(headings.length);
        },
      }))}
    />
  );
}

/** Scrolls a rendered doc to the heading with this id and puts focus on it (so reading and Tab go on from there). */
export function jumpToHeading(root: HTMLElement | null, id: string): void {
  const el = root?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  if (!el) return;
  const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView?.({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
}
