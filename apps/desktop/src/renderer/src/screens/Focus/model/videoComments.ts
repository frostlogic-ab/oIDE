import { ATTACHMENT_LIMITS, base64Bytes, videoTime, type ImageAttachment, type VideoScene } from '@oide/protocol';

/** What `videoCommentsMessage` needs of a comment (the store's `VideoComment`). */
export interface VideoCommentLike {
  atSec: number;
  body: string;
  frame?: ImageAttachment;
  /** The id of the take's scene (`video/scenes.json`) the comment was made in. */
  sceneId?: string;
}

/** What the scene helpers need of a scene. */
export type SceneLike = Pick<VideoScene, 'id' | 'title' | 'startSec' | 'endSec'>;

/** The moment a comment is pinned at, as `m:ss` (whole seconds: the second the frame is in). */
export function commentTime(sec: number): string {
  return videoTime(Math.floor(Math.max(0, sec)));
}

/** A scene's range as the strip and the message write it: `0:04–0:09` (tenths when not whole). */
export function sceneRange(s: Pick<SceneLike, 'startSec' | 'endSec'>): string {
  return `${videoTime(s.startSec)}–${videoTime(s.endSec)}`;
}

/**
 * The index of the scene playing at `sec`, or -1 between scenes, before the first or after the last. A scene holds
 * `[startSec, endSec)`; the last one holds its `endSec` too (the take's last frame).
 */
export function sceneIndexAt(scenes: readonly SceneLike[] | undefined, sec: number): number {
  if (!scenes?.length || !Number.isFinite(sec)) return -1;
  const last = scenes.length - 1;
  return scenes.findIndex((s, i) => sec >= s.startSec && (sec < s.endSec || (i === last && sec <= s.endSec)));
}

/**
 * Where Previous (`dir` -1) or Next (+1) scene goes from `sec`: inside scene i, scene i∓1; between scenes, the
 * nearest one that way. -1 when there is none.
 */
export function sceneStep(scenes: readonly SceneLike[] | undefined, sec: number, dir: -1 | 1): number {
  if (!scenes?.length) return -1;
  const i = sceneIndexAt(scenes, sec);
  if (i >= 0) {
    const j = i + dir;
    return j >= 0 && j < scenes.length ? j : -1;
  }
  if (dir === 1) return scenes.findIndex((s) => s.startSec > sec);
  for (let j = scenes.length - 1; j >= 0; j--) if (scenes[j]!.endSec <= sec) return j;
  return -1;
}

/** ` · Scene sign-in "Sign in in one tap" (0:04–0:09)`, or ` · Scene sign-in` for an id the take does not list. */
function sceneLabel(sceneId: string | undefined, scenes: readonly SceneLike[] | undefined): string {
  if (!sceneId) return '';
  const s = scenes?.find((x) => x.id === sceneId);
  return s ? ` · Scene ${s.id} "${s.title}" (${sceneRange(s)})` : ` · Scene ${sceneId}`;
}

/**
 * The one message Send to agent sends for take `take`'s comments (in time order) and the optional overall note:
 *
 * ```
 * Comments on take 2:
 * 1. At 0:06 · Scene sign-in "Sign in in one tap" (0:04–0:09): The logo is clipped on the left. [frame 1]
 * 2. At 0:21: Why is the pricing page not shown?
 * ```
 *
 * A comment made inside a scene names it by its stable id in `video/scenes.json`, its title and its range (from
 * `scenes`, the take's scenes). Each frame goes as an image attachment, in the order of the comments; `[frame k]`
 * names the k-th one. Frames past the attachment limits (count, per-image and total bytes) are left out, and so is
 * their reference.
 */
export function videoCommentsMessage(
  take: number,
  comments: readonly VideoCommentLike[],
  note?: string,
  scenes?: readonly SceneLike[],
): { text: string; attachments: ImageAttachment[] } {
  const attachments: ImageAttachment[] = [];
  let bytes = 0;
  const lines = comments.map((c, i) => {
    let ref = '';
    const f = c.frame;
    if (f && attachments.length < ATTACHMENT_LIMITS.count) {
      const size = base64Bytes(f.dataBase64);
      if (size <= ATTACHMENT_LIMITS.imageBytes && bytes + size <= ATTACHMENT_LIMITS.imagesTotalBytes) {
        attachments.push(f);
        bytes += size;
        ref = ` [frame ${attachments.length}]`;
      }
    }
    // A comment of several lines stays one list item: its next lines are indented under it.
    const body = c.body.trim().replace(/\r\n?/g, '\n').replace(/\n/g, '\n   ');
    return `${i + 1}. At ${commentTime(c.atSec)}${sceneLabel(c.sceneId, scenes)}: ${body}${ref}`;
  });
  const text = [`Comments on take ${take}:`, ...lines].join('\n');
  const n = note?.trim();
  return { text: n ? `${text}\n\n${n}` : text, attachments };
}
