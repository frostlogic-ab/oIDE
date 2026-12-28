import { useEffect, useRef, useState } from 'react';
import { ContextMenu, isTouch, watchLongPress, type ContextMenuEntry } from '@oide/ui';
import '@xterm/xterm/css/xterm.css';
import './terminal.css';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { ipcErrorMessage, isMac, isNotImplemented, oide } from '../../lib/bridge';
import { useTouch } from '../../lib/phone';
import { trackTerminalBar } from '../../lib/telemetry';
import { onSessionDisposed, useTerminals, type TermSession } from '../../stores/terminals';
import { toast } from '../../stores/ui';
import { ClipboardBox } from './ClipboardBox';
import { terminalKeyAction } from './clipboardKeys';
import { KeyBar } from './KeyBar';
import { linkAt, linksInView, visibleText } from './terminalLinks';
import { barKeyBytes, controlChar, type BarKey } from './touchKeys';
import { scrollBySwipe } from './touchScroll';

/**
 * One terminal session drawn with xterm.js (loaded lazily with this module). Each session keeps its
 * own xterm, which lives on while the session does: the view only moves the xterm's element into
 * its host, so switching tabs, agents or screens keeps the scrollback and the running process.
 * The pty is started here, once xterm has measured the host (`terminal.create` for a shell,
 * `terminal.runScript` for a script, `accounts.openSignIn` / `cli.openSignIn` / `providers.openSignIn` for sign-in).
 *
 * Copy and paste: the keys in `clipboardKeys.ts` (Ctrl+C with a selection, Ctrl+Shift+C, Ctrl+V,
 * Ctrl+Shift+V, Ctrl+Insert, Shift+Insert; Cmd+C / Cmd+V on macOS through the Edit menu), plus a
 * right-click menu (Copy, Paste, Select all, Clear). Paste goes through `term.paste`, so programs
 * that ask for bracketed paste get it and line endings become carriage returns.
 *
 * On touch (docs/wiki/pages/phone.md, Terminals) there is a bar with the missing keys under the terminal (KeyBar.tsx), a tap opens
 * a link, a swipe scrolls (touchScroll.ts), and where the page has no direct access to the clipboard ClipboardBox.tsx takes its place.
 */

const THEME = {
  background: '#0B0D10',
  foreground: '#C9CED6',
  cursor: '#7AA2F7',
  selectionBackground: '#2B3240',
  black: '#15181D',
  brightBlack: '#6B7584',
  red: '#F08A8A',
  green: '#7FC8A9',
  yellow: '#F2C078',
  blue: '#7AA2F7',
  magenta: '#C4A7E7',
  cyan: '#9DBBFA',
  white: '#C9CED6',
  brightWhite: '#E6E8EB',
};

interface Instance {
  term: Terminal;
  fit: FitAddon;
  el: HTMLDivElement;
  opened: boolean;
  started: boolean;
  terminalId?: string;
  /** Set while a view shows this session: opens its right-click menu (the context-menu key). */
  openMenu?: (at: { x: number; y: number }) => void;
  /** The key bar's Ctrl is on: the next key typed becomes its control character. */
  ctrl: boolean;
  /** Set while a view shows this session: hears of `ctrl`. */
  onCtrl?: (on: boolean) => void;
  /** What a phone's keyboard is composing now: xterm sends it only when the word ends. */
  composing: string;
  /** The start of `composing` that has gone to the program before that. */
  composed: string;
  /** Typed while a write is on its way to the program. */
  unsent: string;
  sending: boolean;
}

function setCtrl(inst: Instance, on: boolean): void {
  if (inst.ctrl === on) return;
  inst.ctrl = on;
  inst.onCtrl?.(on);
}

