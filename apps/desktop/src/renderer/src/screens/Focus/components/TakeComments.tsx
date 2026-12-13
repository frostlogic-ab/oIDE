/**
 * Comments on a take at its moments (Focus, under the player of the agent's `video_export_finish` call; wiki
 * screen-focus.md › Comments on a take). Comment here (or `C` on the player) pauses the take, grabs the frame on
 * screen and opens an editor pinned at that `m:ss`. Saved comments show as markers on a thin timeline under the
 * player (a click seeks there) and as a list with the time, the frame, the text, Edit and Delete. Send to agent
 * sends them all as one message (`videoCommentsMessage`) with the frames as images; they stay until it went out.
 * When the take has scenes (`video/scenes.json`), a comment made inside one carries its `sceneId` and the message
 * names the scene (screen-focus.md › Step through a take's scenes).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { ImageAttachment, VideoScene } from '@oide/protocol';
import { Button, IconButton } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { isImeComposing } from '../../../lib/ime';
import { trackVideoCommentsSent } from '../../../lib/telemetry';
import { useAgent } from '../../../stores/agents';
import { toast } from '../../../stores/ui';
import { commentTime, sceneIndexAt, videoCommentsMessage } from '../model/videoComments';
import { useAgentVideoComments, useVideoComments, type VideoComment } from '../videoComments';
import { grabFrame } from '../videoFrame';

/**
 * The editor open now, with what is typed in it: a new comment at a moment (with its frame), or an existing one
 * (`initial` is its saved text). Held by the player, so opening another editor can tell whether this one has
 * unsaved text (`draftDirty`) instead of dropping it. A new comment inside a scene carries its `sceneId`; one opened
 * from a scene's row in the Scenes view (`place: 'scenes'`) shows its editor in that row.
 */
export type CommentDraft =
  | { kind: 'new'; atSec: number; frame?: ImageAttachment; sceneId?: string; place?: 'scenes'; text: string }
  | { kind: 'edit'; id: string; initial: string; text: string };

/** The open editor has text that is not saved: opening another one would lose it. */
export function draftDirty(d: CommentDraft | null): boolean {
  if (!d) return false;
  return d.kind === 'new' ? d.text.trim() !== '' : d.text.trim() !== d.initial.trim();
}

/** Pause `video`, take its frame, and say where a new comment goes (and in which of `scenes`, if any). */
export function startComment(video: HTMLVideoElement | null, take: number, scenes?: readonly VideoScene[]): CommentDraft {
  const atSec = video && Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0;
  const scene = scenes?.[sceneIndexAt(scenes, atSec)];
  const inScene = scene ? { sceneId: scene.id } : {};
  if (!video) return { kind: 'new', atSec, ...inScene, text: '' };
  if (!video.paused) video.pause();
  const frame = grabFrame(video, `take-${take}-${commentTime(atSec).replace(':', '-')}.jpg`);
  return { kind: 'new', atSec, ...(frame ? { frame } : {}), ...inScene, text: '' };
}

/** Marks the textarea of an open comment editor (the player focuses it when another editor cannot open). */
export const COMMENT_EDITOR_ATTR = 'data-take-comment-editor';

const FIELD = 'resize-none rounded-md border border-line-3 bg-chrome text-ink text-[12.5px] leading-[1.45] px-2 py-1.5 outline-none focus:border-accent font-sans';

export function frameSrc(f: ImageAttachment): string {
  return `data:${f.mediaType};base64,${f.dataBase64}`;
}

function onFieldKeys(e: KeyboardEvent<HTMLElement>, submit: () => void, cancel: () => void) {
  if (isImeComposing(e)) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    cancel();
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    e.stopPropagation();
    submit();
  }
}

function Thumb({ frame, at, large }: { frame: ImageAttachment | undefined; at: string; large?: boolean }) {
  if (!frame) return null;
  return <img src={frameSrc(frame)} alt={`Frame at ${at}`} className={`block shrink-0 rounded-md border border-line-3 bg-black object-contain ${large ? 'h-[72px] max-w-[128px]' : 'h-[40px] max-w-[72px]'}`} />;
}

/**
 * "What is wrong here, or what do you want to ask?" pinned at its moment (and its scene, by title). Ctrl/Cmd+Enter
 * saves, Esc cancels.
 */
