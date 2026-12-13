/**
 * A take's scenes in Focus (wiki screen-focus.md › Step through a take's scenes), for a take that recorded valid
 * `video/scenes.json` (`VideoExportTake.scenes`): the **scene strip** under the player (one chip per scene, the one
 * playing highlighted; a chip seeks to its start and pauses; Previous / Next scene, `[` / `]` on the player) and the
 * **Scenes view** (one row per scene: a frame from its middle, its on-screen copy, narration and screen, its comments
 * and a comment box). Scene comments go in the same `videoComments` store as time comments, with `sceneId` set.
 */
import { useEffect, useRef, useState } from 'react';
import type { ImageAttachment, VideoScene } from '@oide/protocol';
import { Button, IconButton } from '@oide/ui';
import { commentTime, sceneRange } from '../model/videoComments';
import { useAgentVideoComments, useVideoComments } from '../videoComments';
import { grabFrame } from '../videoFrame';
import { CommentEditor, frameSrc, type CommentDraft } from './TakeComments';

/** Width of a scene's frame (its thumbnail, and the frame a comment from its row carries). */
export const SCENE_FRAME_WIDTH = 640;

function midpoint(s: Pick<VideoScene, 'startSec' | 'endSec'>): number {
  return (s.startSec + s.endSec) / 2;
}

/**
 * A frame from the middle of each scene, grabbed from a second `<video>` of the take that is never shown (seeking
 * the one on screen would move the person's place): loaded once `enabled`, seeked scene by scene, each frame drawn
 * at most `SCENE_FRAME_WIDTH` wide. A frame that cannot be drawn (no CORS) is left out; the row shows none.
 */
