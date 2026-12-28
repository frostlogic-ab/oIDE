/**
 * A design's Variations view (artifacts.md › Variations): shown in the View switch while the current
 * version has pages under `variants/`. Beside the **Current** card (the entry page, the baseline, with
 * Open), a grid of scaled live previews, one per variant, with its name and the agent's one-liner
 * (`variants/<name>/README.md`), and per variant Use this one (its page replaces the entry: one new
 * version, `promotePlan`), Open (Preview on its page full size, no tool on), Compare with current (the
 * entry and its page in Visual compare, here), Comment (Preview on its page with the Comment tool) and
 * Discard (deletes its files). After a pick, Discard the others removes the rest at once.
 *
 * The Viewer owns the writes (it knows the base version and the unsaved edits), and asks before a
 * Discard takes comments with it; this file only shows.
 */
import { useEffect, useState } from 'react';
import type { ArtifactMeta } from '@oide/protocol';
import { Button, Icon } from '@oide/ui';
import { oide } from '../../lib/bridge';
import { trackArtifactVariants } from '../../lib/telemetry';
import { PageNotice } from './Comments';
import { variantBlurb, type DesignVariant } from './model';
import { DesignFrame } from './Preview';
import { VisualCompare } from './VisualCompare';

export interface VariationsProps {
  meta: ArtifactMeta;
  variants: readonly DesignVariant[];
  /** The entry's saved text (the Current card's and Compare's fallback where main serves no preview URL). */
  currentHtml: string;
  /** The Preview's Size as a CSS width (undefined: Fit), for Compare with current. */
  width?: number;
  /** The variant just used (its name), for Discard the others. */
  used: string | null;
  /** A write is under way: the buttons wait. */
  busy: boolean;
  /** Why Use this one cannot run now (unsaved edits to the entry), or undefined. */
  useBlocked?: string;
  onUse: (v: DesignVariant) => void;
  /** Preview full size on the variant's page (null: the entry), no tool on. */
  onOpen: (v: DesignVariant | null) => void;
  onComment: (v: DesignVariant) => void;
  onDiscard: (v: DesignVariant) => void;
  onDiscardOthers: () => void;
}