export function CommentEditor({
  at,
  scene,
  frame,
  text,
  setText,
  onSave,
  onCancel,
}: {
  at: string;
  scene?: string | undefined;
  frame?: ImageAttachment | undefined;
  text: string;
  setText: (text: string) => void;
  onSave: (body: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => ref.current?.focus(), []);
  const save = () => {
    if (text.trim()) onSave(text.trim());
  };
  return (
    <div role="group" aria-label={scene ? `Comment at ${at} in scene ${scene}` : `Comment at ${at}`} className="flex flex-col gap-2 p-2.5 rounded-[10px] border border-line-3 bg-card text-[12.5px]" onKeyDown={(e) => onFieldKeys(e, save, onCancel)}>
      <div className="flex items-start gap-2">
        <Thumb frame={frame} at={at} large />
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          <label htmlFor={`${id}-text`} className="text-ink-2 text-[12px]">
            At <span className="font-mono">{at}</span>
            {scene && <> · {scene}</>}: what is wrong, or what do you want to ask?
          </label>
          <textarea ref={ref} {...{ [COMMENT_EDITOR_ATTR]: '' }} id={`${id}-text`} rows={2} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} className={FIELD} />
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button size={28} variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size={28} variant="primary" onClick={save} disabled={!text.trim()}>
          Save
        </Button>
      </div>
    </div>
  );
}

/** The markers of take `take`'s comments on a thin timeline as long as the take; a click seeks there. */
function CommentTimeline({ take, comments, duration, sceneTitle, onSeek }: { take: number; comments: readonly VideoComment[]; duration: number; sceneTitle: (c: VideoComment) => string | undefined; onSeek: (sec: number) => void }) {
  return (
    <div role="group" aria-label={`Comments on take ${take} timeline`} className="relative h-3 mx-1">
      <div aria-hidden="true" className="absolute left-0 right-0 top-[5px] h-[3px] rounded-full bg-line-3" />
      {comments.map((c, i) => {
        const at = commentTime(c.atSec);
        const pct = Math.min(100, Math.max(0, (c.atSec / duration) * 100));
        const scene = sceneTitle(c);
        return (
          <button
            key={c.id}
            type="button"
            aria-label={`Go to comment ${i + 1} at ${at}`}
            title={[at, ...(scene ? [scene] : []), c.body].join(' · ')}
            onClick={() => onSeek(c.atSec)}
            style={{ left: `${pct}%` }}
            className="absolute top-0 -translate-x-1/2 w-[10px] h-3 p-0 rounded-[3px] border border-chrome bg-accent cursor-pointer hover:brightness-125"
          />
        );
      })}
    </div>
  );
}

/**
 * The editor, the timeline, the list and Send to agent, for take `take` of a live agent (Comment here is the
 * player's). `openDraft` opens another editor unless the open one has unsaved text; `setDraft` updates or closes it.
 */
