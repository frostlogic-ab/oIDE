import { flushSync } from 'react-dom';

/** What scrolls around `el`: the screen, the panel or, on a phone, the sheet. */
function scrollerOf(el: HTMLElement): HTMLElement | undefined {
  for (let up = el.parentElement; up; up = up.parentElement) if (/auto|scroll/.test(getComputedStyle(up).overflowY)) return up;
  return undefined;
}

const ROW = '[data-log-row]';

/**
 * Runs an update that puts rows on top of `list`, and scrolls so that what the person reads stays where it is: a row that is
 * open or has the focus, else the first one in view. At the very top with nothing open, new rows come into view. The focus stays in its row.
 */
export function keepPlace(list: HTMLElement | null, update: () => void): void {
  const focused = list?.contains(document.activeElement) ? document.activeElement!.closest<HTMLElement>(ROW)?.dataset.logRow : undefined;
  keepScroll(list, update);
  // A row that moves to another day is made anew, and the focus was in the old one.
  if (focused !== undefined && !list!.contains(document.activeElement)) rowOf(list!, focused)?.querySelector('button')?.focus({ preventScroll: true });
}

const rowOf = (list: HTMLElement, key: string) => [...list.querySelectorAll<HTMLElement>(ROW)].find((row) => row.dataset.logRow === key);

function keepScroll(list: HTMLElement | null, update: () => void): void {
  const scroller = list ? scrollerOf(list) : undefined;
  if (!list || !scroller) return flushSync(update);
  const view = scroller.getBoundingClientRect();
  const topOf = (row: Element) => row.getBoundingClientRect().top;
  const inView = [...list.querySelectorAll<HTMLElement>(ROW)].filter((row) => row.getBoundingClientRect().bottom > view.top && topOf(row) < view.bottom);
  const read = inView.find((row) => row.dataset.open !== undefined || row.contains(document.activeElement)) ?? (scroller.scrollTop > 0 ? inView[0] : undefined);
  const key = read?.dataset.logRow;
  const was = read && topOf(read);
  flushSync(update);
  const now = key === undefined ? undefined : rowOf(list, key);
  if (now && was !== undefined) scroller.scrollTop += topOf(now) - was;
}
