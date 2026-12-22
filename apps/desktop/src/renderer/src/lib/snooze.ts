/**
 * Do not disturb: `settings.agents.notifications.snoozedUntil` (ms since the epoch, 0 = off). Main
 * suppresses desktop notifications, the taskbar flash and the orchestrator's voice while it is in the
 * future; in-app toasts still show. The status bar bell and the "Pause notifications" command both go through here.
 */
import { notificationsPausedUntil, snoozeEnd, type SnoozeChoice } from '@oide/protocol';
import { useSettings } from '../stores/settings';
import { toast } from '../stores/ui';
import { ipcErrorMessage } from './bridge';
import { trackNotificationsSnoozed } from './telemetry';

/** When the pause ends, or undefined when notifications are on. */
export function snoozedUntilOf(settings: { agents: { notifications: { snoozedUntil?: number } } } | null | undefined, now = Date.now()): number | undefined {
  return notificationsPausedUntil(settings?.agents.notifications, now);
}

async function save(snoozedUntil: number): Promise<boolean> {
  try {
    await useSettings.getState().update({ agents: { notifications: { snoozedUntil } } });
    return true;
  } catch (err) {
    toast(`Could not save: ${ipcErrorMessage(err)}`, 'error');
    return false;
  }
}

/** Pause desktop notifications for a while. */
export async function snoozeNotifications(choice: SnoozeChoice, now = Date.now()): Promise<void> {
  if (await save(snoozeEnd(choice, now))) trackNotificationsSnoozed(choice);
}

/** Resume desktop notifications now. */
export async function resumeNotifications(): Promise<void> {
  if (await save(0)) trackNotificationsSnoozed('off');
}