export function TakeComments({
  agentId,
  take,
  videoRef,
  duration,
  scenes,
  draft,
  setDraft,
  openDraft,
}: {
  agentId: string;
  take: number;
  videoRef: RefObject<HTMLVideoElement | null>;
  duration: number | undefined;
  /** The take's scenes, when it recorded valid ones. */
  scenes?: readonly VideoScene[] | undefined;
  draft: CommentDraft | null;
  setDraft: (d: CommentDraft | null) => void;
  openDraft: (d: CommentDraft) => void;
}) {
  const all = useAgentVideoComments(agentId);
  const comments = all.filter((c) => c.take === take);
  const note = useVideoComments((s) => s.notes[agentId] ?? '');
  const running = useAgent(agentId)?.status === 'running';
  const [sending, setSending] = useState(false);
  const noteId = useId();
  const n = comments.length;
  const sceneTitle = (c: { sceneId?: string }): string | undefined => (c.sceneId ? (scenes?.find((s) => s.id === c.sceneId)?.title ?? c.sceneId) : undefined);

  const seek = (sec: number) => {
    const v = videoRef.current;
    if (v) v.currentTime = sec;
  };

  const send = async () => {
    if (sending || n === 0) return;
    const { text, attachments } = videoCommentsMessage(take, comments, note, scenes);
    setSending(true);
    try {
      await oide.invoke('agents.send', { agentId, message: { kind: 'text', text, ...(attachments.length ? { attachments } : {}) } });
      // Only what went out goes: a comment saved (or a note changed) while the send was in flight stays.
      const store = useVideoComments.getState();
      for (const c of comments) store.remove(agentId, c.id);
      if ((useVideoComments.getState().notes[agentId] ?? '') === note) store.setNote(agentId, '');
      trackVideoCommentsSent(n, attachments.length > 0, comments.some((c) => c.sceneId !== undefined));
      toast(`Sent ${n} ${n === 1 ? 'comment' : 'comments'} on take ${take} to the agent`, 'success');
    } catch (err) {
      toast(ipcErrorMessage(err), 'error');
    } finally {
      setSending(false);
    }
  };

  const editing = draft?.kind === 'edit' ? draft.id : null;

  return (
    <>
      {n > 0 && duration !== undefined && <CommentTimeline take={take} comments={comments} duration={duration} sceneTitle={sceneTitle} onSeek={seek} />}
      {draft?.kind === 'new' && draft.place !== 'scenes' && (
        <CommentEditor
          key={`new-${draft.atSec}`}
          at={commentTime(draft.atSec)}
          scene={sceneTitle(draft)}
          frame={draft.frame}
          text={draft.text}
          setText={(t) => setDraft({ ...draft, text: t })}
          onCancel={() => setDraft(null)}
          onSave={(body) => {
            useVideoComments.getState().add(agentId, { take, atSec: draft.atSec, body, ...(draft.frame ? { frame: draft.frame } : {}), ...(draft.sceneId ? { sceneId: draft.sceneId } : {}) });
            setDraft(null);
          }}
        />
      )}
      {n > 0 && (
        <section aria-label={`Your comments on take ${take}`} className="flex flex-col gap-1.5">
          <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
            {comments.map((c) => {
              const at = commentTime(c.atSec);
              const scene = sceneTitle(c);
              return (
                <li key={c.id} className="flex flex-col gap-1.5">
                  {editing === c.id ? (
                    <CommentEditor
                      at={at}
                      scene={scene}
                      frame={c.frame}
                      text={draft?.kind === 'edit' ? draft.text : c.body}
                      setText={(t) => draft?.kind === 'edit' && setDraft({ ...draft, text: t })}
                      onCancel={() => setDraft(null)}
                      onSave={(body) => {
                        useVideoComments.getState().update(agentId, c.id, { body });
                        setDraft(null);
                      }}
                    />
                  ) : (
                    <div className="flex items-start gap-2 p-2 rounded-lg border border-line-2 bg-card text-[12.5px]">
                      <button type="button" onClick={() => seek(c.atSec)} aria-label={`Go to ${at}`} className="shrink-0 h-6 px-1.5 rounded-md border border-line-3 bg-chrome font-mono text-[11.5px] text-link cursor-pointer hover:bg-raised">
                        {at}
                      </button>
                      <Thumb frame={c.frame} at={at} />
                      <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                        {scene && <span className="text-ink-3 text-[11.5px] truncate">Scene: {scene}</span>}
                        <span className="text-ink leading-normal whitespace-pre-wrap break-words">{c.body}</span>
                      </span>
                      <IconButton icon="pencil" size={28} iconSize={14} aria-label={`Edit comment at ${at}`} onClick={() => openDraft({ kind: 'edit', id: c.id, initial: c.body, text: c.body })} />
                      <IconButton icon="trash" size={28} iconSize={14} aria-label={`Delete comment at ${at}`} onClick={() => useVideoComments.getState().remove(agentId, c.id)} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <label htmlFor={noteId} className="sr-only">
            Overall note (optional)
          </label>
          <textarea
            id={noteId}
            rows={1}
            maxLength={4000}
            placeholder="Overall note (optional)"
            value={note}
            onChange={(e) => useVideoComments.getState().setNote(agentId, e.target.value)}
            onKeyDown={(e) => onFieldKeys(e, () => void send(), () => (e.currentTarget as HTMLTextAreaElement).blur())}
            className={FIELD}
          />
        </section>
      )}
      {n > 0 && (
        <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
          <span className="flex-1 min-w-0">{running ? 'Sends when the agent finishes.' : 'All comments go to the agent as one message, with their frames.'}</span>
          <Button size={28} variant="ghost" disabled={sending} onClick={() => useVideoComments.getState().clear(agentId, take)}>
            Discard
          </Button>
          <Button size={28} variant="primary" icon="arrow-up" disabled={sending || n === 0} onClick={() => void send()}>
            {sending ? 'Sending…' : 'Send to agent'}
          </Button>
        </div>
      )}
    </>
  );
}
