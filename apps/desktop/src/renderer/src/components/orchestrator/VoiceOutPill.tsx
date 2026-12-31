import { useEffect, useLayoutEffect } from 'react';
import { Button } from '@oide/ui';
import { formatModelSize } from '@oide/protocol';
import { oide } from '../../lib/bridge';
import { useTouch } from '../../lib/phone';
import { connectVoiceOut, sharedBrowserAudioOut, useVoiceOut, voiceOut, webAudioOut, type VoiceOutView } from '../../lib/voice/voiceOut';
import { isWebMode, onWebConnectionChange } from '../../lib/web/bridge';
import { useRealtimeVoice } from '../../lib/voice/realtimeVoice';
import { orchestratorBusy, useOrchestrator } from '../../stores/orchestrator';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { usePanelOffersVoice } from './VoiceSetupLine';
import { useVoiceOnPage } from './voiceOnPage';

/**
 * Voice out (ADR 0061, wiki voice-out.md): connects the window's player (lib/voice/voiceOut.ts) and shows a line at
 * the bottom of the window while the orchestrator speaks (Stop, and the Esc twice hint), the Kokoro model download the
 * first time a line could not be spoken (its size stated; not while the panel offers voice setup), the download's progress, and a voice error. In web mode also
 * that the browser blocks sound, and how to turn it on.
 */

