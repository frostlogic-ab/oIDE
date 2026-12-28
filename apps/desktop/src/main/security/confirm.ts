import { AsyncLocalStorage } from 'node:async_hooks';
import type { MainContext } from '../context.js';

/**
 * Native confirmations in main for renderer requests that run code or move secrets
 * (review-security SEC-04, SEC-06, SEC-07). A renderer-side confirm proves nothing: a compromised
 * renderer skips it. Cancel is the default button, Escape cancels, and with no Electron (plain Node
 * integration tests) the answer is "no" unless a test installed an override.
 */
export interface ConfirmOptions {
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
  /** Warning icon instead of a question mark. */
  danger?: boolean;
}

export type ConfirmFn = (opts: ConfirmOptions) => boolean | Promise<boolean>;

/**
 * Characters that could fake or hide lines in a native dialog: C0/C1 controls (newlines, CR, tab,
 * escape, …), DEL, Unicode line/paragraph separators, bidi embeddings, overrides and isolates,
 * zero-width characters and the BOM. Round 2 (SEC-37) adds the other characters that render as
 * nothing: soft hyphen, combining grapheme joiner, Hangul and Khmer fillers, Mongolian free
 * variation selectors and vowel separator, deprecated format characters, variation selectors,
 * interlinear annotation marks and the tag characters (U+E0000 block), which can carry a hidden
 * copy of any ASCII text.
 */
const UNSAFE_DIALOG_CHARS =
  // eslint-disable-next-line no-control-regex, no-misleading-character-class
  /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e0fff}]/gu;
const NAMED_ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/**
 * One value for a native confirmation (review-security SEC-31): every unsafe character is shown
 * as a visible escape (`\n`, `\u{202e}`), so a value can never add lines or reorder text, and
 * non-strings are shown as JSON. `max` truncates from the middle (start and end stay visible);
 * pass it only for fields with no security meaning, such as display names, never for paths,
 * URLs, command lines, flags or env values.
 */
export function safeDialogText(value: unknown, opts: { max?: number } = {}): string {
  const raw = typeof value === 'string' ? value : value === undefined || value === null ? '' : (JSON.stringify(value) ?? String(value));
  const t = raw.replace(UNSAFE_DIALOG_CHARS, (c) => NAMED_ESCAPES[c] ?? `\\u{${c.codePointAt(0)!.toString(16)}}`);
  const max = opts.max;
  if (max === undefined || t.length <= max) return t;
  const keep = Math.max(2, max - 1);
  const head = Math.ceil(keep / 2);
  return `${t.slice(0, head)}…${t.slice(t.length - (keep - head))}`;
}

/** The origin of a URL for a confirmation, in full; undefined when the URL does not parse. */
export function dialogOrigin(url: string): string | undefined {
  try {
    const o = new URL(url).origin;
    return o === 'null' ? undefined : safeDialogText(o);
  } catch {
    return undefined;
  }
}

/**
 * Message and detail of the native "Trust this project?" dialog (SEC-38). The folder name and path
 * come from the file system, which on macOS and Linux allows newlines and everywhere allows bidi
 * and invisible characters, so a folder could otherwise fake another project's name or path.
 */
export function trustPromptText(name: string, path: string, explanation: string): { message: string; detail: string } {
  return {
    message: `Do you trust the files in ${safeDialogText(name, { max: 80 })}?`,
    detail: `${safeDialogText(path)}\n\n${explanation}`,
  };
}

/** The explanation under "Trust this project?" (native dialog, and the browser's in web mode). */
export const TRUST_DETAIL =
  'A trusted project may run its .oide/setup command when an agent starts, pre-approve tool calls with .oide/permissions.json allow rules, ' +
  "start the MCP servers in .mcp.json, and have Claude Code load its .claude settings (hooks, permissions, plugins). oIDE's git calls also " +
  'honour its git config and hooks, and it is watched and fetched in the background.\n\n' +
  'An untrusted project gets none of this: agents only load your own Claude Code settings and oIDE\'s MCP servers, git runs with the ' +
  "repository's hooks, filters and other programs switched off, and nothing runs in the background. CLAUDE.md, skills and commands in the " +
  'repo can still reach the agent as text. You can change this later in Settings › Projects.';

