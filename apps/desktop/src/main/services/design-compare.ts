import { EVIDENCE_LIMITS, cardDesigns, type ArtifactFile, type ArtifactMeta, type DesignShot, type KanbanBoard, type ReviewDesign } from '@oide/protocol';
import { designPageUrl } from './artifact-capture.js';
import { pngSize, type CapturePageFn } from './page-capture.js';

/**
 * Review › Compare with design (ADR 0041, amendment "Review compares with the design"): a design linked
 * on the agent's board card (kanban-boards.md › Designs), rendered at the width of one of the agent's
 * screenshots so the person sees both at the same size.
 *
 * - **Which designs.** Only those linked on the card the agent was started for or is linked to (the
 *   board-follow index, and the spec's `autopilot` card), read from the board now. The renderer names an
 *   artifact id; one that is not linked on that card is refused (`forbidden`), whatever it is.
 * - **Visible ones only.** The same rule as the builder's context (`buildableDesigns`): still there, a
 *   design, of no project or the board's own, never a repo design of an untrusted project (SEC-26).
 * - **Rendered like `artifact_capture`.** The same hidden window and the artifact's own CSP
 *   (`captureArtifactPage`); the URL is built here from the design (`designPageUrl`), never taken.
 * - **Cached** per design, version, width and page (a few dozen images in memory): flipping between
 *   screenshots does not render again; a new version of the design does.
 */

export class DesignCompareError extends Error {
  constructor(
    message: string,
    readonly code: 'forbidden' | 'not_found' | 'unavailable' | 'invalid_input',
  ) {
    super(message);
    this.name = 'DesignCompareError';
  }
}

/** A card an agent works on. */
export interface AgentCardRef {
  boardId: string;
  cardId: string;
}

export interface DesignCompareDeps {
  /** The cards of this agent: those it is linked to (board-follow index) and the one its spec names. */
  cardsOf(agentId: string): readonly AgentCardRef[];
  /** A board and its metadata, or undefined when it is gone or does not read. */
  readBoard(boardId: string): Promise<{ meta: ArtifactMeta; board: KanbanBoard } | undefined>;
  /** An artifact's metadata, or undefined when it is gone. */
  meta(id: string): ArtifactMeta | undefined;
  /** Whether a project is trusted (a repo design of an untrusted project is never shown, SEC-26). */
  trusted(projectId: string): boolean;
  files(id: string): Promise<ArtifactFile[]>;
  /** The preview URL of a design's entry (`previewUrlOf`). */
  previewUrl(meta: ArtifactMeta): string;
  /** Renders an `oide-artifact://` page (desktop only, `captureArtifactPage`). None: no compare. */
  render?: CapturePageFn;
  /** Whether any board card links this design (`ArtifactStore.cardsLinking`): see `forBuilder`. */
  linkedOnSomeCard?(id: string): Promise<boolean>;
  log?: { warn(msg: string, err?: unknown): void };
}

/** Images kept in memory (each at most the per-image attachment limit, usually far less). */
const CACHE_ENTRIES = 24;
/** The height a design renders at before its whole page is captured (as a screenshot's default). */
const RENDER_HEIGHT = EVIDENCE_LIMITS.defaultHeight;

export class DesignCompareService {
  private readonly cache = new Map<string, DesignShot>();
  private readonly pending = new Map<string, Promise<DesignShot>>();

  constructor(private readonly d: DesignCompareDeps) {}

  /** Whether designs can be rendered here (the desktop app; not web mode or plain Node). */
  get available(): boolean {
    return !!this.d.render;
  }

