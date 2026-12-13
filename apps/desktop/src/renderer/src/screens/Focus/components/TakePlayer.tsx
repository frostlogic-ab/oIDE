/**
 * A video take in the app window (ADR 0052, docs/wiki/pages/video-export.md): the MP4 main streams on
 * `oide-video://<agentId>/take-<n>.mp4` in a `<video>`, sized to the take's frame shape. Under the agent's
 * `video_export_finish` call in Focus (`TakePlayer`, with the take line, Open large and Show in folder), and in a
 * large dialog (`TakeDialog`) that the Wall tile's Play opens too. A take whose file is gone, or a window with no
 * `oide-video:` scheme (web mode), says so instead of showing a broken player. One take plays at a time.
 */
import { useRef, useState, type SyntheticEvent } from 'react';
import type { AgentSummary, VideoAspect, VideoExportState, VideoExportTake } from '@oide/protocol';
import { DEFAULT_VIDEO_ASPECT, videoFrameSize } from '@oide/protocol';
import { Button, Dialog } from '@oide/ui';
import { useAgent } from '../../../stores/agents';
import { useArchive } from '../../../stores/archive';
import { trackVideoTakePlayed } from '../../../lib/telemetry';
import { takeVideoUrl } from '../../../lib/videoTake';
import { revealExport } from '../../Artifacts/exportDesign';
import { timeAgo } from '../../SourceControl/model';
import { useNow } from '../../Wall/actions';

export type TakePlace = 'focus' | 'wall';

/** "Take 3 · 2 min ago · Warmer voice, shorter intro" */
export function takeLine(t: VideoExportTake, now: number): string {
  return [`Take ${t.n}`, timeAgo(t.at, now), ...(t.note ? [t.note] : [])].join(' · ');
}

export function ShowInFolder({ take }: { take: Pick<VideoExportTake, 'n' | 'path'> }) {
  return (
    <Button size={28} variant="ghost" icon="folder" className="shrink-0" aria-label={`Show take ${take.n} in folder`} onClick={() => void revealExport(take.path)}>
      Show in folder
    </Button>
  );
}

/** The folder a take was saved in, for "This take is no longer in <folder>.": the session's folder, else the take's parent. */
export function takeFolder(v: Pick<VideoExportState, 'folder' | 'picked'> | undefined, take: Pick<VideoExportTake, 'path'> | undefined): string {
  if (v?.folder) return v.folder;
  const parent = take?.path.replace(/[\\/]+[^\\/]*$/, '');
  return parent || v?.picked || 'the folder you picked';
}

/** The `<video>` element playing now, anywhere in the window: starting another one pauses it. */
let playing: HTMLVideoElement | null = null;

function onPlay(e: SyntheticEvent<HTMLVideoElement>): void {
  const el = e.currentTarget;
  if (playing && playing !== el && !playing.paused) playing.pause();
  playing = el;
}

/** The player itself: `maxHeight` in px caps the frame; its width follows the aspect. */
function TakeVideo({ agentId, n, aspect, folder, where, maxHeight, autoPlay }: { agentId: string; n: number; aspect: VideoAspect; folder: string; where: TakePlace; maxHeight: number; autoPlay?: boolean }) {
  const url = takeVideoUrl(agentId, n);
  const [failed, setFailed] = useState(false);
  const reported = useRef(false);
  if (!url || failed) {
    return (
      <p role="note" aria-label={`Take ${n} unavailable`} className="m-0 text-[11.5px] text-ink-3 break-words">
        This take is no longer in {folder}.
      </p>
    );
  }
  const { width, height } = videoFrameSize(aspect);
  return (
    <video
      controls
      preload="metadata"
      autoPlay={autoPlay}
      src={url}
      aria-label={`Take ${n}`}
      data-take={n}
      className="block bg-black rounded-[8px] border border-line-3 max-w-full"
      style={{ aspectRatio: `${width} / ${height}`, width: `min(100%, ${Math.round((maxHeight * width) / height)}px)` }}
      onPlay={(e) => {
        onPlay(e);
        if (!reported.current) {
          reported.current = true;
          trackVideoTakePlayed(n, where);
        }
      }}
      onError={() => setFailed(true)}
    />
  );
}

/** The take large, in a dialog: from Open large under the call, or Play on the Wall tile. */
export function TakeDialog({
  agentId,
  video,
  take,
  where,
  onClose,
}: {
  agentId: string;
  video: Pick<VideoExportState, 'options' | 'folder' | 'picked'> | undefined;
  take: VideoExportTake;
  where: TakePlace;
  onClose: () => void;
}) {
  const now = useNow();
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Take ${take.n}`}
      description={take.path ? takeLine(take, now) : undefined}
      width="min(90vw, 1040px)"
      showClose
      footer={take.path ? <ShowInFolder take={take} /> : undefined}
    >
      <div className="flex justify-center">
        <TakeVideo agentId={agentId} n={take.n} aspect={video?.options.aspect ?? DEFAULT_VIDEO_ASPECT} folder={takeFolder(video, take.path ? take : undefined)} where={where} maxHeight={Math.min(640, Math.round((typeof window !== 'undefined' ? window.innerHeight : 900) * 0.65))} autoPlay />
      </div>
    </Dialog>
  );
}

/** The session state of a video export agent on the Wall or archived (Focus opens both). */
function useVideoExport(agentId: string): AgentSummary['videoExport'] {
  const live = useAgent(agentId);
  const archived = useArchive((s) => (live ? undefined : s.byId[agentId]));
  return (live ?? archived)?.videoExport;
}

/** Take `n` under the agent's `video_export_finish` call in Focus. */
export function TakePlayer({ agentId, n }: { agentId: string; n: number }) {
  const now = useNow();
  const video = useVideoExport(agentId);
  const [large, setLarge] = useState(false);
  // The summary may lag the transcript by an event: the call's own number still names the take.
  const take: VideoExportTake = video?.takes.find((t) => t.n === n) ?? { n, path: '', at: 0 };
  const known = take.path !== '';
  return (
    <div className="px-3 py-2 border-t border-line bg-chrome flex flex-col gap-1.5 min-w-0" data-testid="take-player" aria-label={`Take ${n} player`} role="group">
      <TakeVideo agentId={agentId} n={n} aspect={video?.options.aspect ?? DEFAULT_VIDEO_ASPECT} folder={takeFolder(video, known ? take : undefined)} where="focus" maxHeight={360} />
      <div className="flex items-center gap-2 min-w-0 text-[12px]">
        <span className="text-ink-2 truncate flex-1 min-w-0" title={known ? takeLine(take, now) : `Take ${n}`}>
          {known ? takeLine(take, now) : `Take ${n}`}
        </span>
        <Button size={28} variant="ghost" icon="zoom-in" className="shrink-0" aria-label={`Open take ${n} large`} onClick={() => setLarge(true)}>
          Open large
        </Button>
        {known && <ShowInFolder take={take} />}
      </div>
      {large && <TakeDialog agentId={agentId} video={video} take={take} where="focus" onClose={() => setLarge(false)} />}
    </div>
  );
}
