import { createHash } from 'node:crypto';
import type { VaultClipboardCleared } from '@oide/protocol';
import type { Logger } from '../../ipc/router.js';
import type { Platform } from '../platform.js';

/** How long a copied value may stay on the clipboard. */
export const CLIPBOARD_CLEAR_MS = 60_000;

/**
 * Takes a value the person copied from the Vault off the clipboard again, unless something else is there by then. In main,
 * since a window may read the clipboard only while it has the focus, and whoever copies a value goes to another program
 * with it. Keeps only a hash of the value.
 */
export class VaultClipboard {
  private copied: { hash: string; timer: NodeJS.Timeout } | undefined;

  /** `clipboard`: none on a server, whose browsers have their own. */
  constructor(private readonly o: { clipboard: Platform['clipboard']; log: Pick<Logger, 'warn'> }) {}

  /** `text` is on the clipboard now. A value copied before it is not there any more. */
  clearLater(text: string): VaultClipboardCleared {
    if (!this.o.clipboard) return { clears: false };
    clearTimeout(this.copied?.timer);
    this.copied = { hash: hashOf(text), timer: setTimeout(() => void this.clear(), CLIPBOARD_CLEAR_MS) };
    return { clears: true };
  }

  /** At quit there is no later: what is due goes now. */
  dispose(): Promise<void> {
    return this.clear();
  }

  private async clear(): Promise<void> {
    const { copied } = this;
    const { clipboard } = this.o;
    if (!copied || !clipboard) return;
    clearTimeout(copied.timer);
    this.copied = undefined;
    try {
      if (hashOf(await clipboard.readText()) === copied.hash) clipboard.clear();
    } catch (e) {
      this.o.log.warn('[vault] could not clear the clipboard', (e as { code?: unknown }).code ?? 'unknown');
    }
  }
}

/** Windows gives line breaks back as CR LF. */
const hashOf = (text: string) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