/** Defence in depth: whatever a caller passes, no field can carry hidden or reordering characters. */
function sanitize(opts: ConfirmOptions): ConfirmOptions {
  return {
    ...opts,
    title: safeDialogText(opts.title),
    message: safeDialogText(opts.message),
    confirmLabel: safeDialogText(opts.confirmLabel),
    ...(opts.detail !== undefined ? { detail: opts.detail.split('\n').map((l) => safeDialogText(l)).join('\n') } : {}),
  };
}

let override: ConfirmFn | null = null;

/**
 * Answer every confirmation with `fn` (null restores the native dialog). Tests, and the web server,
 * which asks the browser instead (src/server, ADR 0025).
 */
export function setConfirmOverride(fn: ConfirmFn | null): void {
  override = fn;
}

/** Told when a confirmation opens; the function it returns is told the answer. */
export type ConfirmWatch = () => (ok: boolean) => void;

const watching = new AsyncLocalStorage<{ watch: ConfirmWatch; owed: boolean }>();

/**
 * Runs `run` and tells `watch` of every confirmation it opens, however deep in the services: the orchestrator's
 * `oide_invoke` shows that a dialog waits, and reports a no as refused. It changes no answer.
 * `owed`: the countdown was skipped because this call opens a dialog; `confirmOwed` is true until it does.
 */
export async function watchConfirms<T>(watch: ConfirmWatch, run: () => Promise<T>, owed = false): Promise<T> {
  const call = { watch, owed };
  try {
    return await watching.run(call, run);
  } finally {
    call.owed = false;
  }
}

/**
 * This call skipped its countdown for a dialog that has not opened yet. What made the dialog certain may have changed since
 * (another call's yes, while this one waited its turn): code that finds its question already answered checks this right
 * before it goes ahead, and asks anyway or refuses. Never true for the person's own calls.
 */
export function confirmOwed(): boolean {
  return watching.getStore()?.owed === true;
}

export async function confirmNative(ctx: MainContext, opts: ConfirmOptions): Promise<boolean> {
  const call = watching.getStore();
  if (call) call.owed = false;
  const answered = call?.watch();
  let ok = false;
  try {
    ok = await ask(ctx, sanitize(opts));
    return ok;
  } finally {
    answered?.(ok);
  }
}

async function ask(ctx: MainContext, opts: ConfirmOptions): Promise<boolean> {
  if (override) return override(opts);
  // Plain Node (unit tests, the web server before it sets its override): no dialog to show, so Cancel.
  // Checked before the import: outside Electron, `electron` resolves to its npm package, whose
  // index.js downloads the Electron binary when it is missing (a fresh worktree), and two test
  // workers doing that at once race to extract into the same node_modules/electron/dist.
  if (!process.versions.electron) return false;
  let electron: typeof import('electron');
  try {
    electron = await import('electron');
  } catch {
    return false;
  }
  const { app, dialog } = electron;
  if (!dialog || !app) return false; // plain Node: the `electron` package is only a path string
  // E2E only (unpackaged builds): answer without showing the dialog, like OIDE_E2E_TRUST.
  const e2e = !app.isPackaged ? process.env.OIDE_E2E_CONFIRM : undefined;
  if (e2e) return e2e === 'accept';
  const options: Electron.MessageBoxOptions = {
    type: opts.danger ? 'warning' : 'question',
    title: opts.title,
    message: opts.message,
    ...(opts.detail ? { detail: opts.detail } : {}),
    buttons: [opts.confirmLabel, 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const w = ctx.getWindow();
  const r = w && !w.isDestroyed() ? await dialog.showMessageBox(w, options) : await dialog.showMessageBox(options);
  return r.response === 0;
}
