import { describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions, WebContents } from 'electron';
import { attachEditContextMenu, editMenuTemplate, MAX_SUGGESTIONS, type EditMenuOptions, type EditMenuParams } from './edit-context-menu.js';
import { isOpenableLink } from './security/open-link.js';

const ALL_FLAGS = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
const NO_FLAGS = { canCut: false, canCopy: false, canPaste: false, canSelectAll: false };

function params(over: Partial<EditMenuParams> = {}): EditMenuParams {
  return { isEditable: false, selectionText: '', linkURL: '', misspelledWord: '', dictionarySuggestions: [], editFlags: NO_FLAGS, ...over };
}

function opts(over: Partial<EditMenuOptions> = {}): EditMenuOptions & Required<Omit<EditMenuOptions, 'canOpenLink'>> {
  return { canOpenLink: isOpenableLink, openLink: vi.fn(), copyText: vi.fn(), replaceMisspelling: vi.fn(), addToDictionary: vi.fn(), ...over };
}

const labels = (t: MenuItemConstructorOptions[]) => t.map((i) => (i.type === 'separator' ? '---' : i.label));
const item = (t: MenuItemConstructorOptions[], label: string) => t.find((i) => i.label === label);
const click = (i: MenuItemConstructorOptions | undefined) => (i?.click as unknown as () => void)();

describe('editMenuTemplate', () => {
  it('gives an editable field Cut, Copy, Paste and Select all, using the edit roles', () => {
    const t = editMenuTemplate(params({ isEditable: true, selectionText: 'hello', editFlags: ALL_FLAGS }), opts());
    expect(labels(t)).toEqual(['Cut', 'Copy', 'Paste', '---', 'Select all']);
    expect(t.filter((i) => i.role).map((i) => [i.role, i.enabled])).toEqual([
      ['cut', true],
      ['copy', true],
      ['paste', true],
      ['selectAll', true],
    ]);
  });

  it('disables Cut and Copy in an editable field when nothing is selected', () => {
    const t = editMenuTemplate(params({ isEditable: true, editFlags: { ...ALL_FLAGS, canCut: false, canCopy: false } }), opts());
    expect(item(t, 'Cut')?.enabled).toBe(false);
    expect(item(t, 'Copy')?.enabled).toBe(false);
    expect(item(t, 'Paste')?.enabled).toBe(true);
    expect(item(t, 'Select all')?.enabled).toBe(true);
    // Even when the flags say otherwise, an empty selection has nothing to cut or copy.
    const empty = editMenuTemplate(params({ isEditable: true, editFlags: ALL_FLAGS }), opts());
    expect([item(empty, 'Cut')?.enabled, item(empty, 'Copy')?.enabled]).toEqual([false, false]);
  });

  it('follows the paste and select-all flags', () => {
    const t = editMenuTemplate(params({ isEditable: true, editFlags: NO_FLAGS }), opts());
    expect(item(t, 'Paste')?.enabled).toBe(false);
    expect(item(t, 'Select all')?.enabled).toBe(false);
  });

  it('offers only Copy for selected read-only text', () => {
    const t = editMenuTemplate(params({ selectionText: 'some transcript text', editFlags: { ...NO_FLAGS, canCopy: true } }), opts());
    expect(labels(t)).toEqual(['Copy']);
    expect(t[0]?.role).toBe('copy');
  });

  it('puts spelling suggestions first, then Add to dictionary, then the edit items', () => {
    const o = opts();
    const t = editMenuTemplate(
      params({ isEditable: true, selectionText: 'teh', misspelledWord: 'teh', dictionarySuggestions: ['the', 'ten', 'tea'], editFlags: ALL_FLAGS }),
      o,
    );
    expect(labels(t)).toEqual(['the', 'ten', 'tea', 'Add to dictionary', '---', 'Cut', 'Copy', 'Paste', '---', 'Select all']);
    click(item(t, 'ten'));
    expect(o.replaceMisspelling).toHaveBeenCalledWith('ten');
    click(item(t, 'Add to dictionary'));
    expect(o.addToDictionary).toHaveBeenCalledWith('teh');
  });

  it('caps suggestions and says when there are none', () => {
    const many = Array.from({ length: 9 }, (_, i) => `w${i}`);
    const t = editMenuTemplate(params({ isEditable: true, misspelledWord: 'wx', dictionarySuggestions: many }), opts());
    expect(t.filter((i) => /^w\d$/.test(String(i.label)))).toHaveLength(MAX_SUGGESTIONS);
    const none = editMenuTemplate(params({ isEditable: true, misspelledWord: 'qzx' }), opts());
    expect(none[0]).toMatchObject({ label: 'No suggestions', enabled: false });
  });

  it('offers Open link and Copy link address for an http(s) link', () => {
    for (const url of ['https://example.com/a?b=1', 'http://example.org/']) {
      const o = opts();
      const t = editMenuTemplate(params({ linkURL: url }), o);
      expect(labels(t)).toEqual(['Open link', 'Copy link address']);
      click(item(t, 'Open link'));
      expect(o.openLink).toHaveBeenCalledWith(url);
      click(item(t, 'Copy link address'));
      expect(o.copyText).toHaveBeenCalledWith(url);
    }
  });

  it('never offers Open link for javascript:, file: or credentialed links', () => {
    for (const url of ['javascript:alert(1)', 'file:///C:/Windows/System32/calc.exe', 'https://user:pw@example.com/']) {
      const t = editMenuTemplate(params({ linkURL: url }), opts());
      expect(labels(t)).toEqual(['Copy link address']);
    }
  });

  it('shows the selection Copy and the link items together, separated', () => {
    const t = editMenuTemplate(params({ selectionText: 'docs', linkURL: 'https://example.com/' }), opts());
    expect(labels(t)).toEqual(['Copy', '---', 'Open link', 'Copy link address']);
  });

  it('returns no items for an empty right-click', () => {
    expect(editMenuTemplate(params(), opts())).toEqual([]);
    expect(editMenuTemplate(params({ selectionText: '   \n' }), opts())).toEqual([]);
    // A misspelling outside an editable field has nothing to replace.
    expect(editMenuTemplate(params({ misspelledWord: 'teh', dictionarySuggestions: ['the'] }), opts())).toEqual([]);
  });
});

