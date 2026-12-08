import { useEffect, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { EVIDENCE_LIMITS, type DesignCompareMode, type ReviewDesign } from '@oide/protocol';
import { Dialog, SegmentedControl } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { trackDesignCompareOpened } from '../../lib/telemetry';

/** One screenshot of the review, ready to compare: its image and its pixel size. */
export interface CompareShot {
  name: string;
  /** The agent's caption: the builder names the design page it matches there ("Settings: matches pages/settings.html"). */
  caption: string;
  dataBase64: string;
  /** The CSS width the page was captured at: the design renders at the same width. */
  width: number;
  height: number;
}

type DesignImage = { state: 'loading' } | { state: 'ready'; dataBase64: string; version: number } | { state: 'missing'; message: string };

const MODES = [
  { value: 'side_by_side' as const, label: 'Side by side' },
  { value: 'overlay' as const, label: 'Overlay' },
];

/** Why a linked design cannot be shown, in the person's words. */
export function designUnavailable(d: ReviewDesign): string | undefined {
  if (d.status === 'deleted') return 'The linked design was deleted.';
  if (d.status === 'hidden') return 'The linked design is not visible to this project.';
  return undefined;
}

/** The width the design renders at: the screenshot's, within what a capture takes. */
function renderWidth(w: number): number {
  return Math.round(Math.min(EVIDENCE_LIMITS.maxWidth, Math.max(EVIDENCE_LIMITS.minWidth, w)));
}

/**
 * The design page a caption names (the builder captions each screenshot with the page it matches), or
 * undefined: the longest of `pages` written whole in the caption, else the one whose file name is.
 */
export function pageFromCaption(caption: string, pages: readonly string[]): string | undefined {
  const named = (p: string) => {
    let from = 0;
    for (let i = caption.indexOf(p, from); i >= 0; i = caption.indexOf(p, from)) {
      const before = caption[i - 1] ?? ' ';
      const after = caption[i + p.length] ?? ' ';
      if (!/[\w./-]/.test(before) && !/[\w/-]/.test(after)) return true;
      from = i + 1;
    }
    return false;
  };
  const whole = [...pages].sort((a, b) => b.length - a.length).find(named);
  if (whole) return whole;
  const byName = pages.filter((p) => p.includes('/') && named(p.slice(p.lastIndexOf('/') + 1)));
  return byName.length === 1 ? byName[0] : undefined;
}

/** The name a design shows under in the picker. */
function designLabel(d: ReviewDesign, i: number): string {
  if (d.status === 'available') return d.title.trim() || `Design ${i + 1}`;
  return d.status === 'deleted' ? `Design ${i + 1} (deleted)` : `Design ${i + 1} (not visible)`;
}

const PANE_LABEL = 'text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

/**
 * Review › Compare with design (ADR 0041 amendment "Review compares with the design"): one evidence
 * screenshot beside a design linked on the agent's card, the design rendered by main at the
 * screenshot's width (`review.designShot`), so both show at the same scale. Side by side, or Overlay:
 * the design over the screenshot, revealed up to the slider (← / → move it).
 */
export function DesignCompareDialog({ agentId, shot, designs, onClose }: { agentId: string; shot: CompareShot; designs: readonly ReviewDesign[]; onClose: () => void }) {
  const first = designs.find((d) => d.status === 'available') ?? designs[0];
  const [designId, setDesignId] = useState(first?.id ?? '');
  const [mode, setMode] = useState<DesignCompareMode>('side_by_side');
  const [reveal, setReveal] = useState(50);
  const [image, setImage] = useState<DesignImage>({ state: 'loading' });
  const design = designs.find((d) => d.id === designId) ?? first;
  const unavailable = design ? designUnavailable(design) : 'This card links no design.';
  const pages = design?.status === 'available' ? design.pages : [];
  // The page the caption names, else the entry; the person can pick another.
  const [pagePick, setPagePick] = useState<{ designId: string; page: string } | null>(null);
  const page = pagePick && pagePick.designId === design?.id && pages.includes(pagePick.page) ? pagePick.page : (pageFromCaption(shot.caption, pages) ?? pages[0]);
  // The entry is rendered as the design preview opens it (a React design on its generated page).
  const pageArg = page && page !== pages[0] ? { page } : {};

  useEffect(() => trackDesignCompareOpened('side_by_side'), []);

  useEffect(() => {
    if (!design || design.status !== 'available') return;
    let live = true;
    setImage({ state: 'loading' });
    oide
      .invoke('review.designShot', { agentId, artifactId: design.id, width: renderWidth(shot.width), ...pageArg })
      .then((img) => {
        if (live) setImage({ state: 'ready', dataBase64: img.dataBase64, version: img.version });
      })
      .catch((err: unknown) => {
        if (live) setImage({ state: 'missing', message: ipcErrorMessage(err) });
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the design, its version and the width name the image
  }, [agentId, design?.id, design?.status === 'available' ? design.version : -1, shot.width, page]);

  const changeMode = (m: DesignCompareMode) => {
    if (m === mode) return;
    setMode(m);
    trackDesignCompareOpened(m);
  };

  // ← / → move the overlay's edge anywhere in the dialog (the slider itself and the mode switch keep their own keys).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (mode !== 'overlay' || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const t = e.target as HTMLElement;
    if (t.closest('input, select, textarea, [role="radiogroup"]')) return;
    e.preventDefault();
    setReveal((r) => Math.max(0, Math.min(100, r + (e.key === 'ArrowRight' ? 5 : -5))));
  };

  // Never larger than the screenshot itself (a phone shot stays at 1:1); both images share its width, so one scale.
  const natural = { maxWidth: shot.width || undefined };
  const version = design?.status === 'available' ? (image.state === 'ready' ? image.version : design.version) : undefined;
  const builtImg = <img src={`data:image/png;base64,${shot.dataBase64}`} alt={`Built: ${shot.name}`} className="block w-full h-auto" style={natural} />;
  const designImg = image.state === 'ready' ? <img src={`data:image/png;base64,${image.dataBase64}`} alt={`Design v${image.version}`} className="block w-full h-auto" style={natural} /> : null;
  const designPlaceholder = (
    <div className="min-h-[160px] rounded-[8px] border border-line-2 bg-card flex items-center justify-center px-3 text-center text-[12px] text-ink-3" role={unavailable || image.state === 'missing' ? 'status' : undefined}>
      {unavailable ?? (image.state === 'missing' ? image.message : 'Rendering the design…')}
    </div>
  );

  return createPortal(
    <Dialog open onClose={onClose} title="Compare with design" description={`${shot.name} · ${shot.width} px wide`} width="min(1200px, 92vw)" showClose>
      <div className="flex flex-col gap-3" onKeyDown={onKeyDown}>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl label="Compare mode" options={MODES} value={mode} onChange={changeMode} variant="inset" />
          {designs.length > 1 && (
            <label className="flex items-center gap-1.5 text-[12px] text-ink-3">
              Design
              <select value={design?.id ?? ''} onChange={(e) => setDesignId(e.target.value)} className="h-[28px] rounded-[6px] border border-line-3 bg-chrome text-ink text-[12px] px-2">
                {designs.map((d, i) => (
                  <option key={d.id} value={d.id}>
                    {designLabel(d, i)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {pages.length > 1 && design && (
            <label className="flex items-center gap-1.5 text-[12px] text-ink-3">
              Page
              <select value={page} onChange={(e) => setPagePick({ designId: design.id, page: e.target.value })} className="h-[28px] max-w-[260px] rounded-[6px] border border-line-3 bg-chrome text-ink text-[12px] font-mono px-2">
                {pages.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
          )}
          {version !== undefined && <span className="ml-auto inline-flex items-center h-[22px] px-2 rounded-[6px] border border-line-3 text-[11.5px] text-ink-2 font-mono">Design v{version}</span>}
        </div>

        {mode === 'side_by_side' || !designImg ? (
          <div className="grid grid-cols-2 gap-3 max-h-[70vh] overflow-auto" data-testid="compare-side-by-side">
            <figure className="m-0 flex flex-col gap-1.5 min-w-0">
              <figcaption className={PANE_LABEL}>Built</figcaption>
              <div className="w-fit max-w-full rounded-[8px] border border-line-3 overflow-hidden bg-chrome">{builtImg}</div>
            </figure>
            <figure className="m-0 flex flex-col gap-1.5 min-w-0">
              <figcaption className={PANE_LABEL}>{version !== undefined ? `Design v${version}` : 'Design'}</figcaption>
              {designImg ? <div className="w-fit max-w-full rounded-[8px] border border-line-3 overflow-hidden bg-chrome">{designImg}</div> : designPlaceholder}
            </figure>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-[12px] text-ink-3">
              <span className="shrink-0">Built</span>
              <input type="range" min={0} max={100} step={1} value={reveal} onChange={(e) => setReveal(Number(e.target.value))} aria-label="Design shown" aria-valuetext={`${reveal}% design`} className="flex-1 accent-accent" />
              <span className="shrink-0">Design</span>
            </label>
            <div className="max-h-[70vh] overflow-auto rounded-[8px] border border-line-3 bg-chrome" data-testid="compare-overlay">
              <div className="relative w-fit max-w-full mx-auto">
                {builtImg}
                <div className="absolute inset-0 overflow-hidden" style={{ clipPath: `inset(0 ${100 - reveal}% 0 0)` }}>
                  {designImg}
                </div>
                <div aria-hidden className="absolute top-0 bottom-0 w-[2px] bg-accent pointer-events-none" style={{ left: `calc(${reveal}% - 1px)` }} />
              </div>
            </div>
          </div>
        )}
      </div>
    </Dialog>,
    document.body,
  );
}
