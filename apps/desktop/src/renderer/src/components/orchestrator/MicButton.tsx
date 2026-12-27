import { Icon, cn } from '@oide/ui';
import { useVoiceIn, voiceIn } from '../../lib/voice/voiceIn';
import { useVoiceAvailable } from '../../lib/voice/voiceSetup';

export function MicIcon({ size = 14, className = '' }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ${className}`}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
    </svg>
  );
}

/**
 * Talk to the orchestrator with one press, no hold and no shortcut (wiki voice-in.md › The microphone button). While
 * what a press started is heard, the same button is a filled Stop, which sends; while the microphone still opens, a
 * press gives up on it. In the top bar on touch devices, and in the panel's message row. The button is at least
 * 44 × 44 px for a finger; only the drawing inside it is smaller. Not there where voice is not available.
 */
export function MicButton({ className }: { className?: string }) {
  const available = useVoiceAvailable();
  const opening = useVoiceIn((s) => s.opening);
  const listening = useVoiceIn((s) => s.pressed && s.state === 'listening' && !s.opening);
  if (!available) return null;
  const label = listening ? 'Stop and send' : opening ? 'Stop opening the microphone' : 'Talk to the orchestrator';
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-orchestrator-ui=""
      data-mic={listening ? 'listening' : opening ? 'opening' : 'ready'}
      onClick={() => voiceIn?.tap()}
      className={cn('group shrink-0 inline-flex items-center justify-center size-8 pointer-coarse:size-11 select-none touch-manipulation', className)}
    >
      <span
        className={cn(
          'size-8 inline-flex items-center justify-center rounded-md border',
          listening ? 'border-transparent bg-accent text-on-accent group-hover:brightness-110' : 'border-line-3 text-ink-2 group-hover:bg-raised',
          opening && 'border-dashed text-ink-3',
        )}
      >
        {listening ? <Icon name="stop" size={16} className="[&_rect]:fill-current" /> : <MicIcon size={16} />}
      </span>
    </button>
  );
}