describe('attachEditContextMenu', () => {
  const APP = 'http://localhost:5173/';
  type Handler = (event: unknown, p: Record<string, unknown>) => void;

  function setup() {
    let handler: Handler | undefined;
    const contents = {
      on: (name: string, h: Handler) => {
        if (name === 'context-menu') handler = h;
      },
      replaceMisspelling: vi.fn(),
      session: { addWordToSpellCheckerDictionary: vi.fn() },
    } as unknown as WebContents;
    const deps = { isAppUrl: (u: string) => u.startsWith(APP), openLink: vi.fn(), writeClipboard: vi.fn(), popup: vi.fn() };
    attachEditContextMenu(contents, deps);
    const fire = (over: Record<string, unknown>) =>
      handler!({}, { ...params(), pageURL: APP, frameURL: APP, frame: { parent: null }, ...over });
    return { deps, fire };
  }

  it('shows the menu in the app page and opens links through the link rule', () => {
    const { deps, fire } = setup();
    fire({ linkURL: 'https://example.com/' });
    expect(deps.popup).toHaveBeenCalledTimes(1);
    const t = deps.popup.mock.calls[0]![0] as MenuItemConstructorOptions[];
    click(item(t, 'Open link'));
    expect(deps.openLink).toHaveBeenCalledWith('https://example.com/');
    click(item(t, 'Copy link address'));
    expect(deps.writeClipboard).toHaveBeenCalledWith('https://example.com/');
  });

  it('shows nothing for an empty right-click', () => {
    const { deps, fire } = setup();
    fire({});
    expect(deps.popup).not.toHaveBeenCalled();
  });

  it('ignores right-clicks in subframes (artifact and extension iframes) and pages that are not the app', () => {
    const { deps, fire } = setup();
    fire({ selectionText: 'x', linkURL: 'https://example.com/', frame: { parent: {} }, frameURL: 'oide-artifact://a/index.html' });
    fire({ selectionText: 'x', frameURL: 'oide-artifact://a/index.html' });
    fire({ selectionText: 'x', pageURL: 'http://localhost:3000/', frameURL: 'http://localhost:3000/' });
    expect(deps.popup).not.toHaveBeenCalled();
  });

  it('drops links to the app itself (relative hrefs in agent Markdown)', () => {
    const { deps, fire } = setup();
    fire({ linkURL: `${APP}docs/readme.md` });
    expect(deps.popup).not.toHaveBeenCalled();
  });
});
