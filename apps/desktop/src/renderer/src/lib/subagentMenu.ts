/**
 * A subagent's right-click menu: on its chip on a Wall tile and on its row in the Focus agent list. Open subagent,
 * Stop subagent (only while it is active, the same call and toast as the Focus header's button) and Copy name.
 */
import type { SubagentInfo } from '@oide/protocol';
import type { ContextMenuEntry } from '@oide/ui';
import { copyText, stopSubagent } from '../screens/Focus/actions';
import { isSubagentActive } from '../screens/Focus/model/focus';

/** The Stop item's title: what the Focus header's Stop subagent tooltip says. */
export const STOP_SUBAGENT_TITLE = 'Takes effect at its next tool call: oIDE denies that call with a stop message, so it reports back early.';

export interface SubagentMenuOptions {
  /** Opens the subagent's own view in Focus. */
  open: () => void;
  /** Stops it; defaults to `stopSubagent` (Focus passes its own, which also marks the header's button). */
  stop?: () => void;
  /** A stop was already sent: the item shows so, disabled. */
  stopRequested?: boolean;
}

/** "Actions for subagent <name>": the menu's accessible name. */
export const subagentMenuLabel = (sub: Pick<SubagentInfo, 'name'>): string => `Actions for subagent ${sub.name}`;

export function subagentMenuItems(agentId: string, sub: SubagentInfo, { open, stop, stopRequested }: SubagentMenuOptions): ContextMenuEntry[] {
  const items: ContextMenuEntry[] = [{ id: 'open', label: 'Open subagent', icon: 'external-link', onSelect: open }];
  if (isSubagentActive(sub)) {
    items.push({
      id: 'stop',
      label: stopRequested ? 'Stopping at next tool call…' : 'Stop subagent',
      icon: 'stop',
      danger: true,
      title: STOP_SUBAGENT_TITLE,
      ...(stopRequested ? { disabled: true } : {}),
      onSelect: stop ?? (() => void stopSubagent(agentId, sub)),
    });
  }
  items.push({ id: 'sep-copy', separator: true }, { id: 'copy-name', label: 'Copy name', icon: 'copy', onSelect: () => void copyText(sub.name, 'Subagent name copied') });
  return items;
}