/** One write at a time, what comes meanwhile in the next: in web mode each is a request of its own, and requests overtake each other. */
function write(inst: Instance, data: string): void {
  const { terminalId } = inst;
  if (!terminalId || !data) return;
  inst.unsent += data;
  if (inst.sending) return;
  inst.sending = true;
  const next = (): void => {
    if (!inst.unsent) {
      inst.sending = false;
      return;
    }
    const batch = inst.unsent;
    inst.unsent = '';
    oide.invoke('terminal.write', { terminalId, data: batch }).then(next, next);
  };
  next();
}

/** What xterm wants to send: without what went out while it was being composed, and with the bar's Ctrl. */
function typed(inst: Instance, data: string): string {
  if (inst.composed && data.startsWith(inst.composed)) {
    data = data.slice(inst.composed.length);
    inst.composed = '';
  }
  // More than one character after Esc is no key press: xterm's own answer to the program, or a paste.
  if (!inst.ctrl || !data || (data.length > 1 && data.startsWith('\x1b'))) return data;
  setCtrl(inst, false);
  return data.length === 1 ? controlChar(data) : data;
}

/** Before a key of the bar: the word still being composed goes first, or the key would overtake it. */
function sendComposing(inst: Instance): void {
  if (inst.composing.length <= inst.composed.length) return;
  write(inst, inst.composing.slice(inst.composed.length));
  inst.composed = inst.composing;
}

/** Android's keyboards compose every word: with Ctrl on, the letter must go out at once, not at the end of the word. */
function followComposition(inst: Instance): void {
  const field = inst.term.textarea;
  field?.addEventListener('compositionupdate', (e) => {
    const more = e.data.startsWith(inst.composing) ? e.data.slice(inst.composing.length) : '';
    inst.composing = e.data;
    if (!inst.ctrl || !more) return;
    setCtrl(inst, false);
    write(inst, more.length === 1 ? controlChar(more) : more);
    inst.composed = e.data;
  });
  field?.addEventListener('compositionend', () => {
    inst.composing = '';
    // xterm sends the word in a timeout it set just before this one.
    setTimeout(() => {
      if (!inst.composing) inst.composed = '';
    }, 0);
  });
}

/** False: this page has no direct access to the clipboard (no HTTPS), or the browser refused it. */
async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

async function readClipboard(): Promise<string | null> {
  try {
    return navigator.clipboard ? await navigator.clipboard.readText() : null;
  } catch {
    return null;
  }
}

/** By main's rule for links oIDE did not write: a site off the allow-list opens after a question. */
function openLink(url: string): void {
  oide.invoke('shell.openLink', { url, from: 'terminal' }).catch((err: unknown) => toast(`Could not open the link: ${ipcErrorMessage(err)}`, 'error'));
}

function copySelection(term: Terminal): void {
  const text = term.getSelection();
  if (!text) return;
  void navigator.clipboard?.writeText(text).catch(() => {});
  term.clearSelection();
}

function pasteClipboard(term: Terminal): void {
  void navigator.clipboard
    ?.readText()
    .then((text) => {
      if (text) term.paste(text);
    })
    .catch(() => {});
}

const instances = new Map<string, Instance>();
const byTerminalId = new Map<string, string>();
/** Output that arrived before `terminal.create` / `runScript` returned its id. */
const early = new Map<string, string>();
const EARLY_MAX_IDS = 32;
const EARLY_MAX_CHARS = 64 * 1024;

let routed = false;
function routeEvents(): void {
  if (routed) return;
  routed = true;
  oide.on('terminal.data', ({ terminalId, data }) => {
    const key = byTerminalId.get(terminalId);
    const inst = key ? instances.get(key) : undefined;
    if (inst) {
      inst.term.write(data);
      return;
    }
    // Not ours yet (its start call has not returned): hold a little, bounded.
    const prev = early.get(terminalId) ?? '';
    early.set(terminalId, (prev + data).slice(-EARLY_MAX_CHARS));
    if (early.size > EARLY_MAX_IDS) early.delete(early.keys().next().value!);
  });
  oide.on('terminal.exit', ({ terminalId, code }) => {
    const key = byTerminalId.get(terminalId);
    const inst = key ? instances.get(key) : undefined;
    inst?.term.write(`\r\n\x1b[90m[process exited${code !== null ? ` with code ${code}` : ''}]\x1b[0m\r\n`);
    useTerminals.getState().exited(terminalId, code);
    byTerminalId.delete(terminalId);
  });
}

