import { z } from 'zod';

/**
 * The person's standing wishes (ADR 0059, wiki orchestrator.md › Standing wishes): what they asked the orchestrator to
 * hold from now on ("always start agents in Plan mode", "call me Sam"). It keeps them with `wish_keep`, in the person's
 * own turn only, and the handover note gives them to a fresh session. Main's side: `services/orchestrator-wishes.ts`.
 */

/** The orchestrator's tool that keeps or removes a wish (offered to `kind: 'orchestrator'` only). */
export const WISH_KEEP_TOOL = 'wish_keep';

export const WISH_LIMITS = {
  /** Wishes kept in `<userData>/orchestrator/wishes.json`. */
  wishes: 20,
  /** Characters of one wish. */
  text: 200,
  /** Characters of all wishes together, so that they always fit in the handover note. */
  total: 2_500,
} as const;

/** One line: a wish never spans lines, so it cannot look like another part of the note. */
const WishText = z
  .string()
  .transform((t) => t.replace(/[\p{Cc}\s]+/gu, ' ').trim())
  .pipe(z.string().min(1).max(WISH_LIMITS.text));

/** `wish_keep`: a new wish (`text`), or one that no longer holds (`remove`: its id, or its text). */
export const WishKeepInput = z
  .object({ text: WishText.optional(), remove: WishText.optional() })
  .strict()
  .refine((v) => (v.text === undefined) !== (v.remove === undefined), 'Give either text (keep a wish) or remove (the id of a wish that no longer holds).');
export type WishKeepInput = z.infer<typeof WishKeepInput>;

export const OrchestratorWish = z.object({ id: z.string().regex(/^w\d{1,9}$/), text: WishText });
export type OrchestratorWish = z.infer<typeof OrchestratorWish>;

/** The file's shape on disk; each wish is checked on its own, so one that does not read costs only itself. */
export const OrchestratorWishesFile = z.object({ version: z.literal(1), wishes: z.array(z.unknown()) });

/** `wish_keep`'s answer: every wish kept now, oldest first. */
export interface WishKeepAnswer {
  ok: true;
  kept?: OrchestratorWish;
  removed?: OrchestratorWish;
  wishes: OrchestratorWish[];
}

/** Characters of all wishes together, as `WISH_LIMITS.total` counts them. */
export function wishesLength(wishes: readonly OrchestratorWish[]): number {
  return wishes.reduce((n, w) => n + w.text.length, 0);
}
