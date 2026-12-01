import { create } from 'zustand';
import type { TipId } from '@oide/protocol';
import { useSettings } from './settings';

/**
 * One-time teaching tips (components/OnceTip.tsx): at most one is on screen at a time. Tips that
 * become due while another is showing wait their turn in `waiting`, first come first served, and
 * show `TIP_GAP_MS` after the one before closed, so a few due tips never feel like a guided tour.
 *
 * One tip can be mounted many times (one per Wall tile, say): every mounted copy is an `owner` that
 * asks for a turn, and only the first to get it shows the tip; the others drop out of the queue.
 */
export interface TipTurn {
  id: TipId;
  /** The mounted `OnceTip` that asked (its `useId`). */
  owner: string;
}

interface TipsState {
  active: TipTurn | null;
  waiting: TipTurn[];
}

/** Pause between one tip closing and the next waiting tip showing. */
export const TIP_GAP_MS = 2500;

export const useTips = create<TipsState>()(() => ({ active: null, waiting: [] }));

let gapTimer: ReturnType<typeof setTimeout> | undefined;
/** Until when the next tip waits after the last one closed (0: no pause pending). */
let gapUntil = 0;

/** The first waiting turn takes the slot (the other copies of the same tip leave the queue). */
function promote(): void {
  const { active, waiting } = useTips.getState();
  if (active || !waiting.length || Date.now() < gapUntil) return;
  const [next, ...rest] = waiting as [TipTurn, ...TipTurn[]];
  useTips.setState({ active: next, waiting: rest.filter((w) => w.id !== next.id) });
}

/** Ask for `id` to be shown by `owner`: now when nothing else is, else after the tips ahead of it. */
export function requestTip(id: TipId, owner: string): void {
  const { active, waiting } = useTips.getState();
  if (active?.id === id || waiting.some((w) => w.owner === owner)) return;
  useTips.setState({ waiting: [...waiting, { id, owner }] });
  promote();
}

/**
 * `owner` closed its tip or no longer wants it shown: when it was on screen, the next waiting tip
 * (if any) takes its place after the pause.
 */
export function releaseTip(id: TipId, owner: string): void {
  const { active, waiting } = useTips.getState();
  if (active?.id === id && active.owner === owner) {
    useTips.setState({ active: null });
    gapUntil = Date.now() + TIP_GAP_MS;
    clearTimeout(gapTimer);
    gapTimer = setTimeout(() => {
      gapUntil = 0;
      promote();
    }, TIP_GAP_MS);
  } else if (waiting.some((w) => w.owner === owner)) {
    useTips.setState({ waiting: waiting.filter((w) => w.owner !== owner) });
  }
}

/** Tests: an empty queue with no pause pending. */
export function resetTips(): void {
  clearTimeout(gapTimer);
  gapUntil = 0;
  useTips.setState({ active: null, waiting: [] });
}

/** Has `id` been shown before (settings `ui.tipsSeen`)? Unknown while settings are not loaded. */
export function tipSeen(id: TipId): boolean | undefined {
  const settings = useSettings.getState().settings;
  return settings ? settings.ui.tipsSeen.includes(id) : undefined;
}

/** Remember that `id` was shown, so it never shows again (in any window, after any restart). */
export async function markTipSeen(id: TipId): Promise<void> {
  const seen = useSettings.getState().settings?.ui.tipsSeen ?? [];
  if (seen.includes(id)) return;
  await useSettings.getState().update({ ui: { tipsSeen: [...seen, id] } });
}
