import { create } from 'zustand';
import type { TipId } from '@oide/protocol';
import { useSettings } from './settings';

/**
 * One-time teaching tips (components/OnceTip.tsx): at most one is on screen at a time. Tips that
 * become due while another is showing wait their turn in `waiting`, first come first served.
 */
interface TipsState {
  active: TipId | null;
  waiting: TipId[];
}

export const useTips = create<TipsState>()(() => ({ active: null, waiting: [] }));

/** Ask for `id` to be shown: now when nothing else is, else after the tips ahead of it. */
export function requestTip(id: TipId): void {
  const { active, waiting } = useTips.getState();
  if (active === id || waiting.includes(id)) return;
  if (active === null) useTips.setState({ active: id });
  else useTips.setState({ waiting: [...waiting, id] });
}

/** `id` closed or no longer wants showing: the next waiting tip (if any) takes its place. */
export function releaseTip(id: TipId): void {
  const { active, waiting } = useTips.getState();
  if (active === id) {
    const [next = null, ...rest] = waiting;
    useTips.setState({ active: next, waiting: rest });
  } else if (waiting.includes(id)) {
    useTips.setState({ waiting: waiting.filter((w) => w !== id) });
  }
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
