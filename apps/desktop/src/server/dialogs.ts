import { randomBytes } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import type { WebDialogAnswer, WebDialogRequest } from '@oide/protocol';
import type { Emit } from '../main/ipc/emit.js';
import { IpcError } from '../main/ipc/router.js';
import { isInside } from './browse.js';

/**
 * Web mode (ADR 0025): the dialogs main would show natively (folder and file pickers, "Trust this
 * project?", the security confirmations of security/confirm.ts) are asked of the browser instead.
 *
 * `ask` sends `web.dialog` to every connected tab and waits; the first valid `web.dialogAnswer` for
 * that exact id wins, the other tabs get `web.dialogClosed`. With no tab connected, or after
 * `timeoutMs`, the dialog resolves as cancelled, which is always the safe answer (no path, "no").
 * Answers are checked against what was asked: a confirmation cannot be answered with paths, a
 * folder picker only with one existing folder inside the browse root, and so on.
 */

export interface WebDialogBrokerOptions {
  emit: Emit;
  /** True while at least one browser tab listens for events. */
  hasClients: () => boolean;
  /** Paths outside this folder are refused (`/` = anywhere). */
  browseRoot: string;
  /** Where pickers open. */
  startPath?: string;
  /** A dialog nobody answers is cancelled after this long (default 15 minutes). */
  timeoutMs?: number;
}

interface Pending {
  request: WebDialogRequest;
  resolve: (answer: WebDialogAnswer) => void;
  timer: NodeJS.Timeout;
}

const CANCEL: WebDialogAnswer = { kind: 'cancel' };

export class WebDialogBroker {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly o: WebDialogBrokerOptions) {}

  /** Dialogs still waiting (sent again to a tab that connects or reloads). */
  open(): WebDialogRequest[] {
    return [...this.pending.values()].map((p) => p.request);
  }

  ask(req: Omit<WebDialogRequest, 'id' | 'startPath'>): Promise<WebDialogAnswer> {
    if (!this.o.hasClients()) return Promise.resolve(CANCEL);
    const id = randomBytes(16).toString('hex');
    const request: WebDialogRequest = { ...req, id, ...(this.o.startPath ? { startPath: this.o.startPath } : {}) };
    return new Promise<WebDialogAnswer>((done) => {
      const timer = setTimeout(() => this.finish(id, CANCEL), this.o.timeoutMs ?? 15 * 60_000);
      timer.unref?.();
      this.pending.set(id, { request, resolve: done, timer });
      if (!this.o.emit('web.dialog', request)) this.finish(id, CANCEL);
    });
  }

  /** The browser's answer. Throws `not_found` for an unknown id, `invalid_input` for a wrong kind of answer. */
  async answer(id: string, answer: WebDialogAnswer): Promise<void> {
    const p = this.pending.get(id);
    if (!p) throw new IpcError('No such dialog (already answered or closed)', 'not_found');
    const checked = await this.check(p.request, answer);
    // Another tab may have answered while the paths were checked.
    if (this.pending.get(id) !== p) throw new IpcError('No such dialog (already answered or closed)', 'not_found');
    this.finish(id, checked);
  }

  /** Cancel everything (quit). */
  cancelAll(): void {
    for (const id of [...this.pending.keys()]) this.finish(id, CANCEL);
  }

  async pickFolder(title: string): Promise<string | null> {
    const a = await this.ask({ kind: 'pickFolder', title });
    return a.kind === 'paths' ? (a.paths[0] ?? null) : null;
  }

  async pickFiles(kind: 'pickFile' | 'pickFiles', title: string, filters?: WebDialogRequest['filters']): Promise<string[]> {
    const a = await this.ask({ kind, title, ...(filters?.length ? { filters } : {}) });
    return a.kind === 'paths' ? a.paths : [];
  }

  async confirm(opts: { title: string; message: string; detail?: string; confirmLabel: string; danger?: boolean }): Promise<boolean> {
    const a = await this.ask({ kind: 'confirm', ...opts });
    return a.kind === 'confirm' && a.ok;
  }

  private finish(id: string, answer: WebDialogAnswer): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(answer);
    this.o.emit('web.dialogClosed', { id });
  }

  private async check(req: WebDialogRequest, answer: WebDialogAnswer): Promise<WebDialogAnswer> {
    if (answer.kind === 'cancel') return answer;
    if (req.kind === 'confirm') {
      if (answer.kind !== 'confirm') throw new IpcError('This dialog asks for a confirmation', 'invalid_input');
      return answer;
    }
    if (answer.kind !== 'paths') throw new IpcError('This dialog asks for paths', 'invalid_input');
    if (!answer.paths.length) return CANCEL;
    if (req.kind !== 'pickFiles' && answer.paths.length !== 1) throw new IpcError('Pick exactly one item', 'invalid_input');
    const wantDir = req.kind === 'pickFolder';
    const root = await realpath(this.o.browseRoot).catch(() => resolve(this.o.browseRoot));
    const out: string[] = [];
    for (const raw of answer.paths) {
      // Never a network share (an SMB connection would hand over credentials), never a relative path.
      if (!isAbsolute(raw) || raw.includes('\0') || /^[\\/]{2}/.test(raw)) throw new IpcError('Pick an absolute path on the server', 'invalid_input');
      // Symlinks resolved first, so a link inside the browse root cannot pick something outside it.
      const p = await realpath(resolve(raw)).catch(() => null);
      if (!p) throw new IpcError(wantDir ? 'Pick an existing folder' : 'Pick existing files', 'invalid_input');
      // A link (or Windows mapped drive) that leads to a network share.
      if (/^[\\/]{2}/.test(p)) throw new IpcError('Network shares cannot be picked', 'invalid_input');
      if (!isInside(root, p)) throw new IpcError('That path is outside the folders this server may open', 'forbidden_path');
      const st = await stat(p).catch(() => undefined);
      if (!st || (wantDir ? !st.isDirectory() : !st.isFile())) throw new IpcError(wantDir ? 'Pick an existing folder' : 'Pick existing files', 'invalid_input');
      out.push(p);
    }
    return { kind: 'paths', paths: out };
  }
}
