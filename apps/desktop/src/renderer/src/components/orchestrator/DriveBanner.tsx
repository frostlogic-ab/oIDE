import { useEffect } from 'react';
import { Button } from '@oide/ui';
import { watchPersonInput, type DriveInputHandlers } from '../../lib/drive';
import { useOrchestrator } from '../../stores/orchestrator';

/**
 * Drive mode (ADR 0059, wiki orchestrator.md › Drive or background): a thin banner at the top of the content area
 * while the orchestrator drives the window ("The orchestrator is driving · Stop"), or after the person took it over
 * ("Paused: you took over · Go on · Stop"). While it shows, the person's own click, key press or scroll anywhere in the
 * window (not in the orchestrator's own UI) pauses the drive, and Esc twice stops it.
 */
export function DriveBanner({ trusted }: { trusted?: DriveInputHandlers['trusted'] }) {
  const drive = useOrchestrator((s) => s.drive);
  const act = useOrchestrator((s) => s.driveAction);

  // One watcher for the whole drive (driving and paused alike), so Esc twice spans the pause the first Esc makes.
  const on = drive !== 'off';
  useEffect(() => {
    if (!on) return;
    return watchPersonInput(window, { pause: () => void act('pause'), stop: () => void act('stop'), ...(trusted ? { trusted } : {}) });
  }, [on, act, trusted]);

  if (drive === 'off') return null;
  const paused = drive === 'paused';
  return (
    <div
      role="status"
      aria-live="polite"
      data-orchestrator-ui=""
      data-testid="drive-banner"
      className="absolute top-2 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 h-8 pl-3 pr-0.5 rounded-full border border-line-3 bg-card shadow-lg text-[12px] text-ink-2 whitespace-nowrap"
    >
      <span aria-hidden="true" className={paused ? 'size-1.5 rounded-full bg-warn' : 'size-1.5 rounded-full bg-accent motion-safe:animate-pulse'} />
      <span>{paused ? 'Paused: you took over' : 'The orchestrator is driving'}</span>
      {paused && (
        <Button variant="ghost" onClick={() => void act('resume')}>
          Go on
        </Button>
      )}
      <Button variant="ghost" title="Stop (Esc twice)" onClick={() => void act('stop')}>
        Stop
      </Button>
    </div>
  );
}