function instanceFor(session: TermSession): Instance {
  const existing = instances.get(session.key);
  if (existing) return existing;
  const term = new Terminal({
    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
    fontSize: 12,
    lineHeight: 1.25,
    cursorBlink: true,
    scrollback: 5000,
    theme: THEME,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const el = document.createElement('div');
  el.className = 'h-full w-full';
  const inst: Instance = { term, fit, el, opened: false, started: false, ctrl: false, composing: '', composed: '', unsent: '', sending: false };
  term.attachCustomKeyEventHandler((e) => {
    const action = terminalKeyAction(e, { hasSelection: term.hasSelection(), isMac: isMac() });
    if (!action) return true;
    if (e.type === 'keydown') {
      e.preventDefault();
      if (action === 'copy') copySelection(term);
      else if (action === 'paste') pasteClipboard(term);
      else {
        const r = el.getBoundingClientRect();
        inst.openMenu?.({ x: r.left + 16, y: r.top + 16 });
      }
    }
    return false;
  });
  term.onData((data) => write(inst, typed(inst, data)));
  term.onResize(({ cols, rows }) => {
    if (inst.terminalId) void oide.invoke('terminal.resize', { terminalId: inst.terminalId, cols, rows }).catch(() => {});
  });
  instances.set(session.key, inst);
  onSessionDisposed(session.key, () => {
    if (inst.terminalId) byTerminalId.delete(inst.terminalId);
    instances.delete(session.key);
    inst.el.remove();
    inst.term.dispose();
  });
  return inst;
}

function fitSafely(inst: Instance): void {
  try {
    inst.fit.fit();
  } catch {
    /* hidden or not laid out yet */
  }
}

/** After a resize. By touch the keyboard opened or the phone turned: the cursor's line stays in view, unless the person reads further up. */
function refit(inst: Instance): void {
  const { active } = inst.term.buffer;
  const follow = isTouch() && (active.viewportY === active.baseY || inst.el.contains(document.activeElement));
  fitSafely(inst);
  if (follow) inst.term.scrollToBottom();
}

function start(session: TermSession, inst: Instance): void {
  if (inst.started) return;
  inst.started = true;
  const { cols, rows } = inst.term;
  const req =
    session.kind === 'script' && session.script
      ? oide.invoke('terminal.runScript', { cwd: session.cwd, scriptId: session.script.id, cols, rows }).then((r) => r.terminalId)
      : session.kind === 'install' && session.install
        ? oide.invoke('lsp.install', { ...session.install, cols, rows }).then((r) => r.terminalId)
        : session.kind === 'signin'
          ? (session.provider
              ? oide.invoke('providers.openSignIn', { provider: session.provider, cols, rows })
              : session.account
                ? oide.invoke('accounts.openSignIn', { id: session.account, cols, rows })
                : oide.invoke('cli.openSignIn', { cols, rows })
            ).then((r) => r.terminalId)
          : oide.invoke('terminal.create', { cwd: session.cwd, cols, rows }).then((r) => r.terminalId);
  req.then(
    (terminalId) => {
      if (!instances.has(session.key)) {
        // Closed while starting.
        void oide.invoke('terminal.kill', { terminalId }).catch(() => {});
        return;
      }
      inst.terminalId = terminalId;
      byTerminalId.set(terminalId, session.key);
      const held = early.get(terminalId);
      if (held) {
        early.delete(terminalId);
        inst.term.write(held);
      }
      useTerminals.getState().started(session.key, terminalId);
      // xterm may have been fitted to a new size before the id was known.
      if (inst.term.cols !== cols || inst.term.rows !== rows) void oide.invoke('terminal.resize', { terminalId, cols: inst.term.cols, rows: inst.term.rows }).catch(() => {});
    },
    (err: unknown) => {
      const message = isNotImplemented(err) ? 'Terminals are not available in this build.' : ipcErrorMessage(err);
      inst.term.write(`\x1b[38;2;240;138;138m${message}\x1b[0m\r\n`);
      useTerminals.getState().failed(session.key, message);
    },
  );
}

export function TerminalView({ session, visible, autoFocus = true, label }: { session: TermSession; visible: boolean; autoFocus?: boolean; label: string }) {
  // Read when the terminal comes into view; a change on its own moves no focus.
  const takesFocus = useRef(autoFocus);
  takesFocus.current = autoFocus;
  const host = useRef<HTMLDivElement>(null);
  const instRef = useRef<Instance | null>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; hasSelection: boolean; link?: string } | null>(null);
  const touch = useTouch();
  const [ctrl, showCtrl] = useState(false);
  const [link, setLink] = useState<string>();
  const [copied, setCopied] = useState<'text' | 'link'>();
  /** The box that stands in for the clipboard: with the text to copy, or to paste into. */
  const [box, setBox] = useState<{ copy?: string } | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    routeEvents();
    const inst = instanceFor(session);
    instRef.current = inst;
    el.appendChild(inst.el);
    inst.openMenu = (at) => setMenu({ at, hasSelection: inst.term.hasSelection() });
    if (!inst.opened) {
      inst.term.open(inst.el);
      inst.opened = true;
      followComposition(inst);
    }
    fitSafely(inst);
    if (session.status === 'starting') start(session, inst);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => refit(inst)) : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      // Detach only: the session (and its xterm) lives on until its tab is closed.
      if (inst.el.parentElement === el) inst.el.remove();
      inst.openMenu = undefined;
      setCtrl(inst, false);
      instRef.current = null;
      setMenu(null);
      setBox(null);
    };
    // The session object changes on every status update; the view follows the session key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.key]);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => {
      const inst = instRef.current;
      if (!inst) return;
      fitSafely(inst);
      if (takesFocus.current) inst.term.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [visible, session.key]);

  // By touch: the bar's Ctrl, swipes, the link in view, and a tap that opens a link.
  useEffect(() => {
    const el = host.current;
    const inst = instRef.current;
    if (!touch || !el || !inst) return;
    inst.onCtrl = showCtrl;
    const stopLongPress = watchLongPress();
    const stopSwipes = scrollBySwipe(el, inst.term, () => sendComposing(inst));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setLink(linksInView(inst.term).at(-1)?.url);
      }, 200);
    };
    look();
    const rendered = inst.term.onRender(look);
    // A tap reaches the page as these mouse events. On a link none of them reaches xterm: the tap opens no keyboard and is no click for the program.
    let tapped: string | undefined;
    const onDown = (e: MouseEvent) => {
      tapped = e.button === 0 ? linkAt(inst.term, { x: e.clientX, y: e.clientY }) : undefined;
      if (!tapped) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onUp = (e: MouseEvent) => {
      if (tapped) e.stopPropagation();
    };
    const onClick = (e: MouseEvent) => {
      if (!tapped) return;
      e.stopPropagation();
      openLink(tapped);
      trackTerminalBar('open_link');
      tapped = undefined;
    };
    el.addEventListener('mousedown', onDown, true);
    el.addEventListener('mouseup', onUp, true);
    el.addEventListener('click', onClick, true);
    return () => {
      clearTimeout(timer);
      rendered.dispose();
      stopLongPress();
      stopSwipes();
      setCtrl(inst, false);
      inst.onCtrl = undefined;
      el.removeEventListener('mousedown', onDown, true);
      el.removeEventListener('mouseup', onUp, true);
      el.removeEventListener('click', onClick, true);
    };
  }, [touch, session.key]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(undefined), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const pressKey = (key: BarKey) => {
    const inst = instRef.current;
    if (!inst) return;
    sendComposing(inst);
    const bytes = barKeyBytes(key, { ctrl: inst.ctrl, appCursor: inst.term.modes.applicationCursorKeysMode });
    setCtrl(inst, false);
    inst.term.input(bytes);
    trackTerminalBar(key);
  };
  const pressCtrl = () => {
    const inst = instRef.current;
    if (!inst) return;
    sendComposing(inst);
    setCtrl(inst, !inst.ctrl);
    trackTerminalBar('ctrl');
  };
  const copyText = async (what: 'text' | 'link', text: string | undefined) => {
    if (!text) return;
    const direct = await writeClipboard(text);
    if (direct) setCopied(what);
    else setBox({ copy: text });
    trackTerminalBar(what === 'link' ? 'copy_link' : 'copy', direct);
  };
  const paste = (text: string) => {
    const inst = instRef.current;
    if (!inst) return;
    sendComposing(inst);
    setCtrl(inst, false);
    inst.term.paste(text);
  };
  const pasteByTouch = async () => {
    const text = await readClipboard();
    if (text === null) setBox({});
    else if (text) paste(text);
    trackTerminalBar('paste', text !== null);
  };

  const mac = isMac();
  const act = (fn: (term: Terminal) => void) => () => {
    const term = instRef.current?.term;
    if (!term) return;
    fn(term);
    term.focus();
  };
  const pressed = menu?.link;
  const items: ContextMenuEntry[] = [
    ...(pressed
      ? ([
          { id: 'openLink', label: 'Open link', icon: 'external-link', onSelect: () => openLink(pressed) },
          { id: 'copyLink', label: 'Copy link', icon: 'link', onSelect: () => void copyText('link', pressed) },
          { id: 'linkSep', separator: true },
        ] satisfies ContextMenuEntry[])
      : []),
    { id: 'copy', label: 'Copy', icon: 'copy', hint: touch ? undefined : mac ? '⌘C' : 'Ctrl+C', disabled: !menu?.hasSelection, onSelect: touch ? () => void copyText('text', instRef.current?.term.getSelection()) : act(copySelection) },
    { id: 'paste', label: 'Paste', icon: 'clipboard', hint: touch ? undefined : mac ? '⌘V' : 'Ctrl+V', onSelect: touch ? () => void pasteByTouch() : act(pasteClipboard) },
    { id: 'sep', separator: true },
    { id: 'selectAll', label: 'Select all', onSelect: act((t) => t.selectAll()) },
    { id: 'clear', label: 'Clear', onSelect: act((t) => t.clear()) },
  ];

  return (
    <>
      <div
        ref={host}
        className="oide-term flex-1 min-h-0 bg-chrome"
        aria-label={label}
        onContextMenu={(e) => {
          const inst = instRef.current;
          if (!inst) return;
          e.preventDefault();
          const at = { x: e.clientX, y: e.clientY };
          setMenu({ at, hasSelection: inst.term.hasSelection(), link: touch ? linkAt(inst.term, at) : undefined });
        }}
      />
      {touch && (
        <KeyBar
          ctrl={ctrl}
          copied={copied}
          hasLink={!!link}
          onKey={pressKey}
          onCtrl={pressCtrl}
          onCopy={() => {
            const term = instRef.current?.term;
            if (term) void copyText('text', term.getSelection() || visibleText(term));
          }}
          onPaste={() => void pasteByTouch()}
          onCopyLink={() => void copyText('link', link)}
        />
      )}
      {box && (
        <ClipboardBox
          copy={box.copy}
          onClose={() => setBox(null)}
          onPaste={(text) => {
            setBox(null);
            paste(text);
          }}
        />
      )}
      {menu && <ContextMenu at={menu.at} label="Terminal actions" items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

export default TerminalView;
