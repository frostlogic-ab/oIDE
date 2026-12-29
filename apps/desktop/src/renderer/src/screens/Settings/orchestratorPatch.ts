import type { Settings } from '@oide/protocol';
import { savePatch } from './ui';

export type OrchestratorPrefs = Settings['orchestrator'];

/** Save some `orchestrator.*` keys (null clears one). A failed save shows as a toast and gives null. */
export const saveOrchestrator = (patch: Partial<Record<keyof OrchestratorPrefs, unknown>>) => savePatch({ orchestrator: patch });