  /** The designs linked on this agent's cards, in link order, each available, deleted or hidden. */
  async designs(agentId: string): Promise<ReviewDesign[]> {
    const out: ReviewDesign[] = [];
    const seen = new Set<string>();
    for (const { projectId, ids } of await this.linked(agentId)) {
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const meta = this.d.meta(id);
        // A linked whiteboard is context for the builder, not a screen to compare with.
        if (meta?.kind === 'whiteboard') continue;
        if (!meta) out.push({ status: 'deleted', id });
        else if (!this.visible(meta, projectId)) out.push({ status: 'hidden', id });
        else out.push({ status: 'available', id, title: meta.title.slice(0, 500), version: meta.version });
      }
    }
    return out;
  }

  /**
   * The designs a builder's contract names (args.ts `designCaptureContract`): the available designs on
   * its card. An agent a person just started from a card is linked to it a moment after it starts, so
   * until the board-follow index has that link, a design context chip of its project that a card links
   * stands in (Start an agent adds the card's designs as chips).
   */
  async forBuilder(agentId: string, projectId: string, contextIds: readonly string[]): Promise<string[]> {
    const fromCard = (await this.designs(agentId)).flatMap((d) => (d.status === 'available' ? [d.id] : []));
    if (fromCard.length || !this.d.linkedOnSomeCard) return fromCard;
    const out: string[] = [];
    for (const id of new Set(contextIds)) {
      const meta = this.d.meta(id);
      if (!meta || !this.visible(meta, projectId)) continue;
      if (await this.d.linkedOnSomeCard(id).catch(() => false)) out.push(id);
    }
    return out;
  }

  /** The design `artifactId`, linked on this agent's card, rendered `width` CSS pixels wide (whole page). */
  async shot(agentId: string, artifactId: string, width: number, page?: string): Promise<DesignShot> {
    const cards = await this.linked(agentId);
    const card = cards.find((c) => c.ids.includes(artifactId));
    if (!card) throw new DesignCompareError("This design is not linked on this agent's card.", 'forbidden');
    const meta = this.d.meta(artifactId);
    if (!meta) throw new DesignCompareError('The linked design was deleted.', 'not_found');
    if (!this.visible(meta, card.projectId)) throw new DesignCompareError('The linked design is not visible to this project.', 'forbidden');
    if (meta.version === 0) throw new DesignCompareError('The linked design has no files yet.', 'not_found');
    const render = this.d.render;
    if (!render) throw new DesignCompareError('Designs can be rendered only in the desktop app.', 'unavailable');
    const w = Math.round(Math.min(EVIDENCE_LIMITS.maxWidth, Math.max(EVIDENCE_LIMITS.minWidth, width)));
    let url: string;
    try {
      url = await designPageUrl(this.d, meta, page);
    } catch (err) {
      throw new DesignCompareError((err as Error).message, 'invalid_input');
    }
    const key = JSON.stringify([meta.id, meta.version, w, url]);
    const hit = this.cache.get(key);
    if (hit) {
      // Most recently used last.
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const running = this.pending.get(key);
    if (running) return running;
    const job = (async () => {
      let out: Awaited<ReturnType<CapturePageFn>>;
      try {
        out = await render({ url, width: w, height: RENDER_HEIGHT, fullPage: true });
      } catch (err) {
        this.d.log?.warn('design render for Review failed', err);
        throw new DesignCompareError('The design could not be rendered.', 'unavailable');
      }
      if (!out.ok) throw new DesignCompareError(out.message, 'unavailable');
      const size = pngSize(out.png);
      if (!size) throw new DesignCompareError('The design did not render to an image.', 'unavailable');
      const shot: DesignShot = { mediaType: 'image/png', dataBase64: out.png.toString('base64'), width: size.width, height: size.height, version: meta.version };
      this.cache.set(key, shot);
      while (this.cache.size > CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
      return shot;
    })();
    this.pending.set(key, job);
    try {
      return await job;
    } finally {
      this.pending.delete(key);
    }
  }

  /** A design the board's project may see: a design, of no project or the board's own, not an untrusted repo's. */
  private visible(meta: ArtifactMeta, boardProjectId: string | undefined): boolean {
    if (meta.kind !== 'design') return false;
    if (meta.retrieval?.status === 'retrieving') return false;
    if (meta.projectId && meta.projectId !== boardProjectId) return false;
    if (meta.location === 'repo' && meta.projectId && !this.d.trusted(meta.projectId)) return false;
    return true;
  }

  /** Each card of the agent (read now) with its board's project and the designs it links. */
  private async linked(agentId: string): Promise<Array<{ projectId: string | undefined; ids: string[] }>> {
    const out: Array<{ projectId: string | undefined; ids: string[] }> = [];
    const seen = new Set<string>();
    for (const ref of this.d.cardsOf(agentId)) {
      const k = `${ref.boardId}\n${ref.cardId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const read = await this.d.readBoard(ref.boardId).catch(() => undefined);
      const card = read?.board.cards.find((c) => c.id === ref.cardId);
      if (!read || !card) continue;
      const ids = cardDesigns(card);
      if (ids.length) out.push({ projectId: read.meta.projectId, ids });
    }
    return out;
  }
}
