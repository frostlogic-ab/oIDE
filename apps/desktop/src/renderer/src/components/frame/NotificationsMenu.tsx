import { useEffect, useState } from 'react';
import { Icon, Menu, type MenuItem } from '@oide/ui';
import { formatResetTime } from '../../lib/format';
import { resumeNotifications, snoozeNotifications, snoozedUntilOf } from '../../lib/snooze';
import { useSettings } from '../../stores/settings';

/** setTimeout stores its delay in 32 bits: longer waits fire at once. */
const MAX_TIMER = 2 ** 31 - 1;

/**
 * Status bar bell (Do not disturb). Pause desktop notifications for 1 hour, 4 hours or until
 * tomorrow 08:00; while paused the bell is crossed out and amber, and the menu offers Resume. Main
 * applies it (`agents.notifications.snoozedUntil`); in-app toasts keep showing. The bar re-renders
 * when the pause ends.
 */
export function NotificationsMenu() {
  const until = useSettings((s) => snoozedUntilOf(s.settings));
  const [, tick] = useState(0);
  useEffect(() => {
    if (!until) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.min(Math.max(until - Date.now(), 0) + 50, MAX_TIMER));
    return () => clearTimeout(t);
  }, [until]);
  // `until` came from the store at render time; a re-render after expiry must read the clock again.
  const active = until !== undefined && until > Date.now() ? until : undefined;

  const items: MenuItem[] = active
    ? [
        { id: 'resume', label: 'Resume notifications', icon: 'bell', onSelect: () => void resumeNotifications() },
        { id: 'until', label: `Paused until ${formatResetTime(active)}`, disabled: true, onSelect: () => {} },
      ]
    : [
        { id: '1h', label: 'Pause notifications for 1 hour', onSelect: () => void snoozeNotifications('1h') },
        { id: '4h', label: 'Pause notifications for 4 hours', onSelect: () => void snoozeNotifications('4h') },
        { id: 'tomorrow', label: 'Pause notifications until tomorrow', onSelect: () => void snoozeNotifications('tomorrow') },
      ];

  // The name says it when paused: the crossed-out amber bell alone does not reach a screen reader.
  const name = active ? `Notifications paused until ${formatResetTime(active)}` : 'Notifications';

  return (
    <Menu
      label={name}
      triggerTitle={name}
      side="top"
      align="end"
      portal
      items={items}
      trigger={<Icon name={active ? 'bell-off' : 'bell'} size={14} />}
      triggerClassName={`h-[22px] w-[26px] justify-center px-0 rounded-[5px] border-0 bg-transparent hover:bg-selected focus-visible:bg-selected ${active ? 'text-warn' : 'text-ink-3 hover:text-ink'}`}
    />
  );
}
