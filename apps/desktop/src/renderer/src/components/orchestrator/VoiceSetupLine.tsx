import { Button, Icon, IconButton, cn } from '@oide/ui';
import { formatModelSize, VOICE_PRESS_LINES, type VoiceSetupStatus } from '@oide/protocol';
import { comboLabel, keymap } from '../../lib/keymap';
import { useTouch } from '../../lib/phone';
import { microphoneNeedsHttps } from '../../lib/voice/microphone';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { isWebMode } from '../../lib/web/bridge';
import { useOrchestrator } from '../../stores/orchestrator';
import { useSettings } from '../../stores/settings';

/**
 * Voice setup (wiki voice-in.md › Setting up voice): the one line in the orchestrator panel and under the switch in
 * Settings › Orchestrator. The offer (Set up, Not now) with the size of what is missing, from the model tables; then
 * one progress line with combined bytes and Cancel; a failure as one readable line with Retry; and "Voice is ready".
 * Typing to the orchestrator works through all of it. While its switch in Settings is off, push-to-talk does nothing: then
 * only a download under way shows.
 */

export interface VoiceSetupLineProps {
  status: VoiceSetupStatus;
  /** The orchestrator's switch in Settings is on. Off: no offer, no Retry and no "Voice is ready". */
  on: boolean;
  /** There is room for the offer; the progress, error and ready lines do not wait for it. */
  offer: boolean;
  /** The push-to-talk shortcut's label ("Ctrl Space"), for the ready line. */
  shortcut: string;
  /** Web mode: the models go to the oIDE server, which turns speech into text. */
  web?: boolean;
  /** This page may not use the microphone (web mode on a plain HTTP address): the ready line says so. */
  needsHttps?: boolean;
  /** A touch device has the microphone button, not the shortcut. */
  touch?: boolean;
  onSetUp(): void;
  onNotNow(): void;
  onCancel(): void;
  onDismiss(what: 'ready' | 'error'): void;
  className?: string;
}

/** A line beside a text button or two: on a phone they go under it. The basis is the row without the icon and its gap. */
const LONG = 'min-w-0 flex-1 phone:basis-[calc(100%-24px)]';
const WRAPS = 'phone:flex-wrap phone:justify-end';

const PART_LABEL = { stt: 'speech recognition', tts: 'speech' } as const;

/** What the line shows (null: nothing), pure for tests. */
export function voiceSetupLine(
  status: VoiceSetupStatus,
  on: boolean,
  offer: boolean,
): 'download' | 'error' | 'ready' | 'offer' | null {
  if (!status.available) return null;
  if (status.download) return 'download';
  if (!on) return null;
  if (status.error) return 'error';
  if (status.ready) return 'ready';
  if (offer && status.offer) return 'offer';
  return null;
}

export function VoiceSetupLine({
  status,
  on,
  offer,
  shortcut,
  web = false,
  needsHttps = false,
  touch = false,
  onSetUp,
  onNotNow,
  onCancel,
  onDismiss,
  className,
}: VoiceSetupLineProps) {
  const what = voiceSetupLine(status, on, offer);
  if (!what) return null;
  const box = cn(
    'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-[12.5px] leading-[1.45]',
    className,
  );
  switch (what) {
    case 'download': {
      const d = status.download!;
      const pct = d.total ? Math.floor((d.received / d.total) * 100) : 0;
      return (
        <div role="status" aria-label="Voice setup" className={cn(box, WRAPS, 'border-line-2 bg-card')}>
          <Icon name="download" size={14} className="shrink-0 text-ink-3" />
          <span className={LONG}>
            Setting up voice: {PART_LABEL[d.part]} · {formatModelSize(d.received)} of{' '}
            {formatModelSize(d.total)} ({pct}%). Typing works now.
            <span className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-line-3" aria-hidden="true">
              <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
            </span>
          </span>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      );
    }
    case 'error':
      return (
        <div role="alert" className={cn(box, WRAPS, 'border-bad-line bg-card')}>
          <Icon name="alert-circle" size={14} className="shrink-0 text-bad" />
          <span className={LONG}>{status.error}</span>
          <Button variant="secondary" onClick={onSetUp}>
            Retry
          </Button>
          <IconButton
            icon="close"
            size={28}
            aria-label="Close the voice setup error"
            title="Close"
            onClick={() => onDismiss('error')}
          />
        </div>
      );
    case 'ready':
      return (
        <div role="status" aria-label="Voice setup" className={cn(box, 'border-line-2 bg-card')}>
          <Icon name="check" size={14} className="shrink-0 text-ok" />
          <span className="min-w-0 flex-1">Voice is ready. {needsHttps ? VOICE_PRESS_LINES['mic-needs-https'] : touch ? 'Tap the microphone to talk.' : `Hold ${shortcut} to talk.`}</span>
          <IconButton
            icon="close"
            size={28}
            aria-label="Close"
            title="Close"
            onClick={() => onDismiss('ready')}
          />
        </div>
      );
    case 'offer':
      return (
        <div role="group" aria-label="Set up voice" className={cn(box, WRAPS, 'border-line-2 bg-card')}>
          <Icon name="orchestrator" size={14} className="shrink-0 text-accent" />
          <span className={LONG}>
            Set up voice:{' '}
            {status.stt.installed
              ? 'speech'
              : status.tts.installed
                ? 'speech recognition'
                : 'speech recognition and speech'}
            , about {formatModelSize(status.bytes)}, downloaded once{web && ' to your oIDE server'}.
            {web && ' What you say is turned into text there and is not stored.'} Typing works now.
          </span>
          <Button variant="secondary" onClick={onNotNow}>
            Not now
          </Button>
          <Button variant="primary" onClick={onSetUp}>
            Set up
          </Button>
        </div>
      );
  }
}

/**
 * The panel is open and has the setup offer, which covers both models: the voice pill then offers nothing of its own. Also
 * while the panel holds the offer back to make room (the on-screen keyboard, a prompt): a second one would take that room.
 */
export function usePanelOffersVoice(): boolean {
  const open = useOrchestrator((s) => s.panel !== 'closed');
  const on = useSettings((s) => s.settings?.orchestrator.enabled ?? false);
  const offered = useVoiceSetup((s) => !!s.status && voiceSetupLine(s.status, on, true) === 'offer');
  return open && offered;
}

/** The line, connected to main's voice setup (`useVoiceSetup`) and the switch in Settings. */
export function VoiceSetupHost({ offer = true, className }: { offer?: boolean; className?: string }) {
  const status = useVoiceSetup((s) => s.status);
  const pushToTalk = useSettings((s) => s.settings?.orchestrator.pushToTalk ?? 'Ctrl+Space');
  const on = useSettings((s) => s.settings?.orchestrator.enabled ?? false);
  const touch = useTouch();
  if (!status) return null;
  const v = useVoiceSetup.getState();
  const web = isWebMode();
  return (
    <VoiceSetupLine
      status={status}
      on={on}
      offer={offer}
      shortcut={comboLabel(pushToTalk, keymap.mac)}
      web={web}
      touch={touch}
      needsHttps={web && microphoneNeedsHttps()}
      onSetUp={() => void v.start()}
      onNotNow={() => void v.dismiss('offer')}
      onCancel={() => void v.cancel()}
      onDismiss={(what) => void v.dismiss(what)}
      {...(className ? { className } : {})}
    />
  );
}
