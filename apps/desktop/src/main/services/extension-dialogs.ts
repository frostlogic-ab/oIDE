import type { ConfirmOptions as ExtensionConfirmOptions } from '@oide/extension-api';
import type { MainContext } from '../context.js';
import { confirmNative, safeDialogText as q, type ConfirmOptions } from '../security/confirm.js';
import { isAllowedExternalUrl } from '../security/external.js';

/** Longest text of each field, in characters. Longer is refused, not cut: nobody consents to text with a part missing. */
const LIMITS = { title: 80, message: 300, confirmLabel: 30, detail: 2000 } as const;
const MAX_DETAIL_LINES = 20;
const MAX_URL = 2048;

interface AskingExtension {
  name: string;
  displayName: string;
}

/**
 * The native dialog for `ctx.ui.confirm`. The extension writes the text, so the title, the message and the first
 * line of the detail say which extension asks. That line comes before the extension's own lines and holds the
 * package name, which, unlike a display name, no other installed extension can have.
 */
export function extensionPrompt(ext: AskingExtension, req: ExtensionConfirmOptions): ConfirmOptions {
  for (const field of ['title', 'message', 'confirmLabel', 'detail'] as const) {
    const v = req[field];
    if (field === 'detail' && v === undefined) continue;
    if (typeof v !== 'string' || (field !== 'detail' && !v.trim())) throw new Error(`confirm: ${field} must be a non-empty string`);
    if (v.length > LIMITS[field]) throw new Error(`confirm: ${field} is longer than ${LIMITS[field]} characters`);
  }
  if (/^\s*cancel\s*$/i.test(req.confirmLabel)) throw new Error('confirm: confirmLabel cannot be "Cancel", the label of the other button');
  const lines = req.detail ? req.detail.split(/\r?\n/) : [];
  if (lines.length > MAX_DETAIL_LINES) throw new Error(`confirm: detail has more than ${MAX_DETAIL_LINES} lines`);
  const who = q(ext.displayName, { max: 60 });
  return {
    title: `Extension ${who}: ${req.title}`,
    message: `The extension "${who}" asks: ${req.message}`,
    detail: [`Asked by the extension ${q(ext.name)}, not by oIDE.`, ...(lines.length ? ['', ...lines] : [])].join('\n'),
    confirmLabel: req.confirmLabel,
    danger: req.danger === true,
  };
}

/** What `ctx.ui` may ask of main: a question to the person, and a page in the system browser. */
export class ExtensionDialogs {
  /** The last question of each extension; the next one waits for it. */
  private readonly last = new Map<string, Promise<unknown>>();

  constructor(
    private readonly o: {
      ctx: MainContext;
      extension(name: string): AskingExtension | undefined;
      openExternal(url: string): Promise<void>;
      /** Web mode: the platform opens allow-listed sites only. */
      web: boolean;
    },
  ) {}

  /** `signal` aborts when the extension's host code stops: a waiting question is then never shown, and an answer is no. */
  async confirm(name: string, req: ExtensionConfirmOptions, signal: AbortSignal): Promise<boolean> {
    const ext = this.o.extension(name);
    if (!ext) throw new Error(`unknown extension ${name}`);
    const prompt = extensionPrompt(ext, req);
    const answer = (this.last.get(name) ?? Promise.resolve()).then(async () => !signal.aborted && (await confirmNative(this.o.ctx, prompt)) && !signal.aborted);
    const done = answer.catch(() => undefined).then(() => {
      if (this.last.get(name) === done) this.last.delete(name);
    });
    this.last.set(name, done);
    return answer;
  }

  /** Any https site, unlike links from agents: host code has full Node (SEC-14) and could start a browser itself. */
  async openExternal(url: string): Promise<void> {
    const u = url.length <= MAX_URL && URL.canParse(url) ? new URL(url) : undefined;
    if (u?.protocol !== 'https:' || u.username || u.password) throw new Error('openExternal: only https URLs without a user name or password can be opened');
    if (this.o.web && !isAllowedExternalUrl(u.href)) throw new Error("openExternal: oIDE in a browser only opens sites on its own list");
    await this.o.openExternal(u.href);
  }
}
