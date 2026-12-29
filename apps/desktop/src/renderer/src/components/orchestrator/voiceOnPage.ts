import { create } from 'zustand';

/**
 * A page of this window shows the talk itself: what is heard, what was sent and a refused microphone (setup's Voice step,
 * wiki setup.md › Trying it). The pills at the bottom then leave that out, so nothing is said twice.
 */
export const useVoiceOnPage = create<{ on: boolean }>()(() => ({ on: false }));
