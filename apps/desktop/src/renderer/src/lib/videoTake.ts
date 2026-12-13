import { videoTakeUrl } from '@oide/protocol';
import { isMockBridge } from './bridge';
import { isWebMode } from './web/bridge';

let sampleTake: string | undefined;

/**
 * Dev only: the mock bridge (lib/mock) plays one bundled 1-second MP4 for every take, so `pnpm dev` in a browser
 * shows a player. Production builds never call it (the mock is dead code there).
 */
export function setSampleTakeUrl(url: string | undefined): void {
  sampleTake = url;
}

/**
 * The `oide-video:` URL of take `n` of video export agent `agentId`, for a `<video>` in the app window, or undefined
 * where no take can play: web mode (no `oide-video:` scheme; Export video… answers `unavailable` there) and the dev
 * mock bridge unless it set its sample (`setSampleTakeUrl`). Never build the URL by hand.
 */
export function takeVideoUrl(agentId: string, n: number): string | undefined {
  if (typeof window === 'undefined' || isWebMode()) return undefined;
  if (window.oide) return videoTakeUrl(agentId, n);
  return isMockBridge() && videoTakeUrl(agentId, n) ? sampleTake : undefined;
}