function SpeakerIcon({ className = '' }: { className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ${className}`}>
      <path d="M4 9v6h4l5 4V5L8 9H4z" />
      <path d="M16.5 8.5a5 5 0 0 1 0 7" />
      <path d="M19 6a8.5 8.5 0 0 1 0 12" />
    </svg>
  );
}

const SHELL = 'fixed left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 max-w-[min(640px,calc(100vw-32px))] rounded-[10px] border bg-card px-3 py-1.5 shadow-lg text-[13px] text-ink phone:relative phone:left-0 phone:bottom-0 phone:translate-x-0 phone:shrink-0 phone:pointer-events-auto';
/** Above voice in's pill, which sits at 38px, both lifted by `--toast-lift`: an offer can show while the person talks. On a phone BottomLines.tsx stacks them. */
const OFFER = `${SHELL} bottom-[calc(84px+var(--toast-lift,0px))]`;
/** Lines beside two buttons: on a phone the buttons go under them. */
const LONG = 'min-w-0 phone:grow phone:basis-[calc(100%-26px)]';
const BUTTONS = 'flex shrink-0 items-center gap-1.5 phone:ml-auto';

export interface VoiceOutPillProps {
  view: VoiceOutView;
  onStop(): void;
  onDownload(): void;
  onCancelDownload(): void;
  onDismiss(): void;
  onDismissError(): void;
  onShowReply(): void;
  onDismissBlocked(): void;
  /** Web mode: the voice runs on the server, and the browser may block its sound. */
  web?: boolean;
  /** A touch device: no line names a key. */
  touch?: boolean;
  /** Voice setup runs: its own line (panel, Settings) shows the progress, so this pill does not repeat it. */
  setup?: boolean;
}

export function VoiceOutPill({ view, onStop, onDownload, onCancelDownload, onDismiss, onDismissError, onShowReply, onDismissBlocked, web = false, touch = false, setup = false }: VoiceOutPillProps) {
  const { model } = view;
  if (model?.download && !setup) {
    const pct = model.download.total ? Math.floor((model.download.received / model.download.total) * 100) : 0;
    return (
      <div role="status" aria-label="Voice model download" data-orchestrator-ui="" className={`${OFFER} border-line-2`}>
        <SpeakerIcon className="text-ink-3" />
        <span className="min-w-0 truncate phone:whitespace-normal">
          Downloading the {model.label} ({formatModelSize(model.bytes)}): {pct}%
        </span>
        <div className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-line-3" aria-hidden="true">
          <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
        </div>
        <Button variant="secondary" onClick={onCancelDownload}>
          Cancel
        </Button>
      </div>
    );
  }
  if (view.needsModel && model && !model.installed) {
    return (
      <div role="dialog" aria-label="Download the voice model" data-orchestrator-ui="" className={`${OFFER} phone:flex-wrap border-line-2`}>
        <SpeakerIcon className="text-ink-3" />
        <span className={LONG}>
          To speak its replies, the orchestrator needs the {model.label} ({formatModelSize(model.bytes)}, downloaded once from Hugging Face).{' '}
          {web ? 'It is stored and runs on the server, which sends the audio to your browser.' : 'It speaks on this computer; nothing is sent.'}
          {model.error ? <span className="block text-bad">{model.error}</span> : null}
        </span>
        <div className={BUTTONS}>
          <Button variant="secondary" onClick={onDismiss}>
            Not now
          </Button>
          <Button variant="primary" onClick={onDownload}>
            Download
          </Button>
        </div>
      </div>
    );
  }
  if (view.error) {
    return (
      <div role="alert" data-orchestrator-ui="" className={`${OFFER} border-bad-line`}>
        <SpeakerIcon className="text-bad" />
        <span className="min-w-0 truncate phone:whitespace-normal" title={view.error}>
          {view.error}
        </span>
        <Button variant="secondary" onClick={onDismissError}>
          Dismiss
        </Button>
      </div>
    );
  }
  if (view.blocked) {
    return (
      <div role="alert" aria-label="Sound is blocked" data-orchestrator-ui="" className={`${OFFER} phone:flex-wrap border-warn-line`}>
        <SpeakerIcon className="text-warn" />
        <span className={LONG}>Your browser blocked the orchestrator&rsquo;s voice. {touch ? 'Tap this page' : 'Click or press a key on this page'} to turn sound on for its next reply.</span>
        <div className={BUTTONS}>
          <Button variant="secondary" onClick={onDismissBlocked}>
            Dismiss
          </Button>
          <Button variant="primary" onClick={onShowReply}>
            Read the reply
          </Button>
        </div>
      </div>
    );
  }
  if (view.speaking) {
    return (
      <div role="status" aria-label="The orchestrator is speaking" data-orchestrator-ui="" className={`${SHELL} bottom-[calc(38px+var(--toast-lift,0px))] border-accent py-1`}>
        <SpeakerIcon className="text-accent motion-safe:animate-pulse" />
        <span className="text-ink-2">Speaking</span>
        {!touch && <span className="shrink-0 text-[11.5px] text-ink-4">Esc twice stops</span>}
        <Button variant="secondary" onClick={onStop}>
          Stop
        </Button>
      </div>
    );
  }
  return null;
}

/** Mounted once (App): the window's voice out, and its pill. */
export function VoiceOutHost() {
  const all = useVoiceOut();
  const onPage = useVoiceOnPage((s) => s.on);
  // The page that shows the talk says itself that the sound is blocked.
  const view = onPage ? { ...all, blocked: false } : all;
  const setup = useVoiceSetup((s) => !!s.status?.download);
  const touch = useTouch();

  // One offer at a time. Dropped, not hidden: Not now in the panel must not bring this one up. The next line that cannot be
  // spoken offers it again. Before the paint, so it never shows for a moment.
  const panelOffers = usePanelOffersVoice();
  useLayoutEffect(() => {
    if (panelOffers && view.needsModel) useVoiceOut.setState({ needsModel: false });
  }, [panelOffers, view.needsModel]);

  useEffect(() => {
    const browser = isWebMode() ? sharedBrowserAudioOut() : undefined;
    const disconnect = connectVoiceOut({
      bridge: oide,
      audio: browser?.out ?? webAudioOut(),
      // Esc twice counts while a turn runs, and while the cloud realtime voice is connected (wiki realtime-voice.md).
      busy: () => orchestratorBusy(useOrchestrator.getState().status) || useRealtimeVoice.getState().active,
      // The orchestrator button's speaking look (listening wins: the person is talking).
      setSpeaking: (speaking) => {
        const o = useOrchestrator.getState();
        if (speaking && o.voice !== 'listening') o.setVoice('speaking');
        else if (!speaking && o.voice === 'speaking') o.setVoice(null);
      },
      // Only while it already shows speaking: a level never replaces the listening look.
      setLevel: (level) => {
        const o = useOrchestrator.getState();
        if (o.voice === 'speaking') o.setVoice('speaking', level);
      },
      now: () => performance.now(),
    });
    // The server ended this tab's line when its stream dropped, and a stop could not reach it here.
    const offConnection = onWebConnectionChange((s) => {
      if (s === 'interrupted' || s === 'offline') voiceOut?.silence();
    });
    return () => {
      offConnection();
      disconnect();
      browser?.release();
    };
  }, []);

  return (
    <VoiceOutPill
      view={view}
      setup={setup}
      web={isWebMode()}
      touch={touch}
      onStop={() => {
        voiceOut?.silence();
        void oide.invoke('voiceOut.stop', undefined).catch(() => undefined);
      }}
      onDownload={() => void voiceOut?.downloadModel().catch((err: unknown) => useVoiceOut.setState({ error: String((err as Error).message) }))}
      onCancelDownload={() => void voiceOut?.cancelDownload()}
      onDismiss={() => voiceOut?.dismissModelPrompt()}
      onDismissError={() => useVoiceOut.setState({ error: null })}
      onShowReply={() => {
        useVoiceOut.setState({ blocked: false });
        useOrchestrator.getState().openPanel();
      }}
      onDismissBlocked={() => useVoiceOut.setState({ blocked: false })}
    />
  );
}
