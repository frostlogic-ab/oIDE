import { create } from 'zustand';
import type { VoiceEvent, VoiceShortcutStatus } from '@oide/protocol';
import { oide } from '../bridge';
import { comboLabel, keymap } from '../keymap';
import { toast, useUi } from '../../stores/ui';

/**
 * Whether the push-to-talk shortcut works while another app has focus (main's `PushToTalkShortcut`, wiki voice-in.md):
 * the last result for Settings › Orchestrator, and the one warning main sends to one window when another app holds it.
 */
export const useShortcutStatus = create<{ status: VoiceShortcutStatus | null }>()(() => ({ status: null }));

/** The warning when another app holds the shortcut `combo`. */
export const shortcutTakenWarning = (combo: string, mac: boolean): string =>
  `${comboLabel(combo, mac)} is used by another app, so push to talk works only inside oIDE. Change it in Settings › Orchestrator.`;

/** Subscribe to main's results and load the last one. Returns the stop. */
export function connectShortcutStatus(): () => void {
  let heard = false;
  let warning: { combo: string; toastId: number } | undefined;
  const off = oide.on('voice.event', (e: VoiceEvent) => {
    if (e.kind === 'shortcut') {
      heard = true;
      useShortcutStatus.setState({ status: e.status ?? null });
      // It works again, or it is another shortcut now: the warning is over.
      if (warning && (e.status?.state !== 'taken' || e.status.combo !== warning.combo)) {
        useUi.getState().dismissToast(warning.toastId);
        warning = undefined;
      }
    } else if (e.kind === 'shortcut-taken') {
      // Until closed: it usually comes just as the person leaves for another app.
      warning = { combo: e.combo, toastId: toast(shortcutTakenWarning(e.combo, keymap.mac), 'warning', { duration: 0, key: 'push-to-talk-shortcut' }) };
    }
  });
  void oide
    .invoke('voice.status', undefined)
    .then((s) => {
      // An event that came meanwhile is newer.
      if (!heard) useShortcutStatus.setState({ status: s.shortcut ?? null });
    })
    .catch(() => undefined);
  return off;
}
