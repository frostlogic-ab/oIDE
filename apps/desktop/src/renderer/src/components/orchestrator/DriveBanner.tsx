import { useEffect } from 'react';
import { Button } from '@oide/ui';
import { watchPersonInput, type DriveInputHandlers } from '../../lib/drive';
import { keymap } from '../../lib/keymap';
import { isPushToTalkHold } from '../../lib/voice/voiceIn';
import { useOrchestrator } from '../../stores/orchestrator';
import { useSettings } from '../../stores/settings';

/** Holding push-to-talk (Settings › Orchestrator, read at each press) talks to the orchestrator. */
function talks(e: KeyboardEvent): boolean {
  const o = useSettings.getState().settings?.orchestrator;
  return !!o?.enabled && isPushToTalkHold(e, o.pushToTalk, keymap.mac);
}

/**
 * Drive mode (ADR 0059, wiki orchestrator.md › Drive or background): a thin banner at the top of the content area
 * while the orchestrator drives the window ("The orchestrator is driving · Stop"), or while the person has it and the
 * request goes on ("You have the window. It goes on in the background. · Show me again · Stop"). While it shows, the
 * person's own click, key press or scroll anywhere in the window (not in the orchestrator's own UI, nor a
 * modifier key alone or push-to-talk) takes the window, and Esc twice stops the drive and the turn.
 */
export function DriveBanner({ trusted }: { trusted?: DriveInputHandlers['trusted'] }) {
  const drive = useOrchestrator((s) => s.drive);
  const act = useOrchestrator((s) => s.driveAction);

  // One watcher for the whole drive (driving, and while the person has the window), as the first of two Esc takes the window.
  const on = drive !== 'off';
  useEffect(() => {
    if (!on) return;
    return watchPersonInput(window, { pause: () => void act('pause'), stop: () => void act('stop'), talks, ...(trusted ? { trusted } : {}) });
  }, [on, act, trusted]);

  if (drive === 'off') return null;
  const yours = drive === 'paused';
  return (
    <div
      role="status"
      aria-live="polite"
      data-orchestrator-ui=""
      data-testid="drive-banner"
      className="absolute top-2 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100%-16px)] flex items-center gap-1.5 h-8 pl-3 pr-0.5 rounded-full border border-line-3 bg-card shadow-lg text-[12px] text-ink-2 whitespace-nowrap"
    >
      <span aria-hidden="true" className={yours ? 'shrink-0 size-1.5 rounded-full bg-ink-4' : 'shrink-0 size-1.5 rounded-full bg-accent motion-safe:animate-pulse'} />
      <span className="min-w-0 truncate">{yours ? 'You have the window. It goes on in the background.' : 'The orchestrator is driving'}</span>
      {yours && (
        <Button variant="ghost" onClick={() => void act('resume')}>
          Show me again
        </Button>
      )}
      <Button variant="ghost" title="Stop (Esc twice)" onClick={() => void act('stop')}>
        Stop
      </Button>
    </div>
  );
}
