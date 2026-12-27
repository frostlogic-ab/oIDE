import { useEffect, useState } from 'react';
import { screenshotsLabel, type AgentSummary, type MessageAttachment, type ReviewDesign, type ReviewEvidence } from '@oide/protocol';
import { ImagePreviewDialog } from '../../components/Attachments';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { DesignCompareDialog } from './DesignCompare';

type ImageAttachment = Extract<MessageAttachment, { kind: 'image' }>;
type Shot = { state: 'loading' } | { state: 'ready'; image: ImageAttachment; width: number; height: number } | { state: 'missing'; message: string };

const SECTION_LABEL = 'text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

/** The name a screenshot shows under: its caption (the agent's words, shown as text), else its number. */
function shotName(e: ReviewEvidence, i: number): string {
  const c = e.caption.replace(/\s+/g, ' ').trim();
  return c ? c.slice(0, 160) : `Screenshot ${i + 1}`;
}

/**
 * Review › Evidence (ADR 0041): the screenshots the agent captured of its running app and handed
 * over with submit_for_review, as thumbnails with their captions. A click opens the image large (the
 * same preview as message attachments). Images come from main (`review.evidence`), checked as PNG.
 *
 * When the agent's board card links a design (`review.designs`), each screenshot also gets Compare with
 * design (ADR 0041 amendment): the design rendered at the screenshot's width beside it.
 */
export function EvidenceBlock({ agent }: { agent: AgentSummary }) {
  const evidence = agent.review?.evidence ?? [];
  const [shots, setShots] = useState<Record<string, Shot>>({});
  const [open, setOpen] = useState<number | null>(null);
  const [comparing, setComparing] = useState<number | null>(null);
  const [designs, setDesigns] = useState<readonly ReviewDesign[]>([]);
  // Ids and captions: a resubmission with new screenshots or new captions starts over.
  const key = JSON.stringify(evidence.map((e) => [e.id, e.caption]));

  useEffect(() => {
    setOpen(null);
    setComparing(null);
    if (!evidence.length) return;
    let live = true;
    setShots(Object.fromEntries(evidence.map((e) => [e.id, { state: 'loading' } as Shot])));
    for (const [i, e] of evidence.entries()) {
      oide
        .invoke('review.evidence', { agentId: agent.id, id: e.id })
        .then((img) => {
          if (!live) return;
          const image: ImageAttachment = { kind: 'image', mediaType: img.mediaType, dataBase64: img.dataBase64, name: shotName(e, i) };
          // The CSS width the page was captured at (the PNG can be wider on a scaled display): the design renders at it.
          setShots((s) => ({ ...s, [e.id]: { state: 'ready', image, width: img.pageWidth ?? img.width ?? 0, height: img.height ?? 0 } }));
        })
        .catch((err: unknown) => {
          if (live) setShots((s) => ({ ...s, [e.id]: { state: 'missing', message: ipcErrorMessage(err) } }));
        });
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names the evidence list
  }, [agent.id, key]);

  // The designs linked on the agent's card: asked again with each new set of screenshots (a resubmission).
  const hasEvidence = evidence.length > 0;
  useEffect(() => {
    setDesigns([]);
    if (!hasEvidence) return;
    let live = true;
    oide
      .invoke('review.designs', { agentId: agent.id })
      .then((list) => {
        if (live) setDesigns(list);
      })
      .catch(() => undefined); // No designs to compare with: the screenshots stay as they are.
    return () => {
      live = false;
    };
  }, [agent.id, key, hasEvidence]);

  if (!evidence.length) return null;
  const shown = open !== null ? shots[evidence[open]?.id ?? ''] : undefined;
  const compared = comparing !== null ? shots[evidence[comparing]?.id ?? ''] : undefined;
  return (
    <section aria-label="Evidence" className="flex flex-col gap-2">
      <h2 className={`m-0 ${SECTION_LABEL}`}>Evidence · {screenshotsLabel(evidence.length)}</h2>
      <ul className="list-none m-0 p-0 grid grid-cols-2 gap-2">
        {evidence.map((e, i) => {
          const shot = shots[e.id] ?? { state: 'loading' };
          const name = shotName(e, i);
          return (
            <li key={e.id} className="flex flex-col gap-1 min-w-0">
              {shot.state === 'ready' ? (
                <button
                  type="button"
                  aria-label={`Open screenshot: ${name}`}
                  onClick={() => setOpen(i)}
                  className="p-0 border border-line-3 rounded-[8px] overflow-hidden bg-chrome hover:border-line-hover cursor-zoom-in"
                >
                  <img src={`data:image/png;base64,${shot.image.dataBase64}`} alt={name} className="block w-full h-[96px] object-cover object-top" />
                </button>
              ) : (
                <div className="h-[96px] rounded-[8px] border border-line-2 bg-card flex items-center justify-center px-2 text-center text-[11.5px] text-ink-3">
                  {shot.state === 'loading' ? 'Loading…' : shot.message}
                </div>
              )}
              <span className="text-[12px] text-ink-2 line-clamp-2 break-words" title={e.caption || undefined}>
                {e.caption.trim() ? e.caption : <span className="text-ink-3">No caption</span>}
              </span>
              {designs.length > 0 && shot.state === 'ready' && shot.width > 0 && (
                <button
                  type="button"
                  aria-label={`Compare with design: ${name}`}
                  onClick={() => setComparing(i)}
                  className="self-start inline-flex items-center h-[24px] px-2 rounded-[6px] border border-line-3 bg-transparent text-[11.5px] text-ink-2 hover:bg-raised hover:text-ink touch:min-h-11"
                >
                  Compare with design
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {shown?.state === 'ready' && <ImagePreviewDialog image={shown.image} onClose={() => setOpen(null)} />}
      {comparing !== null && compared?.state === 'ready' && (
        <DesignCompareDialog
          agentId={agent.id}
          shot={{ name: shotName(evidence[comparing]!, comparing), caption: evidence[comparing]!.caption, dataBase64: compared.image.dataBase64, width: compared.width, height: compared.height }}
          designs={designs}
          onClose={() => setComparing(null)}
        />
      )}
    </section>
  );
}
