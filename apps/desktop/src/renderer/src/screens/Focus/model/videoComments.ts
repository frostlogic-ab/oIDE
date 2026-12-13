import { ATTACHMENT_LIMITS, base64Bytes, videoTime, type ImageAttachment } from '@oide/protocol';

/** What `videoCommentsMessage` needs of a comment (the store's `VideoComment`). */
export interface VideoCommentLike {
  atSec: number;
  body: string;
  frame?: ImageAttachment;
}

/** The moment a comment is pinned at, as `m:ss` (whole seconds: the second the frame is in). */
export function commentTime(sec: number): string {
  return videoTime(Math.floor(Math.max(0, sec)));
}

/**
 * The one message Send to agent sends for take `take`'s comments (in time order) and the optional overall note:
 *
 * ```
 * Comments on take 2:
 * 1. At 0:06: The logo is clipped on the left. [frame 1]
 * 2. At 0:21: Why is the pricing page not shown?
 * ```
 *
 * Each frame goes as an image attachment, in the order of the comments; `[frame k]` names the k-th one. Frames
 * past the attachment limits (count, per-image and total bytes) are left out, and so is their reference.
 */
export function videoCommentsMessage(take: number, comments: readonly VideoCommentLike[], note?: string): { text: string; attachments: ImageAttachment[] } {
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
    return `${i + 1}. At ${commentTime(c.atSec)}: ${body}${ref}`;
  });
  const text = [`Comments on take ${take}:`, ...lines].join('\n');
  const n = note?.trim();
  return { text: n ? `${text}\n\n${n}` : text, attachments };
}
