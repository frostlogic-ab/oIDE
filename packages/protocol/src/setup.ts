import { z } from 'zod';
import { AgentProvider } from './agent.js';
import { LandingMode } from './settings.js';

/**
 * First-run setup (ADR 0070, wiki setup.md): what the person answered, which steps they went through and whether setup
 * opened, kept by main (`services/setup.ts`) and the same in every window. Answers only make suggestions: nothing here
 * changes a setting.
 */

/** The steps, in the order setup shows them. */
export const SetupStep = z.enum(['how', 'agents', 'voice', 'suggested', 'vault', 'project']);
export type SetupStep = z.infer<typeof SetupStep>;

/** `auto`: on their own, from a board. `many`: several side by side. `one`: one at a time, with the person. */
export const SetupWork = z.enum(['auto', 'many', 'one']);
export type SetupWork = z.infer<typeof SetupWork>;

/** What matters more: catching mistakes, a balance, or making the plan last. */
export const SetupCare = z.enum(['mistakes', 'balance', 'plan']);
export type SetupCare = z.infer<typeof SetupCare>;

/** `fresh`: nobody used this profile before setup existed on it. Decided once, on the first start that has setup. */
export const SetupOrigin = z.enum(['fresh', 'existing']);
export type SetupOrigin = z.infer<typeof SetupOrigin>;

/** The value, or nothing when it is missing or not one oIDE knows. */
const orNothing = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

/** The known values of a list, each once, in the order of the enum; what is not a list is nothing. */
const known = <T extends string>(options: readonly T[]) => z.array(z.unknown()).transform((list) => options.filter((o) => list.includes(o)));

/** The four questions of How you work; a key is absent until its question is answered. */
export const SetupAnswers = z.object({
  /** The subscriptions the person has. Empty: they unticked them all. */
  subs: orNothing(known(AgentProvider.options)),
  /** More than one Claude account. */
  multi: orNothing(z.boolean()),
  work: orNothing(SetupWork),
  /** How finished work should land; offered in each project they add, never set from here. */
  land: orNothing(LandingMode),
  care: orNothing(SetupCare),
});
export type SetupAnswers = z.infer<typeof SetupAnswers>;

/** Parses leniently: a value oIDE does not know is dropped and the rest stays (a newer or older oIDE wrote it). */
export const SetupState = z.object({
  answers: SetupAnswers.catch({}).default({}),
  /** They chose to type instead of talk. Absent: not chosen, or they went back to voice. */
  voice: orNothing(z.literal('type')),
  /** The steps they have left once, in step order. */
  visited: known(SetupStep.options).catch([]).default([]),
  origin: SetupOrigin,
  /** Setup opened by itself (`setup.claimOpen`); opening it from Settings or the status bar does not count. */
  opened: z.boolean().catch(false).default(false),
  /** They left setup, or its window or oIDE closed while it was open, or something else was opened instead. */
  left: z.boolean().catch(false).default(false),
  /** Unfinished setup shows in the status bar. */
  tabShown: z.boolean(),
});
export type SetupState = z.infer<typeof SetupState>;

/** `SetupState` as it may be on disk: what only main can decide may be missing. */
export const StoredSetupState = SetupState.extend({ origin: orNothing(SetupOrigin), tabShown: orNothing(z.boolean()) });
export type StoredSetupState = z.infer<typeof StoredSetupState>;

/** `setup.update`: only what changes. Strict, so `origin` and `opened` are refused: main alone decides them. */
export const SetupUpdateInput = z
  .object({
    /** The answers given; the others stay. */
    answers: z
      .object({ subs: z.array(AgentProvider).max(AgentProvider.options.length), multi: z.boolean(), work: SetupWork, land: LandingMode, care: SetupCare })
      .partial()
      .strict()
      .optional(),
    /** `null`: they want to talk after all. */
    voice: z.literal('type').nullable().optional(),
    /** Steps they have left now; added to the ones before. */
    visited: z.array(SetupStep).max(SetupStep.options.length).optional(),
    left: z.boolean().optional(),
    tabShown: z.boolean().optional(),
  })
  .strict();
export type SetupUpdateInput = z.infer<typeof SetupUpdateInput>;

/** `setup.claimOpen`. `taken`: the page was opened for something else (a tap on a notification), so setup waits in the status bar instead. */
export const SetupClaimInput = z.object({ taken: z.boolean().optional() }).strict();
export type SetupClaimInput = z.infer<typeof SetupClaimInput>;

/** The state after an update. */
export function applySetupUpdate(state: SetupState, { answers, voice, visited, ...flags }: SetupUpdateInput): SetupState {
  return SetupState.parse({
    ...state,
    ...flags,
    answers: { ...state.answers, ...answers },
    voice: voice === undefined ? state.voice : (voice ?? undefined),
    visited: [...state.visited, ...(visited ?? [])],
  });
}
