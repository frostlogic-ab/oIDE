import { useEffect, useLayoutEffect, useState } from 'react';
import { Button, isTouch } from '@oide/ui';
import { formatModelSize, VOICE_NOTICE_LINES, VOICE_PRESS_LINES, type OrchestratorSettings, type VoiceNotice } from '@oide/protocol';
import { oide } from '../../lib/bridge';
import { comboLabel, keymap } from '../../lib/keymap';
import { isWebMode, onWebConnectionChange } from '../../lib/web/bridge';
import { useSettings } from '../../stores/settings';
import { useOrchestrator } from '../../stores/orchestrator';
import { connectVoiceIn, useVoiceIn, voiceIn, type VoiceInView } from '../../lib/voice/voiceIn';
import { connectRealtimeVoice } from '../../lib/voice/realtimeVoice';
import { toast } from '../../stores/ui';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { useTouch } from '../../lib/phone';
import { navigate } from '../../stores/router';
import { MicIcon } from './MicButton';
import { usePanelOffersVoice } from './VoiceSetupLine';
import { useVoiceOnPage } from './voiceOnPage';

/**
 * Voice in (ADR 0060, wiki voice-in.md): the line at the bottom of the window while the person talks to the
 * orchestrator. It shows that the microphone opens, the last words heard (and after 30 s for how long the person has been
 * talking), with Send and Cancel, or why it does not listen, what became of a long message that did not go as planned, offers the speech
 * model download the first time (its size stated; not while the panel offers voice setup), the download's progress, which microphone listens while the chosen
 * one is not connected, and a small "listening for Hey oIDE" mark while the wake word keeps the microphone open.
 */

/**
 * `w-max`: placed from the middle, it would otherwise get at most half of a phone's width. It stands above what a screen has at
 * its lower edge (`--toast-lift`, as frame/Toasts.tsx). On a phone it is in the column of BottomLines.tsx.
 */
const SHELL = 'fixed left-1/2 -translate-x-1/2 bottom-[calc(38px+var(--toast-lift,0px))] z-50 flex items-center gap-3 w-max max-w-[min(640px,calc(100vw-32px))] rounded-[10px] border bg-card px-3 py-1.5 shadow-lg text-[13px] text-ink phone:relative phone:left-0 phone:bottom-0 phone:translate-x-0 phone:shrink-0 phone:pointer-events-auto';

/** A long line beside buttons: in a narrow window the buttons go under it. */
const WRAPS = 'phone:flex-wrap';
const LONG = 'min-w-0 phone:grow phone:basis-[calc(100%-26px)]';
const BUTTONS = 'flex shrink-0 items-center gap-1.5 phone:ml-auto';

/** The lines whose reason is fixed in Settings › Orchestrator. */
const FIXED_IN_SETTINGS: readonly string[] = [VOICE_PRESS_LINES.off, VOICE_PRESS_LINES['needs-model'], VOICE_PRESS_LINES['not-set-up']];

/** How long the line about another microphone stays. */
export const MIC_NOTICE_MS = 10_000;

/** Another microphone listens: its own line, above what the pill says anyway. */
function MicNotice({ text }: { text: string | null }) {
  return text ? <span className="block text-[12px] text-warn">{text}</span> : null;
}

/**
 * What a screen reader is told of a press. The same element from "Opening the microphone…" to the end, so that it hears
 * each change, and without the buttons, so that it does not read them again with every word.
 */
const LIVE = 'flex min-w-0 items-center gap-3';

/** How long the lines about the last message (`VOICE_NOTICE_LINES`) stay once it no longer listens. */
export const NOTICE_MS = 10_000;

/** A lost piece of the message, or why listening stopped on its own. */
function Notices({ notices }: { notices: readonly VoiceNotice[] }) {
  return notices.map((n) => (
    <span key={n} className="block text-[12px] text-warn">
      {VOICE_NOTICE_LINES[n]}
    </span>
  ));
}

/** More than one line of the pill holds, so its start is cut there (`dir="rtl"` puts the "…" in front). */
const LAST_WORDS = 200;
/** The end of a long text, from a whole word on: what was just said, not how it began. */
export function lastWords(text: string): string {
  if (text.length <= LAST_WORDS) return text;
  const end = text.slice(-LAST_WORDS);
  const space = end.indexOf(' ');
  return space < 0 ? end : end.slice(space + 1);
}

/** "12:05" */
export function spokenTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export interface VoicePillProps {
  view: VoiceInView;
  /** The push-to-talk shortcut's label ("Ctrl Space"). */
  shortcut: string;
  onDownload(): void;
  onCancelDownload(): void;
  onDismiss(): void;
  onDismissError(): void;
  /** End what a press started, and send it. */
  onSend(): void;
  /** Drop what a press started, also while the microphone still opens. */
  onCancel(): void;
  /** Settings › Orchestrator, for the lines that are fixed there. */
  onSettings(): void;
  /** A touch device: no line names a key. */
  touch?: boolean;
  /** Voice setup runs: its own line (panel, Settings) shows the progress, so this pill does not repeat it. */
  setup?: boolean;
  /** Web mode: speech is turned into text on the oIDE server, not on this computer. */
  web?: boolean;
}

