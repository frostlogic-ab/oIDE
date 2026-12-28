/**
 * A card's linked designs (kanban-boards.md › Designs): each with its thumbnail, its title as a link
 * that opens it, and Unlink; a design deleted since shows as "Design deleted". "Link a design…"
 * searches the designs and whiteboards the board's project may see (main checks every link again).
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { BOARD_LIMITS, buildableDesigns, cardDesigns, type ArtifactMeta, type BoardCard, type BoardOp, type BoardOpResult } from '@oide/protocol';
import { Icon, IconButton } from '@oide/ui';
import { invokeOr, oide } from '../../../lib/bridge';
import { useProjects } from '../../../stores/projects';
import { ArtifactThumbnail } from '../Thumbnail';

/** Whether `m` is a design or whiteboard a board of `projectId` may link (the store's rule, SEC-26). */
export function linkableTo(m: ArtifactMeta, projectId: string | undefined, trusted: (id: string) => boolean): boolean {
  if (m.kind !== 'design' && m.kind !== 'whiteboard') return false;
  if (m.projectId && m.projectId !== projectId) return false;
  return !(m.location === 'repo' && m.projectId && !trusted(m.projectId));
}

/**
 * The designs and whiteboards a board of `projectId` may link, by id (null while loading), and the
 * project trust they were checked with. Read again when an artifact changes.
 */
export function useLinkableDesigns(projectId: string | undefined): { byId: Map<string, ArtifactMeta> | null; trusted: (id: string) => boolean } {
  const projects = useProjects((s) => s.list);
  const [all, setAll] = useState<ArtifactMeta[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => void invokeOr('artifacts.list', {}, [] as ArtifactMeta[]).then((l) => live && setAll(l), () => live && setAll((a) => a ?? []));
    load();
    const off = oide.on('artifacts.changed', (e) => {
      if (e.change === 'created' || e.change === 'renamed' || e.change === 'deleted' || e.change === 'saved' || !e.id) load();
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return useMemo(() => {
    const trusted = (id: string) => projects.find((p) => p.id === id)?.trusted === true;
    if (!all) return { byId: null, trusted };
    return { byId: new Map(all.filter((m) => linkableTo(m, projectId, trusted)).map((m) => [m.id, m] as const)), trusted };
  }, [all, projects, projectId]);
}

/** The card's designs a builder gets (title and id), for Start an agent. */
export function designsForBuilder(card: BoardCard, projectId: string | undefined, linkable: ReturnType<typeof useLinkableDesigns>): Array<{ id: string; title: string }> {
  return buildableDesigns(card, projectId, (id) => linkable.byId?.get(id), linkable.trusted);
}

const designPlaceholder = (
  <div className="absolute inset-0 flex items-center justify-center bg-raised text-ink-4">
    <Icon name="image" size={14} />
  </div>
);

export function CardDesigns({
  card,
  linkable,
  apply,
  announce,
  onOpenDesign,
}: {
  card: BoardCard;
  linkable: ReturnType<typeof useLinkableDesigns>;
  apply: (ops: BoardOp[]) => Promise<BoardOpResult[] | null>;
  announce: (m: string) => void;
  onOpenDesign: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const listId = useId();
  const linked = cardDesigns(card);
  const full = linked.length >= BOARD_LIMITS.designs;
  const loading = linkable.byId === null;
  const q = query.trim().toLowerCase();
  const matches =
    searching && !full && linkable.byId
      ? [...linkable.byId.values()].filter((m) => !linked.includes(m.id) && m.version > 0 && (!q || m.title.toLowerCase().includes(q))).slice(0, 8)
      : [];
  const link = (m: ArtifactMeta) => {
    setQuery('');
    setSearching(false);
    void apply([{ op: 'link_artifact', cardId: card.id, artifactId: m.id }]).then((r) => r && announce(`Linked ${m.title} to ${card.title}.`));
  };
  const unlink = (id: string, title: string) => void apply([{ op: 'unlink_artifact', cardId: card.id, artifactId: id }]).then((r) => r && announce(`Unlinked ${title} from ${card.title}.`));
  return (
    <section aria-label="Designs" className="flex flex-col gap-2">
      <h4 className="m-0 text-[11px] font-semibold text-ink-3 uppercase tracking-[0.04em]">Designs</h4>
      {linked.length > 0 ? (
        <ul className="list-none m-0 p-0 flex flex-col gap-1.5 text-[12.5px]">
          {linked.map((id) => {
            const m = linkable.byId?.get(id);
            return (
              <li key={id} className="flex items-center gap-2 min-w-0 rounded-md border border-line-2 bg-card p-1.5">
                {m ? (
                  <>
                    <ArtifactThumbnail meta={m} placeholder={designPlaceholder} className="w-14 h-10 shrink-0 rounded-[4px] border border-line-2" />
                    <a
                      href="#artifacts"
                      className="flex-1 min-w-0 truncate touch:py-3.5 text-link hover:text-link-hover"
                      title={`Open ${m.title}`}
                      onClick={(e) => {
                        e.preventDefault();
                        onOpenDesign(m.id);
                      }}
                    >
                      {m.title}
                    </a>
                    <IconButton icon="close" size={28} iconSize={12} aria-label={`Unlink ${m.title}`} title="Unlink" onClick={() => unlink(id, m.title)} />
                  </>
                ) : (
                  <>
                    <div aria-hidden="true" className="w-14 h-10 shrink-0 rounded-[4px] border border-line-2 bg-raised flex items-center justify-center text-ink-4">
                      <Icon name="image" size={14} />
                    </div>
                    <span className="flex-1 min-w-0 truncate text-ink-3">{loading ? 'Loading…' : 'Design deleted'}</span>
                    {!loading && <IconButton icon="close" size={28} iconSize={12} aria-label="Unlink the deleted design" title="Unlink" onClick={() => unlink(id, 'the deleted design')} />}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="m-0 text-[12.5px] text-ink-3">Link the design this card builds: its agent reads it and builds to match it.</p>
      )}
      {!full && (
        <div className="flex flex-col gap-1">
          <input
            type="search"
            aria-label="Link a design"
            aria-controls={listId}
            placeholder="Link a design…"
            value={query}
            maxLength={200}
            onFocus={() => setSearching(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearching(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setQuery('');
                setSearching(false);
              }
            }}
            className="w-full h-7 touch:min-h-11 px-2 rounded-md border border-line-3 bg-card text-[12.5px] text-ink outline-none focus:border-accent placeholder:text-ink-4"
          />
          {searching && (
            <ul id={listId} aria-label="Designs to link" className="list-none m-0 p-0 flex flex-col gap-0.5 text-[12.5px]">
              {matches.map((m) => (
                <li key={m.id}>
                  <button type="button" onClick={() => link(m)} className="w-full touch:min-h-11 flex items-center gap-2 text-left rounded-md px-2 py-1 hover:bg-raised focus-visible:bg-raised outline-none">
                    <Icon name="plus" size={12} className="text-ink-3 shrink-0" />
                    <span className="flex-1 min-w-0 truncate text-ink">{m.title}</span>
                    <span className="shrink-0 text-[11px] text-ink-3">{m.kind === 'whiteboard' ? 'Whiteboard' : 'Design'}</span>
                  </button>
                </li>
              ))}
              {matches.length === 0 && <li className="px-2 py-1 text-ink-3">{loading ? 'Loading…' : q ? 'No design matches.' : 'No design to link in this project.'}</li>}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
