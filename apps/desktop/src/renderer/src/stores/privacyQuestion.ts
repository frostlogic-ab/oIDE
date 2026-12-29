import { create } from 'zustand';

/**
 * Whether this window is done with the first-run privacy question (components/TelemetryConsent.tsx): answered, closed, or
 * main said there is none to ask. What must not be under it, or before it, waits for this.
 */
export const usePrivacyQuestion = create<{ over: boolean }>()(() => ({ over: false }));