export function Variations({ meta, variants, currentHtml, width, used, busy, useBlocked, onUse, onOpen, onComment, onDiscard, onDiscardOthers }: VariationsProps) {
  const { blurbs, pages } = useVariantTexts(meta, variants);
  /** Compare with current: the variant shown beside the entry (its name), or null for the grid. */
  const [comparing, setComparing] = useState<string | null>(null);
  const compared = comparing ? variants.find((v) => v.name === comparing) : undefined;
  const pageOf = (v: DesignVariant) => (typeof pages[v.name] === 'string' ? {} : { fallback: pages[v.name] === null ? <PageNotice page={v.page} /> : null });

  if (compared) {
    return (
      <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 phone:gap-1">
        <div className="flex items-center gap-2 flex-wrap phone:px-2">
          <Button size={28} onClick={() => setComparing(null)}>
            <Icon name="chevron-left" size={14} />
            Back to variations
          </Button>
          <h3 className="m-0 flex-1 min-w-0 phone:order-last phone:basis-full text-[13px] font-normal text-ink-2 truncate">
            Variant <strong className="font-semibold text-ink">{compared.name}</strong> beside the current page, <span className="font-mono">{meta.entry}</span>
          </h3>
          <Button size={28} onClick={() => onOpen(compared)} aria-label={`Open variant ${compared.name}`}>
            Open
          </Button>
          <Button size={28} variant="primary" onClick={() => onUse(compared)} disabled={busy || !!useBlocked} title={useBlocked} aria-label={`Use variant ${compared.name}`}>
            Use this one
          </Button>
        </div>
        <VisualCompare
          artifactId={meta.id}
          title={meta.title}
          from={{ version: meta.version, label: `Current, ${meta.entry}`, html: currentHtml, current: {} }}
          to={{ version: meta.version, label: `Variant ${compared.name}`, html: pages[compared.name] ?? '', current: { page: compared.previewPath } }}
          width={width}
        />
      </div>
    );
  }

  // Until the files list refreshes after Use this one, the used variant may still be listed: not one of the others.
  const others = variants.filter((v) => v.name !== used).length;
  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 phone:gap-2 phone:pt-1">
      {used && (
        <div role="status" className="phone:mx-2 flex items-center gap-2 flex-wrap rounded-lg border border-review-line bg-review-bg px-3 py-2 text-[12.5px] text-ink-2">
          <span className="flex-1 min-w-0">
            {meta.title} now opens on variant <strong className="font-semibold text-ink">{used}</strong>.{' '}
            {others === 1 ? 'One other variation is left.' : `${others} other variations are left.`}
          </span>
          <Button size={28} variant="danger" onClick={onDiscardOthers} disabled={busy}>
            Discard the others
          </Button>
        </div>
      )}
      <p className="m-0 phone:px-3 text-[12px] text-ink-3">
        {variants.length === 1 ? 'One variation' : `${variants.length} variations`} beside <span className="font-mono">{meta.entry}</span>. Use one to make it the page the design opens on.
      </p>
      <div className="flex-1 min-h-0 overflow-auto flex gap-4 items-start phone:flex-col phone:items-stretch phone:px-2 phone:pb-2">
        <section aria-label="Current page" className="w-[280px] phone:w-auto shrink-0 sticky phone:static top-0 flex flex-col rounded-xl border border-accent/60 bg-card overflow-hidden">
          <div className="relative aspect-[16/10] bg-raised border-b border-line-2">
            <DesignFrame artifactId={meta.id} title={`${meta.title}, current page`} html={currentHtml} version={meta.version} scaled noScroll className="w-full h-full" />
          </div>
          <div className="flex flex-col gap-1 px-3 pt-2.5 pb-3">
            <h3 className="m-0 text-[13px] font-semibold text-ink truncate">Current</h3>
            <p className="m-0 text-[12px] leading-[1.45] text-ink-3 min-h-[1.45em] truncate">
              The page the design opens on, <span className="font-mono">{meta.entry}</span>
            </p>
            <div className="flex items-center gap-1.5 flex-wrap pt-1.5">
              <Button size={28} onClick={() => onOpen(null)} aria-label="Open the current page">
                Open
              </Button>
            </div>
          </div>
        </section>
        <ul aria-label="Variations" className="m-0 p-0 list-none flex-1 phone:flex-none min-w-0 grid gap-4 content-start grid-cols-[repeat(auto-fill,minmax(280px,1fr))] phone:grid-cols-1">
          {variants.map((v) => (
            <li key={v.name} aria-label={`Variant ${v.name}`} className="flex flex-col rounded-xl border border-line-2 bg-card overflow-hidden">
              <div className="relative aspect-[16/10] bg-raised border-b border-line-2">
                <DesignFrame
                  artifactId={meta.id}
                  title={`${meta.title}, variant ${v.name}`}
                  html={pages[v.name] ?? ''}
                  page={v.previewPath}
                  version={meta.version}
                  scaled
                  noScroll
                  {...pageOf(v)}
                  className="w-full h-full"
                />
              </div>
              <div className="flex flex-col gap-1 px-3 pt-2.5 pb-3">
                <h3 className="m-0 text-[13px] font-semibold text-ink truncate" title={v.page}>
                  {v.name}
                </h3>
                <p className="m-0 text-[12px] leading-[1.45] text-ink-3 min-h-[1.45em]">{blurbs[v.name] ?? ''}</p>
                <div className="flex items-center gap-1.5 flex-wrap pt-1.5">
                  <Button size={28} variant="primary" onClick={() => onUse(v)} disabled={busy || !!useBlocked} title={useBlocked} aria-label={`Use variant ${v.name}`}>
                    Use this one
                  </Button>
                  <Button size={28} onClick={() => onOpen(v)} aria-label={`Open variant ${v.name}`}>
                    Open
                  </Button>
                  <Button
                    size={28}
                    onClick={() => {
                      setComparing(v.name);
                      trackArtifactVariants('compared', variants.length);
                    }}
                    aria-label={`Compare variant ${v.name} with current`}
                  >
                    Compare with current
                  </Button>
                  <Button size={28} variant="ghost" onClick={() => onComment(v)} aria-label={`Comment on variant ${v.name}`}>
                    Comment
                  </Button>
                  <Button size={28} variant="ghost" onClick={() => onDiscard(v)} disabled={busy} aria-label={`Discard variant ${v.name}`}>
                    Discard
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * Each variant's one-liner (its README) and its page's text, read once per version. The text is what the
 * card shows where main serves no preview URL (the web mock: srcdoc, no scripts); null when it could not be read.
 */
function useVariantTexts(meta: ArtifactMeta, variants: readonly DesignVariant[]): { blurbs: Record<string, string>; pages: Record<string, string | null> } {
  const [blurbs, setBlurbs] = useState<Record<string, string>>({});
  const [pages, setPages] = useState<Record<string, string | null>>({});
  const key = variants.map((v) => `${v.page}|${v.readme ?? ''}`).join('\n');
  useEffect(() => {
    let on = true;
    for (const v of variants) {
      oide
        .invoke('artifacts.readFile', { id: meta.id, path: v.page, version: meta.version })
        .then((c) => on && setPages((p) => ({ ...p, [v.name]: c.encoding === 'utf8' ? c.data : null })))
        .catch(() => on && setPages((p) => ({ ...p, [v.name]: null })));
      if (!v.readme) continue;
      oide
        .invoke('artifacts.readFile', { id: meta.id, path: v.readme, version: meta.version })
        .then((c) => on && c.encoding === 'utf8' && setBlurbs((b) => ({ ...b, [v.name]: variantBlurb(c.data) })))
        .catch(() => undefined);
    }
    return () => {
      on = false;
    };
    // The README paths and the version decide what to read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.id, meta.version, key]);
  return { blurbs, pages };
}
