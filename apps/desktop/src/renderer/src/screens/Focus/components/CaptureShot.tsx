import { useEffect, useState } from 'react';
import type { MessageAttachment } from '@oide/protocol';
import { ImagePreviewDialog } from '../../../components/Attachments';
import { ipcErrorMessage, oide } from '../../../lib/bridge';

type ImageAttachment = Extract<MessageAttachment, { kind: 'image' }>;
type Shot = { state: 'loading' } | { state: 'ready'; image: ImageAttachment } | { state: 'missing'; message: string };

/**
 * The screenshot an agent made with capture_page or artifact_capture (ADR 0041), under the tool call in
 * its transcript: what the agent saw. The image comes from main (`agents.capture`: that agent's own
 * evidence folder, checked as PNG); a click opens it large.
 */
export function CaptureShot({ agentId, id, name }: { agentId: string; id: string; name: string }) {
  const [shot, setShot] = useState<Shot>({ state: 'loading' });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    setShot({ state: 'loading' });
    oide
      .invoke('agents.capture', { agentId, id })
      .then((img) => {
        if (live) setShot({ state: 'ready', image: { kind: 'image', mediaType: img.mediaType, dataBase64: img.dataBase64, name } });
      })
      .catch((err: unknown) => {
        if (live) setShot({ state: 'missing', message: ipcErrorMessage(err) });
      });
    return () => {
      live = false;
    };
  }, [agentId, id, name]);

  if (shot.state !== 'ready') {
    return <div className="px-3 py-2 border-t border-line bg-chrome text-[11.5px] text-ink-3">{shot.state === 'loading' ? 'Loading screenshot…' : shot.message}</div>;
  }
  return (
    <div className="px-3 py-2 border-t border-line bg-chrome">
      <button
        type="button"
        aria-label={`Open screenshot: ${name}`}
        onClick={() => setOpen(true)}
        className="block p-0 border border-line-3 rounded-[8px] overflow-hidden bg-chrome hover:border-line-hover cursor-zoom-in max-w-full"
      >
        <img src={`data:image/png;base64,${shot.image.dataBase64}`} alt={name} className="block max-w-full max-h-[280px] object-contain object-top" />
      </button>
      {open && <ImagePreviewDialog image={shot.image} onClose={() => setOpen(false)} />}
    </div>
  );
}
