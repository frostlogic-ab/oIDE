import { create } from 'zustand';
import type { ExtensionStatus, ExtensionStatusState, InstalledExtension } from '@oide/protocol';
import { invokeOr, ipcErrorMessage, oide } from '../lib/bridge';
import { toast, useUi } from '../stores/ui';
import { navigate } from '../stores/router';
import { deployResultText, opensSettings } from './model';
import { useExtensions } from './store';

/**
 * What extensions report they are doing (`ctx.status`), from main: read when the window loads, then kept
 * current by `extensions.statusChanged`. Settings › Extensions and the Projects sidebar show it.
 */
interface StatusesState {
  /** By extension name and project (`statusKey`). */
  byKey: Record<string, ExtensionStatus>;
}

export const useExtensionStatuses = create<StatusesState>()(() => ({ byKey: {} }));

export const statusKey = (extension: string, projectId?: string): string => `${extension}\n${projectId ?? ''}`;

/** The states the Projects sidebar shows, the most urgent first. `ok` shows nothing there. */
const URGENCY: readonly ExtensionStatusState[] = ['error', 'attention', 'working'];

/** A project's statuses that deserve a look, the most urgent first. */
export function projectStatuses(byKey: Record<string, ExtensionStatus>, projectId: string): ExtensionStatus[] {
  return Object.values(byKey)
    .filter((s) => s.projectId === projectId && URGENCY.includes(s.state))
    .sort((a, b) => URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state) || a.extension.localeCompare(b.extension));
}

export function extensionLabel(installed: readonly InstalledExtension[], name: string): string {
  return installed.find((e) => e.name === name)?.displayName ?? name;
}

/** Run one of a status's actions; main checks that the status still offers it. Toasts what the command answered. */
export async function runStatusAction(status: ExtensionStatus, action: ExtensionStatus['actions'][number]): Promise<void> {
  try {
    const result = await oide.invoke('extensions.runStatusAction', {
      extension: status.extension,
      ...(status.projectId !== undefined ? { projectId: status.projectId } : {}),
      command: action.command,
    });
    // An action that answers nothing shows its outcome as a new status.
    if (result === undefined || result === null) return;
    // It needs a setting: go there, and say which one.
    if (opensSettings(result)) {
      navigate('settings', { section: 'ext', extension: status.extension });
      const { message } = result as { message?: unknown };
      if (typeof message === 'string' && message.trim()) toast(message.trim().slice(0, 300), 'info');
      return;
    }
    const { text, url } = deployResultText(action.title, result);
    const open = () => {
      if (url) void oide.invoke('shell.openExternal', { url }).catch((err: unknown) => toast(`Could not open ${url}: ${ipcErrorMessage(err)}`, 'error'));
    };
    toast(text, 'success', url ? { action: { label: 'Open', run: open } } : {});
  } catch (err) {
    toast(`${action.title} failed: ${ipcErrorMessage(err)}`, 'error');
  }
}

const toastKey = (key: string) => `extension-status:${key}`;

function toastError(key: string, status: ExtensionStatus): void {
  const [first] = status.actions;
  toast(`${extensionLabel(useExtensions.getState().installed, status.extension)}: ${status.text}`, 'error', {
    key: toastKey(key),
    ...(first ? { action: { label: first.title, run: () => void runStatusAction(status, first) } } : {}),
  });
}

/** A new error gets one toast; it goes when the error is over. The same error again is no news. */
function apply(key: string, status: ExtensionStatus | null): void {
  const { [key]: last, ...rest } = useExtensionStatuses.getState().byKey;
  useExtensionStatuses.setState({ byKey: status ? { ...rest, [key]: status } : rest });
  if (status?.state === 'error') {
    if (last?.state !== 'error' || last.text !== status.text) toastError(key, status);
  } else if (last?.state === 'error') {
    const { toasts, dismissToast } = useUi.getState();
    for (const t of toasts) if (t.key === toastKey(key)) dismissToast(t.id);
  }
}

/** Load the current statuses and follow their changes. Called from `connectExtensions`. */
export function connectExtensionStatuses(): () => void {
  /** Changed since the list was asked for: newer than what the list says. */
  let changed: Set<string> | null = new Set();
  const off = oide.on('extensions.statusChanged', ({ extension, projectId, status }) => {
    const key = statusKey(extension, projectId);
    changed?.add(key);
    apply(key, status);
  });
  void invokeOr('extensions.statuses', undefined, [] as ExtensionStatus[])
    .catch(() => [] as ExtensionStatus[])
    .then((list) => {
      const byKey = { ...useExtensionStatuses.getState().byKey };
      const unseen: Array<[string, ExtensionStatus]> = [];
      for (const s of Array.isArray(list) ? list : []) {
        const key = statusKey(s.extension, s.projectId);
        if (changed?.has(key)) continue;
        byKey[key] = s;
        if (s.unseen && s.state === 'error') unseen.push([key, s]);
      }
      changed = null;
      useExtensionStatuses.setState({ byKey });
      for (const [key, s] of unseen) toastError(key, s);
    });
  return off;
}
