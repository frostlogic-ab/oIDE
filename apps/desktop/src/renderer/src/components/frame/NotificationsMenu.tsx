import { Icon, Menu, type MenuItem } from '@oide/ui';
import { formatResetTime } from '../../lib/format';
import { resumeNotifications, snoozeNotifications, useSnoozedUntil } from '../../lib/snooze';
import { useSettings } from '../../stores/settings';

/**
 * Status bar bell (Do not disturb). Pause desktop notifications for 1 hour, 4 hours or until
 * tomorrow 08:00; while paused the bell is crossed out and amber, and the menu offers Resume. Main
 * applies it (`agents.notifications.snoozedUntil`); in-app toasts keep showing. The bar re-renders
 * when the pause ends (`useSnoozedUntil`). While the orchestrator is on, a disabled line says the
 * pause covers its voice too.
 */
export function NotificationsMenu() {
  const active = useSnoozedUntil();
  const orchestratorOn = useSettings((s) => s.settings?.orchestrator.enabled ?? false);

  const items: MenuItem[] = active
    ? [
        { id: 'resume', label: 'Resume notifications', icon: 'bell', onSelect: () => void resumeNotifications() },
        { id: 'until', label: `${orchestratorOn ? 'Pop-ups and orchestrator voice paused' : 'Paused'} until ${formatResetTime(active)}`, disabled: true, onSelect: () => {} },
      ]
    : [
        { id: '1h', label: 'Pause notifications for 1 hour', onSelect: () => void snoozeNotifications('1h') },
        { id: '4h', label: 'Pause notifications for 4 hours', onSelect: () => void snoozeNotifications('4h') },
        { id: 'tomorrow', label: 'Pause notifications until tomorrow', onSelect: () => void snoozeNotifications('tomorrow') },
        ...(orchestratorOn ? [{ id: 'orchestrator', label: 'Also silences the orchestrator', disabled: true, onSelect: () => {} }] : []),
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
