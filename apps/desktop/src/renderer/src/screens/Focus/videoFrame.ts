import { ATTACHMENT_LIMITS, base64Bytes, type ImageAttachment } from '@oide/protocol';

/** Widest frame a comment carries: larger takes are scaled down (keeps each JPEG far under the attachment limit). */
export const FRAME_MAX_WIDTH = 1280;

/**
 * The frame `video` shows now, as a JPEG image attachment at most `FRAME_MAX_WIDTH` wide, or undefined when there is
 * none to take: no picture loaded yet, no 2D canvas, or a canvas the browser tainted (the take loaded without CORS:
 * `<video crossOrigin="anonymous">` and the `oide-video:` scheme's `access-control-allow-origin` keep it clean).
 */
export function grabFrame(video: HTMLVideoElement, name: string, maxWidth = FRAME_MAX_WIDTH): ImageAttachment | undefined {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return undefined;
  const scale = Math.min(1, maxWidth / w);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.85);
    if (!url.startsWith('data:image/jpeg;base64,')) return undefined;
    const dataBase64 = url.slice(url.indexOf(',') + 1);
    if (dataBase64.length < 4 || base64Bytes(dataBase64) > ATTACHMENT_LIMITS.imageBytes) return undefined;
    return { kind: 'image', mediaType: 'image/jpeg', dataBase64, name };
  } catch {
    // A tainted canvas (SecurityError): the comment goes without its frame.
    return undefined;
  }
}
