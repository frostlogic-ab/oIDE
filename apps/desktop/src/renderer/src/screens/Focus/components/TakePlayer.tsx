/**
 * A video take in the app window (ADR 0052, docs/wiki/pages/video-export.md): the MP4 main streams on
 * `oide-video://<agentId>/take-<n>.mp4` in a `<video>`, sized to the take's frame shape. Under the agent's
 * `video_export_finish` call in Focus (`TakePlayer`, with the take line, Open large and Show in folder), and in a
 * large dialog (`TakeDialog`) that the Wall tile's Play opens too. A take whose file is gone, or a window with no
 * `oide-video:` scheme (web mode), says so instead of showing a broken player. One take plays at a time.
 *
 * The player loads with `crossOrigin="anonymous"` (the scheme answers the app's origin with
 * `access-control-allow-origin`) so Comment here can draw its frame into a canvas (TakeComments.tsx). Should that
 * load fail, it loads once more without CORS: the take still plays, and its comments go without frames.
 *
 * A take with scenes (`take.scenes`, its valid `video/scenes.json`) gets the scene strip under the player and a
 * Scenes toggle (TakeScenes.tsx); `[` / `]` on the player step to the previous / next scene. Without scenes, neither.
 */
import { useRef, useState, type KeyboardEvent, type Ref, type SyntheticEvent } from 'react';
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
import { toast } from '../../../stores/ui';
import { sceneIndexAt, sceneStep } from '../model/videoComments';
import { COMMENT_EDITOR_ATTR, draftDirty, startComment, TakeComments, type CommentDraft } from './TakeComments';
import { SceneStrip, ScenesView, useSceneFrames } from './TakeScenes';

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
function TakeVideo({
  agentId,
  n,
  aspect,
  folder,
  where,
  maxHeight,
  autoPlay,
  videoRef,
  onDuration,
  onTime,
  onUnavailable,
}: {
  agentId: string;
  n: number;
  aspect: VideoAspect;
  folder: string;
  where: TakePlace;
  maxHeight: number;
  autoPlay?: boolean;
  videoRef?: Ref<HTMLVideoElement>;
  /** The take's length in seconds, once the player knows it. */
  onDuration?: (sec: number) => void;
  /** Where the take is now, in seconds: as it plays and after each seek. */
  onTime?: (sec: number) => void;
  /** The take cannot load (its file is gone). */
  onUnavailable?: () => void;
}) {
  const url = takeVideoUrl(agentId, n);
  const [failed, setFailed] = useState(false);
  // CORS first (frames for comments); a load that fails that way is tried once more without it.
  const [cors, setCors] = useState(true);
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
      key={cors ? 'cors' : 'plain'}
      ref={videoRef}
      crossOrigin={cors ? 'anonymous' : undefined}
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
      onLoadedMetadata={(e) => {
        const d = e.currentTarget.duration;
        if (Number.isFinite(d) && d > 0) onDuration?.(d);
      }}
      onTimeUpdate={onTime ? (e) => onTime(e.currentTarget.currentTime) : undefined}
      onSeeked={onTime ? (e) => onTime(e.currentTarget.currentTime) : undefined}
      onError={() => {
        if (cors) return setCors(false);
        setFailed(true);
        onUnavailable?.();
      }}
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
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState<number | undefined>(undefined);
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  // Comments go to a live agent only (an archived one is read-only), and need a take that can play.
  const live = useAgent(agentId) !== undefined;
  const playable = !unavailable && takeVideoUrl(agentId, n) !== undefined;
  const canComment = live && playable;
  // The summary may lag the transcript by an event: the call's own number still names the take.
  const take: VideoExportTake = video?.takes.find((t) => t.n === n) ?? { n, path: '', at: 0 };
  const known = take.path !== '';
  // The take's scenes, when it recorded valid ones and can play (nothing to step through otherwise).
  const scenes = playable && take.scenes?.length ? take.scenes : undefined;
  // Where the take is (for the current scene): from `timeupdate` and `seeked`, and set at once when a scene is picked.
  const [atSec, setAtSec] = useState(0);
  const [showScenes, setShowScenes] = useState(false);
  const frames = useSceneFrames(takeVideoUrl(agentId, n), n, scenes, showScenes);
  const current = sceneIndexAt(scenes, atSec);
  const root = useRef<HTMLDivElement>(null);
  /** Open another editor, unless the open one has unsaved text: then it keeps focus and nothing is lost. */
  const mayOpen = (): boolean => {
    if (!draftDirty(draft)) return true;
    root.current?.querySelector<HTMLTextAreaElement>(`textarea[${COMMENT_EDITOR_ATTR}]`)?.focus();
    toast('Save or cancel the comment you are writing first.', 'info');
    return false;
  };
  const openDraft = (d: CommentDraft) => {
    if (mayOpen()) setDraft(d);
  };
  const commentHere = () => {
    if (!canComment || !mayOpen()) return;
    setDraft(startComment(videoRef.current, n, scenes));
  };
  /** Scene `i`: seek to its start and pause there. */
  const goScene = (i: number) => {
    const s = scenes?.[i];
    if (!s) return;
    const v = videoRef.current;
    if (v) {
      if (!v.paused) v.pause();
      v.currentTime = s.startSec;
    }
    setAtSec(s.startSec);
  };
  const position = (): number => {
    const t = videoRef.current?.currentTime;
    return t !== undefined && Number.isFinite(t) ? t : atSec;
  };
  const step = (dir: -1 | 1) => goScene(sceneStep(scenes, position(), dir));
  // Closing the Scenes view closes a scene row's editor with it, unless it has unsaved text.
  const toggleScenes = () => {
    if (showScenes && draft?.kind === 'new' && draft.place === 'scenes') {
      if (!mayOpen()) return;
      setDraft(null);
    }
    setShowScenes((on) => !on);
  };
  // On the player or the strip (not while typing in a field): `C` as Comment here, `[` / `]` the previous / next scene.
  const onPlayerKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const comment = canComment && (e.key === 'c' || e.key === 'C');
    const scene = scenes !== undefined && (e.key === '[' || e.key === ']');
    if (!comment && !scene) return;
    if (e.ctrlKey || e.metaKey || e.altKey || (comment && e.repeat)) return;
    if (e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable="true"]')) return;
    e.preventDefault();
    if (comment) commentHere();
    else step(e.key === '[' ? -1 : 1);
  };
  return (
    <div ref={root} className="px-3 py-2 border-t border-line bg-chrome flex flex-col gap-1.5 min-w-0" data-testid="take-player" aria-label={`Take ${n} player`} role="group">
      <div onKeyDown={canComment || scenes ? onPlayerKey : undefined} className="flex flex-col gap-1.5 min-w-0">
        <TakeVideo
          agentId={agentId}
          n={n}
          aspect={video?.options.aspect ?? DEFAULT_VIDEO_ASPECT}
          folder={takeFolder(video, known ? take : undefined)}
          where="focus"
          maxHeight={360}
          videoRef={videoRef}
          onDuration={setDuration}
          {...(scenes ? { onTime: setAtSec } : {})}
          onUnavailable={() => setUnavailable(true)}
        />
        {scenes && (
          <SceneStrip
            take={n}
            scenes={scenes}
            current={current}
            canPrev={sceneStep(scenes, atSec, -1) >= 0}
            canNext={sceneStep(scenes, atSec, 1) >= 0}
            onGo={goScene}
            onPrev={() => step(-1)}
            onNext={() => step(1)}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 phone:gap-y-0 min-w-0 text-[12px]">
        <span className="text-ink-2 truncate flex-1 phone:basis-full min-w-0" title={known ? takeLine(take, now) : `Take ${n}`}>
          {known ? takeLine(take, now) : `Take ${n}`}
        </span>
        {canComment && (
          <Button size={28} variant="ghost" icon="comment" className="shrink-0" aria-label={`Comment on take ${n} here`} title="Comment here (C)" onClick={commentHere}>
            Comment here
          </Button>
        )}
        {scenes && (
          <Button size={28} variant="ghost" icon="layers" className="shrink-0" aria-label={`Scenes view of take ${n}`} aria-pressed={showScenes} title="One row per scene, with its copy, narration and a comment box" onClick={toggleScenes}>
            Scenes
          </Button>
        )}
        <Button size={28} variant="ghost" icon="zoom-in" className="shrink-0" aria-label={`Open take ${n} large`} onClick={() => setLarge(true)}>
          Open large
        </Button>
        {known && <ShowInFolder take={take} />}
      </div>
      {scenes && showScenes && (
        <ScenesView agentId={agentId} take={n} scenes={scenes} frames={frames} current={current} canComment={canComment} draft={draft} setDraft={setDraft} openDraft={openDraft} onGo={goScene} />
      )}
      {canComment && <TakeComments agentId={agentId} take={n} videoRef={videoRef} duration={duration} scenes={scenes} draft={draft} setDraft={setDraft} openDraft={openDraft} />}
      {large && <TakeDialog agentId={agentId} video={video} take={take} where="focus" onClose={() => setLarge(false)} />}
    </div>
  );
}
