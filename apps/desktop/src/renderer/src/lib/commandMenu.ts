/** A background command's right-click menu, on its row in the Focus agent list: Open, Stop (only while it runs), Copy command. */
import type { BackgroundCommandInfo } from '@oide/protocol';
import type { ContextMenuEntry } from '@oide/ui';
import { copyText } from '../screens/Focus/actions';
import { commandLabel, isCommandRunning } from './background';

export const commandMenuLabel = (c: BackgroundCommandInfo): string => `Actions for background command ${commandLabel(c)}`;

/** `stop` asks first, like the command view's Stop. */
export function commandMenuItems(c: BackgroundCommandInfo, { open, stop }: { open: () => void; stop?: () => void }): ContextMenuEntry[] {
  return [
    { id: 'open', label: 'Open command', icon: 'external-link', onSelect: open },
    ...(stop && isCommandRunning(c) ? [{ id: 'stop', label: 'Stop command…', icon: 'stop', danger: true, onSelect: stop } satisfies ContextMenuEntry] : []),
    { id: 'sep-copy', separator: true },
    { id: 'copy', label: 'Copy command', icon: 'copy', onSelect: () => void copyText(c.command, 'Command copied') },
  ];
}