/** What is left for the pill while a page shows the talk itself (`useVoiceOnPage`): the other errors, offers and notices. */
function withoutPage(view: VoiceInView): VoiceInView {
  const talking = view.state === 'listening' || view.state === 'transcribing';
  return { ...view, opening: false, last: null, ...(talking ? { state: 'idle' as const } : {}), ...(view.failure === 'mic-blocked' ? { error: null } : {}) };
}

/** The pill itself (what it shows comes from `useVoiceIn`). */
export function VoicePill({ view, shortcut, onDownload, onCancelDownload, onDismiss, onDismissError, onSend, onCancel, onSettings, touch = false, setup = false, web = false }: VoicePillProps) {
  const { model } = view;
  // What came of the last press shows before a download's progress.
  const press = view.opening || view.state === 'listening' || !!view.error;
  if (model?.download && view.waiting && !press) {
    const pct = model.download.total ? Math.floor((model.download.received / model.download.total) * 100) : 0;
    return (
      <div role="status" aria-live="polite" aria-label="Voice" data-orchestrator-ui="" className={`${SHELL} border-accent`}>
        <MicIcon className="text-accent" />
        <span className="min-w-0">Heard you. It goes to the orchestrator as soon as the speech model is ready ({pct}%), no need to say it again.</span>
      </div>
    );
  }
  if (model?.download && !setup && !press) {
    const pct = model.download.total ? Math.floor((model.download.received / model.download.total) * 100) : 0;
    return (
      <div role="status" aria-label="Speech model download" data-orchestrator-ui="" className={`${SHELL} border-line-2`}>
        <MicIcon className="text-ink-3" />
        <span className="min-w-0 truncate phone:whitespace-normal">
          Downloading the speech model ({model.label}, {formatModelSize(model.bytes)}): {pct}%
        </span>
        <div className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-line-3" aria-hidden="true">
          <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
        </div>
        <Button variant="secondary" className="shrink-0" onClick={onCancelDownload}>
          Cancel
        </Button>
      </div>
    );
  }
  if (view.needsModel && model) {
    return (
      <div role="dialog" aria-label="Download the speech model" data-orchestrator-ui="" className={`${SHELL} ${WRAPS} border-line-2`}>
        <MicIcon className="text-ink-3" />
        <span className={LONG}>
          Voice needs the {web ? 'speech model' : 'on-device speech model'} {model.label} ({formatModelSize(model.bytes)}, downloaded once from Hugging Face{web && ' to your oIDE server'}).{' '}
          {web ? 'What you say is turned into text on that server and is not stored.' : 'What you say never leaves this computer.'}
        </span>
        <div className={BUTTONS}>
          <Button variant="secondary" className="shrink-0" onClick={onDismiss}>
            Not now
          </Button>
          <Button variant="primary" className="shrink-0" onClick={onDownload}>
            Download
          </Button>
        </div>
      </div>
    );
  }
  if (view.error) {
    return (
      <div role="alert" data-orchestrator-ui="" className={`${SHELL} ${WRAPS} border-bad-line`}>
        <MicIcon className="text-bad" />
        <span className={LONG}>{view.error}</span>
        <div className={BUTTONS}>
          {FIXED_IN_SETTINGS.includes(view.error) && (
            <Button variant="primary" className="shrink-0" onClick={onSettings}>
              Open Settings
            </Button>
          )}
          <Button variant="secondary" className="shrink-0" onClick={onDismissError}>
            Dismiss
          </Button>
        </div>
      </div>
    );
  }
  if (view.opening) {
    return (
      <div data-orchestrator-ui="" className={`${SHELL} border-line-2`}>
        <div role="status" aria-live="polite" aria-label="Voice" className={LIVE}>
          <MicIcon className="text-ink-3" />
          <span className="min-w-0 truncate text-ink-3">Opening the microphone…</span>
          {!touch && <span className="shrink-0 text-[11.5px] text-ink-4">Esc cancels · {shortcut}</span>}
        </div>
        <Button variant="secondary" className="shrink-0" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    );
  }
  if (view.state === 'listening' || view.state === 'transcribing') {
    const text = lastWords(view.partial) || (view.state === 'transcribing' ? 'Working it out…' : 'Listening…');
    return (
      // On a phone the buttons go under the words once both do not fit in one row.
      <div data-orchestrator-ui="" className={`${SHELL} ${WRAPS} phone:gap-y-2 border-accent`}>
        <div role="status" aria-live="polite" aria-label="Voice" className={LIVE}>
          <span className="relative flex shrink-0 items-center justify-center text-accent">
            <MicIcon />
          </span>
          <div data-testid="voice-level" className="flex h-4 w-1.5 shrink-0 items-end overflow-hidden rounded-full bg-line-3" aria-hidden="true">
            <div className="w-full bg-accent" style={{ height: `${Math.round(Math.min(1, view.level * 2.5) * 100)}%` }} />
          </div>
          <span className="min-w-0">
            <MicNotice text={view.micNotice} />
            <Notices notices={view.notices} />
            {/* One line, its start cut; on a phone the last two lines. */}
            <span dir="rtl" className={`block truncate text-left phone:flex phone:flex-col phone:justify-end phone:max-h-[2lh] phone:whitespace-normal ${view.partial ? 'text-ink' : 'text-ink-3'}`}>
              <bdi dir="ltr">{text}</bdi>
            </span>
          </span>
          {view.spoken > 0 && (
            <span role="timer" aria-live="off" aria-label="Time spoken" className="shrink-0 font-mono text-[11.5px] text-ink-3">
              {spokenTime(view.spoken)}
            </span>
          )}
          {!touch && (
            <span className="shrink-0 text-[11.5px] text-ink-4">{view.pressSends && view.state === 'listening' ? `${shortcut} sends · Esc cancels` : `Esc cancels · ${shortcut}`}</span>
          )}
        </div>
        {/* Not for the wake word's request: it ends at a pause. */}
        {view.pressed && (
          <div className={BUTTONS}>
            {view.state === 'listening' && (
              <Button variant="primary" className="shrink-0" onClick={onSend}>
                Send
              </Button>
            )}
            <Button variant="secondary" className="shrink-0" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        )}
      </div>
    );
  }
  if (view.state === 'spotting') {
    return (
      <div role="status" aria-label="Voice" data-orchestrator-ui="" className={`${SHELL} border-line-2 py-1 text-[12px] text-ink-3`}>
        <MicIcon className="text-ok" />
        <span className="min-w-0">
          <MicNotice text={view.micNotice} />
          <Notices notices={view.notices} />
          <span className="block">Listening for “Hey oIDE”</span>
        </span>
      </div>
    );
  }
  // A short press can be over before the line was read.
  if (view.micNotice || view.notices.length) {
    return (
      <div role="status" aria-label="Voice" data-orchestrator-ui="" className={`${SHELL} border-line-2`}>
        <MicIcon className="text-ink-3" />
        <span className="min-w-0">
          <MicNotice text={view.micNotice} />
          <Notices notices={view.notices} />
        </span>
      </div>
    );
  }
  return null;
}

