import { useEffect, useRef, useState } from 'react';
import type { ImageMediaType, MessageAttachment } from '@oide/protocol';
import { ImagePreviewDialog } from '../../../components/Attachments';
import { ipcErrorMessage, oide } from '../../../lib/bridge';

type ImageAttachment = Extract<MessageAttachment, { kind: 'image' }>;
type Shot = { state: 'loading' } | { state: 'ready'; image: ImageAttachment } | { state: 'missing'; message: string };
/** Fetches one image from main (`agents.capture`, `agents.readImage`). */
type Fetcher = () => Promise<{ mediaType: ImageMediaType; dataBase64: string }>;

/**
 * Load one image with `fetcher` while mounted. `fetchKey` names what it loads: the image is fetched again
 * only when it changes (a new fetcher function each render does not refetch).
 */
function useToolImage(fetchKey: string, fetcher: Fetcher, name: string): Shot {
  const [shot, setShot] = useState<Shot>({ state: 'loading' });
  const latest = useRef(fetcher);
  latest.current = fetcher;
  useEffect(() => {
    let live = true;
    setShot({ state: 'loading' });
    latest
      .current()
      .then((img) => {
        if (live) setShot({ state: 'ready', image: { kind: 'image', mediaType: img.mediaType, dataBase64: img.dataBase64, name } });
      })
      .catch((err: unknown) => {
        if (live) setShot({ state: 'missing', message: ipcErrorMessage(err) });
      });
    return () => {
      live = false;
    };
  }, [fetchKey, name]);
  return shot;
}

/**
 * An image under a tool call in the transcript, from main: what the agent saw. Loading and missing
 * states say so in a line; a click opens it large. `thumb` is the small form of a strip (merged Reads).
 */
export function ToolImage({ fetchKey, fetcher, name, kind, thumb = false }: { fetchKey: string; fetcher: Fetcher; name: string; kind: 'screenshot' | 'image'; thumb?: boolean }) {
  const shot = useToolImage(fetchKey, fetcher, name);
  const [open, setOpen] = useState(false);
  if (shot.state !== 'ready') {
    const text = shot.state === 'loading' ? `Loading ${kind}…` : shot.message;
    if (thumb) {
      return (
        <div title={`${name}: ${text}`} className="w-[96px] h-[64px] flex items-center justify-center p-1 border border-line-3 rounded-[6px] bg-chrome text-[10.5px] leading-tight text-ink-3 text-center overflow-hidden">
          {text}
        </div>
      );
    }
    return <div className="px-3 py-2 border-t border-line bg-chrome text-[11.5px] text-ink-3">{text}</div>;
  }
  const button = (
    <button
      type="button"
      aria-label={`Open ${kind}: ${name}`}
      title={thumb ? name : undefined}
      onClick={() => setOpen(true)}
      className={`block p-0 border border-line-3 ${thumb ? 'rounded-[6px]' : 'rounded-[8px]'} overflow-hidden bg-chrome hover:border-line-hover cursor-zoom-in max-w-full`}
    >
      <img
        src={`data:${shot.image.mediaType};base64,${shot.image.dataBase64}`}
        alt={name}
        className={thumb ? 'block w-[96px] h-[64px] object-cover object-top' : 'block max-w-full max-h-[280px] object-contain object-top'}
      />
    </button>
  );
  return (
    <>
      {thumb ? button : <div className="px-3 py-2 border-t border-line bg-chrome">{button}</div>}
      {open && <ImagePreviewDialog image={shot.image} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The screenshot an agent made with capture_page or artifact_capture (ADR 0041), under the tool call in
 * its transcript. The image comes from main (`agents.capture`: that agent's own evidence folder, checked as PNG).
 */
export function CaptureShot({ agentId, id, name }: { agentId: string; id: string; name: string }) {
  return <ToolImage fetchKey={`capture:${agentId}:${id}`} fetcher={() => oide.invoke('agents.capture', { agentId, id })} name={name} kind="screenshot" />;
}

/**
 * The image files an agent read (Read / read_file of a PNG, JPEG, GIF or WebP), under the line: one image
 * as a screenshot is shown, several merged Reads as a strip of thumbnails. Main sends each only from
 * inside the agent's working folder (`agents.readImage`).
 */
export function ReadImages({ agentId, images }: { agentId: string; images: ReadonlyArray<{ toolUseId: string; name: string }> }) {
  const load = (toolUseId: string) => () => oide.invoke('agents.readImage', { agentId, toolUseId });
  if (images.length === 1) {
    const img = images[0]!;
    return <ToolImage fetchKey={`read:${agentId}:${img.toolUseId}`} fetcher={load(img.toolUseId)} name={img.name} kind="image" />;
  }
  return (
    <div className="flex flex-wrap gap-2 px-3 py-2 border-t border-line bg-chrome" aria-label="Images read">
      {images.map((img) => (
        <ToolImage key={img.toolUseId} fetchKey={`read:${agentId}:${img.toolUseId}`} fetcher={load(img.toolUseId)} name={img.name} kind="image" thumb />
      ))}
    </div>
  );
}
