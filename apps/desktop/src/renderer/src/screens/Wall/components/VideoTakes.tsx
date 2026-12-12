/**
 * A video export session's takes (ADR 0052, docs/wiki/pages/video-export.md), on its Wall tile and above the
 * Focus composer: the design it films (Open artifact), the length, frame shape and voice, the latest take with
 * Show in folder, the earlier ones behind a disclosure, and why the last attempt failed when it did. The reply
 * box under it is the one every Wall agent has; a reply gets the next take.
 */
import { useState, type ReactNode } from 'react';
import type { AgentSummary, VideoExportState, VideoExportTake } from '@oide/protocol';
import { VIDEO_VOICES } from '@oide/protocol';
import { Button, Dialog, cn } from '@oide/ui';
import { archiveAgent } from '../../../stores/archive';
import { revealExport } from '../../Artifacts/exportDesign';
import { timeAgo } from '../../SourceControl/model';
import { useNow } from '../actions';
import { OpenArtifactLink } from './ReviewActions';

/** "30 s · 16:9 · Heart voice" (or "no voice"), at 1.1× when it is not the normal speed. */
export function videoOptionsLine(o: VideoExportState['options']): string {
  const voice = o.voice ? (VIDEO_VOICES.find((v) => v.id === o.voice!.id)?.label ?? o.voice.id) : undefined;
  const speed = o.voice && o.voice.speed !== 1 ? ` at ${o.voice.speed}×` : '';
  return [`${o.durationSec} s`, o.aspect, voice ? `${voice} voice${speed}` : 'no voice'].join(' · ');
}

/** "Take 3 · 2 min ago · Warmer voice, shorter intro" */
export function takeLine(t: VideoExportTake, now: number): string {
  return [`Take ${t.n}`, timeAgo(t.at, now), ...(t.note ? [t.note] : [])].join(' · ');
}

/** The takes newest first (main appends them in order; a sort keeps a reordered list right). */
function newestFirst(takes: readonly VideoExportTake[]): VideoExportTake[] {
  return [...takes].sort((a, b) => b.n - a.n);
}

/** Whether the latest attempt failed: a failure after the newest take (or with no take at all). */
export function lastAttemptFailed(v: Pick<VideoExportState, 'takes' | 'lastFailure'>): boolean {
  if (!v.lastFailure) return false;
  const latest = newestFirst(v.takes)[0];
  return !latest || v.lastFailure.at >= latest.at;
}

function ShowInFolder({ take }: { take: VideoExportTake }) {
  return (
    <Button size={28} variant="ghost" icon="folder" className="shrink-0" aria-label={`Show take ${take.n} in folder`} onClick={() => void revealExport(take.path)}>
      Show in folder
    </Button>
  );
}

export function VideoTakes({ agent, className }: { agent: Pick<AgentSummary, 'videoExport'>; className?: string }) {
  const now = useNow();
  const v = agent.videoExport;
  if (!v) return null;
  const [latest, ...earlier] = newestFirst(v.takes);
  const failed = lastAttemptFailed(v);
  return (
    <section aria-label="Video takes" data-testid="video-takes" className={cn('bg-chrome rounded-md p-2.5 flex flex-col gap-1.5 text-[12px] leading-normal min-w-0', className)}>
      <div className="flex items-center gap-2 min-w-0">
        <OpenArtifactLink
          artifactId={v.artifactId}
          variant="ghost"
          className="min-w-0 max-w-full px-1.5! -ml-1.5 text-link! truncate"
          aria-label={`Open design ${v.artifactTitle}`}
          title={v.artifactTitle}
        >
          <span className="truncate">{v.artifactTitle}</span>
        </OpenArtifactLink>
        <span className="text-ink-3 truncate shrink-0">{videoOptionsLine(v.options)}</span>
      </div>
      {latest ? (
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-ink-2 truncate flex-1 min-w-0" title={takeLine(latest, now)} data-testid="video-latest-take">
            {takeLine(latest, now)}
          </span>
          <ShowInFolder take={latest} />
        </div>
      ) : (
        <span className="text-ink-3">No take yet.</span>
      )}
      {failed && v.lastFailure && (
        <p className="m-0 text-bad line-clamp-3 break-words" role="note" aria-label="Last attempt failed" title={v.lastFailure.reason}>
          {v.lastFailure.reason}
        </p>
      )}
      {earlier.length > 0 && (
        <details className="group min-w-0">
          <summary className="cursor-pointer text-ink-3 hover:text-ink-2 select-none w-fit">
            {earlier.length === 1 ? '1 earlier take' : `${earlier.length} earlier takes`}
          </summary>
          <ul className="m-0 mt-1 p-0 list-none flex flex-col gap-0.5 max-h-[120px] overflow-y-auto" aria-label="Earlier takes">
            {earlier.map((t) => (
              <li key={t.n} className="flex items-center gap-2 min-w-0">
                <span className="text-ink-3 truncate flex-1 min-w-0" title={takeLine(t, now)}>
                  {takeLine(t, now)}
                </span>
                <ShowInFolder take={t} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** "Your takes stay in /videos/Login video." for the Archive confirmation. */
export function takesStayText(v: Pick<VideoExportState, 'folder' | 'picked'> | undefined): string {
  const folder = v?.folder ?? v?.picked;
  return folder ? `Your takes stay in ${folder}.` : 'Your takes stay in the folder you picked.';
}

/**
 * Archive, asked first for a video export session: archiving is the only way it closes, and its takes stay where
 * they are ("Your takes stay in <folder>."). Any other agent archives at once, as before. `archive()` resolves
 * once the agent is archived (true) or the user cancelled or main refused (false); render `dialog`.
 */
export function useArchiveAgent(agent: Pick<AgentSummary, 'id' | 'title' | 'purpose' | 'videoExport'>): { archive(): Promise<boolean>; dialog: ReactNode } {
  const [ask, setAsk] = useState<((ok: boolean) => void) | null>(null);
  const archive = async (): Promise<boolean> => {
    if (agent.purpose === 'video-export') {
      const ok = await new Promise<boolean>((resolve) => setAsk(() => resolve));
      setAsk(null);
      if (!ok) return false;
    }
    return archiveAgent(agent.id, agent.title);
  };
  const dialog = ask ? (
    <Dialog
      open
      onClose={() => ask(false)}
      title={`Archive ${agent.title}?`}
      width={440}
      description={`This closes the video session. ${takesStayText(agent.videoExport)} Unarchive it from Wall › Archived to ask for another take.`}
      footer={
        <>
          <Button size={32} variant="ghost" onClick={() => ask(false)}>
            Cancel
          </Button>
          <Button size={32} variant="primary" icon="archive" onClick={() => ask(true)}>
            Archive
          </Button>
        </>
      }
    />
  ) : null;
  return { archive, dialog };
}
