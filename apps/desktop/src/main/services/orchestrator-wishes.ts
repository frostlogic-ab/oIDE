import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ArtifactContext, OrchestratorWishesBackend } from '@oide/mcp-server';
import {
  countBucket,
  OrchestratorWish,
  OrchestratorWishesFile,
  WISH_KEEP_TOOL,
  WISH_LIMITS,
  wishesLength,
  type TelemetryEventProps,
  type WishKeepAnswer,
  type WishKeepInput,
} from '@oide/protocol';
import { IpcError } from '../ipc/router.js';

/**
 * The person's standing wishes (ADR 0059, wiki orchestrator.md › Standing wishes): main's side of `wish_keep`
 * (orchestrator only), kept in `<userData>/orchestrator/wishes.json` (written whole, through a temporary file).
 * - Only in a turn the person's words started, removing one too: text from an agent or a card that reaches the
 *   orchestrator in a notice can neither plant a wish nor take one away.
 * - Within `WISH_LIMITS`, so that all of them always fit in the handover note (OrchestratorHandoverService).
 */

export interface OrchestratorWishesDeps {
  /** `<userData>/orchestrator/wishes.json`. */
  file: string;
  isOrchestrator(agentId: string): boolean;
  /** The running turn was started by the person's words (`OrchestratorService.turnFromPerson`). */
  turnFromPerson(): boolean;
  track?(props: TelemetryEventProps<'orchestrator_wish'>): void;
  log?(message: string, detail?: unknown): void;
}

type Outcome = TelemetryEventProps<'orchestrator_wish'>['outcome'];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class OrchestratorWishesService implements OrchestratorWishesBackend {
  private wishes?: OrchestratorWish[];

  constructor(private readonly d: OrchestratorWishesDeps) {}

  isOrchestrator(agentId: string): boolean {
    return this.d.isOrchestrator(agentId);
  }

  /** Every wish kept, oldest first. */
  list(): readonly OrchestratorWish[] {
    return (this.wishes ??= this.load());
  }

  /** `wish_keep`: keep one, or remove one that no longer holds. */
  keep(ctx: ArtifactContext, input: WishKeepInput): WishKeepAnswer {
    if (!this.d.isOrchestrator(ctx.agentId)) throw new IpcError(`${WISH_KEEP_TOOL} is only for oIDE's orchestrator.`, 'forbidden');
    if (!this.d.turnFromPerson())
      throw this.refused('not-asked', 'The person did not start this turn, so no wish was kept or removed. Only their own words make one: ask them, and do it in the turn they answer in.', 'forbidden');
    return input.remove !== undefined ? this.remove(input.remove) : this.add(input.text ?? '');
  }

  private add(text: string): WishKeepAnswer {
    const wishes = this.list();
    const known = wishes.find((w) => same(w.text, text));
    if (known) return this.done('kept', { kept: known });
    if (wishes.length >= WISH_LIMITS.wishes) throw this.refused('full', `There are already ${WISH_LIMITS.wishes} wishes, the most oIDE keeps. ${this.removeFirst()}`);
    if (wishesLength(wishes) + text.length > WISH_LIMITS.total) throw this.refused('full', `With this one the wishes would be longer than ${WISH_LIMITS.total} characters together. ${this.removeFirst()}`);
    const wish: OrchestratorWish = { id: `w${Math.max(0, ...wishes.map((w) => Number(w.id.slice(1)))) + 1}`, text };
    this.save([...wishes, wish]);
    return this.done('kept', { kept: wish });
  }

  private remove(which: string): WishKeepAnswer {
    const wishes = this.list();
    const wish = wishes.find((w) => same(w.id, which)) ?? wishes.find((w) => same(w.text, which));
    if (!wish) throw this.refused('not-found', wishes.length ? `No such wish. ${this.kept()}` : 'No such wish: none is kept.', 'not_found');
    this.save(wishes.filter((w) => w !== wish));
    return this.done('removed', { removed: wish });
  }

  private removeFirst(): string {
    return `Ask the person which one to remove first (${WISH_KEEP_TOOL} { remove }). ${this.kept()}`;
  }

  private kept(): string {
    return `Kept now: ${JSON.stringify(this.list())}`;
  }

  private done(outcome: Outcome, what: Pick<WishKeepAnswer, 'kept' | 'removed'>): WishKeepAnswer {
    this.track(outcome);
    return { ok: true, ...what, wishes: [...this.list()] };
  }

  private refused(outcome: Outcome, message: string, code: 'invalid_input' | 'forbidden' | 'not_found' = 'invalid_input'): IpcError {
    this.track(outcome);
    return new IpcError(message, code);
  }

  private track(outcome: Outcome): void {
    // The outcome and how many there are only: never a wish.
    this.d.track?.({ outcome, wishes: countBucket(this.list().length) });
  }

  // ---- storage ----

  private load(): OrchestratorWish[] {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.d.file, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.d.log?.('wishes.json could not be read; starting with no wishes', (err as Error).message);
      return [];
    }
    const file = OrchestratorWishesFile.safeParse(raw);
    const list = file.success ? file.data.wishes : [];
    // Each wish that reads is kept, within the limits also when the file was changed by hand.
    const wishes: OrchestratorWish[] = [];
    for (const item of list) {
      const w = OrchestratorWish.safeParse(item);
      if (!w.success || wishes.some((x) => x.id === w.data.id)) continue;
      if (wishes.length < WISH_LIMITS.wishes && wishesLength(wishes) + w.data.text.length <= WISH_LIMITS.total) wishes.push(w.data);
    }
    if (!file.success || wishes.length < list.length) this.d.log?.('wishes.json had wishes that do not read or fit; kept the others', { kept: wishes.length, total: list.length });
    return wishes;
  }

  /** Throws when it cannot be written: the orchestrator must not tell the person a wish is kept when it is not. */
  private save(wishes: OrchestratorWish[]): void {
    try {
      mkdirSync(dirname(this.d.file), { recursive: true });
      const tmp = `${this.d.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, wishes }, null, 1), 'utf8');
      renameSync(tmp, this.d.file);
    } catch (err) {
      this.d.log?.('wishes.json could not be written', (err as Error).message);
      this.track('failed');
      throw new IpcError('oIDE could not save the wishes, so nothing changed. Tell the person.', 'internal');
    }
    this.wishes = wishes;
  }
}
