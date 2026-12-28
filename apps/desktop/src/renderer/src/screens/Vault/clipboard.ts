import { oide } from '../../lib/bridge';
import { isWebMode } from '../../lib/web/bridge';
import { toast } from '../../stores/ui';

/** How long a copied value may stay on a browser's clipboard. On the desktop main clears it (services/vault/clipboard.ts). */
export const CLEAR_MS = 60_000;

const COPIED = {
  clears: 'Copied. It is cleared from the clipboard after 60 seconds.',
  here: 'Copied. It is cleared from the clipboard after 60 seconds, if this page is still open.',
  stays: 'Copied. It stays on the clipboard until you copy something else.',
} as const;

/**
 * Puts a value on the clipboard and says what becomes of it there. Rejects with the reason why there is no value, or when
 * the browser refuses. Call it while a click or a key press is handled: an iPhone takes the copy only then, so the browser
 * gets the promise and not the text.
 */
export async function copySecret(value: Promise<string>): Promise<void> {
  const written = write(value);
  // The value's own error is the one to say.
  written.catch(() => undefined);
  const text = await value;
  await written.catch((cause: unknown) => {
    throw new Error('The browser did not let oIDE copy it. Keep this window in front and try again.', { cause });
  });
  const then = await clearLater(text);
  toast(COPIED[then], then === 'stays' ? 'warning' : 'success');
}

async function write(value: Promise<string>): Promise<void> {
  if (typeof ClipboardItem === 'undefined') return navigator.clipboard.writeText(await value);
  await navigator.clipboard.write([new ClipboardItem({ 'text/plain': value.then((text) => new Blob([text], { type: 'text/plain' })) })]);
}

async function clearLater(text: string): Promise<keyof typeof COPIED> {
  if (!isWebMode()) {
    const { clears } = await oide.invoke('vault.clearCopied', { text }).catch(() => ({ clears: false }));
    return clears ? 'clears' : 'stays';
  }
  // Only where the browser lets the page look without asking: what the person copied since must stay.
  const mayRead = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName }).catch(() => undefined);
  if (mayRead?.state !== 'granted') return 'stays';
  clearTimeout(timer);
  window.removeEventListener('focus', onFocus);
  onFocus = () => void clear(text);
  timer = setTimeout(onFocus, CLEAR_MS);
  return 'here';
}

let timer: ReturnType<typeof setTimeout> | undefined;
let onFocus = (): void => undefined;

/** A page may look at the clipboard only while it has the focus: without it, this waits for that. */
async function clear(text: string): Promise<void> {
  if (!document.hasFocus()) return window.addEventListener('focus', onFocus, { once: true });
  const same = (a: string, b: string) => a.replaceAll('\r\n', '\n') === b.replaceAll('\r\n', '\n');
  try {
    if (same(await navigator.clipboard.readText(), text)) await navigator.clipboard.writeText('');
  } catch {
    toast('The value you copied from the vault could not be cleared from the clipboard. Copy something else to replace it.', 'warning');
  }
}
