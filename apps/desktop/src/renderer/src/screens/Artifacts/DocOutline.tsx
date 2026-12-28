/**
 * A doc Preview's Outline (the toolbar beside Preview | Code | Compare): a menu of the doc's headings
 * that scrolls the Preview to the one picked. Shown only for docs with three headings or more. The ids
 * come from `docHeadings`, the same ones `renderMarkdown` puts on the rendered headings. On a phone the
 * button asks for a sheet (`onSheet`), which lists them (`DocOutlineList`).
 */
import { useMemo } from 'react';
import { Button, Icon, Menu, cn } from '@oide/ui';
import { docHeadings } from '../../lib/markdown';
import { trackDocOutlineJump } from '../../lib/telemetry';

/** Fewer headings than this: no Outline (nothing to jump between). */
export const OUTLINE_MIN_HEADINGS = 3;

const UNTITLED = 'Untitled section';
const INDENT = ['', 'pl-3', 'pl-6', 'pl-9', 'pl-12', 'pl-[60px]'];

function useOutline(source: string) {
  const headings = useMemo(() => docHeadings(source), [source]);
  const top = Math.min(...headings.map((h) => h.depth));
  return { headings, look: (h: { depth: number }) => cn('block', INDENT[h.depth - top], h.depth === top ? 'font-semibold' : 'text-ink-2') };
}

export function DocOutline({ source, onJump, onSheet }: { source: string; onJump: (id: string) => void; onSheet?: () => void }) {
  const { headings, look } = useOutline(source);
  if (headings.length < OUTLINE_MIN_HEADINGS) return null;
  if (onSheet)
    return (
      <Button icon="align-left" aria-haspopup="dialog" onClick={onSheet} className="shrink-0">
        Outline
      </Button>
    );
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
        label: <span className={cn('truncate max-w-[340px]', look(h))}>{h.text || UNTITLED}</span>,
        onSelect: () => {
          onJump(h.id);
          trackDocOutlineJump(headings.length);
        },
      }))}
    />
  );
}

/** The Outline's sheet on a phone: every heading in full, a finger high. */
export function DocOutlineList({ source, onJump }: { source: string; onJump: (id: string) => void }) {
  const { headings, look } = useOutline(source);
  return (
    <ul aria-label="Sections" className="m-0 p-2 list-none">
      {headings.map((h) => (
        <li key={h.id}>
          <button
            type="button"
            onClick={() => {
              onJump(h.id);
              trackDocOutlineJump(headings.length);
            }}
            className="w-full min-h-11 px-2 py-1.5 rounded-md border-0 bg-transparent text-left text-[14px] text-ink hover:bg-raised"
          >
            <span className={look(h)}>{h.text || UNTITLED}</span>
          </button>
        </li>
      ))}
    </ul>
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
