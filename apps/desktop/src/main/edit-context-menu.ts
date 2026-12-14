import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from 'electron';
import { isOpenableLink } from './security/open-link.js';

/**
 * The native edit menu (docs/wiki/pages/desktop-shell.md): Electron shows no context menu by
 * default, so a right-click in a text field, on selected text or on a link in the app's own window
 * would do nothing. Surfaces with their own menu (Monaco, terminals, the Files tree, the Wall
 * project row, …) call `preventDefault` on the DOM event, and Chromium then sends main no
 * `context-menu` event, so they keep only their own menu.
 *
 * Links never navigate the window: Open link goes through `shell.openLink`'s rule
 * (security/open-link.ts): allow-listed sites open at once in the system browser, any other http(s)
 * URL after main's own confirmation, other schemes never.
 */

/** The fields of Electron's `ContextMenuParams` the menu reads. */
export type EditMenuParams = Pick<ContextMenuParams, 'isEditable' | 'selectionText' | 'linkURL' | 'misspelledWord' | 'dictionarySuggestions'> & {
  editFlags: Pick<ContextMenuParams['editFlags'], 'canCut' | 'canCopy' | 'canPaste' | 'canSelectAll'>;
};

export interface EditMenuOptions {
  /** Whether Open link is offered for this URL (an http(s) link outside the app). */
  canOpenLink(url: string): boolean;
  openLink?(url: string): void;
  copyText?(text: string): void;
  replaceMisspelling?(word: string): void;
  addToDictionary?(word: string): void;
}

/** At most this many spelling suggestions, like Chromium's own menu. */
export const MAX_SUGGESTIONS = 5;

/** The menu for one right-click; empty when nothing applies (then no menu is shown). */
export function editMenuTemplate(params: EditMenuParams, opts: EditMenuOptions): MenuItemConstructorOptions[] {
  const groups: MenuItemConstructorOptions[][] = [];

  if (params.isEditable && params.misspelledWord) {
    const word = params.misspelledWord;
    const suggestions = params.dictionarySuggestions.slice(0, MAX_SUGGESTIONS);
    groups.push([
      ...(suggestions.length > 0
        ? suggestions.map((s): MenuItemConstructorOptions => ({ label: s, click: () => opts.replaceMisspelling?.(s) }))
        : [{ label: 'No suggestions', enabled: false }]),
      { label: 'Add to dictionary', click: () => opts.addToDictionary?.(word) },
    ]);
  }

  if (params.isEditable) {
    const f = params.editFlags;
    const selected = params.selectionText.length > 0;
    groups.push([
      { label: 'Cut', role: 'cut', enabled: f.canCut && selected },
      { label: 'Copy', role: 'copy', enabled: f.canCopy && selected },
      { label: 'Paste', role: 'paste', enabled: f.canPaste },
    ]);
    groups.push([{ label: 'Select all', role: 'selectAll', enabled: f.canSelectAll }]);
  } else if (params.selectionText.trim().length > 0) {
    groups.push([{ label: 'Copy', role: 'copy' }]);
  }

  const link = params.linkURL;
  if (link) {
    const items: MenuItemConstructorOptions[] = [];
    if (opts.canOpenLink(link)) items.push({ label: 'Open link', click: () => opts.openLink?.(link) });
    items.push({ label: 'Copy link address', click: () => opts.copyText?.(link) });
    groups.push(items);
  }

  return groups.flatMap((g, i) => (i === 0 ? g : [{ type: 'separator' } as MenuItemConstructorOptions, ...g]));
}

export interface AttachEditMenuDeps {
  /** The app's own page (dev server or the packaged renderer), as in hardening.ts. */
  isAppUrl(url: string): boolean;
  /** `shell.openLink`'s rule: allow-listed at once, other http(s) after main's confirmation. */
  openLink(url: string): void;
  writeClipboard(text: string): void;
  popup(template: MenuItemConstructorOptions[]): void;
}

/**
 * Show the edit menu for right-clicks in the app's own top-level page. Never for a subframe
 * (sandboxed artifact and extension iframes) or a page that is not the app (a page-capture window),
 * so none of them gets a menu that copies or opens a link for it. A link to the app's own URL (a
 * relative href in agent Markdown) is not a link to open or copy.
 */
export function attachEditContextMenu(contents: WebContents, deps: AttachEditMenuDeps): void {
  contents.on('context-menu', (_event, params) => {
    if (params.frame && params.frame.parent !== null) return;
    if (!deps.isAppUrl(params.pageURL) || (params.frameURL && !deps.isAppUrl(params.frameURL))) return;
    const linkURL = params.linkURL && !deps.isAppUrl(params.linkURL) ? params.linkURL : '';
    const template = editMenuTemplate(
      { ...params, linkURL },
      {
        canOpenLink: isOpenableLink,
        openLink: (url) => deps.openLink(url),
        copyText: (text) => deps.writeClipboard(text),
        replaceMisspelling: (word) => contents.replaceMisspelling(word),
        addToDictionary: (word) => contents.session.addWordToSpellCheckerDictionary(word),
      },
    );
    if (template.length > 0) deps.popup(template);
  });
}
