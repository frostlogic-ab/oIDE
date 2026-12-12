import { z } from 'zod';

/**
 * The id of an agent, project, artifact or card. A leaf module (zod only) so that modules `agent.ts` imports
 * (`video-export.ts`, and through it `artifacts.ts`) can use it without an import cycle; `agent.ts` re-exports it.
 */
export const Id = z.string().min(1).max(128);
export type Id = z.infer<typeof Id>;