export function useSceneFrames(url: string | undefined, take: number, scenes: readonly VideoScene[] | undefined, enabled: boolean): Record<string, ImageAttachment> {
  const [frames, setFrames] = useState<Record<string, ImageAttachment>>({});
  const have = useRef(frames);
  have.current = frames;
  const key = scenes?.map((s) => `${s.id}@${s.startSec}-${s.endSec}`).join('|') ?? '';
  useEffect(() => {
    if (!enabled || !url || !scenes?.length) return;
    const todo = scenes.filter((s) => !have.current[s.id]);
    if (!todo.length) return;
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.muted = true;
    v.preload = 'auto';
    let i = 0;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      v.removeEventListener('loadeddata', next);
      v.removeEventListener('seeked', onSeeked);
      v.removeEventListener('error', stop);
      v.removeAttribute('src');
    };
    function next() {
      const s = todo[i];
      if (stopped || !s) return stop();
      v.currentTime = midpoint(s);
    }
    function onSeeked() {
      const s = todo[i++];
      if (stopped || !s) return;
      const f = grabFrame(v, `take-${take}-scene-${s.id}.jpg`, SCENE_FRAME_WIDTH);
      if (f) setFrames((m) => ({ ...m, [s.id]: f }));
      next();
    }
    v.addEventListener('loadeddata', next, { once: true });
    v.addEventListener('seeked', onSeeked);
    v.addEventListener('error', stop);
    v.src = url;
    return stop;
    // `key` stands for `scenes` (a new array each render with the same content).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, url, take, key]);
  return frames;
}

/** One chip per scene under the player, with Previous / Next scene; `current` is the scene playing (-1: none). */
export function SceneStrip({
  take,
  scenes,
  current,
  canPrev,
  canNext,
  onGo,
  onPrev,
  onNext,
}: {
  take: number;
  scenes: readonly VideoScene[];
  current: number;
  canPrev: boolean;
  canNext: boolean;
  onGo: (i: number) => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Keep the current chip in view by scrolling the strip itself (never the transcript around it).
  useEffect(() => {
    const el = box.current;
    const chip = el?.querySelector<HTMLElement>(`[data-scene-index="${current}"]`);
    if (!el || !chip) return;
    if (chip.offsetLeft < el.scrollLeft) el.scrollLeft = chip.offsetLeft;
    else if (chip.offsetLeft + chip.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = chip.offsetLeft + chip.offsetWidth - el.clientWidth;
  }, [current]);
  return (
    <div role="group" aria-label={`Scene strip of take ${take}`} className="flex items-center gap-1 min-w-0">
      <IconButton icon="chevron-left" size={28} iconSize={14} aria-label="Previous scene" title="Previous scene ([)" disabled={!canPrev} onClick={onPrev} />
      <div ref={box} className="relative flex-1 min-w-0 flex gap-1 overflow-x-auto py-0.5">
        {scenes.map((s, i) => {
          const on = i === current;
          const range = sceneRange(s);
          return (
            <button
              key={s.id}
              type="button"
              data-scene-index={i}
              aria-label={`Scene ${i + 1}: ${s.title}, ${range}`}
              aria-current={on ? 'true' : undefined}
              title={`${s.title} · ${range}`}
              onClick={() => onGo(i)}
              className={`shrink-0 flex flex-col items-start gap-0 max-w-[160px] px-2 py-1 rounded-md border text-left cursor-pointer ${on ? 'border-accent bg-selected text-ink' : 'border-line-3 bg-card text-ink-2 hover:bg-raised'}`}
            >
              <span className="text-[12px] leading-tight truncate max-w-full">{s.title}</span>
              <span className={`font-mono text-[11px] leading-tight ${on ? 'text-accent' : 'text-ink-3'}`}>{range}</span>
            </button>
          );
        })}
      </div>
      <IconButton icon="chevron-right" size={28} iconSize={14} aria-label="Next scene" title="Next scene (])" disabled={!canNext} onClick={onNext} />
    </div>
  );
}

function Field({ label, children }: { label: string; children: string | undefined }) {
  if (!children?.trim()) return null;
  return (
    <p className="m-0 text-[12px] leading-[1.45] break-words">
      <span className="text-ink-3">{label}: </span>
      <span className="text-ink-2 whitespace-pre-wrap">{children}</span>
    </p>
  );
}

/**
 * The Scenes view: one row per scene with its middle frame (a click seeks to its start), title and range, on-screen
 * copy, narration, the design page or screen it shows, its comments, and Comment on this scene (a live agent's take
 * only). A comment from a row is pinned at the scene's start with its `sceneId` and the row's frame.
 */
export function ScenesView({
  agentId,
  take,
  scenes,
  frames,
  current,
  canComment,
  draft,
  setDraft,
  openDraft,
  onGo,
}: {
  agentId: string;
  take: number;
  scenes: readonly VideoScene[];
  frames: Record<string, ImageAttachment>;
  current: number;
  canComment: boolean;
  draft: CommentDraft | null;
  setDraft: (d: CommentDraft | null) => void;
  openDraft: (d: CommentDraft) => void;
  onGo: (i: number) => void;
}) {
  const comments = useAgentVideoComments(agentId).filter((c) => c.take === take && c.sceneId !== undefined);
  return (
    <section aria-label={`Scenes of take ${take}`} className="flex flex-col gap-1.5">
      <ol className="m-0 p-0 list-none flex flex-col gap-1.5">
        {scenes.map((s, i) => {
          const range = sceneRange(s);
          const frame = frames[s.id];
          const mine = comments.filter((c) => c.sceneId === s.id);
          const editing = draft?.kind === 'new' && draft.place === 'scenes' && draft.sceneId === s.id ? draft : null;
          return (
            <li key={s.id} aria-label={`Scene ${i + 1}: ${s.title}`} aria-current={i === current ? 'true' : undefined} className={`flex flex-col gap-2 p-2 rounded-lg border bg-card ${i === current ? 'border-accent' : 'border-line-2'}`}>
              <div className="flex items-start gap-2.5 min-w-0">
                <button type="button" onClick={() => onGo(i)} aria-label={`Go to scene ${s.title} at ${commentTime(s.startSec)}`} className="shrink-0 w-[128px] h-[72px] p-0 rounded-md border border-line-3 bg-black overflow-hidden cursor-pointer hover:brightness-110">
                  {frame ? <img src={frameSrc(frame)} alt={`Frame of scene ${s.title}`} className="block w-full h-full object-contain" /> : <span className="block w-full h-full" aria-hidden="true" />}
                </button>
                <div className="flex-1 min-w-0 flex flex-col gap-1">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span className="text-[12.5px] text-ink font-medium truncate">{s.title}</span>
                    <span className="font-mono text-[11px] text-ink-3 shrink-0">{range}</span>
                    <span className="font-mono text-[11px] text-ink-4 truncate">{s.id}</span>
                  </div>
                  <Field label="On screen">{s.onScreen}</Field>
                  <Field label="Narration">{s.narration}</Field>
                  {s.screen?.trim() && (
                    <p className="m-0 text-[12px] break-words">
                      <span className="text-ink-3">Shows: </span>
                      <span className="font-mono text-[11.5px] text-ink-2">{s.screen}</span>
                    </p>
                  )}
                </div>
              </div>
              {mine.length > 0 && (
                <ul aria-label={`Your comments on scene ${s.title}`} className="m-0 p-0 list-none flex flex-col gap-1">
                  {mine.map((c) => (
                    <li key={c.id} className="flex gap-2 text-[12px] leading-[1.45]">
                      <span className="font-mono text-[11.5px] text-ink-3 shrink-0">{commentTime(c.atSec)}</span>
                      <span className="text-ink whitespace-pre-wrap break-words min-w-0">{c.body}</span>
                    </li>
                  ))}
                </ul>
              )}
              {editing ? (
                <CommentEditor
                  at={commentTime(editing.atSec)}
                  scene={s.title}
                  frame={editing.frame}
                  text={editing.text}
                  setText={(t) => setDraft({ ...editing, text: t })}
                  onCancel={() => setDraft(null)}
                  onSave={(body) => {
                    useVideoComments.getState().add(agentId, { take, atSec: editing.atSec, body, sceneId: s.id, ...(editing.frame ? { frame: editing.frame } : {}) });
                    setDraft(null);
                  }}
                />
              ) : (
                canComment && (
                  <div className="flex justify-end">
                    <Button
                      size={28}
                      variant="ghost"
                      icon="comment"
                      aria-label={`Comment on scene ${s.title}`}
                      onClick={() => openDraft({ kind: 'new', atSec: s.startSec, sceneId: s.id, place: 'scenes', ...(frame ? { frame } : {}), text: '' })}
                    >
                      Comment on this scene
                    </Button>
                  </div>
                )
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