/**
 * Mounted once (App): connects the window's voice controller, routes the push-to-talk key to it (capture phase, so
 * an editor's own Ctrl+Space does not run while it records) and shows the pill.
 */
export function VoicePillHost() {
  const all = useVoiceIn();
  const onPage = useVoiceOnPage((s) => s.on);
  const view = onPage ? withoutPage(all) : all;
  const setup = useVoiceSetup((s) => !!s.status?.download);
  const orchestrator = useSettings((s) => s.settings?.orchestrator ?? null);
  const web = isWebMode();
  const touch = useTouch();
  // In web mode the browser's system, not the server's (main.tsx).
  const isMac = web ? keymap.mac : oide.platform === 'darwin';

  // One offer at a time, as in VoiceOutPill.tsx: dropped, not hidden, so that Not now in the panel does not bring this one
  // up. The next press offers it again. Before the paint, so it never shows for a moment.
  const panelOffers = usePanelOffersVoice();
  useLayoutEffect(() => {
    if (panelOffers && view.needsModel) useVoiceIn.setState({ needsModel: false });
  }, [panelOffers, view.needsModel]);

  useEffect(() => {
    const settings = (): OrchestratorSettings | null => useSettings.getState().settings?.orchestrator ?? null;
    const off = connectVoiceIn({ bridge: oide, settings, isMac, web, now: () => performance.now() });
    // Web mode: a session lives as long as this tab's event stream.
    const offConnection = onWebConnectionChange((s) => {
      if (s === 'interrupted' || s === 'offline') voiceIn?.disconnected();
      else if (s === 'resumed') void voiceIn?.reconnected();
    });
    // The wake word listens in the tab used last (the server decides which one that is).
    const onFocus = () => {
      if (web) void voiceIn?.focused();
    };
    window.addEventListener('focus', onFocus);
    // Web mode: the tab is being closed or left. The browser may still send its `blur` after this, which must not count as
    // letting go of the key and send half a request.
    const onPageHide = () => {
      if (web) voiceIn?.disconnected();
    };
    window.addEventListener('pagehide', onPageHide);
    // A phone: another app came in front, or the screen was locked. A page in the background must not go on listening.
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') void voiceIn?.comeBack();
      else if (isTouch()) voiceIn?.leave();
    };
    document.addEventListener('visibilitychange', onVisibility);
    // The cloud realtime voice's speech, barge-in and fallback toast (main holds the connection).
    const offRealtime = connectRealtimeVoice({
      bridge: oide,
      web,
      toast: (message) => toast(message, 'warning'),
      speaking: (on) => {
        const o = useOrchestrator.getState();
        if (on) o.setVoice('speaking');
        else if (o.voice === 'speaking') o.setVoice(null);
      },
      // Only while it already shows speaking: a level never replaces the listening look.
      level: (level) => {
        const o = useOrchestrator.getState();
        if (o.voice === 'speaking') o.setVoice('speaking', level);
      },
    });
    const onKey = (e: KeyboardEvent) => {
      if (voiceIn?.onKey(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    // The window lost focus with the key down: its key-up goes elsewhere, so the hold ends here.
    const onBlur = () => voiceIn?.push(false);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
      offConnection();
      off();
      offRealtime();
    };
  }, [isMac, web]);

  // The orchestrator button's listening look and level follow the voice session (a spoken reply's look is voice out's).
  useEffect(
    () =>
      useVoiceIn.subscribe((v) => {
        const o = useOrchestrator.getState();
        const listening = v.state === 'listening' || v.state === 'transcribing';
        if (listening) o.setVoice('listening', v.level);
        else if (o.voice === 'listening') o.setVoice(null);
      }),
    [],
  );

  // The wake word follows Settings › Orchestrator.
  useEffect(() => {
    void voiceIn?.syncWake();
  }, [orchestrator?.enabled, orchestrator?.wakeWord, orchestrator?.voiceMode, orchestrator?.sttModel]);

  // An open microphone follows the one chosen there.
  useEffect(() => {
    void voiceIn?.syncMicrophone();
  }, [orchestrator?.microphoneId]);

  useEffect(() => {
    // An error covers the line: its time starts once it shows.
    if (!view.micNotice || view.error) return;
    const t = setTimeout(() => useVoiceIn.setState({ micNotice: null }), MIC_NOTICE_MS);
    return () => clearTimeout(t);
  }, [view.micNotice, view.error]);

  // The lines about a message stay while it listens or is transcribed, then for a while.
  const over = all.state === 'idle' || all.state === 'spotting';
  useEffect(() => {
    if (!view.notices.length || !over || view.error) return;
    const t = setTimeout(() => useVoiceIn.setState({ notices: [] }), NOTICE_MS);
    return () => clearTimeout(t);
  }, [view.notices, over, view.error]);

  // The last sent request shows briefly, then the pill goes away.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!all.last) return;
    const t = setTimeout(() => {
      useVoiceIn.setState({ last: null });
      setTick((n) => n + 1);
    }, 2500);
    return () => clearTimeout(t);
  }, [all.last]);

  // Off, or settings not loaded: only a press of the orchestrator button that could not listen says so.
  if (!orchestrator?.enabled && view.error !== VOICE_PRESS_LINES.off && view.error !== VOICE_PRESS_LINES.failed) return null;
  if (view.last && !view.opening && view.state !== 'listening' && view.state !== 'transcribing' && !view.needsModel && !view.waiting && !view.error) {
    return (
      <div role="status" aria-live="polite" aria-label="Voice" data-orchestrator-ui="" className={`${SHELL} border-line-2`}>
        <MicIcon className="text-ink-3" />
        <span className="min-w-0">
          <MicNotice text={view.micNotice} />
          <Notices notices={view.notices} />
          <span className="block truncate text-ink-2">{view.last.sent ? `Sent: ${view.last.text}` : 'Nothing was heard.'}</span>
        </span>
      </div>
    );
  }
  return (
    <VoicePill
      view={view}
      setup={setup}
      web={web}
      touch={touch}
      shortcut={comboLabel(orchestrator?.pushToTalk ?? 'Ctrl+Space', isMac)}
      onDownload={() => void voiceIn?.downloadModel().catch((err: unknown) => useVoiceIn.setState({ error: String((err as Error).message) }))}
      onCancelDownload={() => void voiceIn?.cancelDownload()}
      onDismiss={() => voiceIn?.dismissModelPrompt()}
      onDismissError={() => useVoiceIn.setState({ error: null, failure: null })}
      onSend={() => voiceIn?.send()}
      onCancel={() => voiceIn?.cancel()}
      onSettings={() => {
        useVoiceIn.setState({ error: null, failure: null });
        // The panel under the button would cover the settings it opens; a pinned one stays.
        if (useOrchestrator.getState().panel === 'open') useOrchestrator.getState().closePanel();
        navigate('settings', { section: 'orchestrator' });
      }}
    />
  );
}
